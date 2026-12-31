import { pickWorkspacePath } from "@/services/tauri";
import { validRoot } from "@/features/git/chatRepositories";
import type { useChatRepositories } from "@/features/git/hooks/useChatRepositories";

export function useGitRootSelection(
  repositories: ReturnType<typeof useChatRepositories>,
  projectPath: string | undefined,
  clearCandidates: () => void,
  onError: (error: unknown) => void,
) {
  async function handleSetGitRoot(path: string | null) {
    if (!projectPath) return;
    try {
      if (!path) repositories.select(projectPath);
      else await repositories.add([validRoot(path) ? path : projectPath + "/" + path]);
      clearCandidates();
    } catch (error) {
      onError(error);
    }
  }

  async function handlePickGitRoot() {
    const selection = await pickWorkspacePath();
    if (selection) await handleSetGitRoot(selection);
  }
  return {
    activeGitRoot: repositories.workspace?.settings.gitRoot ?? null,
    handleSetGitRoot,
    handlePickGitRoot,
  };
}
