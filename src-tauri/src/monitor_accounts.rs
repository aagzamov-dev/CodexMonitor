// macOS sign-ins also select the Remote controller. TCP retains its own authentication.
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    fs,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{sync::Mutex, time::timeout};
use uuid::Uuid;

use crate::{
    backend::{
        app_server::{build_codex_command_with_bin, spawn_configured_session, WorkspaceSession},
        events::{AppServerEvent, EventSink, TerminalExit, TerminalOutput},
    },
    codex::home::resolve_default_codex_home,
    session_views::ViewState,
    state::AppState,
    types::WorkspaceEntry,
};

const OFFICIAL: &str = "official";
const KEYRING: &str = "cli_auth_credentials_store=\"keyring\"";
static SWITCH: Mutex<()> = Mutex::const_new(());

#[derive(Serialize, Deserialize)]
pub(crate) struct Account {
    id: String,
    label: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Accounts {
    active_id: String,
    accounts: Vec<Account>,
}
impl Accounts {
    fn select(&mut self, id: &str) -> Result<(), String> {
        if !self.accounts.iter().any(|a| a.id == id) {
            return Err("Unknown Monitor account".into());
        }
        self.active_id = id.into();
        Ok(())
    }
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("profiles"))
}
fn load(root: &Path) -> Result<Accounts, String> {
    let bytes = match fs::read(root.join("accounts.json")) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Accounts {
                active_id: OFFICIAL.into(),
                accounts: vec![Account {
                    id: OFFICIAL.into(),
                    label: "Official Codex".into(),
                }],
            })
        }
        Err(e) => return Err(e.to_string()),
    };
    let data: Accounts =
        serde_json::from_slice(&bytes).map_err(|_| "Cannot read Monitor accounts")?;
    if !data.accounts.iter().any(|a| a.id == data.active_id) {
        return Err("Missing selected Monitor account".into());
    }
    Ok(data)
}
fn private_dir(path: &Path) -> Result<(), String> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
        .map_err(|e| e.to_string())?;
    if !path.symlink_metadata().map_err(|e| e.to_string())?.is_dir() {
        return Err("Invalid Monitor account directory".into());
    }
    Ok(())
}
fn save(root: &Path, data: &Accounts) -> Result<(), String> {
    private_dir(root)?;
    let tmp = root.join(Uuid::new_v4().to_string());
    fs::write(&tmp, serde_json::to_vec(data).map_err(|e| e.to_string())?)
        .and_then(|_| fs::rename(tmp, root.join("accounts.json")))
        .map_err(|e| e.to_string())
}
fn prepare_home(root: &Path, shared: &Path, id: &str) -> Result<PathBuf, String> {
    let key = Uuid::parse_str(id).map_err(|_| "Invalid account ID")?;
    let home = root.join(key.to_string());
    private_dir(root)?;
    private_dir(&home)?;
    // Keep the same rollout files and single-writer locks across sign-ins.
    for name in ["sessions", "archived_sessions", "thread-writer-locks"] {
        let target = shared.join(name);
        let link = home.join(name);
        match std::os::unix::fs::symlink(&target, &link) {
            Ok(()) => {}
            Err(e)
                if e.kind() == std::io::ErrorKind::AlreadyExists
                    && fs::read_link(&link).ok().as_ref() == Some(&target) => {}
            Err(_) => return Err("Cannot share this profile's local Codex history".into()),
        }
    }
    Ok(home)
}
fn profile(root: &Path, id: &str) -> Result<Option<(PathBuf, Vec<String>)>, String> {
    if id == OFFICIAL {
        return Ok(None);
    }
    let shared = resolve_default_codex_home().ok_or("Missing local Codex home")?;
    let home = prepare_home(root, &shared, id)?;
    let path = serde_json::to_string(&shared).map_err(|e| e.to_string())?;
    Ok(Some((
        home,
        vec![
            "-c".into(),
            KEYRING.into(),
            "-c".into(),
            format!("sqlite_home={path}"),
        ],
    )))
}
pub(crate) fn launch_account(app: &AppHandle) -> Result<String, String> {
    Ok(load(&root(app)?)?.active_id)
}

pub(crate) fn profile_for_view(view: &tauri::Webview) -> Result<Option<PathBuf>, String> {
    let account = crate::session_views::account_for(view)?;
    Ok(profile(&root(view.app_handle())?, &account)?.map(|(home, _)| home))
}

pub(crate) fn active_profile(
    app: &AppHandle,
    state: &AppState,
) -> Result<Option<(PathBuf, Vec<String>)>, String> {
    profile(&root(app)?, &state.account.clone()?)
}

pub(crate) fn account_label(app: &AppHandle, id: &str) -> Result<String, String> {
    load(&root(app)?)?
        .accounts
        .into_iter()
        .find(|entry| entry.id == id)
        .map(|entry| entry.label)
        .ok_or_else(|| "Unknown Monitor account".into())
}

pub(crate) async fn remember_account(app: &AppHandle, id: &str) -> Result<(), String> {
    let _switch = SWITCH.lock().await;
    let root = root(app)?;
    let mut data = load(&root)?;
    data.select(id)?;
    save(&root, &data)
}

#[tauri::command]
pub(crate) fn monitor_accounts(app: AppHandle, state: ViewState<'_>) -> Result<Accounts, String> {
    let mut data = load(&root(&app)?)?;
    data.select(&state.account.clone()?)?;
    Ok(data)
}

#[tauri::command]
pub(crate) async fn monitor_add_account(
    app: AppHandle,
    state: ViewState<'_>,
) -> Result<Accounts, String> {
    let _switch = SWITCH
        .try_lock()
        .map_err(|_| "Account change in progress")?;
    let root = root(&app)?;
    let mut data = load(&root)?;
    let id = Uuid::new_v4().to_string();
    let home = root.join(&id);
    private_dir(&root)?;
    private_dir(&home)?;
    let bin = state.app_settings.lock().await.codex_bin.clone();
    let mut login =
        build_codex_command_with_bin(bin, None, vec!["-c".into(), KEYRING.into(), "login".into()])?;
    login
        .env("CODEX_HOME", &home)
        .current_dir(&home)
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY")
        .env_remove("CODEX_ACCESS_TOKEN")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let status = timeout(Duration::from_secs(300), login.status())
        .await
        .map_err(|_| "Sign-in timed out. Try Add account again.")?
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("Codex sign-in failed. Check the browser and try again.".into());
    }
    let label = validate_account(&app, &state, &id)
        .await?
        .unwrap_or_else(|| format!("Account {}", data.accounts.len() + 1));
    data.accounts.push(Account { id, label });
    save(&root, &data)?;
    data.select(&state.account.clone()?)?;
    Ok(data)
}

// Validation must never publish events into an existing session.
#[derive(Clone)]
struct PendingSink;
impl EventSink for PendingSink {
    fn emit_app_server_event(&self, _: AppServerEvent) {}
    fn emit_terminal_output(&self, _: TerminalOutput) {}
    fn emit_terminal_exit(&self, _: TerminalExit) {}
}
async fn stop(session: &WorkspaceSession) {
    session.stdin.lock().await.take();
    let mut child = session.child.lock().await;
    if timeout(Duration::from_secs(2), child.wait()).await.is_err() {
        let _ = child.kill().await;
    }
}
pub(crate) async fn validate_account(
    app: &AppHandle,
    state: &AppState,
    id: &str,
) -> Result<Option<String>, String> {
    let root = root(app)?;
    let (home, args) = match profile(&root, id)? {
        Some((path, args)) => (Some(path), args),
        None => (resolve_default_codex_home(), vec![]),
    };
    let (bin, runtime) = {
        let settings = state.app_settings.lock().await;
        (settings.codex_bin.clone(), settings.codex_args.clone())
    };
    let entry = WorkspaceEntry {
        id: "monitor-profile".into(),
        name: "Monitor".into(),
        path: root.to_string_lossy().into_owned(),
        kind: Default::default(),
        settings: Default::default(),
        parent_id: None,
        worktree: None,
    };
    let candidate = spawn_configured_session(
        entry,
        bin,
        runtime,
        home,
        app.package_info().version.to_string(),
        PendingSink,
        args,
    )
    .await?;
    let result = async {
        let response = candidate
            .send_request_for_workspace_with_timeout(
                &candidate.owner_workspace_id,
                "account/read",
                json!({"refreshToken":false}),
                Duration::from_secs(10),
            )
            .await?;
        let account = response
            .pointer("/result/account")
            .filter(|a| a.is_object())
            .ok_or("Account unavailable. Sign in again using Add account.")?;
        if id != OFFICIAL && account["type"] != "chatgpt" {
            return Err("Expected a ChatGPT sign-in".to_string());
        }
        Ok(account["email"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned))
    }
    .await;
    stop(&candidate).await;
    result
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isolated_profiles_share_history_and_locks_only() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let shared = dir.join("codex");
        let profiles = dir.join("profiles");
        fs::create_dir_all(&shared).unwrap();
        fs::write(shared.join("auth.json"), "unchanged").unwrap();
        let id = Uuid::new_v4().to_string();
        let home = prepare_home(&profiles, &shared, &id).unwrap();
        assert!(!home.join("auth.json").exists());
        assert_eq!(
            fs::read_to_string(shared.join("auth.json")).unwrap(),
            "unchanged"
        );
        for name in ["sessions", "archived_sessions", "thread-writer-locks"] {
            assert_eq!(fs::read_link(home.join(name)).unwrap(), shared.join(name));
        }
        assert!(prepare_home(&profiles, &shared, "../codex").is_err());
        assert_eq!(prepare_home(&profiles, &shared, &id).unwrap(), home);
        assert!(prepare_home(&profiles, &dir, &id).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn selection_survives_restart_and_never_falls_back_on_corruption() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let mut accounts = load(&root).unwrap();
        assert_eq!(accounts.active_id, "official");
        assert!(accounts.select("missing").is_err());
        let id = Uuid::new_v4().to_string();
        accounts.accounts.push(Account {
            id: id.clone(),
            label: "Test".into(),
        });
        accounts.select(&id).unwrap();
        save(&root, &accounts).unwrap();
        assert_eq!(load(&root).unwrap().active_id, id);
        fs::write(root.join("accounts.json"), "{}").unwrap();
        assert!(load(&root).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
