import { useCallback } from "react";
import { useTabDrafts } from "./useTabDrafts";
import { pickImageFiles } from "../../../services/tauri";

type UseComposerImagesArgs = {
  activeThreadId: string | null;
  activeDraftId?: string | null;
  activeWorkspaceId: string | null;
};

export function useComposerImages({
  activeThreadId,
  activeDraftId,
  activeWorkspaceId,
}: UseComposerImagesArgs) {
  const [imagesByThread, setImagesByThread, persistDraftImages] = useTabDrafts(
    "codexmonitor.tabImages",
    (value): value is string[] =>
      Array.isArray(value) && value.every((path) => typeof path === "string"),
  );
  const draftKey = activeThreadId ??
    (activeDraftId ? `draft:${activeDraftId}` : `draft-${activeWorkspaceId ?? "none"}`);

  const activeImages = imagesByThread[draftKey] ?? [];

  const attachImages = useCallback(
    (paths: string[]) => {
      if (paths.length === 0) {
        return;
      }
      setImagesByThread((prev) => {
        const existing = prev[draftKey] ?? [];
        const merged = Array.from(new Set([...existing, ...paths]));
        return { ...prev, [draftKey]: merged };
      });
    },
    [draftKey, setImagesByThread],
  );

  const pickImages = useCallback(async () => {
    const picked = await pickImageFiles();
    if (picked.length === 0) {
      return;
    }
    attachImages(picked);
  }, [attachImages]);

  const removeImage = useCallback(
    (path: string) => {
      setImagesByThread((prev) => {
        const existing = prev[draftKey] ?? [];
        const next = existing.filter((entry) => entry !== path);
        if (next.length === 0) {
          const { [draftKey]: _, ...rest } = prev;
          return rest;
        }
        return { ...prev, [draftKey]: next };
      });
    },
    [draftKey, setImagesByThread],
  );

  const clearActiveImages = useCallback(() => {
    setImagesByThread((prev) => {
      if (!(draftKey in prev)) {
        return prev;
      }
      const { [draftKey]: _, ...rest } = prev;
      return rest;
    });
  }, [draftKey, setImagesByThread]);

  const setImagesForThread = useCallback((threadId: string, images: string[]) => {
    setImagesByThread((prev) => ({ ...prev, [threadId]: images }));
  }, [setImagesByThread]);

  const removeImagesForThread = useCallback((threadId: string) => {
    setImagesByThread((prev) => {
      if (!(threadId in prev)) {
        return prev;
      }
      const { [threadId]: _, ...rest } = prev;
      return rest;
    });
  }, [setImagesByThread]);

  return {
    imagesByThread,
    persistDraftImages,
    activeImages,
    attachImages,
    pickImages,
    removeImage,
    clearActiveImages,
    setImagesForThread,
    removeImagesForThread,
  };
}
