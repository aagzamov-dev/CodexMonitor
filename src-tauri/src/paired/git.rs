use serde_json::{json, Value};

const CAP: usize = 196608;

// Batch untracked counts in one read-only request. Filenames are positional
// arguments (including whitespace and newlines), never shell source.
const NEW_STATS: &str = r#"git --no-optional-locks -c core.fsmonitor=false ls-files --others --exclude-standard -z |
xargs -0 sh -c 'for file do
  git --no-pager diff --no-index --no-ext-diff --no-textconv --numstat -z -- /dev/null "$file" || [ "$?" = 1 ] || exit 1
done' _"#;

async fn execute(client: &super::Client, request: Value, op: &str) -> Result<String, String> {
    output(op, client.request("command/exec", request).await?)
}

pub(super) async fn run(
    client: &super::Client,
    cwd: &str,
    op: &str,
    value: Option<&str>,
) -> Result<String, String> {
    // Porcelain status and numstat paths are relative to the repository root.
    let root;
    let cwd = if matches!(
        op,
        "create"
            | "checkout"
            | "fetch"
            | "pull"
            | "worktree"
            | "stage"
            | "unstage"
            | "stageAll"
            | "commit"
            | "push"
            | "diff"
            | "stagedDiff"
            | "newDiff"
            | "newStats"
    ) {
        root = execute(client, request(cwd, "root", None)?, "root").await?;
        root.strip_suffix('\n')
            .filter(|s| !s.is_empty())
            .ok_or("Missing Git root")?
    } else {
        cwd
    };
    if op == "worktree" {
        return create_worktree(client, cwd, value.unwrap_or_default()).await;
    }
    if matches!(op, "push" | "pull") {
        let target = execute(client, request(cwd, "target", None)?, "target").await?;
        let line = target
            .lines()
            .find(|line| !line.is_empty())
            .ok_or("Select a branch first.")?;
        let (source, tracking) = line.split_once('\t').ok_or("Missing branch information")?;
        let name = expected_branch(source, value)?;
        if op == "pull" {
            let req = request(cwd, "pull", None)?;
            let result = client.request("command/exec", req).await?;
            // Git stops before integrating divergent histories if no strategy is configured.
            if result["exitCode"] != 0
                && result["stderr"]
                    .as_str()
                    .unwrap_or_default()
                    .contains("Need to specify how to reconcile divergent branches")
            {
                return execute(
                    client,
                    git_request(
                        cwd,
                        &["pull", "--no-rebase", "--no-edit", "--autostash"],
                        true,
                        true,
                    ),
                    "pull",
                )
                .await;
            }
            return output("pull", result);
        }
        let publish = tracking == "\t";
        let destination = if publish {
            let remotes = execute(client, request(cwd, "remotes", None)?, "remotes").await?;
            let mut preferred = String::new();
            for key in [
                format!("branch.{name}.pushRemote"),
                "remote.pushDefault".into(),
            ] {
                let config = git_request(cwd, &["config", "--get", &key], false, false);
                let result = client.request("command/exec", config).await?;
                if result["exitCode"] == 1 {
                    continue;
                }
                preferred = output("config", result)?;
                break;
            }
            format!("{}\t{source}", publish_remote(&remotes, preferred.trim())?)
        } else {
            tracking.to_string()
        };
        let req = push_request(cwd, source, &destination, publish)?;
        return execute(client, req, "push").await;
    }
    execute(client, request(cwd, op, value)?, op).await
}

fn branch_name(name: &str) -> Result<&str, String> {
    if name.starts_with('-')
        || name == "HEAD"
        || name == "@"
        || !git2::Branch::name_is_valid(name).unwrap_or(false)
    {
        return Err("Invalid Git branch name.".into());
    }
    Ok(name)
}

fn expected_branch<'a>(source: &'a str, expected: Option<&str>) -> Result<&'a str, String> {
    let name = source
        .strip_prefix("refs/heads/")
        .ok_or("Missing local branch")?;
    if Some(name) != expected {
        return Err("The active branch changed. Refresh Git and try again.".into());
    }
    branch_name(name)
}

fn publish_remote<'a>(remotes: &'a str, preferred: &str) -> Result<&'a str, String> {
    let names: Vec<_> = remotes.lines().filter(|s| !s.is_empty()).collect();
    if !preferred.is_empty() {
        return names
            .into_iter()
            .find(|name| *name == preferred)
            .ok_or_else(|| "Configured push remote is unavailable.".into());
    }
    if names.contains(&"origin") {
        return Ok("origin");
    }
    match names.as_slice() {
        [only] => Ok(only),
        [] => Err("Add a remote on the paired computer before publishing.".into()),
        _ => Err("Multiple remotes found. Configure an upstream on the paired computer.".into()),
    }
}

// The destination comes only from Git on the host, never the webview.
fn push_request(
    cwd: &str,
    source: &str,
    destination: &str,
    publish: bool,
) -> Result<Value, String> {
    let (remote, branch) = destination.split_once('\t').ok_or("Missing upstream")?;
    if remote.is_empty()
        || remote.starts_with('-')
        || remote.contains(':')
        || remote.contains(char::is_whitespace)
    {
        return Err("Invalid upstream remote.".into());
    }
    for name in [source, branch] {
        branch_name(
            name.strip_prefix("refs/heads/")
                .ok_or("Expected a branch ref")?,
        )?;
    }
    let mut args = vec!["push", "--porcelain", "--no-follow-tags"];
    if publish {
        args.push("--set-upstream");
    }
    let refspec = format!("{source}:{branch}");
    args.extend(["--", remote, &refspec]);
    Ok(git_request(cwd, &args, true, true))
}

fn git_request(cwd: &str, args: &[&str], write: bool, network: bool) -> Value {
    let mut command = vec![
        "git",
        "--no-pager",
        "--literal-pathspecs",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.quotePath=false",
    ];
    if !write {
        command.push("--no-optional-locks");
    }
    command.extend_from_slice(args);
    let policy = if write {
        json!({"type":"workspaceWrite","writableRoots":[],"networkAccess":network})
    } else {
        json!({"type":"readOnly"})
    };
    json!({"command":command,"cwd":cwd,"timeoutMs":if write {60000} else {12000},"outputBytesCap":CAP,"sandboxPolicy":policy})
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorktreeOptions {
    branch: String,
    copy_agents_md: bool,
    worktrees_folder: Option<String>,
}

async fn create_worktree(client: &super::Client, cwd: &str, value: &str) -> Result<String, String> {
    let options: WorktreeOptions =
        serde_json::from_str(value).map_err(|_| "Invalid worktree options")?;
    let branch = branch_name(&options.branch)?;
    let root = std::path::Path::new(cwd);
    let folder = options
        .worktrees_folder
        .as_deref()
        .map(std::path::Path::new)
        .or_else(|| root.parent())
        .filter(|p| {
            p.is_absolute() && !p.components().any(|c| c == std::path::Component::ParentDir)
        })
        .ok_or("Choose an absolute worktree folder on the paired computer.")?;
    let repo = root.file_name().and_then(|s| s.to_str()).unwrap_or("repo");
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let slug: String = branch
        .chars()
        .take(64)
        .map(|c| if c == '/' { '-' } else { c })
        .collect();
    let allocation = folder.join(format!("{repo}-worktrees")).join(&suffix[..12]);
    let path = allocation.join(slug).to_string_lossy().into_owned();
    let refs = execute(
        client,
        git_request(
            cwd,
            &[
                "for-each-ref",
                "--format=%(refname)",
                "refs/heads",
                "refs/remotes",
            ],
            false,
            false,
        ),
        "branches",
    )
    .await?;
    let local = format!("refs/heads/{branch}");
    let remote = format!("refs/remotes/origin/{branch}");
    let mut args = vec!["worktree", "add"];
    if refs.lines().any(|r| r == local) {
        args.extend(["--", &path, branch]);
    } else {
        args.extend(["-b", branch]);
        let mut matches = refs.lines().filter(|r| {
            r.strip_prefix("refs/remotes/")
                .and_then(|v| v.split_once('/'))
                .is_some_and(|(_, name)| name == branch)
        });
        let first = matches.next();
        let base = if refs.lines().any(|r| r == remote) {
            Some(remote.as_str())
        } else if matches.next().is_none() {
            first
        } else {
            return Err(
                "Several remotes have this branch. Create a local tracking branch first.".into(),
            );
        };
        if let Some(base) = base {
            args.extend(["--track", "--", &path, base]);
        } else {
            args.extend(["--", &path]);
        }
    }
    // Sandbox writable roots can have protected entries. Give Git a fresh child
    // of its own allocation so the checkout destination starts empty.
    client
        .request(
            "fs/createDirectory",
            json!({"path":allocation,"recursive":true}),
        )
        .await?;
    let mut req = git_request(cwd, &args, true, false);
    req["sandboxPolicy"]["writableRoots"] = json!([allocation]);
    execute(client, req, "worktree").await?;
    if options.copy_agents_md {
        let mut copy = git_request(cwd, &[], true, false);
        copy["sandboxPolicy"]["writableRoots"] = json!([allocation]);
        copy["command"] = json!([
            "sh",
            "-c",
            r#"if [ -f AGENTS.md ] && [ ! -L AGENTS.md ] && [ ! -e "$1/AGENTS.md" ] && [ ! -L "$1/AGENTS.md" ]; then cp -n AGENTS.md "$1/AGENTS.md"; fi"#,
            "_",
            path
        ]);
        // Match local best-effort copying. The checkout already exists at this point.
        let _ = execute(client, copy, "copyAgents").await;
    }
    Ok(path)
}

fn request(cwd: &str, op: &str, value: Option<&str>) -> Result<Value, String> {
    let value = value.unwrap_or_default();
    if value.contains('\0') || value.len() > 65536 {
        return Err("Invalid Git argument".into());
    }
    let path = || {
        if value
            .split(['/', '\\'])
            .any(|part| matches!(part, "" | "." | ".."))
            || value.as_bytes().get(1) == Some(&b':')
        {
            return Err("Expected a repository-relative file path");
        }
        Ok(value)
    };
    let network = matches!(op, "pull" | "fetch");
    let write = network
        || matches!(
            op,
            "stage" | "unstage" | "commit" | "stageAll" | "checkout" | "create"
        );
    let args: &[&str] = match op {
        "root" => &["rev-parse", "--show-toplevel"],
        "target" => &[
            "for-each-ref",
            "--format=%(if)%(HEAD)%(then)%(refname)%09%(upstream:remotename)%09%(upstream:remoteref)%(end)",
            "refs/heads",
        ],
        "remotes" => &["remote"],
        "fetch" => &["fetch","--prune"],
        "pull" => &["pull","--autostash","--no-edit"],
        "create" => &["switch","--no-track","-c",branch_name(value)?],
        "checkout" => &["switch","--no-guess","--",branch_name(value)?],
        "status" => &[
            "status",
            "--porcelain=v1",
            "--no-renames",
            "-b",
            "-z",
            "--untracked-files=all",
        ],
        "branches" => &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
        "worktrees" => &["worktree", "list", "--porcelain"],
        "files" => &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ],
        "stats" => &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-relative",
            "--numstat",
            "-z",
            "--",
        ],
        "stagedStats" => &[
            "diff",
            "--cached",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-relative",
            "--numstat",
            "-z",
            "--",
        ],
        "newStats" => {
            let mut req = git_request(cwd, &[], false, false);
            req["command"] = json!(["sh","-c",NEW_STATS]);
            return Ok(req);
        }
        "diff" => &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--",
            path()?,
        ],
        "stagedDiff" => &[
            "diff",
            "--cached",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--",
            path()?,
        ],
        "newDiff" => &[
            "diff",
            "--no-index",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--",
            "/dev/null",
            path()?,
        ],
        "tracking" => &[
            "for-each-ref",
            "--format=%(if)%(HEAD)%(then)%(upstream:short)%09%(upstream:track)%(end)",
            "refs/heads",
        ],
        "log" => &["log", "-40", "--format=%H%x00%an%x00%ct%x00%s"],
        "stage" => &["add", "--", path()?],
        "stageAll" => &["add", "-A", "--", "."],
        "unstage" => &["reset", "-q", "--", path()?],
        "commit" if !value.trim().is_empty() => &["commit", "-m", value],
        _ => return Err("Unsupported remote Git operation".into()),
    };
    Ok(git_request(cwd, args, write, network))
}

pub(super) fn output(op: &str, result: Value) -> Result<String, String> {
    if result["exitCode"] != 0 && !(op == "newDiff" && result["exitCode"] == 1) {
        let error = result["stderr"].as_str().unwrap_or_default();
        if error.contains("not a git repository") {
            return Err("Not a git repository".into());
        }
        if op == "log" && error.contains("does not have any commits") {
            return Ok(String::new());
        }
        if op == "push" {
            return Err("Push failed. Check upstream, remote credentials and branch divergence on the paired computer.".into());
        }
        return Err(error
            .lines()
            .filter(|line| !line.starts_with("Preparing worktree"))
            .find(|line| !line.trim().is_empty() && !line.contains("://"))
            .unwrap_or("Git operation failed on this host.")
            .chars()
            .take(320)
            .collect());
    }
    let output = result["stdout"]
        .as_str()
        .ok_or("Missing remote Git output")?;
    if output.len() >= CAP {
        return Err("Remote Git output exceeds the preview limit".into());
    }
    Ok(output.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restricts_writes_and_preserves_literals() {
        for value in ["../bad", "/tmp/file", "a/../../b", ".", ""] {
            assert!(request("/repo", "stage", Some(value)).is_err());
        }
        for op in ["checkout", "exec", "commit", "push --force"] {
            assert!(request("/repo", op, None).is_err());
        }
        let req = request("/repo", "stage", Some(":(glob)*")).unwrap();
        let args = req["command"].as_array().unwrap();
        assert_eq!(
            &args[args.len() - 3..],
            &[json!("add"), json!("--"), json!(":(glob)*")]
        );
        assert!(args.contains(&json!("--literal-pathspecs")));
        assert_eq!(req["sandboxPolicy"]["networkAccess"], false);
        assert_eq!(
            push_request(
                "/repo",
                "refs/heads/main",
                "origin\trefs/heads/topic",
                false
            )
            .unwrap()["sandboxPolicy"]["networkAccess"],
            true
        );
        assert_eq!(
            request("/repo", "stats", None).unwrap()["sandboxPolicy"]["type"],
            "readOnly"
        );
    }
    #[test]
    fn push_targets_only_the_tracking_branch() {
        for target in [
            "",
            "origin\trefs/tags/tag",
            "-f\trefs/heads/main",
            "origin\trefs/heads/*",
        ] {
            assert!(push_request("/repo", "refs/heads/main", target, false).is_err());
        }
        let req = push_request(
            "/repo",
            "refs/heads/main",
            "origin\trefs/heads/other",
            false,
        )
        .unwrap();
        let argv = req["command"].as_array().unwrap();
        assert_eq!(
            &argv[argv.len() - 2..],
            &[json!("origin"), json!("refs/heads/main:refs/heads/other")]
        );
    }
    #[test]
    fn first_push_sets_exact_upstream() {
        assert!(expected_branch("refs/heads/b", Some("a")).is_err());
        assert!(expected_branch("refs/heads/b", None).is_err());
        assert_eq!(expected_branch("refs/heads/b", Some("b")).unwrap(), "b");
        assert_eq!(publish_remote("origin\nfork\n", "fork").unwrap(), "fork");
        assert!(publish_remote("origin\n", "fork").is_err());
        assert_eq!(publish_remote("backup\norigin\n", "").unwrap(), "origin");
        assert_eq!(publish_remote("sole\n", "").unwrap(), "sole");
        assert!(publish_remote("one\ntwo\n", "").is_err());
        assert!(publish_remote("", "").is_err());
        let req = push_request("/repo", "refs/heads/foo", "origin\trefs/heads/foo", true).unwrap();
        let args = req["command"].as_array().unwrap();
        assert!(args.contains(&json!("--set-upstream")));
        assert_eq!(args.last().unwrap(), "refs/heads/foo:refs/heads/foo");
    }
    #[test]
    fn branch_operations_are_literal_and_non_forcing() {
        for op in ["create", "checkout"] {
            for name in ["-f", "--detach", "../escape", "@{-1}", "HEAD", "bad name"] {
                assert!(request("/repo", op, Some(name)).is_err());
            }
            let req = request("/repo", op, Some("topic/one")).unwrap();
            assert_eq!(req["sandboxPolicy"]["networkAccess"], false);
            assert_eq!(
                req["command"].as_array().unwrap().last().unwrap(),
                "topic/one"
            );
        }
        for op in ["fetch", "pull"] {
            let req = request("/repo", op, None).unwrap();
            assert_eq!(req["sandboxPolicy"]["networkAccess"], true);
        }
    }
    #[test]
    fn only_new_file_diff_accepts_exit_one() {
        let result = json!({"exitCode":1,"stdout":"patch"});
        assert_eq!(output("newDiff", result.clone()).unwrap(), "patch");
        assert!(output("commit", result).is_err());
    }
}
