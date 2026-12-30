use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::Value;
use tokio::sync::Mutex;

use crate::backend::app_server::WorkspaceSession;
use crate::codex::home::resolve_default_codex_home;
use crate::storage::{persisted_workspace_ids, read_workspaces};
use crate::types::{is_discovered_workspace_id, WorkspaceEntry, WorkspaceInfo};
use crate::utils::normalize_windows_namespace_path;

use super::codex_projects::{fetch_codex_projects, LiveProject, SavedCodexProjects};
use super::connect::kill_session_by_id;

pub(crate) const WORKTREE_SETUP_MARKERS_DIR: &str = "worktree-setup";
pub(crate) const WORKTREE_SETUP_MARKER_EXT: &str = "ran";
pub(super) const AGENTS_MD_FILE_NAME: &str = "AGENTS.md";

pub(super) fn copy_agents_md_from_parent_to_worktree(
    parent_repo_root: &PathBuf,
    worktree_root: &PathBuf,
) -> Result<(), String> {
    let source_path = parent_repo_root.join(AGENTS_MD_FILE_NAME);
    if !source_path.is_file() {
        return Ok(());
    }

    let destination_path = worktree_root.join(AGENTS_MD_FILE_NAME);
    if destination_path.is_file() {
        return Ok(());
    }

    let temp_path = worktree_root.join(format!("{AGENTS_MD_FILE_NAME}.tmp"));

    std::fs::copy(&source_path, &temp_path).map_err(|err| {
        format!(
            "Failed to copy {} from {} to {}: {err}",
            AGENTS_MD_FILE_NAME,
            source_path.display(),
            temp_path.display()
        )
    })?;

    std::fs::rename(&temp_path, &destination_path).map_err(|err| {
        let _ = std::fs::remove_file(&temp_path);
        format!(
            "Failed to finalize {} copy to {}: {err}",
            AGENTS_MD_FILE_NAME,
            destination_path.display()
        )
    })?;

    Ok(())
}

pub(crate) fn normalize_setup_script(script: Option<String>) -> Option<String> {
    match script {
        Some(value) if value.trim().is_empty() => None,
        Some(value) => Some(value),
        None => None,
    }
}

pub(crate) fn worktree_setup_marker_path(data_dir: &PathBuf, workspace_id: &str) -> PathBuf {
    data_dir
        .join(WORKTREE_SETUP_MARKERS_DIR)
        .join(format!("{workspace_id}.{WORKTREE_SETUP_MARKER_EXT}"))
}

pub(crate) fn is_workspace_path_dir_core(path: &str) -> bool {
    normalize_workspace_path_input(path).is_dir()
}

pub(crate) fn normalize_workspace_path_input(path: &str) -> PathBuf {
    let trimmed = path.trim();
    if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(home) = crate::codex::home::resolve_home_dir() {
            return home.join(rest);
        }
    }
    if trimmed == "~" {
        if let Some(home) = crate::codex::home::resolve_home_dir() {
            return home;
        }
    }
    PathBuf::from(trimmed)
}

pub(crate) fn workspace_path_to_string(path: &PathBuf) -> String {
    normalize_windows_namespace_path(&path.to_string_lossy())
}

pub(crate) async fn list_workspaces_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    sessions: &Mutex<HashMap<String, Arc<WorkspaceSession>>>,
    storage_path: Option<&PathBuf>,
    cold_projects: Option<Vec<Value>>,
) -> Vec<WorkspaceInfo> {
    let session = sessions.lock().await.values().next().cloned();
    let live_projects = if let Some(session) = session {
        fetch_codex_projects(&session).await.or(cold_projects)
    } else {
        cold_projects
    };
    list_workspaces_from_codex_home(
        workspaces,
        sessions,
        storage_path,
        resolve_default_codex_home().as_deref(),
        live_projects,
    )
    .await
}

async fn list_workspaces_from_codex_home(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    sessions: &Mutex<HashMap<String, Arc<WorkspaceSession>>>,
    storage_path: Option<&PathBuf>,
    codex_home: Option<&Path>,
    live_projects: Option<Vec<Value>>,
) -> Vec<WorkspaceInfo> {
    let saved_projects = SavedCodexProjects::load(codex_home).await;
    let live_projects = live_projects.and_then(|projects| {
        serde_json::from_value::<Vec<LiveProject>>(Value::Array(projects)).ok()
    });
    let unreadable = saved_projects.is_err();
    let saved_projects = match (saved_projects, live_projects) {
        (Ok(saved_projects), Some(projects)) => Some(
            saved_projects
                .unwrap_or_default()
                .with_live_projects(projects, codex_home),
        ),
        (Ok(saved_projects), None) => saved_projects,
        // Without the saved ID mappings, live projects could temporarily receive new IDs.
        (Err(()), _) => None,
    };
    let (entries, mut metadata, projectless, stale_sessions) = {
        let mut workspaces = workspaces.lock().await;
        let sessions = sessions.lock().await;
        // An unreadable desktop state should not disconnect ongoing work.
        let previous_discovered = if saved_projects.is_none() {
            workspaces
                .values()
                .filter(|entry| {
                    is_discovered_workspace_id(&entry.id)
                        && (unreadable || sessions.contains_key(&entry.id))
                })
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        if let Some(path) = storage_path {
            match read_workspaces(path) {
                Ok(stored) => *workspaces = stored,
                Err(err) => eprintln!("failed to read workspaces from {}: {err}", path.display()),
            }
        }
        let persisted_ids = persisted_workspace_ids(workspaces.values());
        workspaces.retain(|id, _| persisted_ids.contains(id));
        let saved_projects_missing = saved_projects.is_none();
        let (metadata, projectless) = saved_projects
            .map(|saved| saved.merge(codex_home, &mut workspaces))
            .unwrap_or_default();
        for entry in previous_discovered {
            workspaces.entry(entry.id.clone()).or_insert(entry);
        }
        let entries: Vec<_> = workspaces
            .values()
            .filter(|entry| {
                !is_discovered_workspace_id(&entry.id)
                    || metadata.contains_key(&entry.id)
                    || unreadable
                    || (saved_projects_missing && sessions.contains_key(&entry.id))
            })
            .cloned()
            .collect();
        let stale_sessions = sessions
            .keys()
            .filter(|id| {
                (storage_path.is_some() || is_discovered_workspace_id(id))
                    && !workspaces.contains_key(*id)
            })
            .cloned()
            .collect::<Vec<_>>();
        (entries, metadata, projectless, stale_sessions)
    };

    for id in stale_sessions {
        kill_session_by_id(sessions, &id).await;
    }

    let sessions = sessions.lock().await;
    let mut result: Vec<_> = entries
        .into_iter()
        .map(|entry| {
            let (project_order, codex_project) = match metadata.remove(&entry.id) {
                Some((order, project)) if project.discovered => (Some(order), Some(project)),
                Some((_, project)) => (None, Some(project)),
                None => (None, None),
            };
            let connected = sessions.contains_key(&entry.id);
            (
                WorkspaceInfo {
                    id: entry.id,
                    name: entry.name,
                    path: entry.path,
                    connected,
                    kind: entry.kind,
                    parent_id: entry.parent_id,
                    worktree: entry.worktree,
                    settings: entry.settings,
                    codex_project,
                    codex_projectless_thread_ids: Vec::new(),
                },
                project_order,
            )
        })
        .collect();
    drop(sessions);
    result.sort_by(|(a, a_project_order), (b, b_project_order)| {
        let a_order = a.settings.sort_order.unwrap_or(u32::MAX);
        let b_order = b.settings.sort_order.unwrap_or(u32::MAX);
        a_order
            .cmp(&b_order)
            .then_with(|| a_project_order.cmp(b_project_order))
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.id.cmp(&b.id))
    });
    let mut result: Vec<_> = result.into_iter().map(|(workspace, _)| workspace).collect();
    if let Some(first) = result.first_mut() {
        first.codex_projectless_thread_ids = projectless;
    }
    result
}

pub(super) async fn resolve_entry_and_parent(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: &str,
) -> Result<(WorkspaceEntry, Option<WorkspaceEntry>), String> {
    let workspaces = workspaces.lock().await;
    let entry = workspaces
        .get(workspace_id)
        .cloned()
        .ok_or_else(|| "workspace not found".to_string())?;
    let parent_entry = entry
        .parent_id
        .as_ref()
        .and_then(|parent_id| workspaces.get(parent_id))
        .cloned();
    Ok((entry, parent_entry))
}

pub(super) async fn resolve_workspace_root(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: &str,
) -> Result<PathBuf, String> {
    let workspaces = workspaces.lock().await;
    let entry = workspaces
        .get(workspace_id)
        .cloned()
        .ok_or_else(|| "workspace not found".to_string())?;
    Ok(PathBuf::from(entry.path))
}

#[cfg(test)]
mod tests {
    use super::{
        copy_agents_md_from_parent_to_worktree, list_workspaces_from_codex_home,
        normalize_workspace_path_input, workspace_path_to_string, AGENTS_MD_FILE_NAME,
    };
    use std::path::PathBuf;
    use std::sync::Mutex;
    use uuid::Uuid;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    fn make_temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("codex-monitor-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("failed to create temp dir");
        dir
    }

    #[test]
    fn lists_codex_projects_with_stable_connectable_ids() {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let home = make_temp_dir();
            let repo = home.join("repo");
            let state_file = home.join(".codex-global-state.json");
            let write_project = |name: &str| {
                let state = serde_json::json!({
                    "local-projects": {
                        "saved-id": {"id": "saved-id", "name": name, "rootPaths": [&repo]}
                    }
                });
                std::fs::write(&state_file, state.to_string()).unwrap();
            };
            let workspaces = tokio::sync::Mutex::new(std::collections::HashMap::new());
            let sessions = tokio::sync::Mutex::new(std::collections::HashMap::new());
            write_project("Official project");
            let listed =
                list_workspaces_from_codex_home(&workspaces, &sessions, None, Some(&home), None)
                    .await;
            assert_eq!(listed.len(), 1);
            let project = &listed[0];
            assert_eq!(project.name, "Official project");
            assert_eq!(project.path, repo.to_string_lossy());
            assert!(!project.connected);
            assert!(project.settings.sidebar_collapsed);
            assert!(workspaces.lock().await.contains_key(&project.id));

            write_project("Renamed project");
            let listed =
                list_workspaces_from_codex_home(&workspaces, &sessions, None, Some(&home), None)
                    .await;
            assert_eq!(listed[0].id, project.id);
            assert_eq!(listed[0].name, "Renamed project");
            std::fs::write(&state_file, "{").unwrap();
            let during_write =
                list_workspaces_from_codex_home(&workspaces, &sessions, None, Some(&home), None)
                    .await;
            assert_eq!(during_write[0].id, project.id);
            let _ = std::fs::remove_dir_all(home);
        });
    }

    #[test]
    fn discovers_and_deduplicates_projects_without_persisting_untouched_entries() {
        use crate::storage::{read_workspaces, write_workspaces};
        use crate::types::{WorkspaceEntry, WorkspaceKind, WorkspaceSettings};
        use serde_json::json;
        use std::collections::HashMap;

        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let home = make_temp_dir();
            let primary = home.join("primary");
            let secondary = home.join("secondary");
            let saved = home.join(".codex-global-state.json");
            let stored = home.join("workspaces.json");
            let host = format!("local:{}", home.display());
            let source = json!({
                "local-projects": {
                    "legacy": {"id": "legacy", "name": "Shared project", "rootPaths": [&primary, &secondary]},
                    "other": {"id": "other", "name": "A discovered project", "rootPaths": [home.join("other")]},
                    "last": {"id": "last", "name": "Z discovered project", "rootPaths": [home.join("last")]},
                },
                "project-order": ["last", "legacy", "other"],
                "thread-project-assignments": {
                    "assigned": {"projectKind": "local", "projectId": "legacy"},
                    "unassigned": {"projectKind": "local", "projectId": "legacy"},
                },
                "projectless-thread-ids": ["unassigned"],
                "app-server-project-id-by-legacy-project-id-by-host": {(host): {"legacy": "canonical"}},
            }).to_string();
            std::fs::write(&saved, &source).unwrap();
            let manual = WorkspaceEntry {
                id: "manual".to_string(),
                name: "Monitor name".to_string(),
                path: secondary.to_string_lossy().into_owned(),
                kind: WorkspaceKind::Main,
                parent_id: None,
                worktree: None,
                settings: WorkspaceSettings { group_id: Some("group".to_string()), ..Default::default() },
            };
            write_workspaces(&stored, std::slice::from_ref(&manual)).unwrap();
            let workspaces = tokio::sync::Mutex::new(HashMap::new());
            let sessions = tokio::sync::Mutex::new(HashMap::new());

            let listed = list_workspaces_from_codex_home(&workspaces, &sessions, Some(&stored), Some(&home), None).await;
            assert_eq!(listed.iter().map(|workspace| workspace.name.as_str()).collect::<Vec<_>>(), ["Monitor name", "Z discovered project", "A discovered project"]);
            let shared = &listed[0];
            assert_eq!(shared.id, manual.id);
            assert_eq!(shared.settings, manual.settings);
            assert_eq!(shared.codex_projectless_thread_ids, ["unassigned"]);
            let project = shared.codex_project.as_ref().unwrap();
            assert!(!project.discovered);
            assert_eq!(project.ids, ["canonical", "legacy"]);
            assert_eq!(project.root_paths, [primary.to_string_lossy(), secondary.to_string_lossy()]);
            assert_eq!(project.thread_ids, ["assigned"]);

            let customized_id = &listed[1].id;
            {
                let mut entries = workspaces.lock().await;
                entries.get_mut(customized_id).unwrap().settings.sidebar_collapsed = false;
                write_workspaces(&stored, &entries.values().cloned().collect::<Vec<_>>()).unwrap();
            }
            let on_disk = read_workspaces(&stored).unwrap();
            assert_eq!(on_disk.len(), 2);
            assert!(on_disk.contains_key(&manual.id));
            assert!(!on_disk[customized_id].settings.sidebar_collapsed);
            let listed_again = list_workspaces_from_codex_home(&workspaces, &sessions, Some(&stored), Some(&home), None).await;
            assert_eq!(listed_again.len(), 3);
            assert!(!listed_again[1].settings.sidebar_collapsed);
            assert!(listed_again[1].codex_project.as_ref().unwrap().discovered);
            assert_eq!(std::fs::read_to_string(saved).unwrap(), source);
            let _ = std::fs::remove_dir_all(home);
        });
    }

    #[test]
    fn trusts_live_projects_and_preserves_ids_for_migrated_projects() {
        use serde_json::json;

        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let home = make_temp_dir();
            let host = format!("local:{}", home.display());
            let repo = home.join("repo");
            let state = json!({
                "local-projects": {
                    "legacy": {"id": "legacy", "name": "Old name", "rootPaths": [&repo]},
                    "deleted": {"id": "deleted", "name": "Deleted", "rootPaths": [home.join("deleted")]},
                },
                "app-server-project-id-by-legacy-project-id-by-host": {(host): {"legacy": "canonical"}},
            });
            std::fs::write(home.join(".codex-global-state.json"), state.to_string()).unwrap();
            let workspaces = tokio::sync::Mutex::new(std::collections::HashMap::new());
            let sessions = tokio::sync::Mutex::new(std::collections::HashMap::new());
            let legacy = list_workspaces_from_codex_home(&workspaces, &sessions, None, Some(&home), None).await;
            let legacy_id = &legacy.iter().find(|row| row.name == "Old name").unwrap().id;

            let live = vec![
                json!({"id":"canonical", "name":"Renamed", "roots":[{"path": &repo}]}),
                json!({"id":"new", "name":"Added", "roots":[{"path": home.join("new")}]}),
            ];
            let listed = list_workspaces_from_codex_home(&workspaces, &sessions, None, Some(&home), Some(live)).await;
            assert_eq!(listed.iter().map(|row| row.name.as_str()).collect::<Vec<_>>(), ["Renamed", "Added"]);
            assert_eq!(&listed[0].id, legacy_id);
            assert_eq!(listed[0].codex_project.as_ref().unwrap().ids, ["canonical", "legacy"]);
            assert_eq!(listed[1].codex_project.as_ref().unwrap().ids, ["new"]);

            let empty = list_workspaces_from_codex_home(&workspaces, &sessions, None, Some(&home), Some(Vec::new())).await;
            assert!(empty.is_empty());
            assert!(workspaces.lock().await.is_empty());
            let _ = std::fs::remove_dir_all(home);
        });
    }

    #[test]
    fn copies_agents_md_when_missing_in_worktree() {
        let parent = make_temp_dir();
        let worktree = make_temp_dir();
        let parent_agents = parent.join(AGENTS_MD_FILE_NAME);
        let worktree_agents = worktree.join(AGENTS_MD_FILE_NAME);

        std::fs::write(&parent_agents, "parent").expect("failed to write parent AGENTS.md");

        copy_agents_md_from_parent_to_worktree(&parent, &worktree).expect("copy should succeed");

        let copied = std::fs::read_to_string(&worktree_agents)
            .expect("worktree AGENTS.md should exist after copy");
        assert_eq!(copied, "parent");

        let _ = std::fs::remove_dir_all(parent);
        let _ = std::fs::remove_dir_all(worktree);
    }

    #[test]
    fn does_not_overwrite_existing_worktree_agents_md() {
        let parent = make_temp_dir();
        let worktree = make_temp_dir();
        let parent_agents = parent.join(AGENTS_MD_FILE_NAME);
        let worktree_agents = worktree.join(AGENTS_MD_FILE_NAME);

        std::fs::write(&parent_agents, "parent").expect("failed to write parent AGENTS.md");
        std::fs::write(&worktree_agents, "branch-specific")
            .expect("failed to write worktree AGENTS.md");

        copy_agents_md_from_parent_to_worktree(&parent, &worktree).expect("copy should succeed");

        let retained = std::fs::read_to_string(&worktree_agents)
            .expect("worktree AGENTS.md should still exist");
        assert_eq!(retained, "branch-specific");

        let _ = std::fs::remove_dir_all(parent);
        let _ = std::fs::remove_dir_all(worktree);
    }

    #[test]
    fn normalize_workspace_path_input_expands_home_prefix() {
        let _guard = ENV_LOCK.lock().expect("lock env");
        let previous_home = std::env::var("HOME").ok();
        std::env::set_var("HOME", "/tmp/cm-home");

        assert_eq!(
            normalize_workspace_path_input("~/dev/repo"),
            PathBuf::from("/tmp/cm-home/dev/repo")
        );

        match previous_home {
            Some(value) => std::env::set_var("HOME", value),
            None => std::env::remove_var("HOME"),
        }
    }

    #[test]
    fn workspace_path_to_string_strips_windows_namespace_prefixes() {
        assert_eq!(
            workspace_path_to_string(&PathBuf::from(r"\\?\I:\gpt-projects\CodexMonitor")),
            r"I:\gpt-projects\CodexMonitor"
        );
    }
}
