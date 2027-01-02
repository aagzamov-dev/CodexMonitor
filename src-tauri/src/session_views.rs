// Each webview keeps its own IPC routes, subscriptions and UI while hidden.
use crate::state::AppState;
use std::{
    collections::HashMap,
    ops::Deref,
    sync::{Arc, Mutex},
};
use tauri::{
    ipc::{CommandArg, CommandItem, InvokeError},
    Manager, State, Webview,
};

#[derive(Default)]
pub(crate) struct SessionViews {
    pub(crate) preferences: tokio::sync::Mutex<Option<crate::types::AppSettings>>,
    pending: Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
    active: Mutex<HashMap<String, String>>,
    views: Mutex<HashMap<String, (String, Arc<AppState>)>>,
    pub(crate) switching: tokio::sync::Mutex<()>,
}
impl SessionViews {
    pub(crate) fn active(&self, window: &str) -> String {
        self.active
            .lock()
            .unwrap()
            .get(window)
            .cloned()
            .unwrap_or_else(|| window.into())
    }
    pub(crate) fn forget(&self, label: &str) {
        self.views.lock().unwrap().remove(label);
    }
    pub(crate) fn states(&self) -> Vec<Arc<AppState>> {
        self.views
            .lock()
            .unwrap()
            .values()
            .map(|(_, state)| state.clone())
            .collect()
    }
    pub(crate) fn remove_window(&self, window: &str) -> Vec<Arc<AppState>> {
        self.active.lock().unwrap().remove(window);
        let mut removed = Vec::new();
        self.views.lock().unwrap().retain(|_, (owner, state)| {
            if owner == window {
                self.pending.lock().unwrap().remove(&state.label);
                removed.push(state.clone());
            }
            owner != window
        });
        removed
    }
}
pub(crate) enum ViewState<'a> {
    Main(State<'a, AppState>),
    Session(Arc<AppState>),
}
impl Deref for ViewState<'_> {
    type Target = AppState;
    fn deref(&self) -> &Self::Target {
        match self {
            Self::Main(state) => state,
            Self::Session(state) => state,
        }
    }
}
impl<'a> CommandArg<'a, tauri::Wry> for ViewState<'a> {
    fn from_command(item: CommandItem<'a, tauri::Wry>) -> Result<Self, InvokeError> {
        let view = item.message.webview_ref();
        if view.label() == "main" || view.label() == "about" {
            return State::from_command(item).map(Self::Main);
        }
        let views = view.state::<SessionViews>();
        let state = views
            .views
            .lock()
            .unwrap()
            .get(view.label())
            .map(|(_, state)| state.clone());
        state
            .map(Self::Session)
            .ok_or_else(|| "Session closed".into())
    }
}
pub(crate) fn session_label(target: &str, window: &str, new_window: bool) -> String {
    if new_window && target == window {
        format!("{target}_extra")
    } else if new_window {
        target.to_owned()
    } else if target == target_label(window) {
        window.to_owned()
    } else {
        format!("{target}_in_{window}")
    }
}
pub(crate) fn target_label(label: &str) -> &str {
    let root = label.split_once("_in_").map_or(label, |(target, _)| target);
    root.strip_suffix("_extra").unwrap_or(root)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn row_clicks_are_local_and_icons_reuse_a_dedicated_window() {
        let target = "paired-scope-7063";
        let inline = session_label(target, "main", false);
        assert_ne!(inline, target);
        assert_eq!(target_label(&inline), target);
        assert_ne!(inline, session_label(target, "session-other", false));
        assert_eq!(session_label(target, "main", true), target);
        assert_eq!(session_label(target, target, false), target);
        let extra = session_label(target, target, true);
        assert_ne!(target, extra);
        assert_eq!(session_label(target, &extra, false), extra);
        assert_eq!(target_label(&extra), target);
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn account_and_endpoint_both_participate_in_machine_identity() {
        let mut settings = AppSettings::default();
        settings.backend_mode = BackendMode::Local;
        let local = machine_target("official", &settings);
        assert_ne!(local, machine_target("work", &settings));
        settings.backend_mode = BackendMode::Remote;
        settings.active_remote_backend_id = Some("office".into());
        settings.remote_backend_host = "work:4732".into();
        let first = machine_target("official", &settings);
        assert_ne!(first, local);
        settings.remote_backend_token = Some("never-in-label".into());
        assert_eq!(first, machine_target("official", &settings));
        settings.remote_backend_host = "different:4732".into();
        assert_ne!(first, machine_target("official", &settings));
    }
    #[test]
    fn closing_one_window_preserves_the_other_selection() {
        let views = SessionViews::default();
        views
            .active
            .lock()
            .unwrap()
            .insert("main".into(), "mac".into());
        views
            .active
            .lock()
            .unwrap()
            .insert("other".into(), "pc".into());
        views.remove_window("other");
        assert_eq!(views.active("main"), "mac");
        assert_eq!(views.active("other"), "other");
    }
}

#[cfg(target_os = "macos")]
use crate::{
    monitor_accounts,
    types::{AppSettings, BackendMode},
};

#[cfg(target_os = "macos")]
fn machine_target(account: &str, settings: &AppSettings) -> String {
    use std::fmt::Write;
    let mut key = format!("session-{account}");
    if matches!(settings.backend_mode, BackendMode::Remote) {
        key.push_str("-tcp-");
        let identity = format!(
            "{}:{}",
            settings.active_remote_backend_id.as_deref().unwrap_or(""),
            settings.remote_backend_host.trim().to_lowercase()
        );
        for byte in identity.bytes() {
            let _ = write!(key, "{byte:02x}");
        }
    }
    key
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn monitor_show_account(
    window: Webview,
    id: String,
    new_window: bool,
) -> Result<(), String> {
    show_machine(&window, Some(id), None, new_window).await
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn monitor_show_machine(
    window: Webview,
    id: Option<String>,
    new_window: bool,
) -> Result<(), String> {
    show_machine(&window, None, id, new_window).await
}

#[cfg(target_os = "macos")]
pub(crate) fn account_for(view: &Webview) -> Result<String, String> {
    if view.label() == "main" {
        return view.state::<AppState>().account.clone();
    }
    let sessions = view.state::<SessionViews>();
    let views = sessions.views.lock().unwrap();
    views
        .get(view.label())
        .ok_or("Session closed")?
        .1
        .account
        .clone()
}

#[cfg(target_os = "macos")]
pub(crate) async fn show_machine(
    source: &Webview,
    account_id: Option<String>,
    machine: Option<String>,
    new_window: bool,
) -> Result<(), String> {
    let app = source.app_handle();
    let views = app.state::<SessionViews>();
    let paired = app.state::<crate::paired::PairedSessions>();
    let _active = paired.begin_work()?;
    let _guard = views.switching.lock().await;
    let main = app.state::<AppState>();
    let current = account_for(source)?;
    let account = account_id.unwrap_or_else(|| current.clone());
    let primary = main.app_settings.lock().await.clone();
    let primary_target = machine_target(&main.account.clone()?, &primary);
    let mut settings = views.preferences.lock().await.clone().unwrap_or(primary);
    let title = if let Some(id) = machine {
        let target = settings
            .remote_backends
            .iter()
            .find(|entry| entry.id == id)
            .ok_or("This connection is no longer saved.")?;
        settings.backend_mode = BackendMode::Remote;
        settings.active_remote_backend_id = Some(id);
        settings.remote_backend_host = target.host.clone();
        settings.remote_backend_token = target.token.clone();
        settings.remote_backend_provider = target.provider.clone();
        target.name.clone()
    } else {
        settings.backend_mode = BackendMode::Local;
        monitor_accounts::account_label(app, &account)?
    };
    let target = machine_target(&account, &settings);
    let owner = source.window();
    let label = if target == primary_target && !new_window && owner.label() == "main" {
        "main".to_string()
    } else {
        session_label(&target, owner.label(), new_window)
    };
    if app.get_webview(&label).is_none() {
        if matches!(settings.backend_mode, BackendMode::Remote) {
            crate::remote_backend::probe_remote_workspaces(
                settings.remote_backend_host.clone(),
                settings.remote_backend_token.clone(),
            )
            .await?;
        } else if account != current {
            monitor_accounts::validate_account(app, &main, &account).await?;
        }
    }
    let parent = if new_window {
        label.as_str()
    } else {
        owner.label()
    };
    let session = serde_json::json!({"owner":parent, "account":account});
    let script = format!("window.__MONITOR_SESSION__ = {session};");
    present(
        source,
        label,
        settings,
        account.clone(),
        &title,
        script,
        new_window,
        None,
    )
    .await?;
    if !new_window && owner.label() == "main" && current != account {
        monitor_accounts::remember_account(app, &account).await?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) fn monitor_view_ready(window: Webview, sessions: State<'_, SessionViews>) {
    if let Some(ready) = sessions.pending.lock().unwrap().remove(window.label()) {
        let _ = ready.send(());
    }
}

#[cfg(target_os = "macos")]
pub(crate) async fn present(
    source: &Webview,
    label: String,
    settings: AppSettings,
    account: String,
    title: &str,
    script: String,
    new_window: bool,
    hidden: Option<bool>,
) -> Result<(), String> {
    let app = source.app_handle();
    let owner = source.window();
    let sessions = app.state::<SessionViews>();
    if sessions.active(owner.label()) != source.label() || app.get_webview(source.label()).is_none()
    {
        return Err("The source session changed.".into());
    }
    let target = if let Some(view) = app.get_webview(&label) {
        view
    } else {
        let main = app.state::<AppState>();
        let mut config = app
            .config()
            .app
            .windows
            .iter()
            .find(|w| w.label == "main")
            .cloned()
            .ok_or("Missing main window configuration")?;
        config.label = label.clone();
        config.title = format!("Codex Monitor — {title}");
        config.visible = !hidden.unwrap_or(false);
        config.focus = hidden.is_none();
        let mut state = AppState::session(
            label.clone(),
            settings,
            main.storage_path.clone(),
            main.settings_path.clone(),
            main.workspaces.clone(),
        );
        state.account = Ok(account);
        let parent = if new_window {
            label.clone()
        } else {
            owner.label().to_string()
        };
        let size = owner.inner_size().map_err(|e| e.to_string())?;
        sessions
            .views
            .lock()
            .unwrap()
            .insert(label.clone(), (parent, Arc::new(state)));
        let (ready, mounted) = tokio::sync::oneshot::channel();
        if !new_window {
            sessions
                .pending
                .lock()
                .unwrap()
                .insert(label.clone(), ready);
        }
        let result = if new_window {
            tauri::WebviewWindowBuilder::from_config(app, &config)
                .and_then(|builder| builder.initialization_script(script).build())
                .and_then(|_| app.get_webview(&label).ok_or(tauri::Error::WebviewNotFound))
        } else {
            let builder = tauri::webview::WebviewBuilder::from_config(&config)
                .initialization_script(script)
                .auto_resize();
            owner.add_child(builder, tauri::PhysicalPosition::new(0, 0), size)
        };
        let view = result.map_err(|error| {
            sessions.pending.lock().unwrap().remove(&label);
            sessions.forget(&label);
            error.to_string()
        })?;
        if !new_window {
            // Keep the current chat visible until React mounts the destination.
            let _ = view.hide();
            let ready = tokio::time::timeout(std::time::Duration::from_secs(15), mounted).await;
            if !matches!(ready, Ok(Ok(()))) {
                sessions.pending.lock().unwrap().remove(&label);
                sessions.forget(&label);
                let _ = view.close();
                let _ = source.set_focus();
                return Err("The selected session did not finish loading.".into());
            }
        }
        view
    };
    if hidden.is_some() {
        return Ok(());
    }
    let window = target.window();
    let old = sessions.active(window.label());
    target.show().map_err(|e| e.to_string())?;
    if old != label {
        if let Some(previous) = app.get_webview(&old) {
            previous.hide().map_err(|e| e.to_string())?;
        }
        sessions
            .active
            .lock()
            .unwrap()
            .insert(window.label().to_string(), label);
        if window.label() == "main" {
            let _ = crate::tray::update_tray_menu(app, &app.state::<crate::tray::TrayState>());
        }
    }
    if new_window {
        window.show().map_err(|e| e.to_string())?;
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let _ = window.set_title(&format!("Codex Monitor — {title}"));
    let _ = target.set_focus();
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn dispose_window(window: &tauri::Window) {
    let app = window.app_handle().clone();
    let views = app.state::<SessionViews>().remove_window(window.label());
    tauri::async_runtime::spawn(async move {
        for state in views {
            crate::paired::release_view(
                &app.state::<crate::paired::PairedSessions>(),
                &state.label,
            )
            .await;
            if let Some(client) = state.remote_backend.lock().await.take() {
                client.disconnect();
            }
            for (_, terminal) in state.terminal_sessions.lock().await.drain() {
                let _ = terminal.child.lock().await.kill();
            }
            crate::shared::workspaces_core::shutdown_local_sessions(&state.sessions).await;
        }
    });
}
