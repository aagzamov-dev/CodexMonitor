// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { listGitBranches } from "@/services/tauri";
import { gitTargetId, withPanelRequest } from "../chatRepositories";
import { transferDraftTargets, useChatRepositories } from "./useChatRepositories";
import type { ConversationItem } from "@/types";

vi.mock("@/services/tauri", () => ({ listGitBranches: vi.fn() }));
const project = {id:"project", path:"/project", name:"Project", connected:true, settings:{sidebarCollapsed:false}};
beforeEach(()=>{
  localStorage.clear();
  vi.mocked(listGitBranches).mockReset().mockResolvedValue({
    worktrees:[{path:"/repo", branch:"main",isCurrent:true}],
  });
});

it("transfers a draft selection, keeps chats separate and restores the panel after remount", async ()=>{
  const {result,rerender,unmount} = renderHook((id:string)=>useChatRepositories(project,id,[]),{initialProps:"draft"});
  await act(async()=>result.current.add(["/repo","/linked"]));
  act(()=>transferDraftTargets(project.id,"draft","chat"));
  rerender("other");
  expect(result.current.workspace).toBe(project);
  rerender("chat");
  expect(result.current.workspace?.id).toBe(gitTargetId(project.id,"/linked"));
  expect(project.path).toBe("/project");
  unmount();
  const restored = renderHook(()=>useChatRepositories(project,"chat",[]));
  expect(restored.result.current.paths).toEqual(["/repo","/linked"]);
});

it("validates the AI's worktree and does not re-add removed entries from history", async ()=>{
  const prompt = withPanelRequest("create a worktree", project.id,"chat");
  const marker = prompt.match(/MONITOR_GIT_[\w-]+/)?.[0];
  expect(marker).toBeTruthy();
  const tool: ConversationItem = {id:"t",kind:"tool",toolType:"commandExecution",status:"completed",
    title:"command",detail:"",output:marker+" /repo\n"};
  const {result,rerender} = renderHook(()=>useChatRepositories(project,"chat",[tool]));
  await waitFor(()=>expect(result.current.selected).toBe("/repo"));
  act(()=>result.current.select("/repo",true));
  rerender();
  expect(result.current.paths).toEqual([]);
  expect(listGitBranches).toHaveBeenCalledTimes(1);
});

it("does not use a missing repository or apply a late result to another chat", async ()=>{
  const {result,rerender} = renderHook((id:string)=>useChatRepositories(project,id,[]),{initialProps:"a"});
  vi.mocked(listGitBranches).mockResolvedValueOnce({worktrees:[]});
  await expect(result.current.add(["/invalid"])).rejects.toThrow();
  const request = result.current.add(["/repo"]);
  rerender("b");
  await act(async()=>request);
  expect(result.current.selected).toBeNull();
  rerender("a");
  expect(result.current.selected).toBe("/repo");
});

it("forwards a slow validation to the newly created thread", async () => {
  const {result,rerender} = renderHook((id:string)=>useChatRepositories(project,id,[]),{initialProps:"draft"});
  const request = result.current.add(["/repo"]);
  act(()=>transferDraftTargets(project.id,"draft","thread"));
  rerender("thread");
  await act(async()=>request);
  expect(result.current.selected).toBe("/repo");
});
