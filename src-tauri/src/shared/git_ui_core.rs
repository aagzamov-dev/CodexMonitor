use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::Value;
use tokio::sync::Mutex;

use crate::types::{
    AppSettings, GitCommitDiff, GitFileDiff, GitHubIssuesResponse, GitHubPullRequestComment,
    GitHubPullRequestDiff, GitHubPullRequestsResponse, GitLogResponse, WorkspaceEntry,
};

#[path = "git_ui_core/commands.rs"]
mod commands;
#[path = "git_ui_core/context.rs"]
mod context;
#[path = "git_ui_core/diff.rs"]
mod diff;
#[path = "git_ui_core/github.rs"]
mod github;
#[path = "git_ui_core/log.rs"]
mod log;

#[cfg(test)]
#[path = "git_ui_core/tests.rs"]
mod tests;

pub(crate) const ATTACHMENT_PATHS: [&str; 2] = [
    ":(exclude,icase,glob)**/.codex-attachments",
    ":(exclude,icase,glob)**/.codex-attachments/**",
];
// A clean pathspec alone can still remove an untracked parent directory.
pub(super) const ATTACHMENT_IGNORE: &str = ".[cC][oO][dD][eE][xX]-[aA][tT][tT][aA][cC][hH][mM][eE][nN][tT][sS]";

pub(crate) fn is_attachment_path(path: &[u8]) -> bool {
    path.split(|byte| *byte == b'/')
        .any(|part| part.eq_ignore_ascii_case(b".codex-attachments"))
}

pub(crate) const STAGE_ALL_ARGS: &[&str] = &[
    "--no-literal-pathspecs",
    "add",
    "-A",
    "--",
    ".",
    ATTACHMENT_PATHS[0],
    ATTACHMENT_PATHS[1],
];

// A root pathspec resets only the index, even from a nested workspace or an unborn branch.
pub(crate) const UNSTAGE_ALL_ARGS: &[&str] = &[
    "--no-literal-pathspecs",
    "reset",
    "-q",
    "--no-refresh",
    "--",
    ":/",
];

pub(crate) async fn resolve_repo_root_for_workspace_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<PathBuf, String> {
    context::resolve_repo_root_for_workspace(workspaces, workspace_id).await
}

pub(crate) fn collect_workspace_diff_core(repo_root: &Path) -> Result<String, String> {
    diff::collect_workspace_diff(repo_root)
}

const SUMMARY_OUTPUT_LIMIT: usize = 512 * 1024;

pub(crate) const SUMMARY_ARGS: &[&str] = &[
    "status",
    "--porcelain=v2",
    "--branch",
    "--no-ahead-behind",
    "--untracked-files=all",
    "--no-renames",
    "-z",
];

fn is_untracked_attachment_record(record: &[u8]) -> bool {
    record.strip_prefix(b"? ").is_some_and(is_attachment_path)
}

pub(crate) fn parse_git_summary(bytes: &[u8]) -> Result<Value, String> {
    if !bytes.ends_with(&[0]) || bytes.len() >= SUMMARY_OUTPUT_LIMIT {
        return Err("Git summary exceeds the preview limit".into());
    }
    let mut branch = None;
    let mut changes = 0;
    for record in bytes.split(|b| *b == 0) {
        if let Some(name) = record.strip_prefix(b"# branch.head ") {
            branch = Some(String::from_utf8_lossy(name));
        } else if !record.is_empty()
            && !record.starts_with(b"# ")
            && !is_untracked_attachment_record(record)
        {
            changes += 1;
        }
    }
    Ok(serde_json::json!({"branch": branch.ok_or("Missing Git branch")?, "changes": changes}))
}

pub(crate) async fn get_git_summary_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<Value, String> {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
    let root = context::resolve_repo_root_for_workspace(workspaces, workspace_id).await?;
    let git = crate::utils::resolve_git_binary().map_err(|e| e.to_string())?;
    let mut child = crate::shared::process_core::tokio_command(git)
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false"])
        .args(SUMMARY_ARGS)
        .current_dir(root)
        .env("PATH", crate::utils::git_env_path())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| e.to_string())?;
    tokio::time::timeout(std::time::Duration::from_secs(12), async {
        let mut stdout = BufReader::new(child.stdout.take().ok_or("Missing Git output")?);
        let mut data = Vec::new();
        let mut record = Vec::new();
        loop {
            record.clear();
            let count = (&mut stdout)
                .take(SUMMARY_OUTPUT_LIMIT as u64)
                .read_until(0, &mut record)
                .await
                .map_err(|e| e.to_string())?;
            if count == 0 {
                break;
            }
            let path_record = record
                .strip_suffix(&[0])
                .ok_or("Git summary exceeds the preview limit")?;
            // Untracked attachments can exhaust the budget before the summary sees real changes.
            if is_untracked_attachment_record(path_record) {
                continue;
            }
            if data.len() + count >= SUMMARY_OUTPUT_LIMIT {
                return Err("Git summary exceeds the preview limit".into());
            }
            data.extend_from_slice(&record);
        }
        let summary = parse_git_summary(&data)?;
        if !child.wait().await.map_err(|e| e.to_string())?.success() {
            return Err("Git summary failed".to_string());
        }
        Ok(summary)
    })
    .await
    .map_err(|_| "Git summary timed out")?
}

pub(crate) async fn get_git_status_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<Value, String> {
    diff::get_git_status_inner(workspaces, workspace_id).await
}

pub(crate) async fn init_git_repo_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    branch: String,
    force: bool,
) -> Result<Value, String> {
    commands::init_git_repo_inner(workspaces, workspace_id, branch, force).await
}

pub(crate) async fn create_github_repo_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    repo: String,
    visibility: String,
    branch: Option<String>,
) -> Result<Value, String> {
    commands::create_github_repo_inner(workspaces, workspace_id, repo, visibility, branch).await
}

pub(crate) async fn list_git_roots_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    depth: Option<usize>,
) -> Result<Vec<String>, String> {
    commands::list_git_roots_inner(workspaces, workspace_id, depth).await
}

pub(crate) async fn get_git_diffs_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    app_settings: &Mutex<AppSettings>,
    workspace_id: String,
) -> Result<Vec<GitFileDiff>, String> {
    diff::get_git_diffs_inner(workspaces, app_settings, workspace_id).await
}

pub(crate) async fn get_git_log_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    limit: Option<usize>,
) -> Result<GitLogResponse, String> {
    log::get_git_log_inner(workspaces, workspace_id, limit).await
}

pub(crate) async fn get_git_commit_diff_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    app_settings: &Mutex<AppSettings>,
    workspace_id: String,
    sha: String,
) -> Result<Vec<GitCommitDiff>, String> {
    diff::get_git_commit_diff_inner(workspaces, app_settings, workspace_id, sha).await
}

pub(crate) async fn get_git_remote_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<Option<String>, String> {
    log::get_git_remote_inner(workspaces, workspace_id).await
}

pub(crate) async fn stage_git_file_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    path: String,
) -> Result<(), String> {
    commands::stage_git_file_inner(workspaces, workspace_id, path).await
}

pub(crate) async fn stage_git_all_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    commands::stage_git_all_inner(workspaces, workspace_id).await
}

pub(crate) async fn unstage_git_file_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    path: String,
) -> Result<(), String> {
    commands::unstage_git_file_inner(workspaces, workspace_id, path).await
}

pub(crate) async fn unstage_git_all_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    commands::unstage_git_all_inner(workspaces, workspace_id).await
}

pub(crate) async fn revert_git_file_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    path: String,
) -> Result<(), String> {
    commands::revert_git_file_inner(workspaces, workspace_id, path).await
}

pub(crate) async fn revert_git_all_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    commands::revert_git_all_inner(workspaces, workspace_id).await
}

pub(crate) async fn commit_git_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    message: String,
) -> Result<(), String> {
    commands::commit_git_inner(workspaces, workspace_id, message).await
}

pub(crate) async fn push_git_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    commands::push_git_inner(workspaces, workspace_id).await
}

pub(crate) async fn pull_git_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    commands::pull_git_inner(workspaces, workspace_id).await
}

pub(crate) async fn fetch_git_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    commands::fetch_git_inner(workspaces, workspace_id).await
}

pub(crate) async fn sync_git_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    commands::sync_git_inner(workspaces, workspace_id).await
}

pub(crate) async fn get_github_issues_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<GitHubIssuesResponse, String> {
    github::get_github_issues_inner(workspaces, workspace_id).await
}

pub(crate) async fn get_github_pull_requests_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<GitHubPullRequestsResponse, String> {
    github::get_github_pull_requests_inner(workspaces, workspace_id).await
}

pub(crate) async fn get_github_pull_request_diff_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    pr_number: u64,
) -> Result<Vec<GitHubPullRequestDiff>, String> {
    github::get_github_pull_request_diff_inner(workspaces, workspace_id, pr_number).await
}

pub(crate) async fn get_github_pull_request_comments_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    pr_number: u64,
) -> Result<Vec<GitHubPullRequestComment>, String> {
    github::get_github_pull_request_comments_inner(workspaces, workspace_id, pr_number).await
}

pub(crate) async fn checkout_github_pull_request_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    pr_number: u64,
) -> Result<(), String> {
    github::checkout_github_pull_request_inner(workspaces, workspace_id, pr_number).await
}

pub(crate) async fn list_git_branches_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<Value, String> {
    commands::list_git_branches_inner(workspaces, workspace_id).await
}

pub(crate) async fn open_git_remote_branch_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    request: super::git_rpc::OpenGitRemoteBranchRequest,
) -> Result<(), String> {
    commands::open_git_remote_branch_inner(workspaces, request).await
}

pub(crate) async fn checkout_git_branch_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    name: String,
) -> Result<(), String> {
    commands::checkout_git_branch_inner(workspaces, workspace_id, name).await
}

pub(crate) async fn create_git_branch_core(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    name: String,
) -> Result<(), String> {
    commands::create_git_branch_inner(workspaces, workspace_id, name).await
}
