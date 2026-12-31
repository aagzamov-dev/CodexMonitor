import { describe, it, expect } from "vitest";
import { chatFolder, gitTargetId, parseGitTarget, panelRequest, requestedTargets, changeTargets } from "./chatRepositories";
import { buildThreadContext } from "@/utils/threadText";

describe("chat repositories", () => {
  it("keeps the workspace identity and absolute path together", () => {
    expect(parseGitTarget(gitTargetId("a:b", "/project/a b"))).toEqual(["a:b", "/project/a b"]);
    expect(parseGitTarget("a:b")).toBeNull();
    expect(parseGitTarget(gitTargetId("x","/a/../b"))).toBeNull();
  });
  it("only accepts successful command output tied to an explicit panel request", () => {
    expect(panelRequest("fix my build", "key")).toBe("fix my build");
    expect(panelRequest("do worktree", "key")).toContain("MONITOR_GIT_key");
    const command = {kind:"tool", toolType:"commandExecution", id:"1", title:"Run", detail:"echo MONITOR_GIT_key", status:"completed", output:"MONITOR_GIT_key /project/a b\n"} as const;
    expect(requestedTargets([command],"wrong")).toEqual([]);
    expect(requestedTargets([{...command,status:"failed"}],"key")).toEqual([]);
    expect(requestedTargets([command],"key")).toEqual(["/project/a b"]);
  });
  it("adds, selects and removes entries independently of the working directory", () => {
    const first = changeTargets({paths:[],selected:null}, "/first");
    const next = changeTargets(first, "/second");
    expect(changeTargets(next,"/first")).toEqual({paths:["/first","/second"],selected:"/first"});
    expect(changeTargets(next,"/second",true)).toEqual({...first,selected:null});
  });
  it("copies a bounded goal and recent dialogue without tool output", () => {
    const items = Array.from({length:16},(_,i)=>({kind:"message" as const,role:"user" as const,id:String(i),text:"prompt-"+i+" "+"a".repeat(3000)}));
    const result = buildThreadContext([...items,{kind:"tool",id:"z",title:"x",detail:"hidden",toolType:"commandExecution"}]);
    expect(result).toContain("prompt-0 ");
    expect(result).toContain("prompt-15 ");
    expect(result).not.toContain("hidden");
    expect(result.length).toBeLessThanOrEqual(8000);
  });
});

it("uses one safe folder per distinct named chat and leaves normal prompts alone", () => {
  const thread = {id:"a", name:"Fix UI/UX", updatedAt:0};
  const folder = chatFolder([thread],"a");
  expect(folder).toBe("Fix UI-UX");
  expect(panelRequest("create a worktree","key",folder ?? undefined)).toContain("Worktrees/Fix UI-UX/<repository>");
  expect(chatFolder([thread,{...thread,id:"b",name:"fix ui-ux"}],"a")).toBeNull();
  expect(chatFolder([{...thread,name:"New chat"}],"a")).toBeNull();
  expect(chatFolder([{...thread,name:".."}],"a")).toBeNull();
});
