use tauri::{Manager, Window};

use crate::session_views::{SessionViews, ViewState};
use crate::shared::settings_core::{
    get_app_settings_core, get_codex_config_path_core, persist_settings, update_app_settings_core,
};
use crate::types::AppSettings;
use crate::window;

#[tauri::command]
pub(crate) async fn get_app_settings(
    state: ViewState<'_>,
    window: Window,
) -> Result<AppSettings, String> {
    let settings = get_app_settings_core(&state.app_settings).await;
    let _ = window::apply_window_appearance(&window, settings.theme.as_str());
    Ok(settings)
}

#[tauri::command]
pub(crate) async fn update_app_settings(
    settings: AppSettings,
    state: ViewState<'_>,
    window: Window,
) -> Result<AppSettings, String> {
    let sessions = window.state::<SessionViews>();
    let mut saved = sessions.preferences.lock().await;
    let previous = state.app_settings.lock().await.clone();
    let primary = window.state::<crate::state::AppState>();
    let latest = match saved.as_ref() {
        Some(current) => current.clone(),
        None => primary.app_settings.lock().await.clone(),
    };
    let updated = if state.label == "main" && sessions.states().is_empty() && saved.is_none() {
        update_app_settings_core(settings, &state.app_settings, &state.settings_path).await?
    } else {
        let merged = merge_preferences(&previous, &settings, latest, state.label == "main")?;
        let persisted = persist_settings(merged, &state.settings_path)?;
        let mut updated = settings;
        updated.global_worktrees_folder = persisted.global_worktrees_folder.clone();
        *saved = Some(persisted);
        *state.app_settings.lock().await = updated.clone();
        updated
    };
    drop(saved);
    if should_reset_remote_backend(&previous, &updated) {
        // Stop routing notifications and pending reads before publishing the new client.
        state.machine.send_replace(updated.backend_mode.clone());
        if let Some(previous) = state.remote_backend.lock().await.take() {
            previous.disconnect();
        }
    }
    let _ = window::apply_window_appearance(&window, updated.theme.as_str());
    Ok(updated)
}

#[tauri::command]
pub(crate) async fn get_codex_config_path() -> Result<String, String> {
    get_codex_config_path_core()
}

// A background view can save a draft preference from an older snapshot.
// Only its changed fields belong to this write, never another view's transport.
fn merge_preferences(
    previous: &AppSettings,
    next: &AppSettings,
    latest: AppSettings,
    primary: bool,
) -> Result<AppSettings, String> {
    let encode = |s: &AppSettings| serde_json::to_value(s).map_err(|e| e.to_string());
    let old = encode(previous)?;
    let mut saved = encode(&latest)?;
    let next = encode(next)?;
    for (key, value) in next.as_object().ok_or("Invalid settings")? {
        if !primary
            && matches!(
                key.as_str(),
                "backendMode"
                    | "remoteBackendProvider"
                    | "remoteBackendHost"
                    | "remoteBackendToken"
                    | "activeRemoteBackendId"
            )
        {
            continue;
        }
        if old.get(key) != Some(value) {
            saved[key] = value.clone();
        }
    }
    serde_json::from_value(saved).map_err(|e| e.to_string())
}

fn should_reset_remote_backend(previous: &AppSettings, updated: &AppSettings) -> bool {
    let backend_mode_changed = !matches!(
        (&previous.backend_mode, &updated.backend_mode),
        (
            crate::types::BackendMode::Local,
            crate::types::BackendMode::Local
        ) | (
            crate::types::BackendMode::Remote,
            crate::types::BackendMode::Remote
        )
    );
    backend_mode_changed
        || previous.active_remote_backend_id != updated.active_remote_backend_id
        || previous.remote_backend_provider != updated.remote_backend_provider
        || previous.remote_backend_host != updated.remote_backend_host
        || previous.remote_backend_token != updated.remote_backend_token
}

#[cfg(test)]
mod tests {
    use super::{merge_preferences, should_reset_remote_backend};

    #[test]
    fn a_secondary_save_preserves_the_primary_route_and_recent_edits() {
        let mut latest = AppSettings::default();
        latest.backend_mode = BackendMode::Local;
        latest.theme = "dark".into();
        let mut previous = latest.clone();
        previous.theme = "light".into();
        previous.backend_mode = BackendMode::Remote;
        let mut changed = previous.clone();
        changed.remote_backend_host = "secondary".into();
        changed.codex_bin = Some("other-bin".into());
        let saved = merge_preferences(&previous, &changed, latest.clone(), false).unwrap();
        assert_eq!(saved.theme, "dark");
        assert_eq!(saved.codex_bin, changed.codex_bin);
        assert_eq!(saved.remote_backend_host, latest.remote_backend_host);
        assert!(matches!(saved.backend_mode, BackendMode::Local));
    }
    use crate::types::{AppSettings, BackendMode};

    #[test]
    fn switching_profiles_at_the_same_endpoint_invalidates_the_old_session() {
        let mut previous = AppSettings::default();
        previous.backend_mode = BackendMode::Remote;
        previous.active_remote_backend_id = Some("first".into());
        let mut updated = previous.clone();
        updated.active_remote_backend_id = Some("second".into());
        assert!(should_reset_remote_backend(&previous, &updated));
    }

    #[test]
    fn should_reset_remote_backend_when_provider_changes() {
        let previous = AppSettings::default();
        let mut updated = previous.clone();
        updated.remote_backend_provider = crate::types::RemoteBackendProvider::Tcp;
        updated.remote_backend_host = "remote.example:4732".to_string();
        assert!(should_reset_remote_backend(&previous, &updated));
    }

    #[test]
    fn should_reset_remote_backend_when_transport_token_changes() {
        let previous = AppSettings::default();
        let mut updated = previous.clone();
        updated.remote_backend_token = Some("token-1".to_string());
        assert!(should_reset_remote_backend(&previous, &updated));
    }

    #[test]
    fn should_not_reset_remote_backend_for_non_transport_setting_changes() {
        let previous = AppSettings::default();
        let mut updated = previous.clone();
        updated.theme = "dark".to_string();
        updated.backend_mode = BackendMode::Local;
        assert!(!should_reset_remote_backend(&previous, &updated));
    }
}
