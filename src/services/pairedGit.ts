import type { BranchInfo, GitFileStatus, GitWorktreeInfo } from "@/types";

type Counts = Pick<GitFileStatus, "additions" | "deletions" | "isBinary">;
const empty = { additions: 0, deletions: 0 };

function parseStats(raw: string | unknown[], records: string[]) {
  if (Array.isArray(raw)) {
    if (raw.length !== records.length - 1) throw new Error("Incomplete Git counts");
    const counts = new Map<string, Counts>();
    raw.forEach((pair, index) => {
      if (pair === null) return;
      if (!Array.isArray(pair) || pair.length !== 2 ||
          !pair.every(value => Number.isSafeInteger(value) && value >= -1) ||
          (pair[0] === -1) !== (pair[1] === -1)) throw new Error("Invalid Git counts");
      counts.set(records[index].slice(3), pair[0] === -1
        ? { ...empty, isBinary: true }
        : { additions: pair[0], deletions: pair[1] });
    });
    return counts;
  }
  const counts = new Map<string, Counts>();
  const fields = raw.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[i]);
    if (!match) continue;
    // --no-index encodes /dev/null and the destination as separate fields.
    const path = match[3] || fields[i += 2];
    counts.set(path, match[1] === "-"
      ? { ...empty, isBinary: true }
      : { additions: Number(match[1]), deletions: Number(match[2]) });
  }
  return counts;
}

export function pairedStatus(output: string, staged: string | unknown[] = "", worktree: string | unknown[] = "", untracked?: number[]) {
  const [header, ...records] = output.split("\0");
  const branchName = header.replace(/^## (?:No commits yet on |Initial commit on )?/, "").split("...")[0];
  const stagedFiles: GitFileStatus[] = [];
  const unstagedFiles: GitFileStatus[] = [];
  const files: GitFileStatus[] = [];
  const indexCounts = parseStats(staged, records);
  const workCounts = parseStats(worktree, records);
  let nextNew = 0;
  let totalAdditions = 0;
  let totalDeletions = 0;
  for (let i = 0; i < records.length; i++) {
    const row = records[i];
    if (!row) continue;
    const [index, work] = row;
    const path = row.slice(3);
    if ("RC".includes(index) || "RC".includes(work)) i++;
    const a = indexCounts.get(path) ?? empty;
    let b: Counts = workCounts.get(path) ?? empty;
    if (work === "?" && untracked) {
      const count = untracked[nextNew++];
      if (!Number.isSafeInteger(count) || count < -1) throw new Error("Invalid untracked file count");
      b = count === -1 ? { ...empty, isBinary: true } : { additions: count, deletions: 0 };
    }
    if (index !== " " && index !== "?") stagedFiles.push({ path, status: index, ...a });
    if (work !== " ") unstagedFiles.push({ path, status: work, ...b });
    const additions = a.additions + b.additions;
    const deletions = a.deletions + b.deletions;
    files.push({ path, status: work === " " ? index : work, additions, deletions });
    totalAdditions += additions;
    totalDeletions += deletions;
  }
  if (untracked && nextNew !== untracked.length) throw new Error("Unexpected untracked file count");
  return { branchName, files, stagedFiles, unstagedFiles, totalAdditions, totalDeletions };
}

export function pairedBranches(names: string, output: string, cwd: string) {
  const branches = names.split("\n").filter(Boolean).flatMap<Omit<BranchInfo, "lastCommit">>(line => {
    const [ref, upstream, symbolic] = line.split("\t");
    if (symbolic) return [];
    if (ref.startsWith("refs/remotes/")) {
      const name = ref.slice("refs/remotes/".length);
      return [{ name, remote: name.split("/")[0] }];
    }
    return [{ name: ref.replace(/^refs\/heads\//, ""),
      ...(upstream ? { upstream: upstream.replace(/^refs\/remotes\//, "") } : {}) }];
  });
  const worktrees: GitWorktreeInfo[] = [];
  for (const row of output.split("\n\n")) {
    const path = row.match(/^worktree (.+)$/m)?.[1];
    if (!path) continue;
    const branch = row.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null;
    worktrees.push({path,branch,isCurrent:path === cwd});
  }
  return {branches,worktrees};
}

// A paired window is bound to one host. Bound the retained file lists.
const snapshots = new Map<string, ReturnType<typeof parseSnapshot>>();

function parseSnapshot(raw: string) {
  const data: unknown = JSON.parse(raw);
  if (!Array.isArray(data) || data.length !== 5) throw new Error("Invalid Git snapshot");
  const [fingerprint, status, staged, work, counts]: unknown[] = data;
  if (typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint) ||
      typeof status !== "string" || !status.startsWith("## ") || !status.endsWith("\0") ||
      (typeof staged !== "string" && !Array.isArray(staged)) ||
      (typeof work !== "string" && !Array.isArray(work)) || !Array.isArray(counts)) {
    throw new Error("Invalid Git snapshot");
  }
  return { fingerprint, result: { ...pairedStatus(status, staged, work, counts), diffVersion: fingerprint } };
}

// One paired webview belongs to a single account and host. Keep filenames in memory only.
type FileGroup = { files: string[]; bytes: number };
const directoryLists = new Map<string, { groups: Map<string, FileGroup>; paths: string[] }>();
const maxListBytes = 2 * 1024 * 1024;

async function listRemoteFiles(
  cwd: string, showInternal: boolean, run: (op: string, value?: string) => Promise<string>,
) {
  const key = JSON.stringify([cwd, showInternal]);
  const previous = directoryLists.get(key);
  const response = await run(showInternal ? "filesAllDelta" : "filesDelta",
    JSON.stringify([...(previous?.groups.keys() ?? [])]));
  // Older hosts and oversized directory manifests use the original NUL list.
  if (!response.startsWith("\0")) return response.split("\0").filter(Boolean);
  const rows: unknown = JSON.parse(response.slice(1, -1));
  const next = new Map<string, FileGroup>();
  let bytes = 0;
  let unchanged = true;
  if (!Array.isArray(rows) || rows.length > 512) throw new Error("Invalid file listing");
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 1 || row.length > 2 ||
        typeof row[0] !== "string" || !/^[0-9a-f]{64}$/.test(row[0]) || next.has(row[0])) {
      throw new Error("Invalid file listing");
    }
    let group = previous?.groups.get(row[0]);
    if (row.length === 2) {
      const files: unknown = row[1];
      if (!Array.isArray(files) || !files.every(path => typeof path === "string" &&
          path && !path.includes("\0") && !path.startsWith("/") && !path.split("/").includes(".."))) {
        throw new Error("Invalid file listing");
      }
      unchanged = false;
      group = { files, bytes: new TextEncoder().encode(files.join("\0")).length + 1 };
    }
    if (!group) throw new Error("Invalid file listing");
    bytes += group.bytes;
    if (bytes >= maxListBytes) throw new Error("File list incomplete. Open a smaller folder or retry.");
    next.set(row[0], group);
  }
  if (unchanged && previous && next.size === previous.groups.size) return previous.paths;
  const paths = Array.from(next.values()).flatMap(group => group.files).sort();
  directoryLists.delete(key);
  directoryLists.set(key, { groups: next, paths });
  if (directoryLists.size > 8) directoryLists.delete(directoryLists.keys().next().value!);
  return paths;
}

export async function pairedGit(
  command: string,
  cwd: string,
  run: (op: string, value?: string) => Promise<string>,
  args: Record<string, unknown> = {},
) {
  const path = typeof args.path === "string" ? args.path : undefined;
  switch (command) {
    case "get_git_summaries": {
      const paths: unknown = args.paths;
      if (!Array.isArray(paths) || !paths.length || paths.length > 12 ||
          !paths.every(root => typeof root === "string")) throw new Error("Invalid summary paths");
      const rows = (await run("summaries", JSON.stringify(paths))).split("\n");
      if (rows.pop() !== "" || rows.length !== paths.length) throw new Error("Incomplete Git summaries");
      return rows.flatMap((row, index) => {
        const match = /^(\d+)\t([^\p{Cc}]+)$/u.exec(row);
        if (!match || !Number.isSafeInteger(Number(match[1]))) return [];
        return [{ path: paths[index], branch: match[2], changes: Number(match[1]) }];
      });
    }
    case "get_git_summary": {
      const summary: unknown = JSON.parse(await run("summary"));
      if (!summary || typeof summary !== "object" ||
          !("branch" in summary) || typeof summary.branch !== "string" ||
          !("changes" in summary) || typeof summary.changes !== "number" ||
          !Number.isSafeInteger(summary.changes) || summary.changes < 0) {
        throw new Error("Invalid Git summary");
      }
      return { branch: summary.branch, changes: summary.changes };
    }
    case "get_git_status": {
      const previous = snapshots.get(cwd);
      const status = await run("snapshot", previous?.fingerprint);
      if ((status === "same" && previous) || status.startsWith("[")) {
        const snapshot = status === "same" && previous ? previous : parseSnapshot(status);
        snapshots.delete(cwd);
        snapshots.set(cwd, snapshot);
        if (snapshots.size > 32) snapshots.delete(snapshots.keys().next().value!);
        return snapshot.result;
      }
      // Oversized snapshots and hosts without Python use separate Git requests.
      if (!status.startsWith("## ")) throw new Error("Missing paired Git status");
      const [staged, work, added] = await Promise.all([
        /\0[^ ?\0]/.test(status) ? run("stagedStats") : "",
        /\0.[^ ?\0]/.test(status) ? run("stats") : "",
        status.includes("\0?? ") ? run("newStats") : "",
      ]);
      return pairedStatus(status, staged, work + added);
    }
    case "stage_git_file": return run("stage", path);
    case "unstage_git_file": return run("unstage", path);
    case "unstage_git_all": return run("unstageAll");
    case "stage_git_all": return run("stageAll");
    case "commit_git": return run("commit", typeof args.message === "string" ? args.message : undefined);
    case "fetch_git": return run("fetch");
    case "pull_git":
    case "push_git":
      return run(command === "pull_git" ? "pull" : "push",
        typeof args.branch === "string" ? args.branch : undefined);
    case "open_git_remote_branch":
      await run("openRemote", JSON.stringify({
        remote: args.remote, branch: args.branch, localName: args.localName, worktreePath: args.worktreePath,
      }));
      return;
    case "create_git_branch":
    case "checkout_git_branch":
      return run(command === "create_git_branch" ? "create" : "checkout",
        typeof args.name === "string" ? args.name : undefined);
    case "list_workspace_files": {
      if (!path) return listRemoteFiles(cwd, args.showInternal === true, run);
      const entries = (await run("files", path)).split("\0").filter(Boolean);
      const prefix = path + "/";
      for (const entry of entries) {
        const child = entry.slice(prefix.length).replace(/\/$/, "");
        if (!entry.startsWith(prefix) || !child || child === "." || child === ".." || child.includes("/")) {
          throw new Error("Invalid remote folder listing.");
        }
      }
      return [...new Set(entries)];
    }
    case "list_git_branches": {
      const [names, worktrees] = await Promise.all([run("branches"), run("worktrees")]);
      return pairedBranches(names, worktrees, cwd);
    }
    case "get_git_diffs": {
      if (!path) return [];
      const op = args.section === "staged" ? "stagedDiff" : args.section === "new" ? "newDiff" : "diff";
      return [{ path, diff: await run(op, path) }];
    }
    case "get_git_log": {
      const [log, tracking] = await Promise.all([run("log"), run("tracking")]);
      const entries = log.split("\n").filter(Boolean).map(row => {
        const [sha, author, time, summary] = row.split("\0");
        return { sha, author, timestamp: Number(time), summary };
      });
      const upstream = tracking.trim().split("\t")[0] || null;
      const ahead = Number(tracking.match(/ahead (\d+)/)?.[1] ?? 0);
      const behind = Number(tracking.match(/behind (\d+)/)?.[1] ?? 0);
      return { entries, total: entries.length, ahead, behind, aheadEntries: [], behindEntries: [], upstream };
    }
    case "get_git_remote": return null;
    case "list_git_roots": {
      const depth = typeof args.depth === "number" && Number.isInteger(args.depth)
        ? Math.min(6, Math.max(1, args.depth)) : 2;
      const prefix = cwd.replace(/\/+$/, "") + "/";
      let value = String(depth);
      if (typeof args.folder === "string") {
        if (!args.folder.startsWith(prefix)) throw new Error("Invalid discovery folder");
        value += ":" + args.folder.slice(prefix.length);
      }
      const roots = (await run("roots", value)).split("\0").filter(Boolean);
      for (const root of roots) {
        if (root === ".") continue;
        const parts = root.split("/");
        if (parts.length > depth || root.includes("\\") ||
            parts.some(part => !part || part === "." || part === "..")) {
          throw new Error("Invalid remote Git root");
        }
      }
      return [...new Set(roots)].sort();
    }
    default: throw new Error("This Git action is unavailable over Codex Remote.");
  }
}
