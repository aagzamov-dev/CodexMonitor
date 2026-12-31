import type {
  ConversationItem,
  ThreadListSortKey,
  ThreadSummary,
  WorkspaceInfo,
} from "@/types";
import {
  buildItemsFromThread,
  getThreadCreatedTimestamp,
  getThreadTimestamp,
  isReviewingFromThread,
  previewThreadName,
} from "@utils/threadItems";
import { asString, normalizeRootPath } from "./threadNormalize";
import { getResumedTurnState } from "./threadRpc";

function isWithinWorkspaceRoot(path: string, workspaceRoot: string) {
  if (!path || !workspaceRoot) {
    return false;
  }
  return (
    path === workspaceRoot ||
    (path.length > workspaceRoot.length &&
      path.startsWith(workspaceRoot) &&
      path.charCodeAt(workspaceRoot.length) === 47)
  );
}

export type WorkspacePathLookup = {
  projectIds: Map<string, string>;
  assignments: Map<string, string | null>;
  workspaceIdsByPath: Record<string, string[]>;
  workspacePathsSorted: string[];
};

type ThreadRecord = Record<string, unknown>;
type ThreadStatusLookup = Record<string, { isProcessing?: boolean } | undefined>;

export type ResumeHydrationPlan = {
  resetHistoryBoundary?: boolean;
  keepLocalProcessing: boolean;
  lastMessageText: string | null;
  lastMessageTimestamp: number | null;
  mergedItems: ConversationItem[];
  processingTimestamp: number;
  resumedActiveTurnId: string | null;
  shouldHydrate: boolean;
  shouldMarkProcessing: boolean;
  threadName: string | null;
  reviewing: boolean;
};

export type ThreadPreviewUpdate = {
  threadId: string;
  text: string;
  timestamp: number;
};

export type WorkspaceThreadListState = {
  didChangeActivity: boolean;
  nextActivityByThread: Record<string, number>;
  previewUpdates: ThreadPreviewUpdate[];
  summaries: ThreadSummary[];
  uniqueThreads: ThreadRecord[];
};

export function buildWorkspacePathLookup(
  workspaces: WorkspaceInfo[],
): WorkspacePathLookup {
  const workspaceIdsByPath: Record<string, string[]> = {};
  const workspacePathsSorted: string[] = [];
  const projectIds = new Map<string, string>();
  const assignments = new Map<string, string | null>();
  for (const workspace of workspaces) {
    const project = workspace.codexProject;
    for (const id of project?.ids ?? []) projectIds.set(id, workspace.id);
    for (const id of project?.threadIds ?? []) assignments.set(id, workspace.id);
    for (const root of [workspace.path, ...(project?.rootPaths ?? [])]) {
      const path = normalizeRootPath(root);
      if (!path) continue;
      if (!workspaceIdsByPath[path]) {
        workspaceIdsByPath[path] = [];
        workspacePathsSorted.push(path);
      }
      if (!workspaceIdsByPath[path].includes(workspace.id)) {
        if (root === workspace.path && workspace.id.startsWith("paired:")) {
          // A workspace opened directly at this remote path takes precedence over a project root alias.
          workspaceIdsByPath[path].unshift(workspace.id);
        } else {
          workspaceIdsByPath[path].push(workspace.id);
        }
      }
    }
  }
  for (const workspace of workspaces) {
    for (const id of workspace.codexProjectlessThreadIds ?? []) assignments.set(id, null);
  }
  workspacePathsSorted.sort((a, b) => b.length - a.length);
  return { workspaceIdsByPath, workspacePathsSorted, projectIds, assignments };
}

export function resolveThreadWorkspace(
  thread: ThreadRecord,
  lookup: WorkspacePathLookup,
  allowed: Set<string>,
) {
  const projectId = asString(thread.projectId ?? thread.project_id);
  const assigned = lookup.projectIds.get(projectId) ?? lookup.assignments.get(asString(thread.id));
  if (assigned !== undefined) {
    return assigned && allowed.has(assigned) ? assigned : null;
  }
  return resolveWorkspaceIdForThreadPath(asString(thread.cwd), lookup, allowed);
}

export function resolveWorkspaceIdForThreadPath(
  path: string,
  lookup: WorkspacePathLookup,
  allowedWorkspaceIds?: Set<string>,
) {
  const normalizedPath = normalizeRootPath(path);
  if (!normalizedPath) {
    return null;
  }
  const matchedWorkspacePath = lookup.workspacePathsSorted.find((workspacePath) =>
    isWithinWorkspaceRoot(normalizedPath, workspacePath),
  );
  if (!matchedWorkspacePath) {
    return null;
  }
  const workspaceIds = lookup.workspaceIdsByPath[matchedWorkspacePath] ?? [];
  if (!allowedWorkspaceIds) {
    return workspaceIds[0] ?? null;
  }
  return (
    workspaceIds.find((workspaceId) => allowedWorkspaceIds.has(workspaceId)) ??
    null
  );
}

export function getThreadListNextCursor(result: Record<string, unknown>) {
  if (typeof result.nextCursor === "string") {
    return result.nextCursor;
  }
  if (typeof result.next_cursor === "string") {
    return result.next_cursor;
  }
  return null;
}

export function buildResumeHydrationPlan({
  getCustomName,
  localActiveTurnId,
  localItems,
  localStatus,
  replaceLocal,
  preserveEarlierItems = false,
  thread,
  threadId,
  workspaceId,
}: {
  getCustomName: (workspaceId: string, threadId: string) => string | undefined;
  localActiveTurnId: string | null;
  localItems: ConversationItem[];
  localStatus: { isProcessing?: boolean } | undefined;
  replaceLocal: boolean;
  preserveEarlierItems?: boolean;
  thread: ThreadRecord;
  threadId: string;
  workspaceId: string;
}): ResumeHydrationPlan {
  if (localItems.length > 0 && !replaceLocal) {
    return {
      keepLocalProcessing: false,
      lastMessageText: null,
      lastMessageTimestamp: null,
      mergedItems: localItems,
      processingTimestamp: Date.now(),
      resumedActiveTurnId: null,
      shouldHydrate: false,
      shouldMarkProcessing: false,
      threadName: null,
      reviewing: false,
    };
  }

  const items = buildItemsFromThread(thread);
  let resetHistoryBoundary = false;
  let mergedItems = items.length > 0 ? items : localItems;
  if (preserveEarlierItems && items.length > 0 && localItems.length > 0) {
    const recentIds = new Set(items.map(item => item.id));
    const overlap = localItems.findIndex(item => recentIds.has(item.id));
    // Disjoint snapshots may have missing turns between them. Page back from the new one.
    resetHistoryBoundary = overlap === -1;
    if (overlap >= 0) mergedItems = [...localItems.slice(0, overlap), ...items];
  }
  const resumedTurnState = getResumedTurnState(thread);
  const keepLocalProcessing =
    (localStatus?.isProcessing ?? false) &&
    !resumedTurnState.activeTurnId &&
    !resumedTurnState.confidentNoActiveTurn;
  const resumedActiveTurnId = keepLocalProcessing
    ? localActiveTurnId
    : resumedTurnState.activeTurnId;
  const shouldMarkProcessing = keepLocalProcessing || Boolean(resumedActiveTurnId);
  const processingTimestamp = resumedTurnState.activeTurnStartedAtMs ?? Date.now();
  const preview = asString(thread.preview ?? "");
  const customName = getCustomName(workspaceId, threadId);
  const title = asString(thread.name ?? "").trim() || preview;
  const threadName = !customName && title ? previewThreadName(title, "New Agent") : null;
  let lastMessageText = preview;
  for (let index = mergedItems.length - 1; index >= 0; index -= 1) {
    const item = mergedItems[index];
    if (item.kind === "message" && item.role === "assistant") {
      lastMessageText = item.text;
      break;
    }
  }

  return {
    resetHistoryBoundary,
    keepLocalProcessing,
    lastMessageText: lastMessageText || null,
    lastMessageTimestamp: lastMessageText ? getThreadTimestamp(thread) : null,
    mergedItems,
    processingTimestamp,
    resumedActiveTurnId,
    reviewing: isReviewingFromThread(thread),
    shouldHydrate: true,
    shouldMarkProcessing,
    threadName,
  };
}

export function buildWorkspaceThreadListState({
  activeThreadId,
  activityByThread,
  buildThreadSummary,
  existingThreadIds,
  matchingThreads,
  requestedSortKey,
  threadListTargetCount,
  threadParentById,
  threadStatusById,
  workspaceId,
}: {
  activeThreadId: string | null | undefined;
  activityByThread: Record<string, number>;
  buildThreadSummary: (
    workspaceId: string,
    thread: ThreadRecord,
    fallbackIndex: number,
  ) => ThreadSummary | null;
  existingThreadIds: string[];
  matchingThreads: ThreadRecord[];
  requestedSortKey: ThreadListSortKey;
  threadListTargetCount: number;
  threadParentById: Record<string, string | undefined>;
  threadStatusById: ThreadStatusLookup;
  workspaceId: string;
}): WorkspaceThreadListState {
  const uniqueById = new Map<string, ThreadRecord>();
  matchingThreads.forEach((thread) => {
    const id = String(thread.id ?? "");
    if (id && !uniqueById.has(id)) {
      uniqueById.set(id, thread);
    }
  });

  const uniqueThreads = Array.from(uniqueById.values());
  const nextActivityByThread = { ...activityByThread };
  let didChangeActivity = false;
  uniqueThreads.forEach((thread) => {
    const threadId = String(thread.id ?? "");
    if (!threadId) {
      return;
    }
    const timestamp = getThreadTimestamp(thread);
    if (timestamp > (nextActivityByThread[threadId] ?? 0)) {
      nextActivityByThread[threadId] = timestamp;
      didChangeActivity = true;
    }
  });

  if (requestedSortKey === "updated_at") {
    uniqueThreads.sort((a, b) => {
      const aId = String(a.id ?? "");
      const bId = String(b.id ?? "");
      const aCreated = getThreadTimestamp(a);
      const bCreated = getThreadTimestamp(b);
      const aActivity = Math.max(nextActivityByThread[aId] ?? 0, aCreated);
      const bActivity = Math.max(nextActivityByThread[bId] ?? 0, bCreated);
      return bActivity - aActivity;
    });
  } else {
    uniqueThreads.sort((a, b) => {
      const delta = getThreadCreatedTimestamp(b) - getThreadCreatedTimestamp(a);
      if (delta !== 0) {
        return delta;
      }
      const aId = String(a.id ?? "");
      const bId = String(b.id ?? "");
      return aId.localeCompare(bId);
    });
  }

  const summaryById = new Map<string, ThreadSummary>();
  uniqueThreads.forEach((thread, index) => {
    const summary = buildThreadSummary(workspaceId, thread, index);
    if (!summary) {
      return;
    }
    summaryById.set(summary.id, summary);
  });

  const summaries = uniqueThreads
    .slice(0, threadListTargetCount)
    .map((thread) => summaryById.get(String(thread.id ?? "")) ?? null)
    .filter((entry): entry is ThreadSummary => Boolean(entry));
  const includedIds = new Set(summaries.map((thread) => thread.id));
  const appendFreshAnchor = (threadId: string | null | undefined) => {
    if (!threadId || includedIds.has(threadId)) {
      return;
    }
    const summary = summaryById.get(threadId);
    if (!summary) {
      return;
    }
    summaries.push(summary);
    includedIds.add(threadId);
  };

  appendFreshAnchor(activeThreadId);

  const workspaceThreadIds = new Set<string>([
    ...Array.from(summaryById.keys()),
    ...existingThreadIds,
  ]);
  if (activeThreadId) {
    workspaceThreadIds.add(activeThreadId);
  }
  workspaceThreadIds.forEach((threadId) => {
    if (threadStatusById[threadId]?.isProcessing) {
      appendFreshAnchor(threadId);
    }
  });

  const seedThreadIds = [...includedIds];
  seedThreadIds.forEach((threadId) => {
    const visited = new Set<string>([threadId]);
    let parentId = threadParentById[threadId];
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      appendFreshAnchor(parentId);
      parentId = threadParentById[parentId];
    }
  });

  const previewUpdates = uniqueThreads
    .map((thread) => {
      const threadId = String(thread.id ?? "");
      const text = asString(thread.preview ?? "").trim();
      if (!threadId || !text) {
        return null;
      }
      return {
        threadId,
        text,
        timestamp: getThreadTimestamp(thread),
      };
    })
    .filter((entry): entry is ThreadPreviewUpdate => Boolean(entry));

  return {
    didChangeActivity,
    nextActivityByThread,
    previewUpdates,
    summaries,
    uniqueThreads,
  };
}
