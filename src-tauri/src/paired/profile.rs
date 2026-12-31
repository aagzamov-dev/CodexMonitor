use super::{helper_command, PairedSessions};
use crate::state::AppState;
use std::{path::PathBuf, process::Stdio, time::Duration};
use tauri::{Manager, State, WebviewWindow};
use tokio::{process::Command, time::timeout};

const CHANGED: &str = "The Codex account changed. Select the computer again.";
const UNAVAILABLE: &str =
    "Could not read the selected Codex Remote account. Check your sign-in and try again.";

#[derive(Clone)]
pub(super) struct RemoteProfile {
    pub(super) scope: String,
    bin: String,
    shared: PathBuf,
    custom: Option<PathBuf>,
    root: PathBuf,
    legacy: PathBuf,
}

fn selected(window: &WebviewWindow) -> Result<Option<PathBuf>, String> {
    #[cfg(target_os = "macos")]
    return Ok(crate::monitor_accounts::active_profile(window.app_handle())?.map(|(home, _)| home));
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Err("Codex Remote requires macOS.".into())
    }
}

impl RemoteProfile {
    fn directory(&self) -> PathBuf {
        if self.scope.starts_with("legacy-") {
            self.legacy.clone()
        } else {
            self.root.join(&self.scope)
        }
    }
    pub(super) fn enrolled(&self) -> bool {
        self.directory().join("state.json").is_file()
    }
    pub(super) fn command(&self, operation: &str) -> Result<Command, String> {
        let mut cmd = helper_command(operation)?;
        cmd.current_dir(&self.shared)
            .env("MONITOR_CODEX_BIN", &self.bin)
            .env("CODEX_HOME", self.custom.as_ref().unwrap_or(&self.shared))
            .env("MONITOR_SHARED_HOME", &self.shared)
            .env("RCODEX_HOME", &self.legacy)
            .env("MONITOR_REMOTE_ROOT", &self.root)
            .env("MONITOR_SCOPE", &self.scope)
            .env_remove("MONITOR_KEYRING")
            .env_remove("CODEX_API_KEY")
            .env_remove("OPENAI_API_KEY")
            .env_remove("CODEX_ACCESS_TOKEN");
        if self.custom.is_some() {
            cmd.env("MONITOR_KEYRING", "1");
        }
        Ok(cmd)
    }
}

pub(super) fn valid_scope(scope: &str) -> bool {
    let id = scope.strip_prefix("legacy-").unwrap_or(scope);
    id.len() == 64 && id.bytes().all(|v| v.is_ascii_hexdigit())
}

#[tauri::command]
pub(crate) async fn paired_scope(
    window: WebviewWindow,
    state: State<'_, PairedSessions>,
) -> Result<String, String> {
    if window.label() != "main" {
        return state
            .profiles
            .lock()
            .await
            .get(window.label())
            .map(|p| p.scope.clone())
            .ok_or_else(|| CHANGED.into());
    }
    let _resolve = state.resolve.lock().await;
    let custom = selected(&window)?;
    let app = window.state::<AppState>();
    let bin = app
        .app_settings
        .lock()
        .await
        .codex_bin
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "codex".into());
    let shared = crate::codex::home::resolve_default_codex_home().ok_or(UNAVAILABLE)?;
    let root = window
        .path()
        .app_data_dir()
        .map_err(|_| UNAVAILABLE)?
        .join("remote");
    let legacy = std::env::var_os("RCODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".rcodex")))
        .ok_or(UNAVAILABLE)?;
    let mut profile = RemoteProfile {
        scope: String::new(),
        bin,
        shared,
        custom,
        root,
        legacy,
    };
    let mut cmd = profile.command("monitor-scope")?;
    let result = timeout(
        Duration::from_secs(20),
        cmd.kill_on_drop(true)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .map_err(|_| UNAVAILABLE)?
    .map_err(|_| UNAVAILABLE)?;
    let scope = std::str::from_utf8(&result.stdout)
        .map_err(|_| UNAVAILABLE)?
        .trim();
    if !result.status.success() || !valid_scope(scope) {
        return Err(UNAVAILABLE.into());
    }
    if selected(&window)? != profile.custom {
        return Err(CHANGED.into());
    }
    profile.scope = scope.into();
    state
        .profiles
        .lock()
        .await
        .insert(window.label().into(), profile);
    Ok(scope.into())
}

// An existing remote window reconnects with the sign-in that opened it.
// A main-window command must still match the currently selected profile.
pub(super) async fn checked_profile(
    window: &WebviewWindow,
    state: &PairedSessions,
    scope: &str,
) -> Result<RemoteProfile, String> {
    let profile = state
        .profiles
        .lock()
        .await
        .get(window.label())
        .cloned()
        .ok_or(CHANGED)?;
    if profile.scope != scope || (window.label() == "main" && selected(window)? != profile.custom) {
        return Err(CHANGED.into());
    }
    Ok(profile)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_opaque_scopes_or_the_original_pairing() {
        assert!(!valid_scope("legacy"));
        assert!(valid_scope(&format!("legacy-{}", "b".repeat(64))));
        assert!(valid_scope(&"f".repeat(64)));
        assert!(!valid_scope("../official"));
        assert!(!valid_scope(&".".repeat(64)));
        assert!(!valid_scope(""));
    }
    #[test]
    fn same_pc_on_two_accounts_has_separate_sessions_and_storage() {
        let mut p = RemoteProfile {
            scope: format!("legacy-{}", "b".repeat(64)),
            root: "profiles".into(),
            legacy: "old".into(),
            custom: None,
            shared: PathBuf::new(),
            bin: String::new(),
        };
        assert_eq!(p.directory(), PathBuf::from("old"));
        let first = super::super::window_label(&p.scope, "same-pc");
        p.scope = "a".repeat(64);
        assert_ne!(first, super::super::window_label(&p.scope, "same-pc"));
        assert_eq!(p.directory(), PathBuf::from("profiles").join(&p.scope));
    }
}
