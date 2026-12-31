// @vitest-environment jsdom
import { gitTargetId } from "@/features/git/chatRepositories";
import { expect, it, vi } from "vitest";

const native = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({invoke:native}));
vi.mock("./pairedHost", () => ({pairedHost:{scope:"second",name:"Office",environmentId:"office",online:true}}));
import { addWorktree, listWorkspaces, getGitStatus, stageGitFile, updateAppSettings, getAppSettings, paired } from "./tauri";

it("routes shared components to their paired window without touching local workspaces, Git or TCP settings", async () => {
  native.mockImplementation(async (command, args) => {
    if (command === "get_app_settings") return {backendMode:"remote",remoteBackendToken:"local-secret",remoteBackends:[{id:"tcp"}]};
    if (command === "paired_request") {
      expect(args.environmentId).toBe("office");
      if (args.method === "project/list") return {data:[]};
      return {data:[{id:"chat",cwd:"/remote/only"}]};
    }
    if (command === "paired_git") {
      if (args.operation === "snapshot") return "## main\0 M readme\0";
      if (args.operation === "stats") return "3\t1\treadme\0";
      if (args.operation === "stage") return "";
      if (args.operation === "worktree") return "/remote/linked";
    }
    if (command === "paired_window") return;
    throw new Error("Unexpected local command " + command);
  });
  const [project] = await listWorkspaces();
  expect(project.path).toBe("/remote/only");
  expect((await getGitStatus(project.id)).unstagedFiles[0]).toMatchObject({path:"readme", additions:3, deletions:1});
  expect(native).toHaveBeenCalledWith("paired_git", {exactRoot:false,environmentId:"office",cwd:"/remote/only",operation:"snapshot"});
  await stageGitFile(project.id, "readme");
  expect(native).toHaveBeenCalledWith("paired_git", {exactRoot:false,environmentId:"office", cwd:"/remote/only", operation:"stage", value:"readme"});
  expect(native.mock.calls.some(([command]) => command === "stage_git_file")).toBe(false);
  await stageGitFile(gitTargetId(project.id, "/remote/nested"), "readme");
  expect(native).toHaveBeenCalledWith("paired_git", {
    environmentId:"office", cwd:"/remote/nested", operation:"stage", value:"readme", exactRoot:true,
  });
  const linked = await addWorktree(project.id, "feature/test", null, false);
  expect(linked).toMatchObject({path: "/remote/linked", kind: "worktree", parentId: project.id});
  expect(native).toHaveBeenCalledWith("paired_git", {
    environmentId: "office", cwd: "/remote/only", operation: "worktree",
    value: JSON.stringify({branch: "feature/test", copyAgentsMd: false}),
  });
  const settings = await getAppSettings();
  expect(settings.remoteBackendToken).toBeNull();
  await updateAppSettings(settings);
  expect(native.mock.calls.some(([command]) => command === "update_app_settings")).toBe(false);
  const host = {name:"Other",environmentId:"different",online:true};
  await paired.window(host,true,"second");
  expect(native).toHaveBeenCalledWith("paired_window",{host,keepCurrent:true,scope:"second"});
});
