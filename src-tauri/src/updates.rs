use crate::state::AppState;
use futures_util::future::{select, Either};
use serde_json::{json, Value};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, Manager, Resource, ResourceId, State, Webview};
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

#[tauri::command]
pub(crate) async fn get_update_install_blocker(webview: Webview) -> Option<String> {
    if !supports_install(&webview) {
        return Some(UNSUPPORTED.into());
    }
    let state = webview.state::<AppState>();
    if webview.label() != "main"
        || webview
            .webview_windows()
            .keys()
            .any(|label| label.starts_with("paired-"))
    {
        return Some(
            "Disconnect paired windows before restarting, including hidden connections.".into(),
        );
    }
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
    tauri::async_runtime::spawn_blocking(move || update.install(&package.bytes))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let _ = webview.resources_table().close(bytes_id);
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;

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
