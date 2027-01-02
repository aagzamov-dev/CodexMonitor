use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use git2::{BranchType, Repository, Status, StatusOptions};
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::git_utils::{
    checkout_branch, list_git_roots as scan_git_roots, parse_github_repo, resolve_git_root,
};
use crate::shared::process_core::tokio_command;
use crate::types::{BranchInfo, WorkspaceEntry};
use crate::utils::{git_env_path, normalize_git_path, resolve_git_binary};

use super::context::workspace_entry_for_id;
use super::{is_attachment_path, ATTACHMENT_IGNORE, ATTACHMENT_PATHS, STAGE_ALL_ARGS};

async fn run_git_command(repo_root: &Path, args: &[&str]) -> Result<(), String> {
    git_stdout(repo_root, args).await.map(|_| ())
}

async fn git_stdout(repo_root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let git_bin = resolve_git_binary().map_err(|e| format!("Failed to run git: {e}"))?;
    let output = tokio_command(git_bin)
        .args(args)
        .current_dir(repo_root)
        .env("PATH", git_env_path())
        .output()
        .await
        .map_err(|e| format!("Failed to run git: {e}"))?;

    if output.status.success() {
        return Ok(output.stdout);
    }

    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let detail = if stderr.trim().is_empty() {
        stdout.trim()
    } else {
        stderr.trim()
    };
    if detail.is_empty() {
        return Err("Git command failed.".to_string());
    }
    Err(detail.to_string())
}

async fn run_gh_command(repo_root: &Path, args: &[&str]) -> Result<(String, String), String> {
    let output = tokio_command("gh")
        .args(args)
        .current_dir(repo_root)
        .output()
        .await
        .map_err(|e| format!("Failed to run gh: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    if output.status.success() {
        return Ok((stdout, stderr));
    }

    let detail = if stderr.trim().is_empty() {
        stdout.trim()
    } else {
        stderr.trim()
    };
    if detail.is_empty() {
        return Err("GitHub CLI command failed.".to_string());
    }
    Err(detail.to_string())
}

async fn gh_stdout_trim(repo_root: &Path, args: &[&str]) -> Result<String, String> {
    let (stdout, _) = run_gh_command(repo_root, args).await?;
    Ok(stdout.trim().to_string())
}

async fn gh_git_protocol(repo_root: &Path) -> String {
    gh_stdout_trim(repo_root, &["config", "get", "git_protocol"])
        .await
        .unwrap_or_else(|_| "https".to_string())
}

fn count_effective_dir_entries(root: &Path) -> Result<usize, String> {
    let entries = fs::read_dir(root).map_err(|err| format!("Failed to read directory: {err}"))?;
    let mut count = 0usize;
    for entry in entries {
        let entry = entry.map_err(|err| {
            format!(
                "Failed to read directory entry in {}: {err}",
                root.display()
            )
        })?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name == ".git" || name == ".DS_Store" || name == "Thumbs.db" {
            continue;
        }
        count += 1;
    }
    Ok(count)
}

fn validate_branch_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Branch name is required.".to_string());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("Branch name cannot be '.' or '..'.".to_string());
    }
    if trimmed.chars().any(|ch| ch.is_whitespace()) {
        return Err("Branch name cannot contain spaces.".to_string());
    }
    if trimmed.starts_with('/') || trimmed.ends_with('/') {
        return Err("Branch name cannot start or end with '/'.".to_string());
    }
    if trimmed.contains("//") {
        return Err("Branch name cannot contain '//'.".to_string());
    }
    if trimmed.ends_with(".lock") {
        return Err("Branch name cannot end with '.lock'.".to_string());
    }
    if trimmed.contains("..") {
        return Err("Branch name cannot contain '..'.".to_string());
    }
    if trimmed.contains("@{") {
        return Err("Branch name cannot contain '@{'.".to_string());
    }
    let invalid_chars = ['~', '^', ':', '?', '*', '[', '\\'];
    if trimmed.chars().any(|ch| invalid_chars.contains(&ch)) {
        return Err("Branch name contains invalid characters.".to_string());
    }
    if trimmed.ends_with('.') {
        return Err("Branch name cannot end with '.'.".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_github_repo_name(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err("Repository name is required.".to_string());
    }
    if trimmed.chars().any(|ch| ch.is_whitespace()) {
        return Err("Repository name cannot contain spaces.".to_string());
    }
    if trimmed.starts_with('/') || trimmed.ends_with('/') {
        return Err("Repository name cannot start or end with '/'.".to_string());
    }
    if trimmed.contains("//") {
        return Err("Repository name cannot contain '//'.".to_string());
    }
    Ok(trimmed.to_string())
}

fn github_repo_exists_message(lower: &str) -> bool {
    lower.contains("already exists")
        || lower.contains("name already exists")
        || lower.contains("has already been taken")
        || lower.contains("repository with this name already exists")
}

fn normalize_repo_full_name(value: &str) -> String {
    value
        .trim()
        .trim_start_matches("https://github.com/")
        .trim_start_matches("http://github.com/")
        .trim_start_matches("git@github.com:")
        .trim_end_matches(".git")
        .trim_end_matches('/')
        .to_string()
}

pub(super) fn validate_normalized_repo_name(value: &str) -> Result<String, String> {
    let normalized = normalize_repo_full_name(value);
    if normalized.is_empty() {
        return Err(
            "Repository name is empty after normalization. Use 'repo' or 'owner/repo'.".to_string(),
        );
    }
    Ok(normalized)
}

pub(super) fn github_repo_names_match(existing: &str, requested: &str) -> bool {
    normalize_repo_full_name(existing).eq_ignore_ascii_case(&normalize_repo_full_name(requested))
}

fn git_remote_url(repo_root: &Path, remote_name: &str) -> Option<String> {
    let repo = Repository::open(repo_root).ok()?;
    let remote = repo.find_remote(remote_name).ok()?;
    remote.url().map(|url| url.to_string())
}

fn gh_repo_create_args<'a>(
    full_name: &'a str,
    visibility_flag: &'a str,
    origin_exists: bool,
) -> Vec<&'a str> {
    if origin_exists {
        vec!["repo", "create", full_name, visibility_flag]
    } else {
        vec![
            "repo",
            "create",
            full_name,
            visibility_flag,
            "--source=.",
            "--remote=origin",
        ]
    }
}

async fn ensure_github_repo_exists(
    repo_root: &Path,
    full_name: &str,
    visibility_flag: &str,
    origin_exists: bool,
) -> Result<(), String> {
    // If origin already exists, verify the remote repository is reachable first.
    // This covers the common retry case where origin is preconfigured but the
    // GitHub repository itself has not been created yet.
    if origin_exists
        && run_gh_command(
            repo_root,
            &["repo", "view", full_name, "--json", "name", "--jq", ".name"],
        )
        .await
        .is_ok()
    {
        return Ok(());
    }

    let create_args = gh_repo_create_args(full_name, visibility_flag, origin_exists);
    if let Err(error) = run_gh_command(repo_root, &create_args).await {
        let lower = error.to_lowercase();
        if !github_repo_exists_message(&lower) {
            return Err(error);
        }
    }
    Ok(())
}

pub(super) fn action_paths_for_file(repo_root: &Path, path: &str) -> Vec<String> {
    let target = normalize_git_path(path).trim().to_string();
    if target.is_empty() {
        return Vec::new();
    }

    let repo = match Repository::open(repo_root) {
        Ok(repo) => repo,
        Err(_) => return vec![target],
    };

    let mut status_options = StatusOptions::new();
    if repo.add_ignore_rule(ATTACHMENT_IGNORE).is_err() {
        return vec![target];
    }
    status_options
        .include_untracked(true)
        .recurse_untracked_dirs(true)
        .renames_head_to_index(true)
        .renames_index_to_workdir(true)
        .include_ignored(false);

    let statuses = match repo.statuses(Some(&mut status_options)) {
        Ok(statuses) => statuses,
        Err(_) => return vec![target],
    };

    for entry in statuses.iter() {
        let status = entry.status();
        if !(status.contains(Status::WT_RENAMED) || status.contains(Status::INDEX_RENAMED)) {
            continue;
        }
        let delta = entry.index_to_workdir().or_else(|| entry.head_to_index());
        let Some(delta) = delta else {
            continue;
        };
        let (Some(old_path), Some(new_path)) = (delta.old_file().path(), delta.new_file().path())
        else {
            continue;
        };
        let old_path = normalize_git_path(old_path.to_string_lossy().as_ref());
        let new_path = normalize_git_path(new_path.to_string_lossy().as_ref());
        if old_path != target && new_path != target {
            continue;
        }
        if old_path == new_path || new_path.is_empty() {
            return vec![target];
        }
        let mut result = Vec::new();
        if !old_path.is_empty() {
            result.push(old_path);
        }
        if !new_path.is_empty() && !result.contains(&new_path) {
            result.push(new_path);
        }
        return if result.is_empty() {
            vec![target]
        } else {
            result
        };
    }

    vec![target]
}

fn parse_upstream_ref(name: &str) -> Option<(String, String)> {
    let trimmed = name.strip_prefix("refs/remotes/").unwrap_or(name);
    let mut parts = trimmed.splitn(2, '/');
    let remote = parts.next()?;
    let branch = parts.next()?;
    if remote.is_empty() || branch.is_empty() {
        return None;
    }
    Some((remote.to_string(), branch.to_string()))
}

fn upstream_remote_and_branch(repo_root: &Path) -> Result<Option<(String, String)>, String> {
    let repo = Repository::open(repo_root).map_err(|e| e.to_string())?;
    let head = match repo.head() {
        Ok(head) => head,
        Err(_) => return Ok(None),
    };
    if !head.is_branch() {
        return Ok(None);
    }
    let branch_name = match head.shorthand() {
        Some(name) => name,
        None => return Ok(None),
    };
    let branch = repo
        .find_branch(branch_name, BranchType::Local)
        .map_err(|e| e.to_string())?;
    let upstream_branch = match branch.upstream() {
        Ok(upstream) => upstream,
        Err(_) => return Ok(None),
    };
    let upstream_ref = upstream_branch.get();
    let upstream_name = upstream_ref.name().or_else(|| upstream_ref.shorthand());
    Ok(upstream_name.and_then(parse_upstream_ref))
}

async fn push_with_upstream(repo_root: &Path) -> Result<(), String> {
    let upstream = upstream_remote_and_branch(repo_root)?;
    if let Some((remote, branch)) = upstream {
        let _ = run_git_command(repo_root, &["fetch", "--prune", remote.as_str()]).await;
        let refspec = format!("HEAD:{branch}");
        return run_git_command(repo_root, &["push", remote.as_str(), refspec.as_str()]).await;
    }
    run_git_command(repo_root, &["push"]).await
}

async fn fetch_with_default_remote(repo_root: &Path) -> Result<(), String> {
    let upstream = upstream_remote_and_branch(repo_root)?;
    if let Some((remote, _)) = upstream {
        return run_git_command(repo_root, &["fetch", "--prune", remote.as_str()]).await;
    }
    run_git_command(repo_root, &["fetch", "--prune"]).await
}

async fn pull_with_default_strategy(repo_root: &Path) -> Result<(), String> {
    fn autostash_unsupported(lower: &str) -> bool {
        lower.contains("unknown option") && lower.contains("autostash")
    }

    fn needs_reconcile_strategy(lower: &str) -> bool {
        lower.contains("need to specify how to reconcile divergent branches")
            || lower.contains("you have divergent branches")
    }

    match run_git_command(repo_root, &["pull", "--autostash"]).await {
        Ok(()) => Ok(()),
        Err(err) => {
            let lower = err.to_lowercase();
            if autostash_unsupported(&lower) {
                match run_git_command(repo_root, &["pull"]).await {
                    Ok(()) => Ok(()),
                    Err(no_autostash_err) => {
                        let no_autostash_lower = no_autostash_err.to_lowercase();
                        if needs_reconcile_strategy(&no_autostash_lower) {
                            return run_git_command(repo_root, &["pull", "--no-rebase"]).await;
                        }
                        Err(no_autostash_err)
                    }
                }
            } else if needs_reconcile_strategy(&lower) {
                match run_git_command(repo_root, &["pull", "--no-rebase", "--autostash"]).await {
                    Ok(()) => Ok(()),
                    Err(merge_err) => {
                        let merge_lower = merge_err.to_lowercase();
                        if autostash_unsupported(&merge_lower) {
                            return run_git_command(repo_root, &["pull", "--no-rebase"]).await;
                        }
                        Err(merge_err)
                    }
                }
            } else {
                Err(err)
            }
        }
    }
}

pub(super) async fn stage_git_file_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    path: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    for path in action_paths_for_file(&repo_root, &path) {
        if is_attachment_path(path.as_bytes()) {
            run_git_command(&repo_root, &["--literal-pathspecs", "add", "-u", "--", &path])
                .await?;
        } else {
            let literal = format!(":(literal){path}");
            let mut args = vec!["--no-literal-pathspecs", "add", "-A", "--", &literal];
            args.extend(ATTACHMENT_PATHS);
            run_git_command(&repo_root, &args).await?;
        }
    }
    Ok(())
}

pub(super) async fn stage_git_all_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    run_git_command(&repo_root, STAGE_ALL_ARGS).await
}

pub(super) async fn unstage_git_file_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    path: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    for path in action_paths_for_file(&repo_root, &path) {
        run_git_command(&repo_root, &["restore", "--staged", "--", &path]).await?;
    }
    Ok(())
}

pub(super) async fn unstage_git_all_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    if !git_stdout(
        &repo_root,
        &["--no-literal-pathspecs", "ls-files", "-u", "-z", "--", ":/"],
    )
    .await?
    .is_empty()
    {
        return Err("Resolve merge conflicts before unstaging all files.".into());
    }
    run_git_command(&repo_root, super::UNSTAGE_ALL_ARGS).await
}

pub(super) async fn revert_git_file_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    path: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    for path in action_paths_for_file(&repo_root, &path) {
        if run_git_command(
            &repo_root,
            &["restore", "--staged", "--worktree", "--", &path],
        )
        .await
        .is_ok()
        {
            continue;
        }
        run_git_command(&repo_root, &["--literal-pathspecs", "clean", "-f", "-e", ATTACHMENT_IGNORE, "--", &path]).await?;
    }
    Ok(())
}

pub(super) async fn revert_git_all_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    let mut restore = vec!["--no-literal-pathspecs", "restore", "--staged", "--worktree", "--", "."];
    restore.extend(ATTACHMENT_PATHS);
    run_git_command(&repo_root, &restore).await?;
    run_git_command(&repo_root, &["clean", "-f", "-d", "-e", ATTACHMENT_IGNORE]).await
}

pub(super) async fn commit_git_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    message: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    run_git_command(&repo_root, &["commit", "-m", &message]).await
}

pub(super) async fn push_git_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    push_with_upstream(&repo_root).await
}

pub(super) async fn pull_git_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    pull_with_default_strategy(&repo_root).await
}

pub(super) async fn fetch_git_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    fetch_with_default_remote(&repo_root).await
}

pub(super) async fn sync_git_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    pull_with_default_strategy(&repo_root).await?;
    push_with_upstream(&repo_root).await
}

pub(super) async fn list_git_roots_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    depth: Option<usize>,
) -> Result<Vec<String>, String> {
    let target = workspace_id
        .strip_prefix("monitor-git:")
        .map(serde_json::from_str::<(String, PathBuf)>)
        .transpose()
        .map_err(|_| "Invalid Git target")?;
    let id = target.as_ref().map_or(&workspace_id, |(id, _)| id);
    let entry = workspace_entry_for_id(workspaces, id).await?;
    let mut root = PathBuf::from(&entry.path);
    if let Some((_, folder)) = target {
        let relative = folder
            .strip_prefix(&root)
            .map_err(|_| "Invalid discovery folder")?;
        for part in relative.components() {
            let std::path::Component::Normal(name) = part else {
                return Err("Invalid discovery folder".into());
            };
            root.push(name);
            match root.symlink_metadata() {
                Ok(meta) if !meta.is_symlink() => {}
                Ok(_) => return Ok(Vec::new()),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
                Err(err) => return Err(err.to_string()),
            }
        }
    }
    let depth = depth.unwrap_or(2).clamp(1, 6);
    tokio::task::spawn_blocking(move || scan_git_roots(&root, depth, 200))
        .await
        .map_err(|err| err.to_string())?
}

pub(super) async fn init_git_repo_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    branch: String,
    force: bool,
) -> Result<Value, String> {
    const INITIAL_COMMIT_MESSAGE: &str = "Initial commit";

    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    let branch = validate_branch_name(&branch)?;

    if Repository::open(&repo_root).is_ok() {
        return Ok(json!({ "status": "already_initialized" }));
    }

    if !force {
        let entry_count = count_effective_dir_entries(&repo_root)?;
        if entry_count > 0 {
            return Ok(json!({ "status": "needs_confirmation", "entryCount": entry_count }));
        }
    }

    let init_with_branch =
        run_git_command(&repo_root, &["init", "--initial-branch", branch.as_str()]).await;

    if let Err(error) = init_with_branch {
        let lower = error.to_lowercase();
        let unsupported = lower.contains("initial-branch")
            && (lower.contains("unknown option")
                || lower.contains("unrecognized option")
                || lower.contains("unknown switch")
                || lower.contains("usage:"));
        if !unsupported {
            return Err(error);
        }

        run_git_command(&repo_root, &["init"]).await?;
        let head_ref = format!("refs/heads/{branch}");
        run_git_command(&repo_root, &["symbolic-ref", "HEAD", head_ref.as_str()]).await?;
    }

    let commit_error = match run_git_command(&repo_root, STAGE_ALL_ARGS).await {
        Ok(()) => match run_git_command(
            &repo_root,
            &["commit", "--allow-empty", "-m", INITIAL_COMMIT_MESSAGE],
        )
        .await
        {
            Ok(()) => None,
            Err(err) => Some(err),
        },
        Err(err) => Some(err),
    };

    if let Some(commit_error) = commit_error {
        return Ok(json!({ "status": "initialized", "commitError": commit_error }));
    }

    Ok(json!({ "status": "initialized" }))
}

pub(super) async fn create_github_repo_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    repo: String,
    visibility: String,
    branch: Option<String>,
) -> Result<Value, String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    let repo = validate_normalized_repo_name(&validate_github_repo_name(&repo)?)?;

    let visibility_flag = match visibility.trim() {
        "private" => "--private",
        "public" => "--public",
        other => return Err(format!("Invalid repo visibility: {other}")),
    };

    let local_repo = Repository::open(&repo_root)
        .map_err(|_| "Git is not initialized in this folder yet.".to_string())?;
    let origin_url_before = local_repo
        .find_remote("origin")
        .ok()
        .and_then(|remote| remote.url().map(|url| url.to_string()));

    let full_name = if repo.contains('/') {
        repo
    } else {
        let owner = gh_stdout_trim(&repo_root, &["api", "user", "--jq", ".login"]).await?;
        if owner.trim().is_empty() {
            return Err("Failed to determine GitHub username.".to_string());
        }
        format!("{owner}/{repo}")
    };

    if let Some(origin_url) = origin_url_before.as_deref() {
        let existing_repo = parse_github_repo(origin_url).ok_or_else(|| {
            "Origin remote is not a GitHub repository. Remove or reconfigure origin before creating a GitHub remote."
                .to_string()
        })?;
        if !github_repo_names_match(&existing_repo, &full_name) {
            return Err(format!(
                "Origin remote already points to '{existing_repo}', but '{full_name}' was requested. Remove or reconfigure origin to continue."
            ));
        }
    }

    ensure_github_repo_exists(
        &repo_root,
        &full_name,
        visibility_flag,
        origin_url_before.is_some(),
    )
    .await?;

    if git_remote_url(&repo_root, "origin").is_none() {
        let protocol = gh_git_protocol(&repo_root).await;
        let jq_field = if protocol.trim() == "ssh" {
            ".sshUrl"
        } else {
            ".httpsUrl"
        };
        let remote_url = gh_stdout_trim(
            &repo_root,
            &[
                "repo",
                "view",
                &full_name,
                "--json",
                "sshUrl,httpsUrl",
                "--jq",
                jq_field,
            ],
        )
        .await?;
        if remote_url.trim().is_empty() {
            return Err("Failed to resolve GitHub remote URL.".to_string());
        }
        run_git_command(&repo_root, &["remote", "add", "origin", remote_url.trim()]).await?;
    }

    let remote_url = git_remote_url(&repo_root, "origin");
    let push_result = run_git_command(&repo_root, &["push", "-u", "origin", "HEAD"]).await;

    let default_branch = if let Some(branch) = branch {
        Some(validate_branch_name(&branch)?)
    } else {
        let repo = Repository::open(&repo_root).map_err(|e| e.to_string())?;
        let head = repo.head().ok();
        let name = head
            .as_ref()
            .filter(|head| head.is_branch())
            .and_then(|head| head.shorthand())
            .map(str::to_string);
        name.and_then(|name| validate_branch_name(&name).ok())
    };

    let default_branch_result = if let Some(branch) = default_branch.as_deref() {
        run_gh_command(
            &repo_root,
            &[
                "api",
                "-X",
                "PATCH",
                &format!("/repos/{full_name}"),
                "-f",
                &format!("default_branch={branch}"),
            ],
        )
        .await
        .map(|_| ())
    } else {
        Ok(())
    };

    let push_error = push_result.err();
    let default_branch_error = default_branch_result.err();

    if push_error.is_some() || default_branch_error.is_some() {
        return Ok(json!({
            "status": "partial",
            "repo": full_name,
            "remoteUrl": remote_url,
            "pushError": push_error,
            "defaultBranchError": default_branch_error,
        }));
    }

    Ok(json!({
        "status": "ok",
        "repo": full_name,
        "remoteUrl": remote_url,
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GitWorktree {
    path: String,
    branch: Option<String>,
    is_current: bool,
}

async fn list_git_worktrees(
    repo_root: &Path,
    current_path: Option<&Path>,
) -> Result<Vec<GitWorktree>, String> {
    let output = git_stdout(repo_root, &["worktree", "list", "--porcelain", "-z"]).await?;
    let output = String::from_utf8_lossy(&output);
    let fields = output.split('\0').collect::<Vec<_>>();
    let canonical_current = current_path.and_then(|path| fs::canonicalize(path).ok());
    Ok(fields
        .split(|field| field.is_empty())
        .filter_map(|record| {
            let path = record.first()?.strip_prefix("worktree ")?;
            if record.contains(&"bare") {
                return None;
            }
            let branch = record
                .iter()
                .find_map(|field| field.strip_prefix("branch refs/heads/"))
                .map(str::to_owned);
            let is_current = current_path == Some(Path::new(path))
                || canonical_current.as_ref().is_some_and(|current| {
                    fs::canonicalize(path).is_ok_and(|path| path == *current)
                });
            Some(GitWorktree {
                path: path.to_owned(),
                branch,
                is_current,
            })
        })
        .collect())
}

pub(super) async fn list_git_branches_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
) -> Result<Value, String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    let repo = Repository::open(&repo_root).map_err(|e| e.to_string())?;
    let mut branches = Vec::new();
    let refs = repo.branches(None).map_err(|e| e.to_string())?;
    for branch_result in refs {
        let (branch, kind) = branch_result.map_err(|e| e.to_string())?;
        let Some(reference) = branch.get().name() else {
            continue;
        };
        if branch.get().symbolic_target_bytes().is_some() {
            continue;
        }
        let (name, remote, upstream) = match kind {
            BranchType::Local => {
                let upstream = repo.branch_upstream_name(reference).ok().and_then(|value| {
                    Some(value.as_str()?.strip_prefix("refs/remotes/")?.to_owned())
                });
                (
                    reference.strip_prefix("refs/heads/").unwrap_or(reference),
                    None,
                    upstream,
                )
            }
            BranchType::Remote => {
                let Some(remote) = repo
                    .branch_remote_name(reference)
                    .ok()
                    .and_then(|name| name.as_str().map(str::to_owned))
                else {
                    continue;
                };
                let name = reference.strip_prefix("refs/remotes/").unwrap_or(reference);
                (name, Some(remote), None)
            }
        };
        let last_commit = branch
            .get()
            .target()
            .and_then(|oid| repo.find_commit(oid).ok())
            .map(|commit| commit.time().seconds())
            .unwrap_or(0);
        branches.push(BranchInfo {
            name: name.to_owned(),
            last_commit,
            remote,
            upstream,
        });
    }
    branches.sort_by(|a, b| b.last_commit.cmp(&a.last_commit));
    let current_path = repo.workdir().map(Path::to_path_buf);
    let worktrees = list_git_worktrees(&repo_root, current_path.as_deref())
        .await
        .unwrap_or_else(|_| {
            current_path
                .map(|path| GitWorktree {
                    path: path.to_string_lossy().into_owned(),
                    branch: repo.find_reference("HEAD").ok().and_then(|head| {
                        head.symbolic_target()?
                            .strip_prefix("refs/heads/")
                            .map(str::to_owned)
                    }),
                    is_current: true,
                })
                .into_iter()
                .collect()
        });
    Ok(json!({ "branches": branches, "worktrees": worktrees }))
}

fn validate_new_worktree_path(path: &Path) -> Result<(), String> {
    if !path.is_absolute()
        || path
            .as_os_str()
            .to_string_lossy()
            .chars()
            .any(char::is_control)
        || path.components().any(|part| {
            part == std::path::Component::ParentDir || part.as_os_str().eq_ignore_ascii_case(".git")
        })
        || path.symlink_metadata().is_ok()
    {
        return Err("Choose a new absolute worktree path outside Git metadata.".into());
    }
    // Allow OS aliases such as /tmp while preventing a project folder from
    // redirecting a chat checkout through a symlink.
    let mut parent = PathBuf::new();
    let mut check_links = false;
    for component in path.components() {
        parent.push(component);
        check_links |= component.as_os_str().eq_ignore_ascii_case("Worktrees");
        if check_links && parent.is_symlink() {
            return Err("Worktree folders must not be symbolic links.".into());
        }
    }
    Ok(())
}

// Linked checkouts share info/exclude. Scope the rule to this one path so
// unrelated chat folders and other project files remain visible.
fn exclude_nested_worktree(repo: &Repository, path: &Path) -> Result<(), String> {
    use std::io::Write;

    let Some(root) = repo.workdir() else {
        return Ok(());
    };
    let destination = fs::canonicalize(path).map_err(|error| error.to_string())?;
    let Ok(relative) = destination.strip_prefix(root) else {
        return Ok(());
    };
    if !relative.starts_with("Worktrees")
        || repo
            .status_should_ignore(relative)
            .map_err(|e| e.to_string())?
    {
        return Ok(());
    }
    let mut pattern = String::from("\n/");
    for component in relative.iter() {
        for ch in component.to_string_lossy().chars() {
            if matches!(ch, '\\' | '*' | '?' | '[' | ']') {
                pattern.push('\\');
            }
            pattern.push(ch);
        }
        pattern.push('/');
    }
    pattern.push('\n');
    let info = repo.commondir().join("info");
    let exclude = info.join("exclude");
    if info.is_symlink() || exclude.is_symlink() {
        return Err("The Git info or exclude path is a symlink.".into());
    }
    fs::create_dir_all(info).map_err(|error| error.to_string())?;
    fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(exclude)
        .and_then(|mut file| file.write_all(pattern.as_bytes()))
        .map_err(|error| error.to_string())
}

pub(super) async fn open_git_remote_branch_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    request: crate::shared::git_rpc::OpenGitRemoteBranchRequest,
) -> Result<(), String> {
    let crate::shared::git_rpc::OpenGitRemoteBranchRequest {
        workspace_id,
        remote,
        branch,
        local_name,
        worktree_path,
    } = request;
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let root = resolve_git_root(&entry)?;
    let repo = Repository::open(&root).map_err(|e| e.to_string())?;
    for value in [&remote, &branch, &local_name] {
        if value.starts_with('-')
            || matches!(value.as_str(), "HEAD" | "@")
            || !git2::Branch::name_is_valid(value).unwrap_or(false)
        {
            return Err("Invalid Git branch or remote name.".into());
        }
    }
    let source = format!("refs/remotes/{remote}/{branch}");
    {
        let reference = repo
            .find_reference(&source)
            .map_err(|_| "Remote branch is missing. Fetch and try again.")?;
        if reference.symbolic_target_bytes().is_some()
            || repo
                .branch_remote_name(&source)
                .ok()
                .as_ref()
                .and_then(|name| name.as_str())
                != Some(remote.as_str())
        {
            return Err("Select a remote-tracking branch from the configured remote.".into());
        }
    }
    let local_ref = format!("refs/heads/{local_name}");
    let existing = match repo.find_reference(&local_ref) {
        Ok(reference) if reference.symbolic_target_bytes().is_none() => true,
        Ok(_) => return Err("Local branch is a symbolic reference.".into()),
        Err(error) if error.code() == git2::ErrorCode::NotFound => false,
        Err(error) => return Err(error.to_string()),
    };
    if let Some(destination) = worktree_path {
        let path = Path::new(&destination);
        validate_new_worktree_path(path)?;
        if existing {
            return Err("Choose a new local branch name for this worktree.".into());
        }
        run_git_command(
            &root,
            &[
                "worktree",
                "add",
                "--track",
                "-b",
                &local_name,
                "--",
                &destination,
                &source,
            ],
        )
        .await?;
        return exclude_nested_worktree(&repo, path).map_err(|error| {
            format!("Worktree created at '{destination}', but Git could not exclude it from the source checkout: {error}")
        });
    }

    if repo.state() != git2::RepositoryState::Clean
        || !git_stdout(
            &root,
            &[
                "--no-optional-locks",
                "-c",
                "core.fsmonitor=false",
                "status",
                "--porcelain=v1",
                "--untracked-files=normal",
                "--ignore-submodules=none",
            ],
        )
        .await?
        .is_empty()
    {
        return Err(
            "Commit or stash your changes before switching, or open a new worktree.".into(),
        );
    }
    if existing {
        if repo
            .branch_upstream_name(&local_ref)
            .ok()
            .as_ref()
            .and_then(|value| value.as_str())
            != Some(source.as_str())
        {
            return Err(format!("Branch '{local_name}' already exists with a different upstream. Choose another name."));
        }
        return run_git_command(
            &root,
            &[
                "switch",
                "--no-guess",
                "--no-overwrite-ignore",
                "--",
                &local_name,
            ],
        )
        .await;
    }

    // Git creates the branch and switches in a single command, with no forced reset.
    run_git_command(
        &root,
        &[
            "switch",
            "--no-overwrite-ignore",
            "--track",
            "-c",
            &local_name,
            "--",
            &source,
        ],
    )
    .await
}

pub(super) async fn checkout_git_branch_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    name: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    let repo = Repository::open(&repo_root).map_err(|e| e.to_string())?;
    let current_path = repo.workdir().map(Path::to_path_buf);
    let worktrees = list_git_worktrees(&repo_root, current_path.as_deref())
        .await
        .map_err(|err| format!("Could not verify worktree branches: {err}"))?;
    if let Some(worktree) = worktrees
        .into_iter()
        .find(|worktree| !worktree.is_current && worktree.branch.as_deref() == Some(name.as_str()))
    {
        return Err(format!(
            "Branch '{name}' is already checked out in '{}'.",
            worktree.path
        ));
    }
    // Git checks linked checkouts before updating both the working tree and HEAD.
    repo.find_branch(&name, BranchType::Local)
        .map_err(|e| e.to_string())?;
    run_git_command(&repo_root, &["switch", "--no-guess", "--", &name]).await
}

pub(super) async fn create_git_branch_inner(
    workspaces: &Mutex<HashMap<String, WorkspaceEntry>>,
    workspace_id: String,
    name: String,
) -> Result<(), String> {
    let entry = workspace_entry_for_id(workspaces, &workspace_id).await?;
    let repo_root = resolve_git_root(&entry)?;
    let repo = Repository::open(&repo_root).map_err(|e| e.to_string())?;
    let head = repo.head().map_err(|e| e.to_string())?;
    let target = head.peel_to_commit().map_err(|e| e.to_string())?;
    repo.branch(&name, &target, false)
        .map_err(|e| e.to_string())?;
    checkout_branch(&repo, &name).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{gh_repo_create_args, validate_branch_name};

    #[test]
    fn validate_branch_name_rejects_repeated_slashes() {
        assert_eq!(
            validate_branch_name("feature//oops"),
            Err("Branch name cannot contain '//'.".to_string())
        );
    }

    #[test]
    fn gh_repo_create_args_include_source_remote_when_origin_missing() {
        assert_eq!(
            gh_repo_create_args("owner/repo", "--private", false),
            vec![
                "repo",
                "create",
                "owner/repo",
                "--private",
                "--source=.",
                "--remote=origin"
            ]
        );
    }

    #[test]
    fn gh_repo_create_args_omit_source_remote_when_origin_exists() {
        assert_eq!(
            gh_repo_create_args("owner/repo", "--public", true),
            vec!["repo", "create", "owner/repo", "--public"]
        );
    }
}
