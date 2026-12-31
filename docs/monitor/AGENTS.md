# Worktrees in Codex Monitor

When the user asks you to create or use a worktree, including “do worktree”, treat that as a request to show it in this chat’s Git panel too.

- Use the requested repository and branch. Ask if the target is ambiguous.
- After creation or selection succeeds, use Monitor’s panel tool to add and select that worktree for this chat on this machine. Verify the result.
- Keep previous entries until the user asks to change them. Never scan for unrelated repositories or switch the chat’s project just to update the panel.
- If the panel tool is unavailable or fails, report the worktree path and say the panel was not updated. Never delete a worktree just to remove a panel entry.
