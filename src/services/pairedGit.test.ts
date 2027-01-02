import { expect, it } from "vitest";
import { pairedStatus, pairedBranches, pairedGit } from "./pairedGit";

it("keeps index and working-tree edits distinct on a paired PC", () => {
  const status = pairedStatus("## feature...origin/feature\0MM hello world\0?? new\0R  next\0previous\0");
  expect(status.branchName).toBe("feature");
  expect(status.stagedFiles.map(f => f.path)).toEqual(["hello world", "next"]);
  expect(status.unstagedFiles.map(f => f.path)).toEqual(["hello world", "new"]);
  expect(status.files).toHaveLength(3);
});
it("marks the checked out remote worktree", () => {
  const result = pairedBranches("main\nfeature\n", "worktree /work/test\nHEAD abc\nbranch refs/heads/main\n\nworktree /work/other\nHEAD def\ndetached\n", "/work/test");
  expect(result.worktrees).toEqual([{path:"/work/test", branch:"main", isCurrent:true},{path:"/work/other",branch:null,isCurrent:false}]);
});


it("uses real counts for each side, including new and binary files", async () => {
  const output: Record<string,string> = {
    snapshot:"## main\0MM hello world\0?? new\0 M binary\0",
    stagedStats:"2\t1\thello world\0",
    stats:"3\t2\thello world\0-\t-\tbinary\0",
    newStats:"4\t0\t\0/dev/null\0new\0",
  };
  const result = await pairedGit("get_git_status", "/repo", async op => output[op]);
  expect(result).toMatchObject({
    totalAdditions:9,totalDeletions:3,
    stagedFiles:[{additions:2,deletions:1}],
    unstagedFiles:[{additions:3,deletions:2},{additions:4},{isBinary:true}],
  });
});

it("routes only requested Git actions and passes literal arguments", async () => {
  const calls: unknown[] = [];
  const run = async (op:string,value?:string) => { calls.push([op,value]); return ""; };
  for (const command of ["stage_git_file","unstage_git_file","stage_git_all","commit_git","push_git"]) {
    await pairedGit(command, "/repo", run, {path:"a b",message:"test",branch:"topic"});
  }
  expect(calls).toEqual([["stage","a b"],["unstage","a b"],["stageAll",undefined],["commit","test"],["push","topic"]]);
});

it("unstages all changes through one paired operation", async () => {
  const calls: string[] = [];
  await pairedGit("unstage_git_all", "/repo", async (op) => {
    calls.push(op);
    return "";
  });
  expect(calls).toEqual(["unstageAll"]);
});

it("reads only the selected staged patch and reports upstream divergence", async () => {
  const run = async (op:string,value?:string) => op === "tracking" ? "origin/main\t[ahead 2, behind 1]" : op === "log" ? "" : op + value;
  expect(await pairedGit("get_git_diffs","/repo",run,{path:"a b",section:"staged"}))
    .toEqual([{path:"a b",diff:"stagedDiffa b"}]);
  expect(await pairedGit("get_git_log","/repo",run)).toMatchObject({ahead:2,behind:1,upstream:"origin/main"});
});

it("routes remote branch changes and network operations without mixing arguments", async () => {
  const run = async (op: string, value?: string) => [op, value].filter(Boolean).join(":");
  for (const [command, expected] of [
    ["create_git_branch", "create:feature/one"],
    ["checkout_git_branch", "checkout:feature/one"],
    ["fetch_git", "fetch"],
    ["pull_git", "pull:main"],
  ]) {
    expect(await pairedGit(command, "/repo", run, { name: "feature/one", branch: "main" })).toBe(expected);
  }
});

it("polls a paired folder once and reuses its exact file lists until it changes", async () => {
  const calls: unknown[] = [];
  const id = "a".repeat(64);
  const rows = "## topic\0MM edit\0?? first\tfile\0?? image\0";
  const responses = [
    JSON.stringify([id, rows, "1\t2\tedit\0", "2\t1\tedit\0", [4, -1]]),
    "same",
    JSON.stringify(["b".repeat(64), rows, "", "", [5, -1]]),
    "same",
  ];
  const run = async (op: string, value?: string) => {
    calls.push([op, value]);
    return responses.shift()!;
  };
  const first = await pairedGit("get_git_status", "/many", run);
  expect(first).toMatchObject({
    totalAdditions: 7, totalDeletions: 3,
    unstagedFiles: [{ additions: 2 }, { path: "first\tfile", additions: 4 }, { isBinary: true }],
  });
  expect(await pairedGit("get_git_status", "/many", run)).toBe(first);
  expect(await pairedGit("get_git_status", "/many", run)).toMatchObject({ totalAdditions: 5 });
  await expect(pairedGit("get_git_status", "/other", run)).rejects.toThrow();
  expect(calls).toEqual([["snapshot", undefined], ["snapshot", id], ["snapshot", id], ["snapshot", undefined]]);
});

it("rejects partial counts instead of showing missing files as zero", async () => {
  const partial = JSON.stringify(["a".repeat(64), "## main\0?? x\0", "", "", []]);
  await expect(pairedGit("get_git_status", "/partial", async () => partial)).rejects.toThrow();
});

it("matches compact staged and working counts to the right paths", async () => {
  const rows = "## main\0A  a\0 M b\0MM c\0?? d\0";
  const raw = JSON.stringify(["f".repeat(64), rows,
    [[1, 0], null, [-1, -1], null], [null, [0, 3], [2, 1], null], [4]]);
  expect(await pairedGit("get_git_status", "/compact", async () => raw)).toMatchObject({
    totalAdditions: 7, totalDeletions: 4,
    stagedFiles: [{path:"a", additions:1}, {path:"c", isBinary:true}],
    unstagedFiles: [{path:"b", deletions:3}, {path:"c", additions:2}, {path:"d", additions:4}],
  });
});

it("revalidates each project's own snapshot after switching", async () => {
  const id = "c".repeat(64);
  const run = async () => JSON.stringify([id, "## topic\0", "", "", []]);
  const first = await pairedGit("get_git_status", "/cache-a", run);
  for (let i = 0; i < 12; i++) await pairedGit("get_git_status", "/cache-" + i, run);
  expect(await pairedGit("get_git_status", "/cache-a", async (_, token) => {
    expect(token).toBe(id);
    return "same";
  })).toBe(first);
  expect(first).toMatchObject({ diffVersion: id });
});

it("accepts only immediate children of the requested remote folder", async () => {
  const files = (output: string) => pairedGit("list_workspace_files", "/project",
    async (_op, path) => { expect(path).toBe("Web"); return output; }, { path: "Web" });
  expect(await files("Web/src/\0Web/README.md\0")).toEqual(["Web/src/", "Web/README.md"]);
  for (const invalid of ["Web/", "Web/../", "Web/src/main.ts", "Other/file"]) {
    await expect(files(invalid + "\0")).rejects.toThrow();
  }
});

it("discovers paired repositories in one bounded request", async () => {
  const calls: unknown[] = [];
  const roots = await pairedGit("list_git_roots", "/project", async (op, depth) => {
    calls.push([op, depth]);
    return "child/sub\0.\0child\0";
  }, { depth: 2 });
  expect(roots).toEqual([".", "child", "child/sub"]);
  expect(calls).toEqual([["roots", "2"]]);
  await expect(pairedGit("list_git_roots", "/project", async () => "../outside\0")).rejects.toThrow();
});

it("summarizes inactive repositories without requesting diffs", async () => {
  const summary = await pairedGit("get_git_summary", "/repo", async op => {
    expect(op).toBe("summary");
    return JSON.stringify({ branch: "feature", changes: 2 });
  });
  expect(summary).toEqual({ branch: "feature", changes: 2 });
});

it("discards incomplete paired batches without shifting branch counts to another root", async () => {
  const paths = ["/project/one", "/project/two"];
  for (const response of ["1\tmain\n", "1\tmain\n0\ttopic", "1\tmain\n0\ttopic\n-\n"]) {
    await expect(pairedGit("get_git_summaries", "/project", async () => response, { paths }))
      .rejects.toThrow("Incomplete Git summaries");
  }
});

it("separates remote refs from local names and drops symbolic aliases", () => {
  const names = "refs/heads/topic\trefs/remotes/team/topic\t\nrefs/remotes/team/topic\t\t\nrefs/remotes/team/HEAD\t\trefs/remotes/team/topic\n";
  expect(pairedBranches(names, "", "/repo").branches).toEqual([
    {name:"topic", upstream:"team/topic"}, {name:"team/topic", remote:"team"},
  ]);
});

it("sends the exact upstream, new name and worktree location to the paired Git operation", async () => {
  const options = {remote:"team", branch:"a/b", localName:"review", worktreePath:"/project/Worktrees/Review Changes/repo"};
  const calls: string[] = [];
  await pairedGit("open_git_remote_branch", "/project/repo", async (operation, value) => {
    calls.push(operation);
    expect(JSON.parse(value ?? "{}")).toEqual(options);
    return "";
  }, options);
  expect(calls).toEqual(["openRemote"]);
});

it("reuses unchanged remote directory listings, drops deleted ones and isolates internal files", async () => {
  const a = "a".repeat(64), b = "b".repeat(64), c = "c".repeat(64);
  const files = (rows: unknown[], previous: string[], showInternal = false) =>
    pairedGit("list_workspace_files", "/delta", async (op, value) => {
      expect(op).toBe(showInternal ? "filesAllDelta" : "filesDelta");
      expect(JSON.parse(value ?? "[]")).toEqual(previous);
      return "\0" + JSON.stringify(rows) + "\0";
    }, {showInternal});
  expect(await files([[a,["app/a"]],[b,["web/b"]]], [])).toEqual(["app/a","web/b"]);
  expect(await files([[a],[c,["web/c"]]], [a,b])).toEqual(["app/a","web/c"]);
  expect(await files([[a]], [a,c])).toEqual(["app/a"]);
  await expect(files([[b]], [a])).rejects.toThrow();
  expect(await files([[b,[".codex-attachments/n"]]], [], true)).toEqual([".codex-attachments/n"]);
});

it("bounds reconstructed file lists and keeps the previous cache on overflow", async () => {
  const a = "a".repeat(64), b = "b".repeat(64);
  const path = "é".repeat(524288);
  const files = (rows: unknown[]) => pairedGit("list_workspace_files", "/bounded",
    async () => "\0" + JSON.stringify(rows) + "\0", {});
  await files([[a, [path]]]);
  await expect(files([[a], [b, ["b/" + path]]])).rejects.toThrow("File list incomplete");
  expect(await files([[a]])).toEqual([path]);
});
