use std::collections::HashMap;
use std::path::PathBuf;

use tokio::sync::Mutex;

use crate::git_utils::resolve_git_root;
use crate::types::WorkspaceEntry;

pub(super) async fn workspace_entry_for_id(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: &str,
) -> Result<WorkspaceEntry, String> {
    // A chat can target a different repository without changing the saved
    // workspace or redirecting another window's in-flight Git commands.
    let target = workspace_id
        .strip_prefix("monitor-git:")
        .map(serde_json::from_str::<(String, String)>)
        .transpose()
        .map_err(|_| "Invalid Git target")?;
    let id = target.as_ref().map_or(workspace_id, |(id, _)| id.as_str());
    let mut entry = workspaces
        .lock()
        .await
        .get(id)
        .cloned()
        .ok_or("workspace not found")?;
    if let Some((_, path)) = target {
        let root = std::path::Path::new(&path);
        if !root.is_absolute()
            || root
                .components()
                .any(|part| part == std::path::Component::ParentDir)
            || !root.join(".git").exists()
        {
            return Err("Git repository not found at the selected path".into());
        }
        // Saved git_root preferences are trimmed. Preserve the exact filesystem
        // path on this request's private copy, including trailing spaces.
        entry.path = path;
        entry.settings.git_root = None;
    }
    Ok(entry)
}

pub(super) async fn resolve_repo_root_for_workspace(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<PathBuf, String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    resolve_git_root(&entry)
}
