use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Manager};
use tokio::process::Child;
use tokio::sync::Mutex;

use crate::dictation::DictationState;
use crate::shared::codex_core::CodexLoginCancelState;
use crate::shared::project_discovery::StartupProjects;
use crate::storage::{read_settings, read_workspaces};
use crate::types::{AppSettings, TcpDaemonState, TcpDaemonStatus, WorkspaceEntry};

pub(crate) struct TcpDaemonRuntime {
    pub(crate) child: Option<Child>,
    pub(crate) status: TcpDaemonStatus,
}

impl Default for TcpDaemonRuntime {
    fn default() -> Self {
        Self {
            child: None,
            status: TcpDaemonStatus {
                state: TcpDaemonState::Stopped,
                pid: None,
                started_at_ms: None,
                last_error: None,
                listen_addr: None,
            },
        }
    }
}

pub(crate) struct AppState {
    pub(crate) label: String,
    #[cfg(target_os = "macos")]
    pub(crate) account: Result<String, String>,
    pub(crate) startup_projects: Mutex<Option<StartupProjects>>,
    pub(crate) workspaces: Arc<Mutex<HashMap<String, WorkspaceEntry>>>,
    pub(crate) sessions: Mutex<HashMap<String, Arc<crate::codex::WorkspaceSession>>>,
    pub(crate) terminal_sessions:
        Arc<Mutex<HashMap<String, Arc<crate::terminal::TerminalSession>>>>,
    pub(crate) machine: tokio::sync::watch::Sender<crate::types::BackendMode>,
    pub(crate) remote_backend: Arc<Mutex<Option<crate::remote_backend::RemoteBackend>>>,
    pub(crate) storage_path: PathBuf,
    pub(crate) settings_path: PathBuf,
    pub(crate) app_settings: Mutex<AppSettings>,
    pub(crate) dictation: Mutex<DictationState>,
    pub(crate) codex_login_cancels: Mutex<HashMap<String, CodexLoginCancelState>>,
    pub(crate) tcp_daemon: Mutex<TcpDaemonRuntime>,
}

impl AppState {
    pub(crate) fn load(app: &AppHandle) -> Self {
        let data_dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| ".".into()));
        let storage_path = data_dir.join("workspaces.json");
        let settings_path = data_dir.join("settings.json");
        let workspaces = read_workspaces(&storage_path).unwrap_or_default();
        let app_settings = read_settings(&settings_path).unwrap_or_default();
        let mut state = Self::session(
            "main".into(),
            app_settings,
            storage_path,
            settings_path,
            Arc::new(Mutex::new(workspaces)),
        );
        state.startup_projects = Mutex::new(StartupProjects::start(state.app_settings.get_mut()));
        #[cfg(target_os = "macos")]
        {
            state.account = crate::monitor_accounts::launch_account(app);
        }
        state
    }

    pub(crate) fn session(
        label: String,
        app_settings: AppSettings,
        storage_path: PathBuf,
        settings_path: PathBuf,
        workspaces: Arc<Mutex<HashMap<String, WorkspaceEntry>>>,
    ) -> Self {
        Self {
            label,
            #[cfg(target_os = "macos")]
            account: Err("Missing session account".into()),
            startup_projects: Mutex::new(None),
            workspaces,
            sessions: Mutex::new(HashMap::new()),
            terminal_sessions: Default::default(),
            machine: tokio::sync::watch::channel(app_settings.backend_mode.clone()).0,
            remote_backend: Default::default(),
            storage_path,
            settings_path,
            app_settings: Mutex::new(app_settings),
            dictation: Mutex::new(DictationState::default()),
            codex_login_cancels: Mutex::new(HashMap::new()),
            tcp_daemon: Mutex::new(TcpDaemonRuntime::default()),
        }
    }
}
