use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use tokio::sync::Mutex;

use crate::backend::app_server::{spawn_workspace_session, WorkspaceSession};
use crate::backend::events::{AppServerEvent, EventSink, TerminalExit, TerminalOutput};
use crate::codex::home::resolve_default_codex_home;
use crate::shared::{process_core::kill_child_process_tree, workspaces_core};
use crate::types::{AppSettings, WorkspaceEntry, WorkspaceInfo};

// The short-lived discovery process must not emit a workspace-connected event.
#[derive(Clone)]
struct DiscoverySink;
impl EventSink for DiscoverySink {
    fn emit_app_server_event(&self, _: AppServerEvent) {}
    fn emit_terminal_output(&self, _: TerminalOutput) {}
    fn emit_terminal_exit(&self, _: TerminalExit) {}
}

#[derive(Clone, Debug, PartialEq)]
struct DiscoveryConfig {
    home: PathBuf,
    bin: Option<String>,
    args: Option<String>,
}

impl DiscoveryConfig {
    fn new(settings: &AppSettings) -> Option<Self> {
        Some(Self {
            home: resolve_default_codex_home()?,
            bin: settings.codex_bin.clone(),
            args: settings.codex_args.clone(),
        })
    }

    fn local(settings: &AppSettings) -> Option<Self> {
        if !matches!(settings.backend_mode, crate::types::BackendMode::Local) {
            return None;
        }
        Self::new(settings)
    }
}

type Projects = Vec<serde_json::Value>;

pub(crate) struct StartupProjects {
    config: DiscoveryConfig,
    started: std::time::Instant,
    task: tauri::async_runtime::JoinHandle<Option<Projects>>,
}

impl StartupProjects {
    // Overlap the existing discovery process with webview startup, never with a TCP launch.
    pub(crate) fn start(settings: &AppSettings) -> Option<Self> {
        let config = DiscoveryConfig::local(settings)?;
        Some(Self {
            started: std::time::Instant::now(),
            task: tauri::async_runtime::spawn(initial_projects(config.clone())),
            config,
        })
    }
}

async fn initial_projects(config: DiscoveryConfig) -> Option<Projects> {
    let DiscoveryConfig { home, bin, args } = config;
    let entry = WorkspaceEntry {
        id: "project-discovery".into(),
        name: "Codex".into(),
        path: home.to_string_lossy().into_owned(),
        kind: Default::default(),
        settings: Default::default(),
        parent_id: None,
        worktree: None,
    };
    let session = spawn_workspace_session(
        entry,
        bin,
        args,
        Some(home),
        env!("CARGO_PKG_VERSION").into(),
        DiscoverySink,
    )
    .await
    .ok()?;
    let projects = workspaces_core::fetch_codex_projects(&session).await;
    kill_child_process_tree(&mut *session.child.lock().await).await;
    projects
}

pub(crate) async fn list_workspaces(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    sessions: &Mutex<HashMap<String, Arc<WorkspaceSession>>>,
    storage_path: Option<&PathBuf>,
    settings: &Mutex<AppSettings>,
    startup: Option<StartupProjects>,
) -> Vec<WorkspaceInfo> {
    let cold_projects = if sessions.lock().await.is_empty() {
        let config = DiscoveryConfig::new(&*settings.lock().await);
        match (config, startup) {
            (Some(config), Some(warm))
                if warm.config == config
                    && warm.started.elapsed() < std::time::Duration::from_secs(15) =>
            {
                warm.task.await.ok().flatten()
            }
            (Some(config), _) => initial_projects(config).await,
            (None, _) => None,
        }
    } else {
        None
    };
    workspaces_core::list_workspaces_core(workspaces, sessions, storage_path, cold_projects).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::BackendMode;

    #[test]
    fn prefetch_is_local_only_and_bound_to_the_cli() {
        let mut settings = AppSettings::default();
        settings.backend_mode = BackendMode::Remote;
        assert!(DiscoveryConfig::local(&settings).is_none());
        settings.backend_mode = BackendMode::Local;
        let original = DiscoveryConfig::local(&settings).unwrap();
        settings.codex_args = Some("--profile another".into());
        assert_ne!(DiscoveryConfig::local(&settings), Some(original));
    }
}
