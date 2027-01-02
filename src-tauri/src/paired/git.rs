use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::read::GzDecoder;
use serde_json::{json, Value};
use std::io::Read;

use crate::shared::git_ui_core::{is_attachment_path, ATTACHMENT_PATHS, STAGE_ALL_ARGS, UNSTAGE_ALL_ARGS};

const CAP: usize = 196608;
const PATH_OUTPUT_CAP: usize = 512 * 1024;

// Bound expanded data separately from the relay frame, including on untrusted hosts.
const MAX_LIST_BYTES: usize = 2 * 1024 * 1024;
const PACK_LIST: &str = r#"if ! command -v python3 >/dev/null 2>&1; then
  shift 2
  exec "$@"
fi
exec python3 -I -B -c '
import base64, gzip, subprocess, sys
limit = int(sys.argv[1])
with subprocess.Popen(sys.argv[3:], stdout=subprocess.PIPE) as child:
    data = child.stdout.read(limit)
    if len(data) >= limit:
        child.terminate()
        sys.exit("Remote Git output exceeds the preview limit")
    if child.wait():
        sys.exit(child.returncode)
# Only the name list is versioned. Content changes do not change the tree.
if sys.argv[2] and data.endswith(b"\0"):
    import hashlib, json
    previous = set(json.loads(sys.argv[2]))
    groups = {}
    for path in data[:-1].split(b"\0"):
        groups.setdefault(path.partition(b"/")[0] if b"/" in path else b"", []).append(path)
    if len(groups) <= 512:
        rows = []
        for files in groups.values():
            version = hashlib.sha256(b"\0".join(files)).hexdigest()
            row = [version]
            if version not in previous:
                row.append([path.decode("utf-8") for path in files])
            rows.append(row)
        delta = b"\0" + json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode() + b"\0"
        if len(delta) < limit:
            data = delta
if len(data) > 8192:
    data = b"gzip:" + base64.b64encode(gzip.compress(data, compresslevel=1))
sys.stdout.buffer.write(data)
' "$@""#;

// Keep the repository root and count pass in one request. The suffix protects
// root paths that end in a newline from command substitution's newline removal.
const REPO_ROOT: &str = r#"root=$(git rev-parse --show-toplevel && printf .) || exit 1
root=${root%.}
cd "${root%?}" || exit 1
"#;
const NEW_STATS: &str = r#"if command -v python3 >/dev/null 2>&1; then
  exec python3 -I -B -c "$1" "$2" "$3" "$4"
fi
(git --no-optional-locks -c core.fsmonitor=false ls-files --others --exclude-standard -z -- "$3" "$4" || printf '\0') |
xargs -0 sh -c 'for file do
  [ -n "$file" ] || exit 1
  case "$file" in */) continue ;; esac
  git --no-pager diff --no-index --no-ext-diff --no-textconv --numstat -z -- /dev/null "$file" || [ "$?" = 1 ] || exit 1
done' _"#;

const STATUS: &str = r#"exclude_file=$1
exclude_contents=$2
prefix=$3
shift 3
git --no-optional-locks -c core.fsmonitor=false status --branch --no-renames -z --untracked-files=no "$@" || exit 1
(git --no-optional-locks -c core.fsmonitor=false ls-files --others --exclude-standard -z -- "$exclude_file" "$exclude_contents" || printf '\0') |
xargs -0 sh -c 'prefix=$1
shift
for file do
  [ -n "$file" ] || exit 1
  printf "%s%s\0" "$prefix" "$file"
done' _ "$prefix""#;

const SNAPSHOT: &str = r#"if command -v python3 >/dev/null 2>&1; then
  exec python3 -I -B -c "$1" "$2" "$3" "$4" "$5"
fi
set -- "$3" "$4" '?? ' --porcelain=v1
"#;

// Match Git's numstat output for additions without starting Git for each path.
const COUNT_NEW_FILES: &str = include_str!("count_untracked.py");

// A chat can point at a parent folder containing several independent repositories.
const LIST_FILES: &str = r#"folder=$1
shift
if [ -z "$folder" ] && git -c core.fsmonitor=false rev-parse --is-inside-work-tree 2>/dev/null | grep -qx true; then
  exec "$@"
fi
# List only one level outside Git. Never follow directory symlinks.
dir=.
rest=$folder
while [ -n "$rest" ]; do
  part=${rest%%/*}
  dir="$dir/$part"
  if [ -L "$dir" ] || [ ! -d "$dir" ]; then echo "Folder no longer available." >&2; exit 1; fi
  [ "$rest" = "$part" ] && break
  rest=${rest#*/}
done
if [ ! -r "$dir" ] || [ ! -x "$dir" ]; then echo "Cannot read this folder." >&2; exit 1; fi
for item in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do
  [ -L "$item" ] && continue
  case "${item##*/}" in .git|node_modules|dist|target|release-artifacts) continue ;; esac
  if [ -d "$item" ]; then printf '%s/\0' "${item#./}"
  elif [ -f "$item" ]; then printf '%s\0' "${item#./}"
  fi
done"#;

const LIST_ROOTS: &str = r#"set -f
folder=$2
while [ -n "$folder" ]; do
  part=${folder%%/*}
  [ ! -L "./$part" ] || exit 0
  cd -P "./$part" 2>/dev/null || exit 0
  [ "$folder" = "$part" ] && break
  folder=${folder#*/}
done
set +f
[ -r . ] && [ -x . ] || { echo "Cannot scan project" >&2; exit 1; }
count=0
scan() {
  if [ ! -L "$1/.git" ] && { [ -d "$1/.git" ] || [ -f "$1/.git" ]; } &&
     prefix=$(git --no-optional-locks -C "$1" rev-parse --show-prefix 2>/dev/null) && [ -z "$prefix" ]; then
    printf '%s\0' "${1#./}"
    count=$((count + 1))
    [ "$count" -lt 200 ] || exit 0
  fi
  [ "$2" -gt 0 ] || return 0
  for item in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    [ ! -L "$item" ] && [ -d "$item" ] || continue
    case "${item##*/}" in .git|[Ww][Oo][Rr][Kk][Tt][Rr][Ee][Ee][Ss]|node_modules|dist|target|release-artifacts) continue ;; esac
    scan "$item" "$(($2 - 1))"
  done
}
scan . "$1""#;

// Porcelain without -z quotes newlines in filenames. Keep file paths on the PC,
// and only accept a count if Git completed successfully for that exact root.
const SUMMARIES: &str = r#"exclude_file=$1
exclude_contents=$2
shift 2
for folder do
  if [ ! -e "$folder/.git" ]; then printf '%s\n' -; continue; fi
  { git --no-optional-locks -c core.fsmonitor=false -C "$folder" status --porcelain=v2 \
      --branch --no-ahead-behind --untracked-files=no --no-renames 2>/dev/null || exit 1
    printf '%s\n' untracked
    git --no-optional-locks -c core.fsmonitor=false -C "$folder" ls-files --others --exclude-standard -- \
      "$exclude_file" "$exclude_contents" 2>/dev/null && printf '\001\n'; } |
    awk '/^\001$/ {ok=1; next}
         files {changes++; next}
         /^untracked$/ {files=1; next}
         /^# branch.head / {branch=substr($0,15)}
         /^[12u] / {changes++}
         END {if (ok && branch!="") printf "%d\t%s\n", changes, branch; else print "-"}'
done"#;

fn path_output(op: &str) -> bool {
    matches!(
        op,
        "roots" | "files" | "filesDelta" | "filesAllDelta" | "status" | "stats" | "stagedStats" | "newStats"
    )
}

fn output_cap(op: &str) -> usize {
    if path_output(op) || op == "snapshot" {
        PATH_OUTPUT_CAP
    } else {
        CAP
    }
}

fn pack_paths(request: &mut Value, op: &str, value: Option<&str>) -> Result<(), String> {
    if path_output(op) {
        let previous = if matches!(op, "filesDelta" | "filesAllDelta") {
            value.unwrap_or("[]")
        } else {
            ""
        };
        let argv = request["command"]
            .as_array_mut()
            .ok_or("Missing Git command")?;
        argv.splice(
            ..0,
            [
                json!("sh"),
                json!("-c"),
                json!(PACK_LIST),
                json!("_"),
                json!(MAX_LIST_BYTES.to_string()),
                json!(previous),
            ],
        );
    }
    Ok(())
}

async fn execute(client: &super::Client, request: Value, op: &str) -> Result<String, String> {
    output(op, client.request("command/exec", request).await?)
}

fn checked_root<'a>(cwd: &str, output: &'a str, exact: bool) -> Result<&'a str, String> {
    let root = output
        .strip_suffix('\n')
        .filter(|s| !s.is_empty())
        .ok_or("Missing Git root")?;
    if exact && root != cwd {
        return Err("The selected Git repository is no longer at this path.".into());
    }
    Ok(root)
}

pub(super) async fn run(
    client: &super::Client,
    cwd: &str,
    op: &str,
    value: Option<&str>,
    exact_root: bool,
) -> Result<String, String> {
    // Porcelain status and numstat paths are relative to the repository root.
    let root;
    let cwd = if matches!(
        op,
        "create"
            | "openRemote"
            | "checkout"
            | "fetch"
            | "pull"
            | "worktree"
            | "stage"
            | "unstage"
            | "unstageAll"
            | "stageAll"
            | "commit"
            | "push"
            | "diff"
            | "stagedDiff"
            | "newDiff"
    ) {
        root = execute(client, request(cwd, "root", None)?, "root").await?;
        checked_root(cwd, &root, exact_root)?
    } else {
        cwd
    };
    if op == "openRemote" {
        let req = remote_branch_request(cwd, value.unwrap_or_default())?;
        if let Some(parent) = req["sandboxPolicy"]["writableRoots"][0].as_str() {
            let mut check = git_request(cwd, &[], false, false);
            check["command"] = json!(["sh", "-c",
                r#"[ ! -L "$1" ] && [ ! -L "${1%/*}" ] || { echo 'Worktree path contains a symbolic link.' >&2; exit 1; }"#,
                "_", parent]);
            execute(client, check, "checkWorktreePath").await?;
            client.request("fs/createDirectory", json!({"path":parent,"recursive":true})).await?;
        }
        return execute(client, req, op).await;
    }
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
    let mut req = request(cwd, op, value)?;
    if exact_root {
        // Check in the same round trip, including status reads and staging.
        let argv = req["command"].as_array_mut().ok_or("Missing Git command")?;
        argv.splice(..0, [json!("sh"), json!("-c"), json!(r#"test -e .git || { echo 'Selected Git repository is missing' >&2; exit 1; }; exec "$@""#), json!("_")]);
    }
    pack_paths(&mut req, op, value)?;
    let result = execute(client, req, op).await?;
    if op == "summary" {
        return Ok(crate::shared::git_ui_core::parse_git_summary(result.as_bytes())?.to_string());
    }
    Ok(result)
}

// Ref names and paths are positional arguments, never interpolated into the script.
const OPEN_REMOTE: &str = r#"set -eu
fail() { echo "$1" >&2; exit 1; }
remote=$1
ref=refs/remotes/$1/$2
localref=refs/heads/$3
git remote | grep -Fxq -- "$remote" || fail 'Unknown Git remote.'
git show-ref --verify --quiet "$ref" || fail 'Remote branch missing. Fetch and try again.'
if git symbolic-ref -q "$ref" >/dev/null; then fail 'Select a branch, not a symbolic ref.'; fi
if [ -n "$4" ]; then
  [ ! -e "$4" ] && [ ! -L "$4" ] || fail 'Worktree path already exists.'
  parent=${4%/*}
  [ ! -L "$parent" ] && [ ! -L "${parent%/*}" ] || fail 'Worktree folder must not be a symbolic link.'
  git worktree add --track -b "$3" -- "$4" "$ref"
  case "$4" in
    "$PWD"/Worktrees/*)
      relative=${4#"$PWD"/}
      if ! git check-ignore -q -- "$relative"; then
        exclude=$(git rev-parse --git-path info/exclude)
        [ ! -L "${exclude%/*}" ] && [ ! -L "$exclude" ] || fail 'Worktree created. Refusing to write to a symlinked Git exclude file.'
        mkdir -p -- "${exclude%/*}"
        escaped=$(printf '%s' "$relative" | sed 's/[][?*\\]/\\&/g')
        printf '\n/%s/\n' "$escaped" >> "$exclude"
      fi ;;
  esac
  exit 0
fi
changes=$(git --no-optional-locks -c core.fsmonitor=false status --porcelain --untracked-files=normal --ignore-submodules=none)
[ -z "$changes" ] || fail 'Commit or stash changes first, or open a new worktree.'
if git show-ref --verify --quiet "$localref"; then
  if git symbolic-ref -q "$localref" >/dev/null; then fail 'Select a local branch, not a symbolic ref.'; fi
  upstream=$(git for-each-ref --format='%(upstream)' "$localref")
  [ "$upstream" = "$ref" ] || fail 'Local branch tracks a different source. Choose another name.'
  exec git switch --no-overwrite-ignore --no-guess -- "$3"
fi
exec git switch --no-overwrite-ignore --track -c "$3" -- "$ref"
"#;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteBranchOptions {
    remote: String,
    branch: String,
    local_name: String,
    worktree_path: Option<String>,
}

fn remote_branch_request(cwd: &str, value: &str) -> Result<Value, String> {
    let options: RemoteBranchOptions =
        serde_json::from_str(value).map_err(|_| "Invalid remote branch options")?;
    let mut req = git_request(cwd, &[], true, false);
    if let Some(path) = &options.worktree_path {
        let folder = std::path::Path::new(path);
        if !folder.is_absolute() || path.chars().any(char::is_control)
            || path.split('/').skip(1).any(|part| matches!(part, "." | ".." | ".git" | ""))
        {
            return Err("Invalid worktree path".into());
        }
        let parent = folder.parent().filter(|p| p.parent().is_some_and(|root| root.ends_with("Worktrees")))
            .ok_or("Select a worktree folder")?;
        req["sandboxPolicy"]["writableRoots"] = json!([parent]);
    }
    req["command"] = json!(["sh", "-c", OPEN_REMOTE, "_",
        branch_name(&options.remote)?, branch_name(&options.branch)?,
        branch_name(&options.local_name)?, options.worktree_path.unwrap_or_default()]);
    Ok(req)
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
            "stage" | "unstage" | "unstageAll" | "commit" | "stageAll" | "checkout" | "create"
        );
    let literal;
    let args: &[&str] = match op {
        "summary" | "status" => {
            let mut req = git_request(cwd, &[], false, false);
            let (prefix, options): (&str, &[&str]) = if op == "summary" {
                ("? ", &["--porcelain=v2", "--no-ahead-behind"])
            } else {
                ("?? ", &["--porcelain=v1"])
            };
            let script = format!("{REPO_ROOT}{STATUS}");
            let mut command = vec!["sh", "-c", script.as_str(), "_",
                ATTACHMENT_PATHS[0], ATTACHMENT_PATHS[1], prefix];
            command.extend_from_slice(options);
            req["command"] = json!(command);
            req["outputBytesCap"] = json!(output_cap(op));
            return Ok(req);
        }
        "summaries" => {
            let paths: Vec<String> = serde_json::from_str(value).map_err(|_| "Invalid Git roots")?;
            if !(1..=12).contains(&paths.len())
                || paths.iter().any(|path| {
                    !path.starts_with('/')
                        || path.chars().any(char::is_control)
                        || path.split('/').any(|part| matches!(part, "." | ".."))
                })
            {
                return Err("Expected up to 12 absolute Git roots".into());
            }
            let mut req = git_request(cwd, &[], false, false);
            let mut command = vec!["sh", "-c", SUMMARIES, "_", ATTACHMENT_PATHS[0], ATTACHMENT_PATHS[1]];
            command.extend(paths.iter().map(String::as_str));
            req["command"] = json!(command);
            return Ok(req);
        }
        "roots" => {
            let (depth, folder) = value.split_once(':').unwrap_or((value, ""));
            if !matches!(depth, "1" | "2" | "3" | "4" | "5" | "6") ||
                (!folder.is_empty() && folder.split('/').any(|part| matches!(part, "" | "." | ".."))) {
                return Err("Invalid Git discovery scope".into());
            }
            let mut req = git_request(cwd, &[], false, false);
            req["command"] = json!(["sh", "-c", LIST_ROOTS, "_", depth, folder]);
            req["outputBytesCap"] = json!(PATH_OUTPUT_CAP);
            return Ok(req);
        }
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
        "snapshot" => {
            if !value.is_empty() && (value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit())) {
                return Err("Invalid Git snapshot fingerprint".into());
            }
            let mut req = git_request(cwd, &[], false, false);
            req["command"] = json!([
                "sh", "-c", format!("{REPO_ROOT}{SNAPSHOT}{STATUS}"), "_",
                COUNT_NEW_FILES, MAX_LIST_BYTES.to_string(),
                ATTACHMENT_PATHS[0], ATTACHMENT_PATHS[1], value
            ]);
            req["outputBytesCap"] = json!(PATH_OUTPUT_CAP);
            return Ok(req);
        }
        "branches" => &["for-each-ref", "--format=%(refname)%09%(upstream)%09%(symref)", "refs/heads", "refs/remotes"],
        "worktrees" => &["worktree", "list", "--porcelain"],
        "filesDelta" => &[
            "--no-literal-pathspecs", "ls-files", "-z", "--cached", "--others",
            "--exclude-standard", "--", ATTACHMENT_PATHS[0], ATTACHMENT_PATHS[1],
        ],
        "filesAllDelta" | "files" => &[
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
            req["command"] = json!([
                "sh",
                "-c",
                format!("{REPO_ROOT}{NEW_STATS}"),
                "_",
                COUNT_NEW_FILES,
                MAX_LIST_BYTES.to_string(),
                ATTACHMENT_PATHS[0],
                ATTACHMENT_PATHS[1]
            ]);
            req["outputBytesCap"] = json!(PATH_OUTPUT_CAP);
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
        "newDiff" if is_attachment_path(path()?.as_bytes()) => {
            return Err("New attachment files are excluded from Git diffs".into());
        }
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
        "stage" if is_attachment_path(path()?.as_bytes()) => &["add", "-u", "--", path()?],
        "stage" => {
            literal = format!(":(literal){}", path()?);
            &["--no-literal-pathspecs", "add", "--", &literal, ATTACHMENT_PATHS[0], ATTACHMENT_PATHS[1]]
        }
        "stageAll" => STAGE_ALL_ARGS,
        "unstage" => &["reset", "-q", "--", path()?],
        "unstageAll" => UNSTAGE_ALL_ARGS,
        "commit" if !value.trim().is_empty() => &["commit", "-m", value],
        _ => return Err("Unsupported remote Git operation".into()),
    };
    let mut req = git_request(cwd, args, write, network);
    if matches!(op, "files" | "filesDelta" | "filesAllDelta") {
        let folder = if op != "files" || value.is_empty() { "" } else { path()? };
        if folder.split('/').any(|part| part == ".git") {
            return Err("Git metadata is not a project folder".into());
        }
        let argv = req["command"].as_array_mut().unwrap();
        argv.splice(
            ..0,
            [
                json!("sh"),
                json!("-c"),
                json!(LIST_FILES),
                json!("_"),
                json!(folder),
            ],
        );
    }
    if op == "unstageAll" {
        // Keep the conflict check and reset in one relay request.
        let guard = r#"unmerged=$(git -c core.fsmonitor=false ls-files -u) || exit 1
if [ -n "$unmerged" ]; then
  echo "Resolve merge conflicts before unstaging all files." >&2
  exit 1
fi
exec "$@""#;
        let mut command = vec![json!("sh"), json!("-c"), json!(guard), json!("unstage")];
        command.extend_from_slice(req["command"].as_array().unwrap());
        req["command"] = Value::Array(command);
    }
    req["outputBytesCap"] = json!(output_cap(op));
    Ok(req)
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
    let limit_error = if matches!(op, "files" | "filesDelta" | "filesAllDelta") {
        "File list incomplete. Open a smaller folder or retry."
    } else {
        "Remote Git output exceeds the preview limit"
    };
    if output.len() >= output_cap(op) {
        return Err(limit_error.into());
    }
    if !path_output(op) && op != "snapshot" {
        return Ok(output.to_owned());
    }
    let rows = if let Some(encoded) = output.strip_prefix("gzip:") {
        let invalid = "Incomplete compressed Git response";
        let bytes = STANDARD.decode(encoded).map_err(|_| invalid)?;
        let mut data = Vec::new();
        GzDecoder::new(bytes.as_slice())
            .take(MAX_LIST_BYTES as u64)
            .read_to_end(&mut data)
            .map_err(|_| invalid)?;
        if data.len() >= MAX_LIST_BYTES {
            return Err(limit_error.into());
        }
        String::from_utf8(data).map_err(|_| "Invalid UTF-8 in Git paths")?
    } else {
        output.to_owned()
    };
    if op == "snapshot" && (rows == "same" || rows.starts_with('[')) {
        return Ok(rows);
    }
    if !rows.is_empty() && !rows.ends_with('\0') {
        return Err(limit_error.into());
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn file_refresh_reuses_unchanged_folders_and_skips_private_paths() {
        use std::{fs, process::Command};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git2::Repository::init(root).unwrap();
        for name in ["app/a", "web/b", "app/.codex-attachments/private"] {
            fs::create_dir_all(root.join(name).parent().unwrap()).unwrap();
            fs::write(root.join(name), "").unwrap();
        }
        let run = |op: &str, hashes: &str| {
            let mut req = request(root.to_str().unwrap(), op, Some(hashes)).unwrap();
            pack_paths(&mut req, op, Some(hashes)).unwrap();
            let args: Vec<String> = serde_json::from_value(req["command"].clone()).unwrap();
            let result = Command::new(&args[0]).args(&args[1..]).current_dir(root).output().unwrap();
            assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
            let text = String::from_utf8(result.stdout).unwrap();
            serde_json::from_str::<Vec<Value>>(text.trim_matches('\0')).unwrap()
        };
        let rows = run("filesDelta", "[]");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0][1], json!(["app/a"]));
        let hashes = json!([rows[0][0], rows[1][0]]).to_string();
        fs::write(root.join("web/c"), "").unwrap();
        let updated = run("filesDelta", &hashes);
        assert_eq!(updated[0], json!([rows[0][0]]));
        assert_eq!(updated[1][1], json!(["web/b", "web/c"]));
        assert!(run("filesAllDelta", "[]")[0].to_string().contains("private"));
    }

    #[test]
    fn remote_branch_arguments_are_literal_and_scoped() {
        let options = json!({"remote":"origin","branch":"feature/x","localName":"review",
            "worktreePath":"/project/Worktrees/chat/repo"});
        let req = remote_branch_request("/project/repo", &options.to_string()).unwrap();
        assert_eq!(req["command"][5], "feature/x");
        assert_eq!(req["sandboxPolicy"]["networkAccess"], false);
        assert_eq!(req["sandboxPolicy"]["writableRoots"], json!(["/project/Worktrees/chat"]));
        for (key, value) in [("localName","-B"), ("remote","../x"), ("branch","x..y"),
            ("worktreePath","/foo/../bar"), ("worktreePath","relative")] {
            let mut bad = options.clone();
            bad[key] = json!(value);
            assert!(remote_branch_request("/project/repo", &bad.to_string()).is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn batches_read_only_git_summaries_and_preserves_missing_slots() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let first = root.join("one \"$(touch injected)\"");
        let second = root.join("two");
        git2::Repository::init(&first).unwrap().set_head("refs/heads/topic/one").unwrap();
        git2::Repository::init(&second).unwrap();
        std::fs::write(first.join("untracked\nfile"), "change").unwrap();
        std::fs::create_dir(first.join("new")).unwrap();
        std::fs::write(first.join("new/a"), "a").unwrap();
        std::fs::write(first.join("new/b"), "b").unwrap();
        std::fs::create_dir(first.join("new/.codex-attachments")).unwrap();
        std::fs::write(first.join("new/.codex-attachments/private.txt"), "private").unwrap();
        let paths = json!([first, root.join("missing"), second]).to_string();
        let req = request(root.to_str().unwrap(), "summaries", Some(&paths)).unwrap();
        assert_eq!(req["sandboxPolicy"]["type"], "readOnly");
        let argv: Vec<String> = serde_json::from_value(req["command"].clone()).unwrap();
        let result = std::process::Command::new(&argv[0])
            .args(&argv[1..])
            .current_dir(root)
            .output()
            .unwrap();
        assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
        assert!(!root.join("injected").exists());
        let stdout = String::from_utf8(result.stdout).unwrap();
        assert!(stdout.starts_with("3\ttopic/one\n"));
        assert!(stdout.lines().last().unwrap().starts_with("0\t"));
        assert_eq!(stdout.lines().count(), 3);
        assert_eq!(stdout.lines().nth(1), Some("-"));
        for invalid in [json!(["/repo/../bad"]), json!(["relative"]), json!(vec!["/repo";13]), json!([])] {
            assert!(request("/repo","summaries", Some(&invalid.to_string())).is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn discovers_git_roots_in_one_remote_command() {
        use std::{fs, os::unix::fs::symlink, process::Command};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for marker in [
            ".git",
            "child/.git",
            "child/sub/deep/.git",
            "Worktrees/chat/foo/.git",
            "target/gen/.git",
        ] {
            fs::create_dir_all(root.join(marker)).unwrap();
        }
        for folder in [".", "child", "child/sub", "Worktrees/chat/foo", "child/sub/deep"] {
            git2::Repository::init(root.join(folder)).unwrap();
        }
        fs::create_dir_all(root.join("broken/.git")).unwrap();
        fs::create_dir_all(root.join("stale")).unwrap();
        fs::write(root.join("stale/.git"), "gitdir: missing").unwrap();
        symlink(root.join("child"), root.join("link")).unwrap();
        let scan = |value| {
            let req = request(root.to_str().unwrap(), "roots", Some(value)).unwrap();
            assert_eq!(req["sandboxPolicy"]["type"], "readOnly");
            let args: Vec<String> = serde_json::from_value(req["command"].clone()).unwrap();
            let out = Command::new(&args[0])
                .args(&args[1..])
                .current_dir(root)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            String::from_utf8(out.stdout).unwrap()
        };
        assert_eq!(scan("2"), ".\0child\0child/sub\0");
        assert_eq!(scan("1:Worktrees/chat"), "foo\0");
        assert_eq!(scan("1:Worktrees/missing"), "");
    }

    #[cfg(unix)]
    #[test]
    fn files_lists_non_git_parent_without_following_links() {
        use std::{fs, os::unix::fs::symlink, process::Command};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("nested/.git")).unwrap();
        fs::write(root.join("nested/.git/config"), "").unwrap();
        fs::write(root.join("nested/a b"), "").unwrap();
        fs::write(root.join("notes.txt"), "").unwrap();
        symlink(root.join("nested"), root.join("link")).unwrap();
        let req = request(root.to_str().unwrap(), "files", None).unwrap();
        assert_eq!(req["sandboxPolicy"]["type"], "readOnly");
        let args: Vec<String> = serde_json::from_value(req["command"].clone()).unwrap();
        let out = Command::new(&args[0])
            .args(&args[1..])
            .current_dir(root)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let paths = String::from_utf8(out.stdout).unwrap();
        let mut rows: Vec<_> = paths
            .split_terminator('\0')
            .map(|s| s.trim_start_matches("./"))
            .collect();
        rows.sort();
        assert_eq!(rows, ["nested/", "notes.txt"]);
        let list = |folder: &str| {
            let req = request(root.to_str().unwrap(), "files", Some(folder)).unwrap();
            let args: Vec<String> = serde_json::from_value(req["command"].clone()).unwrap();
            Command::new(&args[0])
                .args(&args[1..])
                .current_dir(root)
                .output()
                .unwrap()
        };
        let children = list("nested");
        assert!(children.status.success());
        assert_eq!(children.stdout, b"nested/a b\0");
        assert!(!list("link").status.success());
        assert!(request("/repo", "files", Some("../outside")).is_err());
        assert!(output("files", json!({"exitCode":0,"stdout":"cut"})).is_err());
    }

    #[test]
    fn scoped_target_does_not_fall_back_to_parent() {
        assert!(checked_root("/a/b", "/a\n", true).is_err());
        assert_eq!(checked_root("/a/b", "/a\n", false).unwrap(), "/a");
        assert_eq!(checked_root("/a/b", "/a/b\n", true).unwrap(), "/a/b");
    }

    #[test]
    fn unstage_all_uses_an_index_only_git_command() {
        let req = request("/repo", "unstageAll", None).unwrap();
        assert_eq!(req["sandboxPolicy"]["type"], "workspaceWrite");
        assert_eq!(req["sandboxPolicy"]["networkAccess"], false);
        let args = req["command"].as_array().unwrap();
        assert_eq!(
            &args[args.len() - 6..],
            &[
                json!("--no-literal-pathspecs"),
                json!("reset"),
                json!("-q"),
                json!("--no-refresh"),
                json!("--"),
                json!(":/"),
            ]
        );
    }

    #[test]
    fn snapshot_is_read_only_and_only_accepts_fingerprints() {
        let fingerprint = "a".repeat(64);
        let req = request("/repo", "snapshot", Some(&fingerprint)).unwrap();
        assert_eq!(req["sandboxPolicy"]["type"], "readOnly");
        assert_eq!(
            req["command"].as_array().unwrap().last().unwrap(),
            &fingerprint
        );
        assert!(request("/repo", "snapshot", Some("--help")).is_err());
        assert_eq!(
            output("snapshot", json!({"exitCode":0,"stdout":"same"})).unwrap(),
            "same"
        );
    }

    #[test]
    fn compressed_status_requires_a_complete_stream() {
        let wire = "gzip:H4sIAAAAAAAA/7O3V0hPzUstSixJTdErqShhAADy7syLEQAAAA==";
        let response = |data: &str| json!({"exitCode":0,"stdout":data});
        assert_eq!(
            output("status", response(wire)).unwrap(),
            "?? generated.txt\0"
        );
        assert!(output("status", response(&wire[..wire.len() - 4])).is_err());
        assert_eq!(output("diff", response(wire)).unwrap(), wire);
    }

    #[test]
    fn status_and_stats_accept_ten_thousand_paths_and_reject_truncation() {
        for op in ["status", "stats", "stagedStats", "newStats"] {
            let mut rows = if op == "status" {
                "## main\0".to_string()
            } else {
                String::new()
            };
            for index in 0..10_000 {
                let path = format!("generated/nested/artifact-{index:05}.txt");
                let prefix = match op {
                    "status" => "?? ",
                    _ => "1\t0\t",
                };
                rows.push_str(prefix);
                rows.push_str(&path);
                rows.push('\0');
            }
            let req = request("/repo", op, None).unwrap();
            let cap = req["outputBytesCap"].as_u64().unwrap() as usize;
            assert!(rows.len() < cap, "{op} must fit within the requested cap");
            assert!(output(op, json!({"exitCode":0,"stdout":rows})).is_ok());
            assert!(output(op, json!({"exitCode":0,"stdout":"incomplete"})).is_err());
            let mut clipped = "a".repeat(cap - 1);
            clipped.push('\0');
            assert!(output(op, json!({"exitCode":0,"stdout":clipped})).is_err());
        }
        assert_eq!(
            request("/repo", "diff", Some("a")).unwrap()["outputBytesCap"],
            CAP
        );
    }

    #[cfg(unix)]
    #[test]
    fn new_stats_match_git_without_changing_the_index() {
        use std::{fs, os::unix::fs::symlink, path::PathBuf, process::Command};

        struct TempRepo(PathBuf);
        impl Drop for TempRepo {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }

        let repo =
            TempRepo(std::env::temp_dir().join(format!("paired-git-{}\n", uuid::Uuid::new_v4())));
        fs::create_dir(&repo.0).unwrap();
        let git = |args: &[&str]| {
            Command::new("git")
                .args(args)
                .current_dir(&repo.0)
                .output()
                .unwrap()
        };
        assert!(git(&["init", "-q"]).status.success());
        fs::write(repo.0.join(".gitignore"), b"ignored\n").unwrap();
        fs::write(
            repo.0.join(".gitattributes"),
            b"forced-text diff\nforced-binary -diff\ncustom diff=custom\nlink -diff\nencoded working-tree-encoding=UTF-16LE\n",
        )
        .unwrap();
        assert!(git(&["config", "diff.other.binary", "auto"])
            .status
            .success());
        assert!(git(&["config", "diff.custom.binary", "true"])
            .status
            .success());
        assert!(git(&["config", "core.bigFileThreshold", "8192"])
            .status
            .success());
        assert!(git(&["add", "--", ".gitignore", ".gitattributes"])
            .status
            .success());
        let index = fs::read(repo.0.join(".git/index")).unwrap();
        let fixtures: &[(&str, &[u8])] = &[
            ("-n", b"first\nsecond"),
            ("space \t\n é", b"newline\r\n"),
            ("empty", b""),
            ("binary", b"data\0more data"),
            ("forced-text", b"data\0more data"),
            ("forced-binary", b"plain text"),
            ("custom", b"plain text"),
            ("encoded", b"a\0\n\0b\0"),
        ];
        for (path, content) in fixtures {
            fs::write(repo.0.join(path), content).unwrap();
        }
        fs::write(repo.0.join("ignored"), b"ignore me\n").unwrap();
        fs::write(
            repo.0.join("late-nul"),
            [vec![b'a'; 8_000], vec![0, b'\n']].concat(),
        )
        .unwrap();
        fs::create_dir(repo.0.join("subdir")).unwrap();
        fs::write(repo.0.join("subdir/over-threshold"), vec![b'a'; 8_193]).unwrap();
        symlink("nonexistent\nlink target", repo.0.join("link")).unwrap();
        let mut paths: Vec<_> = fixtures.iter().map(|(path, _)| *path).collect();
        paths.extend(["late-nul", "link", "subdir/over-threshold"]);
        paths.sort_unstable();
        let mut expected = Vec::new();
        for path in paths {
            let result = git(&[
                "diff",
                "--no-index",
                "--no-ext-diff",
                "--no-textconv",
                "--numstat",
                "-z",
                "--",
                "/dev/null",
                path,
            ]);
            assert_eq!(result.status.code(), Some(1));
            expected.extend(result.stdout);
        }
        let subdir = repo.0.join("subdir");
        let req = request(subdir.to_str().unwrap(), "newStats", None).unwrap();
        let argv = req["command"].as_array().unwrap();
        let result = Command::new(argv[0].as_str().unwrap())
            .args(argv[1..].iter().map(|arg| arg.as_str().unwrap()))
            .current_dir(&subdir)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let normalize = |rows: &[u8]| {
            let prefix = b"\0/dev/null\0";
            let mut normalized = Vec::new();
            let mut rest = rows;
            while let Some(position) = rest.windows(prefix.len()).position(|part| part == prefix) {
                normalized.extend_from_slice(&rest[..position]);
                rest = &rest[position + prefix.len()..];
            }
            normalized.extend_from_slice(rest);
            normalized
        };
        assert_eq!(normalize(&result.stdout), normalize(&expected));
        assert_eq!(fs::read(repo.0.join(".git/index")).unwrap(), index);
    }

    #[cfg(unix)]
    #[test]
    fn paired_git_keeps_new_attachments_out_of_status_diffs_and_bulk_staging() {
        use std::{fs, process::Command};

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let repo = git2::Repository::init(root).unwrap();
        let attachment = std::path::Path::new("nested/.codex-attachments/tracked.txt");
        fs::create_dir_all(root.join(attachment.parent().unwrap())).unwrap();
        fs::write(root.join(attachment), "staged attachment").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(attachment).unwrap();
        index.write().unwrap();
        let staged_id = index.get_path(attachment, 0).unwrap().id;
        fs::write(root.join(attachment), "working attachment").unwrap();
        fs::write(root.join("nested/.codex-attachments/private.txt"), "secret").unwrap();
        fs::write(root.join("nested/ordinary\nfile.txt"), "ordinary\n").unwrap();

        let run = |op| {
            let req = request(root.to_str().unwrap(), op, None).unwrap();
            let argv: Vec<String> = serde_json::from_value(req["command"].clone()).unwrap();
            let result = Command::new(&argv[0])
                .args(&argv[1..])
                .current_dir(root)
                .output()
                .unwrap();
            assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
            String::from_utf8(result.stdout).unwrap()
        };
        let status = run("status");
        assert!(!status.contains("private.txt"));
        assert!(status.contains("?? nested/ordinary\nfile.txt\0"));
        assert!(status.contains("AM nested/.codex-attachments/tracked.txt\0"));
        assert_eq!(
            crate::shared::git_ui_core::parse_git_summary(run("summary").as_bytes()).unwrap()["changes"],
            2
        );
        assert!(request(
            root.to_str().unwrap(),
            "newDiff",
            Some("nested/.codex-attachments/private.txt")
        )
        .is_err());

        run("stageAll");
        index.read(true).unwrap();
        assert_eq!(index.len(), 2);
        assert_eq!(index.get_path(attachment, 0).unwrap().id, staged_id);
        assert!(index.get_path(std::path::Path::new("nested/ordinary\nfile.txt"), 0).is_some());
        assert_eq!(fs::read_to_string(root.join(attachment)).unwrap(), "working attachment");
        assert_eq!(fs::read_to_string(root.join("nested/.codex-attachments/private.txt")).unwrap(), "secret");
    }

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
            &args[args.len() - 6..args.len() - 2],
            &[json!("--no-literal-pathspecs"), json!("add"), json!("--"), json!(":(literal):(glob)*")]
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
