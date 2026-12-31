import { pushErrorToast } from "../../../services/toasts";

export function showWorkspaceConnectionError(error: unknown, project?: string) {
  // Backend errors can include command arguments and private paths.
  const detail = error instanceof Error ? error.message : String(error);
  let message = "Check the project folder and connection, then click Connect to retry.";
  if (/codex cli not found|codex cli failed to start|failed to (spawn|start) codex/i.test(detail)) {
    message = "Codex CLI could not start. Check Default Codex path in Settings → Codex, then click Run doctor.";
  } else if (/timed out|timeout/i.test(detail)) {
    message = "The connection timed out. Check that the machine is available, then click Connect to retry.";
  } else if (/permission denied|operation not permitted/i.test(detail)) {
    message = "Access denied. Check folder access and permission to run Codex, then click Connect to retry.";
  }
  pushErrorToast({
    title: project ? `Couldn’t connect to ${project}` : "Couldn’t connect to Codex",
    message,
    durationMs: 12000,
  });
}
