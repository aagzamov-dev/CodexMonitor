export function isInternalWorkspacePath(path: string) {
  return /(?:^|[/\\])\.codex-attachments(?:[/\\]|$)/i.test(path);
}

export function withoutInternalWorkspaceFiles(files: string[]) {
  const visible = files.filter((path) => !isInternalWorkspacePath(path));
  return visible.length === files.length ? files : visible;
}
