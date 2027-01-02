import { isAbsolutePath } from "./platformPaths";

export function isInternalWorkspacePath(path: string) {
  return /(?:^|[/\\])\.codex-attachments(?:[/\\]|$)/i.test(path);
}

export function withoutInternalWorkspaceFiles(files: string[]) {
  const visible = files.filter((path) => !isInternalWorkspacePath(path));
  return visible.length === files.length ? files : visible;
}

function normalizeRoot(path: string) {
  return path.replace(/\\/g, "/").replace(/\/+$/, "")
    .replace(/^[A-Z]:/, (drive) => drive.toLowerCase());
}

export function gitPathsInWorkspace(
  workspacePath: string,
  gitRoot: string | null | undefined,
  paths: string[],
) {
  if (!gitRoot || !paths.length) return paths;

  const root = normalizeRoot(gitRoot);
  if (root.split("/").includes("..")) return [];

  let relativeRoot: string;
  if (isAbsolutePath(gitRoot)) {
    const project = normalizeRoot(workspacePath);
    if (root === project) return paths;
    const projectPrefix = project + "/";
    if (!root.startsWith(projectPrefix)) return [];
    relativeRoot = root.slice(projectPrefix.length);
  } else {
    relativeRoot = root;
  }

  const folder = relativeRoot.split("/").filter((part) => part && part !== ".").join("/");
  return folder ? paths.map((path) => folder + "/" + path) : paths;
}
