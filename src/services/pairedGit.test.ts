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
    status:"## main\0MM hello world\0?? new\0 M binary\0",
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
