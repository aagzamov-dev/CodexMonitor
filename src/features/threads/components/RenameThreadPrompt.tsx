import { useEffect, useRef } from "react";
import { ModalShell } from "../../design-system/components/modal/ModalShell";

type RenameThreadPromptProps = {
  mode?: "rename" | "fork";
  busy?: boolean;
  error?: string;
  currentName: string;
  name: string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
};

export function RenameThreadPrompt({
  mode = "rename",
  busy = false,
  error,
  currentName,
  name,
  onChange,
  onCancel,
  onConfirm,
}: RenameThreadPromptProps) {
  const isFork = mode === "fork";
  const title = isFork ? "Branch chat" : "Rename thread";
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <ModalShell
      className="worktree-modal"
      onBackdropClick={onCancel}
      ariaLabel={title}
    >
      <div className="ds-modal-title worktree-modal-title">{title}</div>
      <div className="ds-modal-subtitle worktree-modal-subtitle">{isFork ? "Continue with this chat’s history in a new tab." : `Current name: "${currentName}"`}</div>
      <label className="ds-modal-label worktree-modal-label" htmlFor="thread-rename">
        {isFork ? "New chat name" : "New name"}
      </label>
      <input
        id="thread-rename"
        ref={inputRef}
        disabled={busy}
        className="ds-modal-input worktree-modal-input"
        value={name}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
          if (event.key === "Enter") {
            event.preventDefault();
            onConfirm();
          }
        }}
      />
      {error && <div role="alert">{error}</div>}
      <div className="ds-modal-actions worktree-modal-actions">
        <button
          className="ghost ds-modal-button worktree-modal-button"
          disabled={busy}
          onClick={onCancel}
          type="button"
        >
          Cancel
        </button>
        <button
          className="primary ds-modal-button worktree-modal-button"
          onClick={onConfirm}
          type="button"
          disabled={busy || name.trim().length === 0}
        >
          {isFork ? (busy ? "Creating…" : "Create branch") : "Rename"}
        </button>
      </div>
    </ModalShell>
  );
}
