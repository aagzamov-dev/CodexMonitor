// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { fetchGit, getGitSummaries, listGitBranches, listGitRoots } from "@/services/tauri";
import { gitTargetId, withPanelRequest } from "../chatRepositories";
import { transferDraftTargets, useChatRepositories } from "./useChatRepositories";
import type { ConversationItem } from "@/types";

vi.mock("@/services/tauri", () => ({ fetchGit: vi.fn(), getGitSummaries: vi.fn(), listGitRoots: vi.fn(), listGitBranches: vi.fn() }));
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

it("keeps project selection separate and restores a named worktree after restart",async()=>{
  vi.mocked(listGitRoots).mockImplementation(async id=>id===project.id?["api","web/ui"]:["api"]);
  const mount=()=>renderHook(()=>useChatRepositories(project,"chat",[],false,true,"Fix mobile"));
  const first=mount();
  await waitFor(()=>expect(first.result.current.currentPath).toBe("/project/Worktrees/Fix mobile/api"));
  expect(first.result.current.scope).toBe("chat");
  await waitFor(()=>expect(first.result.current.projectPaths).toEqual(["/project/api","/project/web/ui"]));
  act(()=>first.result.current.setScope("project"));
  act(()=>first.result.current.select("/project/web/ui"));
  act(()=>first.result.current.setView("list"));
  act(()=>first.result.current.setScope("chat"));
  first.unmount();
  const second=mount();
  expect(second.result.current.currentPath).toBe("/project/Worktrees/Fix mobile/api");
  expect(second.result.current.view).toBe("list");
  act(()=>second.result.current.setScope("project"));
  expect(second.result.current.currentPath).toBe("/project/web/ui");
  second.unmount();
});

it("keeps cached roots on failed refresh and isolates other projects",async()=>{
  vi.mocked(listGitRoots).mockResolvedValueOnce([".","nested/api","../bad"]).mockRejectedValueOnce(new Error("offline"));
  const {result,rerender,unmount}=renderHook((id:string)=>useChatRepositories({...project,id},"chat",[],false,true),{initialProps:"a"});
  await waitFor(()=>expect(result.current.projectPaths).toEqual(["/project","/project/nested/api"]));
  await act(async()=>result.current.rescan());
  expect(result.current.scanError).toBe("offline");
  expect(result.current.projectPaths).toHaveLength(2);
  rerender("b");
  expect(result.current.projectPaths).toEqual([]);
  rerender("a");
  expect(result.current.projectPaths).toHaveLength(2);
  unmount();
});

it("ignores a rescan callback retained by a previous project",async()=>{
  vi.mocked(listGitRoots).mockImplementation(async id=>[id]);
  const {result,rerender,unmount}=renderHook((id:string)=>useChatRepositories({...project,id},"chat",[]),{initialProps:"a"});
  const previous=result.current.rescan;
  rerender("b");
  await act(async()=>result.current.rescan());
  await act(async()=>previous());
  expect(result.current.projectPaths).toEqual(["/project/b"]);
  unmount();
});

it("opening This chat during lookup still restores the folder, but unpinning persists",async()=>{
  vi.mocked(listGitRoots).mockImplementation(async id=>id===project.id?[]:["api"]);
  const mount=()=>renderHook(()=>useChatRepositories(project,"chat",[],false,true,"Fix mobile"));
  const first=mount();
  act(()=>first.result.current.setScope("chat"));
  expect(first.result.current.workspace).toBeNull();
  await waitFor(()=>expect(first.result.current.currentPath).toBe("/project/Worktrees/Fix mobile/api"));
  act(()=>first.result.current.select(first.result.current.currentPath,true));
  first.unmount();
  vi.mocked(listGitRoots).mockClear();
  const second=mount();
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,210));});
  expect(listGitRoots).toHaveBeenCalledTimes(1);
  expect(second.result.current.currentPath).toBe("");
  second.unmount();
});

it("loads only inactive summaries when the picker is visible",async()=>{
  vi.mocked(listGitRoots).mockResolvedValue([".","web"]);
  vi.mocked(getGitSummaries).mockImplementation(async (_,paths)=>paths.map(path=>({path,branch:"dev",changes:3})));
  const {result,unmount}=renderHook(()=>useChatRepositories(project,"chat",[],false,true));
  await waitFor(()=>expect(result.current.projectPaths).toHaveLength(2));
  expect(getGitSummaries).not.toHaveBeenCalled();
  act(()=>result.current.setPickerOpen(true));
  await waitFor(()=>expect(result.current.summaries.get("/project/web")).toEqual({branch:"dev",changes:3}));
  expect(getGitSummaries).toHaveBeenCalledTimes(1);
  unmount();
});

it("keeps the other rows visible and reuses fresh summaries on selection and refocus",async()=>{
  vi.mocked(listGitRoots).mockResolvedValue([".","web","api"]);
  vi.mocked(getGitSummaries).mockReset().mockImplementation(async (_,paths)=>paths.map(path=>({path,branch:"dev",changes:3})));
  const {result,rerender,unmount}=renderHook((visible:boolean)=>useChatRepositories(project,"chat",[],false,visible),{initialProps:true});
  act(()=>result.current.setView("list"));
  await waitFor(()=>expect(result.current.summaries.size).toBe(2));
  vi.mocked(getGitSummaries).mockRejectedValue(new Error("offline"));
  act(()=>result.current.select("/project/web"));
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,250));});
  expect(result.current.summaries.get("/project/api")).toEqual({branch:"dev",changes:3});
  rerender(false);
  rerender(true);
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,250));});
  expect(getGitSummaries).toHaveBeenCalledTimes(2);
  unmount();
});

it("restores lightweight rows synchronously for the same project only",async()=>{
  vi.mocked(listGitRoots).mockResolvedValue([".","web","api"]);
  vi.mocked(getGitSummaries).mockReset().mockImplementation(async (_,paths)=>paths.map(path=>({path,branch:"dev",changes:3})));
  const {result,unmount}=renderHook(()=>useChatRepositories(project,"chat",[],false,true));
  act(()=>result.current.setView("list"));
  await waitFor(()=>expect(result.current.summaries.size).toBe(2));
  expect(getGitSummaries).toHaveBeenCalledTimes(1);
  unmount();
  const restored=renderHook((id:string)=>useChatRepositories({...project,id},"chat",[],false,false),{initialProps:project.id});
  expect(restored.result.current.summaries.get("/project/api")).toEqual({branch:"dev",changes:3});
  restored.rerender("different");
  expect(restored.result.current.summaries.size).toBe(0);
  restored.unmount();
});

it("retries missing summaries once without a selection change", async () => {
  vi.mocked(listGitRoots).mockResolvedValue([".", "web"]);
  vi.mocked(getGitSummaries).mockReset().mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue([{ path: "/project/web", branch: "dev", changes: 2 }]);
  const {result, unmount} = renderHook(() => useChatRepositories(project, "chat", [], false, true));
  act(() => result.current.setView("list"));
  await waitFor(() => expect(result.current.summaries.size).toBe(1), {timeout: 2500});
  expect(getGitSummaries).toHaveBeenCalledTimes(2);
  unmount();
});

it("routes Fetch to the clicked project root and preserves selection", async () => {
  vi.mocked(listGitRoots).mockResolvedValue([".", "web"]);
  const {result, unmount} = renderHook(() => useChatRepositories(project, "chat", [], false, true));
  await waitFor(() => expect(result.current.projectPaths).toHaveLength(2));
  await result.current.fetchRepository("/project/web");
  expect(fetchGit).toHaveBeenCalledWith(gitTargetId(project.id, "/project/web"));
  expect(result.current.currentPath).toBe("/project");
  act(() => result.current.select("/project/web"));
  expect(result.current.workspaceFor("/project")?.id).toBe(gitTargetId(project.id, "/project"));
  await result.current.fetchRepository("/project");
  expect(fetchGit).toHaveBeenLastCalledWith(gitTargetId(project.id, "/project"));
  expect(result.current.currentPath).toBe("/project/web");
  unmount();
});

it("keeps the created worktree when the draft becomes a thread before Git finishes", async () => {
  const {result, rerender, unmount} = renderHook((id:string) => useChatRepositories(project,id,[]), {initialProps:"draft"});
  let done!: () => void;
  const create = vi.fn(() => new Promise<void>(resolve => { done = resolve; }));
  const request = result.current.add(["/repo"], undefined, create);
  expect(create).toHaveBeenCalledOnce();
  act(() => transferDraftTargets(project.id, "draft", "thread"));
  rerender("thread");
  await act(async () => { done(); await request; });
  expect(result.current.selected).toBe("/repo");
  unmount();
});

it("reuses fresh project rows on return and defers background checks during a turn", async () => {
  vi.mocked(listGitRoots).mockReset().mockResolvedValue([".", "api"]);
  vi.mocked(getGitSummaries).mockReset().mockImplementation(async (_, paths) =>
    paths.map(path => ({ path, branch: "dev", changes: 2 })));
  const { result, rerender, unmount } = renderHook(({ id, busy }) =>
    useChatRepositories({ ...project, id }, "chat", [], busy, true),
    { initialProps: { id: "first", busy: true } });
  act(() => result.current.setView("list"));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
  expect(getGitSummaries).not.toHaveBeenCalled();
  rerender({ id: "first", busy: false });
  await waitFor(() => expect(result.current.summaries.size).toBe(1));
  rerender({ id: "second", busy: false });
  expect(result.current.summaries.size).toBe(0);
  rerender({ id: "first", busy: false });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 390)); });
  expect(getGitSummaries).toHaveBeenCalledTimes(1);
  expect(listGitRoots).toHaveBeenCalledTimes(1);
  await act(async () => { await result.current.rescan(); });
  await waitFor(() => expect(getGitSummaries).toHaveBeenCalledTimes(2));
  unmount();
});
