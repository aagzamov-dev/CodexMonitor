type Props = {
  threadId: string;
  opening: boolean;
  locked: boolean;
  fork: () => void;
  select: (id: string) => void;
};

export function ThreadWriterNotice({ threadId, opening, locked, fork, select }: Props) {
  return (
    <div className="composer">
      <div className="thread-writer-notice">
        <span role="status">
          {opening ? "Connecting to Codex…" : locked
            ? "Open in another app. Close it there to continue here."
            : "Couldn’t connect to this chat."}
        </span>
        {!opening && (
          <div className="thread-writer-actions">
            <button type="button" className="ghost" onClick={() => select(threadId)}>
              Try again
            </button>
            {locked && (
              <button type="button" className="primary" onClick={fork}
                title="Continue with this chat’s history in a new tab">
                Branch chat
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
