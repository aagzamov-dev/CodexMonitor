use std::collections::{HashMap, HashSet};
use std::fmt::Write;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::backend::app_server::WorkspaceSession;
use crate::types::{
    is_discovered_workspace_id, CodexProjectInfo, WorkspaceEntry, WorkspaceKind, WorkspaceSettings,
    DISCOVERED_CODEX_PROJECT_ID_PREFIX,
};

use super::helpers::workspace_path_to_string;

#[derive(Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) struct SavedCodexProjects {
    local_projects: Option<HashMap<String, SavedProject>>,
    project_order: Option<Vec<String>>,
    projectless_thread_ids: Option<HashSet<String>>,
    thread_project_assignments: Option<HashMap<String, ThreadAssignment>>,
    app_server_project_id_by_legacy_project_id_by_host:
        Option<HashMap<String, HashMap<String, String>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedProject {
    id: String,
    name: String,
    root_paths: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadAssignment {
    project_kind: String,
    project_id: String,
}

#[derive(Deserialize)]
pub(super) struct LiveProject {
    id: String,
    name: String,
    roots: Vec<LiveProjectRoot>,
}

#[derive(Deserialize)]
struct LiveProjectRoot {
    path: String,
}

pub(crate) async fn fetch_codex_projects(session: &WorkspaceSession) -> Option<Vec<Value>> {
    let mut projects = Vec::new();
    let mut seen_cursors = HashSet::new();
    let mut cursor: Option<String> = None;
    loop {
        let response = session
            .send_request_for_workspace_with_timeout(
                &session.owner_workspace_id,
                "project/list",
                json!({ "cursor": cursor }),
                Duration::from_secs(3),
            )
            .await
            .ok()?;
        let page = response.get("result")?;
        projects.extend(page.get("data")?.as_array()?.iter().cloned());
        let Some(next_cursor) = page.get("nextCursor").and_then(Value::as_str) else {
            return Some(projects);
        };
        if !seen_cursors.insert(next_cursor.to_string()) {
            return None;
        }
        cursor = Some(next_cursor.to_string());
    }
}

impl SavedCodexProjects {
    pub(super) async fn load(codex_home: Option<&Path>) -> Result<Option<Self>, ()> {
        let Some(home) = codex_home else {
            return Ok(None);
        };
        match tokio::fs::read(home.join(".codex-global-state.json")).await {
            Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|_| ()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(_) => Err(()),
        }
    }

    fn canonical_ids(&self, codex_home: Option<&Path>) -> Option<&HashMap<String, String>> {
        let home = codex_home?;
        self.app_server_project_id_by_legacy_project_id_by_host
            .as_ref()?
            .get(&format!("local:{}", home.display()))
    }

    pub(super) fn with_live_projects(
        mut self,
        live: Vec<LiveProject>,
        codex_home: Option<&Path>,
    ) -> Self {
        let mut legacy_by_canonical = HashMap::new();
        for (legacy, canonical) in self.canonical_ids(codex_home).into_iter().flatten() {
            let id = legacy_by_canonical
                .entry(canonical.as_str())
                .or_insert(legacy.as_str());
            if legacy.as_str() < *id {
                *id = legacy;
            }
        }
        let mut projects = HashMap::new();
        let mut live_order = Vec::new();
        for project in live {
            let id = legacy_by_canonical
                .get(project.id.as_str())
                .copied()
                .unwrap_or(&project.id)
                .to_string();
            live_order.push(id.clone());
            projects.insert(
                id.clone(),
                SavedProject {
                    id,
                    name: project.name,
                    root_paths: project.roots.into_iter().map(|root| root.path).collect(),
                },
            );
        }
        self.local_projects = Some(projects);
        self.project_order
            .get_or_insert_with(Vec::new)
            .extend(live_order);
        self
    }

    pub(super) fn merge(
        self,
        codex_home: Option<&Path>,
        workspaces: &mut HashMap<String, WorkspaceEntry>,
    ) -> (HashMap<String, (usize, CodexProjectInfo)>, Vec<String>) {
        let mut projects = self.local_projects.unwrap_or_default();
        let mut project_keys = self.project_order.unwrap_or_default();
        let ordered_keys: HashSet<_> = project_keys.iter().cloned().collect();
        let mut unlisted: Vec<_> = projects
            .keys()
            .filter(|key| !ordered_keys.contains(*key))
            .cloned()
            .collect();
        unlisted.sort();
        project_keys.extend(unlisted);

        let canonical_ids = codex_home.and_then(|home| {
            self.app_server_project_id_by_legacy_project_id_by_host
                .as_ref()?
                .get(&format!("local:{}", home.display()))
        });
        let mut projectless = self.projectless_thread_ids.unwrap_or_default();
        let mut assigned_threads: HashMap<String, Vec<String>> = HashMap::new();
        for (thread_id, assignment) in self.thread_project_assignments.unwrap_or_default() {
            if assignment.project_kind != "local" || projectless.contains(&thread_id) {
                continue;
            }
            if projects.contains_key(&assignment.project_id) {
                assigned_threads
                    .entry(assignment.project_id)
                    .or_default()
                    .push(thread_id);
            } else {
                projectless.insert(thread_id);
            }
        }

        let mut existing_roots = HashMap::new();
        for entry in workspaces
            .values()
            .filter(|entry| !entry.kind.is_worktree() && !is_discovered_workspace_id(&entry.id))
        {
            let path = root_key(Path::new(&entry.path));
            let id = existing_roots
                .entry(path)
                .or_insert_with(|| entry.id.clone());
            if &entry.id < id {
                id.clone_from(&entry.id);
            }
        }

        let mut metadata = HashMap::new();
        for (order, key) in project_keys.into_iter().enumerate() {
            let Some(project) = projects.remove(&key) else {
                continue;
            };
            let root_paths: Vec<_> = project
                .root_paths
                .into_iter()
                .filter_map(|root| {
                    let root = PathBuf::from(root);
                    root.is_absolute().then(|| workspace_path_to_string(&root))
                })
                .collect();
            let Some(primary_root) = root_paths.first() else {
                continue;
            };
            if project.id.is_empty() {
                continue;
            }

            let discovered_id = discovered_workspace_id(&project.id);
            let workspace_id = if workspaces.contains_key(&discovered_id) {
                discovered_id.clone()
            } else {
                root_paths
                    .iter()
                    .find_map(|root| existing_roots.get(&root_key(Path::new(root))))
                    .cloned()
                    .unwrap_or_else(|| discovered_id.clone())
            };
            let discovered = workspace_id == discovered_id;
            if discovered {
                let entry =
                    workspaces
                        .entry(workspace_id.clone())
                        .or_insert_with(|| WorkspaceEntry {
                            id: workspace_id.clone(),
                            name: String::new(),
                            path: String::new(),
                            kind: WorkspaceKind::Main,
                            parent_id: None,
                            worktree: None,
                            settings: WorkspaceSettings::for_discovered_project(),
                        });
                entry.name = project.name;
                entry.path.clone_from(primary_root);
            }

            let canonical = canonical_ids.and_then(|ids| ids.get(&project.id));
            let info = &mut metadata
                .entry(workspace_id)
                .or_insert_with(|| {
                    (
                        order,
                        CodexProjectInfo {
                            ids: Vec::new(),
                            root_paths: Vec::new(),
                            thread_ids: Vec::new(),
                            discovered,
                        },
                    )
                })
                .1;
            extend_unique(&mut info.root_paths, root_paths);
            extend_unique(
                &mut info.ids,
                canonical.cloned().into_iter().chain([project.id]),
            );
            info.thread_ids
                .extend(assigned_threads.remove(&key).unwrap_or_default());
        }
        for (_, info) in metadata.values_mut() {
            info.thread_ids.sort_unstable();
        }
        let mut projectless: Vec<_> = projectless.into_iter().collect();
        projectless.sort_unstable();
        (metadata, projectless)
    }
}

fn root_key(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn extend_unique(values: &mut Vec<String>, additional: impl IntoIterator<Item = String>) {
    for value in additional {
        if !values.contains(&value) {
            values.push(value);
        }
    }
}

fn discovered_workspace_id(project_id: &str) -> String {
    let mut id = String::from(DISCOVERED_CODEX_PROJECT_ID_PREFIX);
    // Workspace IDs also appear in Monitor's filenames.
    for byte in project_id.bytes() {
        let _ = write!(id, "{byte:02x}");
    }
    id
}
