use crate::{
    paired::{PairedRestartHost, PairedSessions},
    state::AppState,
};
use futures_util::future::{select, Either};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, Emitter, EventTarget, Manager, Resource, ResourceId, State, Webview};
use tauri_plugin_updater::Update;
use tokio::sync::oneshot;

// The updater falls back to replacing the executable's parent for bare macOS binaries.
#[cfg(any(target_os = "macos", test))]
fn mac_app_bundle(exe: &std::path::Path) -> bool {
    exe.ends_with("Contents/MacOS/codex-monitor")
        && exe.ancestors().nth(3).and_then(|dir| dir.extension())
            == Some(std::ffi::OsStr::new("app"))
}

fn supports_install(webview: &Webview) -> bool {
    if cfg!(debug_assertions) || webview.config().identifier != "dev.aagzamov.codexmonitor" {
        return false;
    }
    #[cfg(target_os = "macos")]
    return tauri::utils::platform::current_exe().is_ok_and(|exe| mac_app_bundle(&exe));
    #[cfg(target_os = "linux")]
    return webview.env().appimage.is_some();
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    return cfg!(target_os = "windows");
}

const UNSUPPORTED: &str = "In-app updates require an installed release build of Codex Monitor.";

#[derive(Default)]
pub(crate) struct Downloads(Mutex<Option<(ResourceId, oneshot::Sender<()>)>>);

impl Downloads {
    fn start(&self, id: ResourceId) -> Result<oneshot::Receiver<()>, String> {
        let mut current = self.0.lock().unwrap();
        if current.is_some() {
            return Err("An update is already downloading.".into());
        }
        let (tx, rx) = oneshot::channel();
        *current = Some((id, tx));
        Ok(rx)
    }

    fn cancel(&self, id: ResourceId) {
        let mut current = self.0.lock().unwrap();
        if current.as_ref().is_some_and(|(active, _)| *active == id) {
            if let Some((_, tx)) = current.take() {
                let _ = tx.send(());
            }
        }
    }
}

struct VerifiedUpdate {
    id: ResourceId,
    bytes: Vec<u8>,
}
impl Resource for VerifiedUpdate {}

#[tauri::command]
pub(crate) fn cancel_update_download(update_id: ResourceId, downloads: State<Downloads>) {
    downloads.cancel(update_id);
}

#[tauri::command]
pub(crate) async fn download_update(
    webview: Webview,
    downloads: State<'_, Downloads>,
    update_id: ResourceId,
    on_event: Channel<Value>,
) -> Result<ResourceId, String> {
    if webview.label() != "main" {
        return Err("Use the main window to update Monitor.".into());
    }
    if !supports_install(&webview) {
        return Err(UNSUPPORTED.into());
    }
    let mut update = (*webview
        .resources_table()
        .get::<Update>(update_id)
        .map_err(|e| e.to_string())?)
    .clone();
    update.timeout = Some(Duration::from_secs(1800));
    let cancelled = downloads.start(update_id)?;
    let mut started = false;
    let mut last_report = Instant::now();
    let mut pending = 0;
    // The plugin reports Finished before signature verification. Only expose verified bytes.
    let transfer = update.download(
        |chunk, total| {
            if !started {
                started = true;
                let _ = on_event.send(json!({"event":"Started","data":{"contentLength":total}}));
            }
            pending += chunk;
            if last_report.elapsed() >= Duration::from_millis(80) {
                let _ = on_event.send(json!({"event":"Progress","data":{"chunkLength":pending}}));
                pending = 0;
                last_report = Instant::now();
            }
        },
        || {},
    );
    let result = match select(cancelled, Box::pin(transfer)).await {
        Either::Left(_) => return Err("Download cancelled.".into()),
        Either::Right((result, _)) => result,
    };
    let mut current = downloads.0.lock().unwrap();
    if !current.as_ref().is_some_and(|(id, _)| *id == update_id) {
        return Err("Download cancelled.".into());
    }
    *current = None;
    let bytes = result.map_err(|e| e.to_string())?;
    if pending > 0 {
        let _ = on_event.send(json!({"event":"Progress","data":{"chunkLength":pending}}));
    }
    let _ = on_event.send(json!({"event":"Finished"}));
    Ok(webview.resources_table().add(VerifiedUpdate {
        id: update_id,
        bytes,
    }))
}

const PREPARE: &str = "monitor-update-prepare";
const CANCEL: &str = "monitor-update-cancel";
const WINDOW_CHANGED: &str = "Remote windows changed. Try restarting again.";
const PREPARATION_REQUIRED: &str = "Prepare your open windows before restarting.";

type WindowReply = Result<RestartWindow, String>;
type WindowReceiver = (String, oneshot::Receiver<WindowReply>);

#[derive(serde::Serialize, Debug)]
pub(crate) struct RestartWindow {
    #[serde(flatten)]
    host: PairedRestartHost,
    hidden: bool,
}

struct WindowAcknowledgement {
    hidden: bool,
    reply: Option<oneshot::Sender<WindowReply>>,
}

#[derive(Default)]
pub(crate) struct Restarts(Mutex<Option<RestartPreparation>>);

struct RestartPreparation {
    id: String,
    version: String,
    windows: HashMap<String, WindowAcknowledgement>,
    prepared: bool,
    installing: bool,
    _paired_idle: tokio::sync::OwnedRwLockWriteGuard<()>,
}

impl RestartPreparation {
    fn new(
        version: String,
        windows: &HashMap<String, bool>,
        paired_idle: tokio::sync::OwnedRwLockWriteGuard<()>,
    ) -> (Self, Vec<WindowReceiver>) {
        let mut acknowledgements = HashMap::new();
        let mut receivers = Vec::new();
        for (label, &hidden) in windows {
            let (reply, receiver) = oneshot::channel();
            acknowledgements.insert(
                label.clone(),
                WindowAcknowledgement {
                    hidden,
                    reply: Some(reply),
                },
            );
            receivers.push((label.clone(), receiver));
        }
        (
            Self {
                id: uuid::Uuid::new_v4().to_string(),
                version,
                windows: acknowledgements,
                prepared: false,
                installing: false,
                _paired_idle: paired_idle,
            },
            receivers,
        )
    }

    fn acknowledge(
        &mut self,
        label: &str,
        id: &str,
        blocker: Option<String>,
        host: Option<PairedRestartHost>,
    ) -> Result<(), String> {
        let window = self
            .windows
            .get_mut(label)
            .filter(|_| self.id == id)
            .ok_or(PREPARATION_REQUIRED)?;
        let result = if let Some(blocker) = blocker {
            Err(blocker)
        } else {
            let host = host
                .filter(|host| host.matches_label(label))
                .ok_or(WINDOW_CHANGED)?;
            Ok(RestartWindow {
                host,
                hidden: window.hidden,
            })
        };
        let reply = window.reply.take().ok_or(PREPARATION_REQUIRED)?;
        reply.send(result).map_err(|_| PREPARATION_REQUIRED.into())
    }

    fn check_windows<'a>(
        &self,
        labels: impl ExactSizeIterator<Item = &'a String>,
    ) -> Result<(), String> {
        if labels.len() != self.windows.len()
            || !labels
                .into_iter()
                .all(|label| self.windows.contains_key(label))
        {
            return Err(WINDOW_CHANGED.into());
        }
        Ok(())
    }
}

#[cfg(not(target_os = "macos"))]
fn paired_windows(_: &Webview) -> Result<HashMap<String, bool>, String> {
    Ok(HashMap::new())
}

#[cfg(target_os = "macos")]
fn paired_windows(webview: &Webview) -> Result<HashMap<String, bool>, String> {
    webview
        .webviews()
        .into_iter()
        .filter(|(label, _)| PairedSessions::is_paired_window(label))
        .map(|(label, view)| {
            let window = view.window();
            let visible = window.is_visible().map_err(|err| err.to_string())?;
            let minimized = window.is_minimized().map_err(|err| err.to_string())?;
            Ok((label, !visible || minimized))
        })
        .collect()
}

fn clear_restart(webview: &Webview, id: Option<&str>) {
    let restarts = webview.state::<Restarts>();
    let cancelled = {
        let mut current = restarts.0.lock().unwrap();
        if !current
            .as_ref()
            .is_some_and(|restart| !restart.installing && id.is_none_or(|id| restart.id == id))
        {
            return;
        }
        current.take().unwrap()
    };
    for label in cancelled.windows.keys() {
        let _ = webview.emit_to(
            EventTarget::webview(label),
            CANCEL,
            json!({ "id": cancelled.id }),
        );
    }
}

#[tauri::command]
pub(crate) async fn prepare_update_restart(
    webview: Webview,
    version: String,
) -> Result<Vec<RestartWindow>, String> {
    if webview.label() != "main" {
        return Err("Use the main window to update Monitor.".into());
    }
    if let Some(blocker) = native_install_blocker(&webview).await {
        return Err(blocker);
    }

    let restarts = webview.state::<Restarts>();
    let paired = webview.state::<PairedSessions>();
    let paired_idle = paired.try_prepare_restart()?;
    let windows = paired_windows(&webview)?;
    let (id, receivers) = {
        let mut current = restarts.0.lock().unwrap();
        if current.is_some() {
            return Err("An update is already preparing to restart.".into());
        }
        let (restart, receivers) = RestartPreparation::new(version.clone(), &windows, paired_idle);
        let id = restart.id.clone();
        *current = Some(restart);
        (id, receivers)
    };
    let prepare = async {
        // Send every request before waiting so slow windows do not delay other snapshots.
        for (label, _) in &receivers {
            webview
                .emit_to(
                    EventTarget::webview(label),
                    PREPARE,
                    json!({"id": id, "version": version}),
                )
                .map_err(|e| e.to_string())?;
        }
        let receivers_labels: Vec<_> = receivers.iter().map(|(label, _)| label.clone()).collect();
        let responses =
            futures_util::future::try_join_all(receivers.into_iter().map(|(_, receiver)| async {
                receiver.await.map_err(|_| WINDOW_CHANGED.to_string())?
            }))
            .await?;
        if let Some(blocker) = native_install_blocker(&webview).await {
            return Err(blocker);
        }
        let windows = paired_windows(&webview)?;
        let mut current = restarts.0.lock().unwrap();
        let restart = current
            .as_mut()
            .filter(|restart| restart.id == id)
            .ok_or(PREPARATION_REQUIRED)?;
        restart.check_windows(windows.keys())?;
        restart.prepared = true;
        Ok(responses.into_iter().zip(receivers_labels).filter_map(|(response, label)| (!label.contains("_in_")).then_some(response)).collect())
    };
    let result = tokio::time::timeout(Duration::from_secs(8), prepare)
        .await
        .unwrap_or_else(|_| Err("A remote window did not respond. Try restarting again.".into()));
    if result.is_err() {
        clear_restart(&webview, Some(&id));
    }
    result
}

#[tauri::command]
pub(crate) fn ack_update_restart(
    webview: Webview,
    id: String,
    blocker: Option<String>,
    host: Option<PairedRestartHost>,
) -> Result<(), String> {
    webview
        .state::<Restarts>()
        .0
        .lock()
        .unwrap()
        .as_mut()
        .ok_or(PREPARATION_REQUIRED)?
        .acknowledge(webview.label(), &id, blocker, host)
}

#[tauri::command]
pub(crate) fn cancel_update_restart(webview: Webview) {
    if webview.label() == "main" {
        clear_restart(&webview, None);
    }
}

#[tauri::command]
pub(crate) async fn get_update_install_blocker(webview: Webview) -> Option<String> {
    if !supports_install(&webview) {
        return Some(UNSUPPORTED.into());
    }
    if webview.label() != "main" {
        return Some("Use the main window to update Monitor.".into());
    }
    native_install_blocker(&webview).await
}

async fn native_install_blocker(webview: &Webview) -> Option<String> {
    let main = webview.state::<AppState>();
    let views = webview.state::<crate::session_views::SessionViews>().states();
    for state in std::iter::once(&*main).chain(views.iter().map(|view| view.as_ref())) {
        if let Some(reason) = session_blocker(state).await {
            return Some(reason);
        }
    }
    None
}

async fn session_blocker(state: &AppState) -> Option<String> {
    if !state.terminal_sessions.lock().await.is_empty() {
        return Some("Close open terminals before restarting.".into());
    }
    {
        let dictation = state.dictation.lock().await;
        if dictation.download_cancel.is_some()
            || dictation.session_state != crate::dictation::DictationSessionState::Idle
        {
            return Some("Wait for dictation or its model download to finish.".into());
        }
    }
    let sessions: Vec<_> = state.sessions.lock().await.values().cloned().collect();
    for session in sessions {
        if session.turn_gate.try_write().is_err()
            || !session.active_turns.lock().await.is_empty()
            || !session.background_thread_callbacks.lock().await.is_empty()
        {
            return Some("Wait for Codex to finish before restarting.".into());
        }
    }
    None
}

#[tauri::command]
pub(crate) async fn install_update(
    webview: Webview,
    update_id: ResourceId,
    bytes_id: ResourceId,
) -> Result<(), String> {
    if let Some(reason) = get_update_install_blocker(webview.clone()).await {
        return Err(reason);
    }
    let update = webview
        .resources_table()
        .get::<Update>(update_id)
        .map_err(|e| e.to_string())?;
    let package = webview
        .resources_table()
        .get::<VerifiedUpdate>(bytes_id)
        .map_err(|e| e.to_string())?;
    if package.id != update_id {
        return Err("The downloaded package belongs to a different update.".into());
    }
    let windows = paired_windows(&webview)?;
    let restarts = webview.state::<Restarts>();
    {
        let mut current = restarts.0.lock().unwrap();
        let restart = current
            .as_mut()
            .filter(|restart| {
                restart.prepared && !restart.installing && restart.version == update.version
            })
            .ok_or(PREPARATION_REQUIRED)?;
        restart.check_windows(windows.keys())?;
        restart.installing = true;
    }
    let result = tauri::async_runtime::spawn_blocking(move || update.install(&package.bytes)).await;
    if let Some(restart) = restarts.0.lock().unwrap().as_mut() {
        restart.installing = false;
    }
    result
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let _ = webview.resources_table().close(bytes_id);
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_restart_requires_acknowledgements_from_the_original_windows() {
        let windows = HashMap::from([("paired-a".into(), false), ("paired-b".into(), true)]);
        let (mut restart, receivers) = RestartPreparation::new(
            "0.7.74".into(),
            &windows,
            std::sync::Arc::new(tokio::sync::RwLock::new(()))
                .try_write_owned()
                .unwrap(),
        );
        let id = restart.id.clone();
        assert!(restart.acknowledge("main", &id, None, None).is_err());
        assert!(restart
            .acknowledge("paired-a", "stale", None, None)
            .is_err());
        let blocker = "Wait for the remote chat to finish.";
        restart
            .acknowledge("paired-a", &id, Some(blocker.into()), None)
            .unwrap();
        assert!(restart.acknowledge("paired-a", &id, None, None).is_err());
        let mut receivers: HashMap<_, _> = receivers.into_iter().collect();
        assert_eq!(
            receivers
                .get_mut("paired-a")
                .unwrap()
                .try_recv()
                .unwrap()
                .unwrap_err(),
            blocker
        );
        assert!(receivers.get_mut("paired-b").unwrap().try_recv().is_err());
        assert!(restart.check_windows(windows.keys()).is_ok());
        assert!(restart
            .check_windows(["paired-b".to_string()].iter())
            .is_err());
    }

    #[test]
    fn an_idle_hidden_window_can_be_restored_without_reopening_the_wrong_host() {
        let paired = PairedSessions::default();
        let scope = "a".repeat(64);
        let label = format!("paired-{scope}-7063");
        let windows = HashMap::from([(label.clone(), true)]);
        let (mut restart, mut receivers) = RestartPreparation::new(
            "0.7.74".into(),
            &windows,
            paired.try_prepare_restart().unwrap(),
        );
        let id = restart.id.clone();
        assert!(paired.try_prepare_restart().is_err());

        let host = |environment_id| {
            serde_json::from_value(json!({
                "scope": scope,
                "environmentId": environment_id,
                "name": "Test PC",
                "online": true,
            }))
            .unwrap()
        };
        assert!(restart
            .acknowledge(&label, &id, None, Some(host("wrong")))
            .is_err());
        restart
            .acknowledge(&label, &id, None, Some(host("pc")))
            .unwrap();

        let (_, receiver) = receivers.first_mut().unwrap();
        let saved = receiver.try_recv().unwrap().unwrap();
        assert_eq!(
            serde_json::to_value(saved).unwrap(),
            json!({
                "scope": scope,
                "environmentId": "pc",
                "name": "Test PC",
                "online": true,
                "hidden": true,
            })
        );
        drop(restart);
        assert!(paired.try_prepare_restart().is_ok());
    }

    #[test]
    fn mac_updates_require_an_app_bundle() {
        assert!(mac_app_bundle(std::path::Path::new(
            "/Applications/Codex Monitor.app/Contents/MacOS/codex-monitor"
        )));
        for path in [
            "/target/debug/codex-monitor",
            "/target/release/codex-monitor",
            "/tmp/folder/Contents/MacOS/codex-monitor",
        ] {
            assert!(!mac_app_bundle(std::path::Path::new(path)));
        }
    }

    #[test]
    fn only_the_current_download_can_be_cancelled() {
        let downloads = Downloads::default();
        let mut cancelled = downloads.start(7).unwrap();
        assert!(downloads.start(8).is_err());
        downloads.cancel(8);
        assert!(downloads.start(8).is_err());
        downloads.cancel(7);
        assert!(cancelled.try_recv().is_ok());
        assert!(downloads.start(8).is_ok());
    }
}
