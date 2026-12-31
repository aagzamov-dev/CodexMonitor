import type { DiffFile } from "./GitDiffPanelShared";

type Folder = { folders: Map<string, Folder>; files: DiffFile[] };
export type TreeRow = {path: string; depth: number; file?: DiffFile};

export function fileRows(files: DiffFile[], folded: Set<string>): TreeRow[] {
  const folder = (): Folder => ({folders:new Map(),files:[]});
  const root = folder();
  for (const file of files) {
    const parts = file.path.split("/");
    parts.pop();
    let parent = root;
    for (const part of parts) {
      let child = parent.folders.get(part);
      if (!child) {
        child = folder();
        parent.folders.set(part,child);
      }
      parent = child;
    }
    parent.files.push(file);
  }
  const rows: TreeRow[] = [];
  function walk(parent: Folder, prefix: string, depth: number) {
    for (const [name, child] of parent.folders) {
      const path = prefix + name + "/";
      rows.push({path,depth});
      if (!folded.has(path)) walk(child,path,depth+1);
    }
    for (const file of parent.files) rows.push({path:file.path,depth,file});
  }
  walk(root,"",0);
  return rows;
}
