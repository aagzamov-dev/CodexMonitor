use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use git2::Repository;
use serde_json::{json, Value};
use tokio::runtime::Runtime;
use tokio::sync::Mutex;

use crate::types::{AppSettings, WorkspaceEntry, WorkspaceKind, WorkspaceSettings};

use super::commands;
use super::diff;

fn create_temp_repo() -> (PathBuf, Repository) {
    let root = std::env::temp_dir().join(format!("codex-monitor-test-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).expect("create temp repo root");
    let repo = Repository::init(&root).expect("init repo");
    (root, repo)
}

#[test]
fn git_summary_ignores_attachment_paths_before_the_preview_limit() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let repo = Repository::init(root).unwrap();
    let workspace = WorkspaceEntry {
        id: "project".into(),
        name: "project".into(),
        path: root.to_string_lossy().into_owned(),
        kind: WorkspaceKind::Main,
        parent_id: None,
        worktree: None,
        settings: WorkspaceSettings::default(),
    };
    let workspaces = Mutex::new(HashMap::from([(workspace.id.clone(), workspace)]));
    let attachment_dir = Path::new("nested/.CoDeX-AtTaChMeNtS");
    fs::create_dir_all(root.join(attachment_dir)).unwrap();
    let tracked = attachment_dir.join("tracked.txt");
    fs::write(root.join(&tracked), "tracked attachment").unwrap();
    fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
    let mut index = repo.index().unwrap();
    index.add_path(&tracked).unwrap();
    index.add_path(Path::new(".gitignore")).unwrap();
    index.write().unwrap();
    let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
    let sig = git2::Signature::now("Test", "test@example.com").unwrap();
    repo.commit(Some("HEAD"), &sig, &sig, "initial", &tree, &[])
        .unwrap();

    let long_name = "a".repeat(200);
    for number in 0..2500 {
        fs::write(
            root.join(attachment_dir).join(format!("{long_name}-{number}")),
            "",
        )
        .unwrap();
    }
    fs::write(root.join(&tracked), "edited tracked attachment").unwrap();
    fs::write(root.join("nested/ordinary.txt"), "ordinary file").unwrap();
    fs::write(root.join("ignored.txt"), "ignored file").unwrap();

    let runtime = Runtime::new().unwrap();
    let summary = || runtime.block_on(super::get_git_summary_core(&workspaces, "project".into()));
    assert_eq!(
        summary().unwrap(),
        json!({"branch": repo.head().unwrap().shorthand().unwrap(), "changes": 2})
    );

    fs::rename(root.join(attachment_dir), root.join("nested/ordinary")).unwrap();
    assert_eq!(summary().unwrap_err(), "Git summary exceeds the preview limit");
}

#[test]
fn git_bulk_actions_preserve_private_attachments_and_their_index_entries() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let repo = Repository::init(root).unwrap();
    let workspace = WorkspaceEntry {
        id: "project".into(),
        name: "project".into(),
        path: root.to_string_lossy().into_owned(),
        kind: WorkspaceKind::Main,
        parent_id: None,
        worktree: None,
        settings: WorkspaceSettings::default(),
    };
    let workspaces = Mutex::new(HashMap::from([(workspace.id.clone(), workspace)]));
    let runtime = Runtime::new().unwrap();
    let id = || "project".to_string();
    let private = Path::new(".codex-attachments");
    let tracked = private.join("tracked.txt");
    fs::create_dir(root.join(private)).unwrap();
    fs::write(root.join(&tracked), "base private\n").unwrap();
    fs::write(root.join("tracked.txt"), "base ordinary\n").unwrap();
    let mut index = repo.index().unwrap();
    index.add_path(&tracked).unwrap();
    index.add_path(Path::new("tracked.txt")).unwrap();
    index.write().unwrap();
    let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
    let sig = git2::Signature::now("Test", "test@example.com").unwrap();
    repo.commit(Some("HEAD"), &sig, &sig, "initial", &tree, &[]).unwrap();

    fs::write(root.join(&tracked), "staged private\n").unwrap();
    index.add_path(&tracked).unwrap();
    index.write().unwrap();
    let staged_private = index.get_path(&tracked, 0).unwrap().id;
    fs::write(root.join(&tracked), "worktree private\n").unwrap();
    fs::write(root.join(private).join("secret.txt"), "private contents\n").unwrap();
    let nested = root.join("new-folder/.codex-attachments");
    fs::create_dir_all(&nested).unwrap();
    fs::write(nested.join("secret.txt"), "nested private contents\n").unwrap();
    fs::write(root.join("tracked.txt"), "worktree ordinary\n").unwrap();
    fs::write(root.join("new-folder/ordinary.txt"), "new ordinary\n").unwrap();

    let status = runtime.block_on(super::get_git_status_core(&workspaces, id())).unwrap();
    let files = status["files"].as_array().unwrap();
    assert_eq!(files.len(), 3);
    assert!(files.iter().any(|file| file["path"] == ".codex-attachments/tracked.txt"));
    assert!(files.iter().any(|file| file["path"] == "new-folder/ordinary.txt"));
    let summary = runtime.block_on(super::get_git_summary_core(&workspaces, id())).unwrap();
    assert_eq!(summary["changes"], 3);
    let diffs = runtime
        .block_on(super::get_git_diffs_core(&workspaces, &Mutex::new(AppSettings::default()), id()))
        .unwrap();
    assert_eq!(diffs.len(), 3);
    assert!(diffs.iter().any(|file| file.path == ".codex-attachments/tracked.txt"));
    assert!(!diff::collect_workspace_diff(root).unwrap().contains("secret.txt"));

    runtime.block_on(super::stage_git_all_core(&workspaces, id())).unwrap();
    index.read(true).unwrap();
    assert_eq!(index.len(), 3);
    assert_eq!(index.get_path(&tracked, 0).unwrap().id, staged_private);
    assert!(index.get_path(Path::new("new-folder/ordinary.txt"), 0).is_some());

    fs::write(root.join("new-folder/extra.txt"), "untracked ordinary\n").unwrap();
    runtime.block_on(super::revert_git_all_core(&workspaces, id())).unwrap();
    index.read(true).unwrap();
    assert_eq!(index.len(), 2);
    assert_eq!(index.get_path(&tracked, 0).unwrap().id, staged_private);
    assert_eq!(fs::read_to_string(root.join(&tracked)).unwrap(), "worktree private\n");
    assert_eq!(fs::read_to_string(root.join("tracked.txt")).unwrap(), "base ordinary\n");
    assert_eq!(fs::read_to_string(root.join(private).join("secret.txt")).unwrap(), "private contents\n");
    assert_eq!(fs::read_to_string(nested.join("secret.txt")).unwrap(), "nested private contents\n");
    assert!(!root.join("new-folder/ordinary.txt").exists());
    assert!(!root.join("new-folder/extra.txt").exists());
    assert!(!root.join(".gitignore").exists());
}

#[test]
fn unstage_all_preserves_working_files_before_and_after_the_first_commit() {
    let (root, repo) = create_temp_repo();
    let nested = root.join("nested");
    fs::create_dir(&nested).unwrap();
    let workspace = WorkspaceEntry {
        id: "nested".to_string(),
        name: "nested".to_string(),
        path: nested.to_string_lossy().into_owned(),
        kind: WorkspaceKind::Main,
        parent_id: None,
        worktree: None,
        settings: WorkspaceSettings::default(),
    };
    let workspaces = Mutex::new(HashMap::from([(workspace.id.clone(), workspace)]));
    let runtime = Runtime::new().unwrap();
    let unstage_all = || {
        runtime
            .block_on(super::unstage_git_all_core(
                &workspaces,
                "nested".to_string(),
            ))
            .unwrap();
    };
    let outside = Path::new("- outside.txt");
    let inside = Path::new("nested/inside.txt");
    let added = Path::new("nested/new.txt");
    fs::write(root.join(outside), "original outside\n").unwrap();
    fs::write(root.join(inside), "original inside\n").unwrap();
    let mut index = repo.index().unwrap();
    index.add_path(outside).unwrap();
    index.add_path(inside).unwrap();
    index.write().unwrap();

    unstage_all();
    index.read(true).unwrap();
    assert!(index.is_empty());
    assert!(repo.head().is_err());

    index.add_path(outside).unwrap();
    index.add_path(inside).unwrap();
    index.write().unwrap();
    let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
    let signature = git2::Signature::now("Test", "test@example.com").unwrap();
    let head = repo
        .commit(Some("HEAD"), &signature, &signature, "initial", &tree, &[])
        .unwrap();
    fs::write(root.join(outside), "staged edit\n").unwrap();
    fs::remove_file(root.join(inside)).unwrap();
    fs::write(root.join(added), "new file\n").unwrap();
    index.add_path(outside).unwrap();
    index.remove_path(inside).unwrap();
    index.add_path(added).unwrap();
    index.write().unwrap();
    fs::write(root.join(outside), "unstaged edit\n").unwrap();

    unstage_all();
    unstage_all();
    index.read(true).unwrap();
    assert_eq!(index.write_tree().unwrap(), tree.id());
    assert_eq!(repo.head().unwrap().target(), Some(head));
    assert_eq!(
        fs::read_to_string(root.join(outside)).unwrap(),
        "unstaged edit\n"
    );
    assert_eq!(fs::read_to_string(root.join(added)).unwrap(), "new file\n");
    assert!(!root.join(inside).exists());

    index.add_path(added).unwrap();
    let mut conflict = index.get_path(outside, 0).unwrap();
    index.remove_path(outside).unwrap();
    for stage in 1..=3 {
        conflict.flags = (conflict.flags & !0x3000) | (stage << 12);
        index.add(&conflict).unwrap();
    }
    index.write().unwrap();
    assert!(index.has_conflicts());
    let error = runtime
        .block_on(super::unstage_git_all_core(
            &workspaces,
            "nested".to_string(),
        ))
        .unwrap_err();
    assert!(error.contains("conflict"));
    index.read(true).unwrap();
    assert!(index.has_conflicts());
    assert!(index.get_path(added, 0).is_some());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn list_git_branches_includes_main_and_external_worktrees_from_a_linked_checkout() {
    let (root, repo) = create_temp_repo();
    let linked_path = root.with_extension("linked checkout");
    let detached_path = root.with_extension("detached checkout");
    let tree_id = repo.index().unwrap().write_tree().unwrap();
    let tree = repo.find_tree(tree_id).unwrap();
    let signature = git2::Signature::now("Test", "test@example.com").unwrap();
    repo.set_head("refs/heads/main").unwrap();
    let commit = repo
        .commit(Some("HEAD"), &signature, &signature, "init", &tree, &[])
        .unwrap();
    repo.worktree("feature", &linked_path, None).unwrap();
    repo.worktree("detached", &detached_path, None).unwrap();
    Repository::open(&detached_path)
        .unwrap()
        .set_head_detached(commit)
        .unwrap();

    let workspace = WorkspaceEntry {
        id: "linked".to_string(),
        name: "linked".to_string(),
        path: linked_path.to_string_lossy().into_owned(),
        kind: WorkspaceKind::Worktree,
        parent_id: None,
        worktree: None,
        settings: WorkspaceSettings::default(),
    };
    let workspaces = Mutex::new(HashMap::from([(workspace.id.clone(), workspace)]));
    let result = Runtime::new()
        .unwrap()
        .block_on(commands::list_git_branches_inner(
            &workspaces,
            "linked".to_string(),
        ))
        .unwrap();
    let blocked_checkout = Runtime::new()
        .unwrap()
        .block_on(commands::checkout_git_branch_inner(
            &workspaces,
            "linked".to_string(),
            "main".to_string(),
        ));
    let branch_after_checkout = Repository::open(&linked_path)
        .unwrap()
        .head()
        .unwrap()
        .shorthand()
        .unwrap()
        .to_string();

    repo.branch("available", &repo.find_commit(commit).unwrap(), false)
        .unwrap();
    Runtime::new()
        .unwrap()
        .block_on(commands::checkout_git_branch_inner(
            &workspaces,
            "linked".to_string(),
            "available".to_string(),
        ))
        .unwrap();
    assert_eq!(
        Repository::open(&linked_path)
            .unwrap()
            .head()
            .unwrap()
            .shorthand(),
        Some("available")
    );

    let path_name = |path: &Path| path.file_name().unwrap().to_string_lossy().into_owned();
    let worktrees = result["worktrees"].as_array().map(|entries| {
        entries
            .iter()
            .map(|entry| {
                (
                    path_name(Path::new(entry["path"].as_str().unwrap())),
                    (entry["branch"].clone(), entry["isCurrent"].clone()),
                )
            })
            .collect::<HashMap<_, _>>()
    });
    let expected = HashMap::from([
        (path_name(&root), (json!("main"), json!(false))),
        (path_name(&linked_path), (json!("feature"), json!(true))),
        (path_name(&detached_path), (Value::Null, json!(false))),
    ]);
    fs::remove_dir_all(&root).unwrap();
    fs::remove_dir_all(&linked_path).unwrap();
    fs::remove_dir_all(&detached_path).unwrap();

    assert_eq!(worktrees, Some(expected));
    let branches = result["branches"].as_array().unwrap();
    assert!(branches.iter().any(|entry| entry["name"] == "main"));
    assert!(branches.iter().any(|entry| entry["name"] == "feature"));
    assert!(blocked_checkout
        .unwrap_err()
        .contains("already checked out"));
    assert_eq!(branch_after_checkout, "feature");
}

#[test]
fn collect_workspace_diff_prefers_staged_changes() {
    let (root, repo) = create_temp_repo();
    let file_path = root.join("staged.txt");
    fs::write(&file_path, "staged\n").expect("write staged file");
    let mut index = repo.index().expect("index");
    index.add_path(Path::new("staged.txt")).expect("add path");
    index.write().expect("write index");

    let diff_output = diff::collect_workspace_diff(&root).expect("collect diff");
    assert!(diff_output.contains("staged.txt"));
    assert!(diff_output.contains("staged"));
}

#[test]
fn collect_workspace_diff_falls_back_to_workdir() {
    let (root, _repo) = create_temp_repo();
    let file_path = root.join("unstaged.txt");
    fs::write(&file_path, "unstaged\n").expect("write unstaged file");

    let diff_output = diff::collect_workspace_diff(&root).expect("collect diff");
    assert!(diff_output.contains("unstaged.txt"));
    assert!(diff_output.contains("unstaged"));
}

#[test]
fn action_paths_for_file_expands_renames() {
    let (root, repo) = create_temp_repo();
    fs::write(root.join("a.txt"), "hello\n").expect("write file");

    let mut index = repo.index().expect("repo index");
    index.add_path(Path::new("a.txt")).expect("add path");
    let tree_id = index.write_tree().expect("write tree");
    let tree = repo.find_tree(tree_id).expect("find tree");
    let sig = git2::Signature::now("Test", "test@example.com").expect("signature");
    repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
        .expect("commit");

    fs::rename(root.join("a.txt"), root.join("b.txt")).expect("rename file");

    let mut index = repo.index().expect("repo index");
    index
        .remove_path(Path::new("a.txt"))
        .expect("remove old path");
    index.add_path(Path::new("b.txt")).expect("add new path");
    index.write().expect("write index");

    let paths = commands::action_paths_for_file(&root, "b.txt");
    assert_eq!(paths, vec!["a.txt".to_string(), "b.txt".to_string()]);
}

#[test]
fn github_repo_names_match_normalizes_and_ignores_case() {
    assert!(commands::github_repo_names_match(
        "https://github.com/Owner/Repo.git",
        "owner/repo"
    ));
    assert!(commands::github_repo_names_match(
        "OWNER/REPO",
        "owner/repo"
    ));
}

#[test]
fn github_repo_names_match_detects_mismatch() {
    assert!(!commands::github_repo_names_match(
        "owner/old-repo",
        "owner/new-repo"
    ));
}

#[test]
fn validate_normalized_repo_name_rejects_empty_slug_after_normalization() {
    assert_eq!(
        commands::validate_normalized_repo_name(".git"),
        Err(
            "Repository name is empty after normalization. Use 'repo' or 'owner/repo'.".to_string()
        )
    );
    assert_eq!(
        commands::validate_normalized_repo_name("git@github.com:.git"),
        Err(
            "Repository name is empty after normalization. Use 'repo' or 'owner/repo'.".to_string()
        )
    );
}

#[test]
fn validate_normalized_repo_name_accepts_non_empty_normalized_slug() {
    assert_eq!(
        commands::validate_normalized_repo_name("owner/repo.git"),
        Ok("owner/repo".to_string())
    );
}

#[test]
fn get_git_status_reports_the_branch_before_the_first_commit() {
    let (root, repo) = create_temp_repo();
    repo.set_head("refs/heads/trunk").unwrap();
    let workspace = WorkspaceEntry {
        id: "new".to_string(),
        name: "new".to_string(),
        path: root.to_string_lossy().into_owned(),
        kind: WorkspaceKind::Main,
        parent_id: None,
        worktree: None,
        settings: WorkspaceSettings::default(),
    };
    let workspaces = Mutex::new(HashMap::from([(workspace.id.clone(), workspace)]));
    let status = Runtime::new()
        .unwrap()
        .block_on(diff::get_git_status_inner(&workspaces, "new".to_string()))
        .unwrap();
    assert_eq!(status["branchName"], "trunk");
    let runtime = Runtime::new().unwrap();
    let read = || {
        runtime
            .block_on(diff::get_git_status_inner(&workspaces, "new".to_string()))
            .unwrap()
    };
    let mut index = repo.index().unwrap();
    let stage = |index: &mut git2::Index, text: &str| {
        fs::write(root.join("edit"), text).unwrap();
        index.add_path(Path::new("edit")).unwrap();
        index.write().unwrap();
        read()
    };
    let first = stage(&mut index, "first");
    let second = stage(&mut index, "other");
    assert_eq!(first["files"], second["files"]);
    assert_ne!(first["diffVersion"], second["diffVersion"]);
    assert_eq!(second["diffVersion"], read()["diffVersion"]);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn get_git_status_omits_global_ignored_paths() {
    let (root, repo) = create_temp_repo();
    fs::write(root.join("tracked.txt"), "tracked\n").expect("write tracked file");
    let mut index = repo.index().expect("repo index");
    index.add_path(Path::new("tracked.txt")).expect("add path");
    let tree_id = index.write_tree().expect("write tree");
    let tree = repo.find_tree(tree_id).expect("find tree");
    let sig = git2::Signature::now("Test", "test@example.com").expect("signature");
    repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
        .expect("commit");

    let excludes_path = root.join("global-excludes.txt");
    fs::write(&excludes_path, "ignored_root\n").expect("write excludes file");
    let mut config = repo.config().expect("repo config");
    config
        .set_str(
            "core.excludesfile",
            excludes_path.to_string_lossy().as_ref(),
        )
        .expect("set core.excludesfile");

    let ignored_path = root.join("ignored_root/example/foo/bar.txt");
    fs::create_dir_all(ignored_path.parent().expect("parent")).expect("create ignored dir");
    fs::write(&ignored_path, "ignored\n").expect("write ignored file");

    let workspace = WorkspaceEntry {
        id: "w1".to_string(),
        name: "w1".to_string(),
        path: root.to_string_lossy().to_string(),
        kind: WorkspaceKind::Main,
        parent_id: None,
        worktree: None,
        settings: WorkspaceSettings::default(),
    };
    let mut entries = HashMap::new();
    entries.insert("w1".to_string(), workspace);
    let workspaces = Mutex::new(entries);

    let runtime = Runtime::new().expect("create tokio runtime");
    let status = runtime
        .block_on(diff::get_git_status_inner(&workspaces, "w1".to_string()))
        .expect("get git status");

    let has_ignored = status
        .get("unstagedFiles")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.get("path").and_then(Value::as_str))
        .any(|path| path.starts_with("ignored_root/example/foo/bar"));
    assert!(
        !has_ignored,
        "ignored files should not appear in unstagedFiles"
    );
}

#[test]
fn get_git_diffs_omits_global_ignored_paths() {
    let (root, repo) = create_temp_repo();
    fs::write(root.join("tracked.txt"), "tracked\n").expect("write tracked file");
    let mut index = repo.index().expect("repo index");
    index.add_path(Path::new("tracked.txt")).expect("add path");
    let tree_id = index.write_tree().expect("write tree");
    let tree = repo.find_tree(tree_id).expect("find tree");
    let sig = git2::Signature::now("Test", "test@example.com").expect("signature");
    repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
        .expect("commit");

    let excludes_path = root.join("global-excludes.txt");
    fs::write(&excludes_path, "ignored_root\n").expect("write excludes file");
    let mut config = repo.config().expect("repo config");
    config
        .set_str(
            "core.excludesfile",
            excludes_path.to_string_lossy().as_ref(),
        )
        .expect("set core.excludesfile");

    let ignored_path = root.join("ignored_root/example/foo/bar.txt");
    fs::create_dir_all(ignored_path.parent().expect("parent")).expect("create ignored dir");
    fs::write(&ignored_path, "ignored\n").expect("write ignored file");

    let workspace = WorkspaceEntry {
        id: "w1".to_string(),
        name: "w1".to_string(),
        path: root.to_string_lossy().to_string(),
        kind: WorkspaceKind::Main,
        parent_id: None,
        worktree: None,
        settings: WorkspaceSettings::default(),
    };
    let mut entries = HashMap::new();
    entries.insert("w1".to_string(), workspace);
    let workspaces = Mutex::new(entries);
    let app_settings = Mutex::new(AppSettings::default());

    let runtime = Runtime::new().expect("create tokio runtime");
    let diffs = runtime
        .block_on(diff::get_git_diffs_inner(
            &workspaces,
            &app_settings,
            "w1".to_string(),
        ))
        .expect("get git diffs");

    let has_ignored = diffs
        .iter()
        .any(|diff| diff.path.starts_with("ignored_root/example/foo/bar"));
    assert!(!has_ignored, "ignored files should not appear in diff list");
}

#[test]
fn check_ignore_with_git_respects_negated_rule_for_specific_file() {
    let (root, repo) = create_temp_repo();

    let excludes_path = root.join("global-excludes.txt");
    fs::write(&excludes_path, "ignored_root/*\n!ignored_root/keep.txt\n")
        .expect("write excludes file");
    let mut config = repo.config().expect("repo config");
    config
        .set_str(
            "core.excludesfile",
            excludes_path.to_string_lossy().as_ref(),
        )
        .expect("set core.excludesfile");

    let kept_path = Path::new("ignored_root/keep.txt");
    assert!(
        diff::check_ignore_with_git(&repo, kept_path) == Some(false),
        "keep.txt should be visible because of negated rule"
    );
}

#[test]
fn should_skip_ignored_path_respects_negated_rule_for_specific_file() {
    let (root, repo) = create_temp_repo();

    let excludes_path = root.join("global-excludes.txt");
    fs::write(&excludes_path, "ignored_root/*\n!ignored_root/keep.txt\n")
        .expect("write excludes file");
    let mut config = repo.config().expect("repo config");
    config
        .set_str(
            "core.excludesfile",
            excludes_path.to_string_lossy().as_ref(),
        )
        .expect("set core.excludesfile");

    assert!(
        !diff::should_skip_ignored_path_with_cache(&repo, Path::new("ignored_root/keep.txt"), None),
        "keep.txt should not be skipped when unignored by negated rule"
    );
}

#[test]
fn should_skip_ignored_path_skips_paths_with_ignored_parent() {
    let (root, repo) = create_temp_repo();

    let excludes_path = root.join("global-excludes.txt");
    fs::write(&excludes_path, "ignored_root\n").expect("write excludes file");
    let mut config = repo.config().expect("repo config");
    config
        .set_str(
            "core.excludesfile",
            excludes_path.to_string_lossy().as_ref(),
        )
        .expect("set core.excludesfile");

    assert!(
        diff::should_skip_ignored_path_with_cache(
            &repo,
            Path::new("ignored_root/example/foo/bar.txt"),
            None,
        ),
        "nested path should be skipped when parent directory is ignored"
    );
}

#[test]
fn should_skip_ignored_path_keeps_tracked_file_under_ignored_parent_pattern() {
    let (root, repo) = create_temp_repo();
    let tracked_path = root.join("ignored_root/tracked.txt");
    fs::create_dir_all(tracked_path.parent().expect("parent")).expect("create tracked dir");
    fs::write(&tracked_path, "tracked\n").expect("write tracked file");
    let mut index = repo.index().expect("repo index");
    index
        .add_path(Path::new("ignored_root/tracked.txt"))
        .expect("add tracked path");
    index.write().expect("write index");
    let tree_id = index.write_tree().expect("write tree");
    let tree = repo.find_tree(tree_id).expect("find tree");
    let sig = git2::Signature::now("Test", "test@example.com").expect("signature");
    repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
        .expect("commit");

    let excludes_path = root.join("global-excludes.txt");
    fs::write(&excludes_path, "ignored_root/*\n").expect("write excludes file");
    let mut config = repo.config().expect("repo config");
    config
        .set_str(
            "core.excludesfile",
            excludes_path.to_string_lossy().as_ref(),
        )
        .expect("set core.excludesfile");

    assert!(
        !diff::should_skip_ignored_path_with_cache(
            &repo,
            Path::new("ignored_root/tracked.txt"),
            None,
        ),
        "tracked file should not be skipped even if ignore pattern matches its path"
    );
}

#[test]
fn check_ignore_with_git_treats_tracked_file_as_not_ignored() {
    let (root, repo) = create_temp_repo();
    let tracked_path = root.join("ignored_root/tracked.txt");
    fs::create_dir_all(tracked_path.parent().expect("parent")).expect("create tracked dir");
    fs::write(&tracked_path, "tracked\n").expect("write tracked file");
    let mut index = repo.index().expect("repo index");
    index
        .add_path(Path::new("ignored_root/tracked.txt"))
        .expect("add tracked path");
    index.write().expect("write index");
    let tree_id = index.write_tree().expect("write tree");
    let tree = repo.find_tree(tree_id).expect("find tree");
    let sig = git2::Signature::now("Test", "test@example.com").expect("signature");
    repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
        .expect("commit");

    let excludes_path = root.join("global-excludes.txt");
    fs::write(&excludes_path, "ignored_root/*\n").expect("write excludes file");
    let mut config = repo.config().expect("repo config");
    config
        .set_str(
            "core.excludesfile",
            excludes_path.to_string_lossy().as_ref(),
        )
        .expect("set core.excludesfile");

    assert_eq!(
        diff::check_ignore_with_git(&repo, Path::new("ignored_root/tracked.txt")),
        Some(false),
        "git check-ignore should treat tracked files as not ignored"
    );
}

#[test]
fn should_skip_ignored_path_respects_repo_negation_over_global_ignore() {
    let (root, repo) = create_temp_repo();

    fs::write(root.join(".gitignore"), "!keep.log\n").expect("write repo gitignore");
    let excludes_path = root.join("global-excludes.txt");
    fs::write(&excludes_path, "*.log\n").expect("write excludes file");
    let mut config = repo.config().expect("repo config");
    config
        .set_str(
            "core.excludesfile",
            excludes_path.to_string_lossy().as_ref(),
        )
        .expect("set core.excludesfile");

    assert_eq!(
        diff::check_ignore_with_git(&repo, Path::new("keep.log")),
        Some(false),
        "repo negation should override global ignore for keep.log"
    );
    assert!(
        !diff::should_skip_ignored_path_with_cache(&repo, Path::new("keep.log"), None),
        "keep.log should remain visible when repo .gitignore negates global ignore"
    );
}

#[test]
fn collect_ignored_paths_with_git_checks_multiple_paths_in_one_call() {
    let (root, repo) = create_temp_repo();
    let excludes_path = root.join("global-excludes.txt");
    fs::write(&excludes_path, "ignored_root\n").expect("write excludes file");
    let mut config = repo.config().expect("repo config");
    config
        .set_str(
            "core.excludesfile",
            excludes_path.to_string_lossy().as_ref(),
        )
        .expect("set core.excludesfile");

    let ignored_path = PathBuf::from("ignored_root/example/foo/bar.txt");
    let visible_path = PathBuf::from("visible.txt");
    let ignored_paths =
        diff::collect_ignored_paths_with_git(&repo, &[ignored_path.clone(), visible_path.clone()])
            .expect("collect ignored paths");

    assert!(ignored_paths.contains(&ignored_path));
    assert!(!ignored_paths.contains(&visible_path));
}

#[test]
fn collect_ignored_paths_with_git_handles_large_ignored_output() {
    let (root, repo) = create_temp_repo();
    let excludes_path = root.join("global-excludes.txt");
    fs::write(&excludes_path, "ignored_root\n").expect("write excludes file");
    let mut config = repo.config().expect("repo config");
    config
        .set_str(
            "core.excludesfile",
            excludes_path.to_string_lossy().as_ref(),
        )
        .expect("set core.excludesfile");

    let total = 6000usize;
    let paths: Vec<PathBuf> = (0..total)
        .map(|i| PathBuf::from(format!("ignored_root/deep/path/file-{i}.txt")))
        .collect();
    let ignored_paths =
        diff::collect_ignored_paths_with_git(&repo, &paths).expect("collect ignored paths");

    assert_eq!(ignored_paths.len(), total);
}

#[test]
fn chat_git_targets_isolate_staging_and_linked_worktrees() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("main");
    let other = dir.path().join("other repo");
    let original = Repository::init(&main).unwrap();
    let second = Repository::init(&other).unwrap();
    let workspace = WorkspaceEntry {
        id: "project".into(),
        name: "project".into(),
        path: main.to_string_lossy().into_owned(),
        kind: WorkspaceKind::Main,
        parent_id: None,
        worktree: None,
        settings: WorkspaceSettings::default(),
    };
    let workspaces = Mutex::new(HashMap::from([(workspace.id.clone(), workspace)]));
    let runtime = Runtime::new().unwrap();
    let id = |root: &Path| format!("monitor-git:{}", json!(["project", root]));
    let chat = main.join("Worktrees/example");
    let discover = || runtime.block_on(super::list_git_roots_core(&workspaces, id(&chat), Some(1))).unwrap();
    assert!(discover().is_empty());
    Repository::init(chat.join("repo")).unwrap();
    assert_eq!(discover(), ["repo"]);
    #[cfg(unix)]
    {
        let spaced = dir.path().join("main ");
        let adjacent = Repository::init(&spaced).unwrap();
        fs::write(spaced.join("only-here"), "target").unwrap();
        runtime
            .block_on(super::stage_git_all_core(&workspaces, id(&spaced)))
            .unwrap();
        let summary = runtime.block_on(super::get_git_summary_core(&workspaces, id(&spaced))).unwrap();
        assert_eq!(summary["changes"], 1);
        assert_eq!(adjacent.index().unwrap().len(), 1);
        assert!(original.index().unwrap().is_empty());
    }
    fs::write(other.join("test.txt"), "target").unwrap();
    runtime.block_on(super::stage_git_all_core(&workspaces, id(&other))).unwrap();
    assert!(original.index().unwrap().is_empty());
    let mut index = second.index().unwrap();
    assert_eq!(index.len(), 1);
    let tree = second.find_tree(index.write_tree().unwrap()).unwrap();
    let sig = git2::Signature::now("Test", "test@example.com").unwrap();
    second.commit(Some("HEAD"), &sig, &sig, "initial", &tree, &[]).unwrap();
    let linked = dir.path().join("linked");
    second.worktree("test", &linked, None).unwrap();
    let refs = runtime.block_on(super::list_git_branches_core(&workspaces, id(&linked))).unwrap();
    assert_eq!(refs["worktrees"].as_array().unwrap().len(), 2);
    assert!(runtime.block_on(super::list_git_branches_core(&workspaces, id(dir.path()))).is_err());
    assert!(workspaces.blocking_lock()["project"].settings.git_root.is_none());
}

#[test]
fn remote_branch_lists_switches_and_adds_tracking_worktrees_safely() {
    use super::open_git_remote_branch_core;
    use crate::shared::git_rpc::OpenGitRemoteBranchRequest;

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("source");
    let repo = Repository::init(&root).unwrap();
    repo.set_head("refs/heads/main").unwrap();
    let tree = repo
        .find_tree(repo.index().unwrap().write_tree().unwrap())
        .unwrap();
    let sig = git2::Signature::now("Test", "test@example.com").unwrap();
    let base = repo
        .commit(Some("HEAD"), &sig, &sig, "initial", &tree, &[])
        .unwrap();
    for remote in ["origin", "other"] {
        repo.remote(remote, "file:///unused").unwrap();
        repo.reference(
            &format!("refs/remotes/{remote}/feature/web"),
            base,
            false,
            "test",
        )
        .unwrap();
    }
    repo.reference_symbolic(
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/feature/web",
        false,
        "test",
    )
    .unwrap();
    let workspace = WorkspaceEntry {
        id: "project".into(),
        name: "project".into(),
        path: root.to_string_lossy().into_owned(),
        kind: WorkspaceKind::Main,
        parent_id: None,
        worktree: None,
        settings: WorkspaceSettings::default(),
    };
    let workspaces = Mutex::new(HashMap::from([(workspace.id.clone(), workspace)]));
    let runtime = Runtime::new().unwrap();
    let list = || {
        runtime
            .block_on(super::list_git_branches_core(&workspaces, "project".into()))
            .unwrap()
    };
    let refs = list();
    let branches = refs["branches"].as_array().unwrap();
    assert_eq!(branches.len(), 3);
    assert!(branches
        .iter()
        .any(|b| b["name"] == "origin/feature/web" && b["remote"] == "origin"));
    assert!(branches
        .iter()
        .any(|b| b["name"] == "other/feature/web" && b["remote"] == "other"));

    let open = |remote: &str, name: &str, path: Option<&Path>| {
        runtime.block_on(open_git_remote_branch_core(
            &workspaces,
            OpenGitRemoteBranchRequest {
                workspace_id: "project".into(),
                remote: remote.into(),
                branch: "feature/web".into(),
                local_name: name.into(),
                worktree_path: path.map(|p| p.to_string_lossy().into_owned()),
            },
        ))
    };
    let head = || repo.head().unwrap().name().unwrap().to_owned();
    assert!(open("origin", "main", None).is_err());
    assert!(open("origin", "-feature", None).is_err());
    assert!(open("origin", "@", None).is_err());
    assert!(open("origin", "blocked", Some(&root.join(".git/blocked"))).is_err());
    assert!(open("origin", "blocked", Some(&root.join("../blocked"))).is_err());
    assert!(open("missing", "new", None).is_err());
    assert!(open("origin", "invalid..ref", None).is_err());
    assert!(open("origin", "new", Some(Path::new("relative"))).is_err());
    assert!(open("origin", "new", Some(dir.path())).is_err());
    assert_eq!(head(), "refs/heads/main");

    fs::write(root.join("draft.txt"), "preserve").unwrap();
    assert!(open("origin", "feature/web", None).is_err());
    assert!(repo.find_reference("refs/heads/feature/web").is_err());
    #[cfg(unix)]
    {
        let link = root.join("Worktrees");
        std::os::unix::fs::symlink(dir.path(), &link).unwrap();
        assert!(open("origin", "escape", Some(&link.join("outside"))).is_err());
        assert!(!dir.path().join("outside").exists());
        fs::remove_file(&link).unwrap();
    }
    let linked = dir.path().join("Worktrees").join("Chat name");
    open("origin", "separate", Some(&linked)).unwrap();
    assert_eq!(head(), "refs/heads/main");
    assert_eq!(
        fs::read_to_string(root.join("draft.txt")).unwrap(),
        "preserve"
    );
    let linked_repo = Repository::open(&linked).unwrap();
    assert_eq!(
        linked_repo.head().unwrap().name(),
        Some("refs/heads/separate")
    );
    assert!(open("origin", "new", Some(&linked)).is_err());
    assert!(open("origin", "separate", Some(&dir.path().join("other"))).is_err());
    fs::remove_file(root.join("draft.txt")).unwrap();
    let nested = root.join("Worktrees/Chat [1]/Source");
    let exclude = repo.commondir().join("info/exclude");
    fs::create_dir_all(exclude.parent().unwrap()).unwrap();
    fs::write(&exclude, "existing-pattern").unwrap();
    open("origin", "nested", Some(&nested)).unwrap();
    let rules = fs::read_to_string(&exclude).unwrap();
    assert_eq!(rules, "existing-pattern\n/Worktrees/Chat \\[1\\]/Source/\n");
    for args in [
        &["status", "--porcelain"][..],
        &["add", "--dry-run", "--all"][..],
    ] {
        let result = std::process::Command::new("git")
            .current_dir(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(result.status.success());
        assert!(
            result.stdout.is_empty(),
            "{}",
            String::from_utf8_lossy(&result.stdout)
        );
    }
    let ignored = root.join("Worktrees/Already ignored/Source");
    fs::write(&exclude, format!("{rules}/Worktrees/Already ignored/\n")).unwrap();
    open("origin", "ignored", Some(&ignored)).unwrap();
    assert_eq!(
        fs::read_to_string(&exclude).unwrap(),
        format!("{rules}/Worktrees/Already ignored/\n")
    );
    assert!(open("origin", "separate", None).is_err());
    open("origin", "feature/web", None).unwrap();
    assert_eq!(head(), "refs/heads/feature/web");
    let refs = list();
    for name in ["feature/web", "separate"] {
        assert!(refs["branches"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["name"] == name && b["upstream"] == "origin/feature/web"));
    }
    assert!(open("other", "feature/web", None).is_err());
    runtime
        .block_on(super::checkout_git_branch_core(
            &workspaces,
            "project".into(),
            "main".into(),
        ))
        .unwrap();
    open("origin", "feature/web", None).unwrap();
    assert_eq!(head(), "refs/heads/feature/web");
}
