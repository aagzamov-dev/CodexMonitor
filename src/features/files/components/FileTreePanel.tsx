import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Menu, MenuItem } from "@tauri-apps/api/menu";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import Plus from "lucide-react/dist/esm/icons/plus";
import ChevronsUpDown from "lucide-react/dist/esm/icons/chevrons-up-down";
import Eye from "lucide-react/dist/esm/icons/eye";
import File from "lucide-react/dist/esm/icons/file";
import Folder from "lucide-react/dist/esm/icons/folder";
import GitBranch from "lucide-react/dist/esm/icons/git-branch";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw";
import Search from "lucide-react/dist/esm/icons/search";
import { useMachinePrefix } from "@app/hooks/machineSession";
import { gitPathsInWorkspace, isInternalWorkspacePath, withoutInternalWorkspaceFiles } from "@utils/workspaceFilePaths";
import type { PanelTabId } from "../../layout/components/PanelTabs";
import { PanelShell } from "../../layout/components/PanelShell";
import {
  PanelMeta,
  PanelSearchField,
} from "../../design-system/components/panel/PanelPrimitives";
import { pairedHost } from "../../../services/pairedHost";
import { loadPreview, remoteFileTarget } from "../../../services/pairedFiles";
import { getWorkspaceFiles, readWorkspaceFile } from "../../../services/tauri";
import type { OpenAppTarget } from "../../../types";
import { useDebouncedValue } from "../../../hooks/useDebouncedValue";
import { languageFromPath } from "../../../utils/syntax";
import { joinWorkspacePath, revealInFileManagerLabel } from "../../../utils/platformPaths";
import { getFileTypeIconUrl } from "../../../utils/fileTypeIcons";
import { FilePreviewPopover } from "./FilePreviewPopover";

type FileTreeNode = {
  name: string;
  path: string;
  type: "file" | "folder";
  children: FileTreeNode[];
};

type FileTreePanelProps = {
  workspaceId: string;
  workspacePath: string;
  gitRoot?: string | null;
  files: string[];
  modifiedFiles: string[];
  isLoading: boolean;
  listingError?: string | null;
  onRetry?: () => void;
  showInternal?: boolean;
  onShowInternalChange?: (show: boolean) => void;
  canLoadFolders?: boolean;
  shallow?: boolean;
  pollFolders?: boolean;
  searchListing?: {
    files: string[];
    isLoading: boolean;
    error: string | null;
    onActiveChange: (active: boolean) => void;
    onRetry?: () => void;
  };
  filePanelMode: PanelTabId;
  onFilePanelModeChange: (mode: PanelTabId) => void;
  onInsertText?: (text: string) => void;
  canInsertText: boolean;
  openTargets: OpenAppTarget[];
  openAppIconById: Record<string, string>;
  selectedOpenAppId: string;
  onSelectOpenAppId: (id: string) => void;
};

type FileTreeBuildNode = {
  name: string;
  path: string;
  type: "file" | "folder";
  children: Map<string, FileTreeBuildNode>;
};

type FileEntry = {
  path: string;
  lower: string;
  segments: string[];
};

type FileTreeRowEntry = {
  node: FileTreeNode;
  depth: number;
  isFolder: boolean;
  isExpanded: boolean;
};

const FILE_TREE_ROW_HEIGHT = 28;
const FOLDER_REFRESH_INTERVAL_MS = 60_000;
const FOLDERS_PER_REFRESH = 8;

function readTreeView(key: string) {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved && typeof saved === "object") {
      const paths = "expanded" in saved && Array.isArray(saved.expanded)
        ? new Set(saved.expanded.filter((path: unknown): path is string => typeof path === "string"))
        : null;
      const scrollTop = "scrollTop" in saved && typeof saved.scrollTop === "number"
        && Number.isFinite(saved.scrollTop) ? Math.max(0, saved.scrollTop) : 0;
      return { paths, scrollTop };
    }
  } catch {
    // Storage may be disabled or hold invalid data.
  }
  return { paths: null, scrollTop: 0 };
}

function buildTree(entries: FileEntry[]): { nodes: FileTreeNode[]; folderPaths: Set<string> } {
  const root = new Map<string, FileTreeBuildNode>();
  const addNode = (
    map: Map<string, FileTreeBuildNode>,
    name: string,
    path: string,
    type: "file" | "folder",
  ) => {
    const existing = map.get(name);
    if (existing) {
      if (type === "folder") {
        existing.type = "folder";
      }
      return existing;
    }
    const node: FileTreeBuildNode = {
      name,
      path,
      type,
      children: new Map(),
    };
    map.set(name, node);
    return node;
  };

  entries.forEach(({ path, segments }) => {
    if (!segments.length) {
      return;
    }
    let currentMap = root;
    let currentPath = "";
    segments.forEach((segment, index) => {
      const isFile = index === segments.length - 1 && !path.endsWith("/");
      const nextPath = currentPath ? `${currentPath}/${segment}` : segment;
      const node = addNode(currentMap, segment, nextPath, isFile ? "file" : "folder");
      if (!isFile) {
        currentMap = node.children;
        currentPath = nextPath;
      }
    });
  });

  const folderPaths = new Set<string>();

  const toArray = (map: Map<string, FileTreeBuildNode>): FileTreeNode[] => {
    const nodes = Array.from(map.values()).map((node) => {
      if (node.type === "folder") {
        folderPaths.add(node.path);
      }
      return {
        name: node.name,
        path: node.path,
        type: node.type,
        children: node.type === "folder" ? toArray(node.children) : [],
      };
    });
    nodes.sort((a, b) => {
      if (a.type !== b.type) {
        return a.type === "folder" ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
    return nodes;
  };

  return { nodes: toArray(root), folderPaths };
}

const imageExtensions = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "webp",
  "avif",
  "bmp",
  "heic",
  "heif",
  "tif",
  "tiff",
]);

function isImagePath(path: string) {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return imageExtensions.has(ext);
}

export function FileTreePanel(props: FileTreePanelProps) {
  const machinePrefix = useMachinePrefix();
  const key = machinePrefix + "codexmonitor.fileTree." + JSON.stringify([props.workspaceId, props.workspacePath]);
  return <WorkspaceFileTree key={key} viewKey={key} {...props} />;
}

function WorkspaceFileTree({
  viewKey,
  workspaceId,
  workspacePath,
  gitRoot,
  files,
  modifiedFiles,
  isLoading,
  listingError,
  onRetry,
  showInternal = false,
  onShowInternalChange,
  canLoadFolders = true,
  shallow = false,
  pollFolders = false,
  searchListing,
  filePanelMode,
  onFilePanelModeChange,
  onInsertText,
  canInsertText,
  openTargets,
  openAppIconById,
  selectedOpenAppId,
  onSelectOpenAppId,
}: FileTreePanelProps & { viewKey: string }) {
  const [filterMode, setFilterMode] = useState<"all" | "modified">("all");
  const [savedView] = useState(() => readTreeView(viewKey));
  const [projectExpansion, setProjectExpansion] = useState(savedView.paths);
  const [filteredExpansion, setFilteredExpansion] = useState<Set<string> | null>(null);
  const scrollTop = useRef(savedView.scrollTop);
  const restoringScroll = useRef(savedView.scrollTop > 0);
  const scrollSaveTimer = useRef<number | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [previewAnchor, setPreviewAnchor] = useState<{
    top: number;
    left: number;
    arrowTop: number;
    height: number;
  } | null>(null);
  const [previewContent, setPreviewContent] = useState<string>("");
  const [previewTruncated, setPreviewTruncated] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewSelection, setPreviewSelection] = useState<{
    start: number;
    end: number;
  } | null>(null);
  const [isDragSelecting, setIsDragSelecting] = useState(false);
  const dragAnchorLineRef = useRef<number | null>(null);
  const dragMovedRef = useRef(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const debouncedQuery = useDebouncedValue(query, 150);
  const normalizedQuery = debouncedQuery.trim().toLowerCase();
  const isFiltered = Boolean(normalizedQuery) || filterMode === "modified";
  const modifiedPathSet = useMemo(
    () => new Set(gitPathsInWorkspace(workspacePath, gitRoot, modifiedFiles)),
    [workspacePath, gitRoot, modifiedFiles],
  );
  const useSearchIndex = isFiltered && searchListing !== undefined;
  const displayedError = useSearchIndex ? searchListing.error : listingError;
  const displayedLoading = useSearchIndex ? searchListing.isLoading : isLoading;
  const canRefresh = Boolean(onRetry || (useSearchIndex && searchListing.onRetry));
  const onFilterActiveChange = searchListing?.onActiveChange;
  const needsIndex = Boolean(query.trim()) || filterMode === "modified";
  useEffect(() => {
    if (!needsIndex || !onFilterActiveChange) return;
    onFilterActiveChange(true);
    return () => onFilterActiveChange(false);
  }, [needsIndex, onFilterActiveChange]);

  // Ordinary paired folders carry a trailing slash and load one level on demand.
  const [folders, setFolders] = useState<Map<string, string[]>>(new Map());
  const [folderStatus, setFolderStatus] = useState<Map<string, string>>(new Map());
  const lazy = useMemo(() => shallow || Boolean(pairedHost && files.some(file => file.endsWith("/"))), [files, shallow]);
  const loadExpandedFolders = lazy && !useSearchIndex;
  const indexFiles = searchListing?.files;
  const paths = useMemo(() => {
    const source = useSearchIndex ? (indexFiles ?? []) : files;
    if (!loadExpandedFolders) return showInternal ? source : withoutInternalWorkspaceFiles(source);
    const result = new Set(files);
    for (const path of result) {
      if (!path.endsWith("/")) continue;
      if (!showInternal && isInternalWorkspacePath(path)) continue;
      const folder = path.slice(0, -1);
      if (shallow && !projectExpansion?.has(folder)) continue;
      folders.get(folder)?.forEach((child) => result.add(child));
    }
    const loaded = Array.from(result);
    return showInternal ? loaded : withoutInternalWorkspaceFiles(loaded);
  }, [files, folders, indexFiles, loadExpandedFolders, projectExpansion, shallow, showInternal, useSearchIndex]);
  const showLoading = displayedLoading && paths.length === 0;
  const fileEntries = useMemo(
    () =>
      paths.map((path) => ({
        path,
        lower: path.toLowerCase(),
        segments: path.split("/").filter(Boolean),
      })),
    [paths],
  );
  const sourceEntries = useMemo(
    () =>
      filterMode === "modified"
        ? fileEntries.filter((entry) => modifiedPathSet.has(entry.path))
        : fileEntries,
    [fileEntries, filterMode, modifiedPathSet],
  );
  const previewKind = useMemo(
    () => (previewPath && isImagePath(previewPath) ? "image" : "text"),
    [previewPath],
  );

  const visibleEntries = useMemo(() => {
    if (!normalizedQuery) {
      return sourceEntries;
    }
    return sourceEntries.filter((entry) => entry.lower.includes(normalizedQuery));
  }, [sourceEntries, normalizedQuery]);

  const { nodes, folderPaths } = useMemo(
    () => buildTree(visibleEntries),
    [visibleEntries],
  );

  const expandedFolders = useMemo(() => {
    if (isFiltered) {
      return filteredExpansion ?? (loadExpandedFolders
        ? new Set([...folderPaths].filter((path) => folders.has(path)))
        : folderPaths);
    }
    return projectExpansion ?? new Set(lazy ? [] : nodes.filter((node) => node.type === "folder").map((node) => node.path));
  }, [filteredExpansion, folderPaths, folders, isFiltered, lazy, loadExpandedFolders, nodes, projectExpansion]);
  const hasFolders = folderPaths.size > 0;
  const allVisibleExpanded =
    hasFolders && Array.from(folderPaths).every((path) => expandedFolders.has(path));

  useEffect(() => {
    setFilteredExpansion(null);
  }, [filterMode, normalizedQuery]);

  const persistView = useCallback(() => {
    try {
      localStorage.setItem(viewKey, JSON.stringify({
        expanded: projectExpansion ? [...projectExpansion] : null,
        scrollTop: scrollTop.current,
      }));
    } catch {
      // The tree still works when storage is unavailable.
    }
  }, [projectExpansion, viewKey]);

  useEffect(() => {
    if (projectExpansion) persistView();
    return () => {
      if (scrollSaveTimer.current !== undefined) {
        window.clearTimeout(scrollSaveTimer.current);
        scrollSaveTimer.current = undefined;
        persistView();
      }
    };
  }, [persistView, projectExpansion]);

  const updateExpansion = (next: Set<string>) => {
    if (lazy && folderStatus.size) {
      const status = new Map(folderStatus);
      for (const path of next) {
        if (!expandedFolders.has(path) && status.get(path) !== "Loading…") status.delete(path);
      }
      if (status.size !== folderStatus.size) setFolderStatus(status);
    }
    if (isFiltered) {
      setFilteredExpansion(next);
    } else {
      setProjectExpansion(next);
    }
  };

  useEffect(() => {
    setPreviewPath(null);
    setPreviewAnchor(null);
    setPreviewSelection(null);
    setPreviewContent("");
    setPreviewTruncated(false);
    setPreviewError(null);
    setPreviewLoading(false);
    setIsDragSelecting(false);
    dragAnchorLineRef.current = null;
    dragMovedRef.current = false;
  }, [workspaceId]);

  const closePreview = useCallback(() => {
    setPreviewPath(null);
    setPreviewAnchor(null);
    setPreviewSelection(null);
    setPreviewContent("");
    setPreviewTruncated(false);
    setPreviewError(null);
    setPreviewLoading(false);
    setIsDragSelecting(false);
    dragAnchorLineRef.current = null;
    dragMovedRef.current = false;
  }, []);

  useEffect(() => {
    if (!showInternal && previewPath && isInternalWorkspacePath(previewPath)) closePreview();
  }, [closePreview, previewPath, showInternal]);

  useEffect(() => {
    if (!previewPath) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePreview();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [previewPath, closePreview]);

  const toggleAllFolders = () => {
    const next = new Set(expandedFolders);
    if (allVisibleExpanded) {
      folderPaths.forEach((path) => next.delete(path));
    } else {
      folderPaths.forEach((path) => next.add(path));
    }
    updateExpansion(next);
  };

  const folderRequest = useRef<{ path: string } | null>(null);
  const refreshFolders = useCallback((paths?: Set<string>) => {
    if (!paths || (folderRequest.current && paths.has(folderRequest.current.path))) {
      folderRequest.current = null;
    }
    setFolderStatus((previous) => {
      if (!previous.size) return previous;
      if (!paths) return new Map();
      const next = new Map(previous);
      paths.forEach((path) => next.delete(path));
      return next.size === previous.size ? previous : next;
    });
  }, []);
  const loadFolder = useCallback(async (path: string) => {
    const request = { path };
    folderRequest.current = request;
    setFolderStatus(prev => new Map(prev).set(path, "Loading…"));
    try {
      const response = await (shallow
        ? getWorkspaceFiles(workspaceId, path, showInternal, true)
        : getWorkspaceFiles(workspaceId, path, showInternal));
      if (folderRequest.current !== request) return;
      const children = showInternal ? response : withoutInternalWorkspaceFiles(response);
      setFolders((previous) => {
        const cached = previous.get(path);
        if (cached?.length === children.length && cached.every((child, index) => child === children[index])) {
          return previous;
        }
        return new Map(previous).set(path, children);
      });
      setFolderStatus(prev => new Map(prev).set(path, children.length ? "" : "Empty"));
    } catch {
      if (folderRequest.current !== request) return;
      setFolderStatus(prev => new Map(prev).set(path, "Failed · reopen to retry"));
    } finally {
      if (folderRequest.current === request) folderRequest.current = null;
    }
  }, [shallow, showInternal, workspaceId]);

  useEffect(() => {
    refreshFolders();
    return () => { folderRequest.current = null; };
  }, [listingError, refreshFolders, shallow, showInternal]);

  const refreshTree = () => {
    if (lazy) refreshFolders();
    onRetry?.();
    if (useSearchIndex) searchListing.onRetry?.();
  };

  const toggleFolder = (path: string) => {
    const next = new Set(expandedFolders);
    if (next.has(path)) {
      next.delete(path);
    } else {
      next.add(path);
    }
    updateExpansion(next);
  };

  const resolvePath = useCallback(
    (relativePath: string) => {
      return joinWorkspacePath(workspacePath, relativePath);
    },
    [workspacePath],
  );

  const [remoteImage, setRemoteImage] = useState<string | null>(null);
  const previewImageSrc = useMemo(() => {
    if (!previewPath || previewKind !== "image") {
      return null;
    }
    if (pairedHost) return remoteImage;
    try {
      return convertFileSrc(resolvePath(previewPath));
    } catch {
      return null;
    }
  }, [previewPath, previewKind, resolvePath, remoteImage]);

  const openPreview = useCallback((path: string, target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    const estimatedWidth = 640;
    const estimatedHeight = 520;
    const padding = 16;
    const maxHeight = Math.min(estimatedHeight, window.innerHeight - padding * 2);
    const left = Math.min(
      Math.max(padding, rect.left - estimatedWidth - padding),
      Math.max(padding, window.innerWidth - estimatedWidth - padding),
    );
    const top = Math.min(
      Math.max(padding, rect.top - maxHeight * 0.35),
      Math.max(padding, window.innerHeight - maxHeight - padding),
    );
    const arrowTop = Math.min(
      Math.max(16, rect.top + rect.height / 2 - top),
      Math.max(16, maxHeight - 16),
    );
    setPreviewPath(path);
    setPreviewAnchor({ top, left, arrowTop, height: maxHeight });
    setPreviewSelection(null);
    setIsDragSelecting(false);
    dragAnchorLineRef.current = null;
    dragMovedRef.current = false;
  }, []);

  useEffect(() => {
    if (!previewPath) {
      return;
    }
    let cancelled = false;
    if (previewKind === "image") {
      setPreviewContent("");
      setPreviewTruncated(false);
      setPreviewError(null);
      setRemoteImage(null);
      setPreviewLoading(false);
      if (!pairedHost) return;
      const file = remoteFileTarget(encodeURIComponent(previewPath), workspacePath);
      if (!file?.image) {
        setPreviewError("Image preview unavailable.");
        return;
      }
      const controller = new AbortController();
      let url: string | undefined;
      setPreviewLoading(true);
      loadPreview(file, controller.signal)
        .then(blob => {
          if (controller.signal.aborted) return;
          url = URL.createObjectURL(blob);
          setRemoteImage(url);
        })
        .catch(reason => {
          if (!controller.signal.aborted) {
            setPreviewError(reason instanceof Error ? reason.message : String(reason));
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setPreviewLoading(false);
        });
      return () => {
        controller.abort();
        if (url) URL.revokeObjectURL(url);
      };
    }
    setPreviewLoading(true);
    setPreviewError(null);
    readWorkspaceFile(workspaceId, previewPath)
      .then((response) => {
        if (cancelled) {
          return;
        }
        setPreviewContent(response.content ?? "");
        setPreviewTruncated(Boolean(response.truncated));
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        setPreviewError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) {
          setPreviewLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [previewKind, previewPath, workspaceId, workspacePath]);

  const flatNodes = useMemo(() => {
    const rows: FileTreeRowEntry[] = [];
    const walk = (node: FileTreeNode, depth: number) => {
      const isFolder = node.type === "folder";
      const isExpanded = isFolder && expandedFolders.has(node.path);
      rows.push({ node, depth, isFolder, isExpanded });
      if (isFolder && isExpanded) {
        node.children.forEach((child) => walk(child, depth + 1));
      }
    };
    nodes.forEach((node) => walk(node, 0));
    return rows;
  }, [nodes, expandedFolders]);

  const previousModifiedPaths = useRef(modifiedPathSet);
  useEffect(() => {
    const previous = previousModifiedPaths.current;
    previousModifiedPaths.current = modifiedPathSet;
    if (!shallow) return;

    const affectedFolders = new Set<string>();
    const addAncestors = (path: string) => {
      for (let separator = path.lastIndexOf("/"); separator > 0; separator = path.lastIndexOf("/", separator - 1)) {
        affectedFolders.add(path.slice(0, separator));
      }
    };
    modifiedPathSet.forEach((path) => { if (!previous.has(path)) addAncestors(path); });
    previous.forEach((path) => { if (!modifiedPathSet.has(path)) addAncestors(path); });
    if (affectedFolders.size) refreshFolders(affectedFolders);
  }, [modifiedPathSet, refreshFolders, shallow]);

  const expandedRows = useMemo(
    () => flatNodes.filter(({ isExpanded }) => isExpanded).map(({ node }) => node.path),
    [flatNodes],
  );
  const nextFolder = loadExpandedFolders
    ? expandedRows.find((path) => !folderStatus.has(path))
    : undefined;
  useEffect(() => {
    if (nextFolder && canLoadFolders && !listingError && !isLoading && !folderRequest.current) {
      void loadFolder(nextFolder);
    }
  }, [canLoadFolders, folderStatus, isLoading, listingError, loadFolder, nextFolder]);

  // Recheck a bounded set each tick so projects with many expanded folders stay responsive.
  const folderRefreshOffset = useRef(0);
  useEffect(() => {
    if (!pollFolders || !loadExpandedFolders || listingError || !expandedRows.length) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden" || folderRequest.current) return;
      const paths = new Set<string>();
      for (let count = 0; count < Math.min(expandedRows.length, FOLDERS_PER_REFRESH); count += 1) {
        paths.add(expandedRows[folderRefreshOffset.current % expandedRows.length]);
        folderRefreshOffset.current += 1;
      }
      refreshFolders(paths);
    }, FOLDER_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [expandedRows, listingError, loadExpandedFolders, pollFolders, refreshFolders]);

  const rowVirtualizer = useVirtualizer({
    count: flatNodes.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => FILE_TREE_ROW_HEIGHT,
    overscan: 8,
  });
  const virtualRows = rowVirtualizer.getVirtualItems();

  useLayoutEffect(() => {
    const list = listRef.current;
    if (isFiltered || !flatNodes.length) {
      restoringScroll.current = true;
      return;
    }
    if (!list || !restoringScroll.current) return;
    list.scrollTop = scrollTop.current;
    const moreRowsPending = isLoading || Boolean(nextFolder) || Boolean(folderRequest.current);
    if (list.scrollTop === scrollTop.current || !moreRowsPending) restoringScroll.current = false;
  }, [flatNodes.length, folderStatus, isFiltered, isLoading, nextFolder]);

  useEffect(() => {
    if (!isDragSelecting) {
      return;
    }
    const handleMouseUp = () => {
      setIsDragSelecting(false);
      dragAnchorLineRef.current = null;
    };
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, [isDragSelecting]);

  const selectRangeFromAnchor = useCallback((anchor: number, index: number) => {
    const start = Math.min(anchor, index);
    const end = Math.max(anchor, index);
    setPreviewSelection({ start, end });
  }, []);

  const handleSelectLine = useCallback(
    (index: number, event: MouseEvent<HTMLButtonElement>) => {
      if (dragMovedRef.current) {
        dragMovedRef.current = false;
        return;
      }
      if (event.shiftKey && previewSelection) {
        const anchor = previewSelection.start;
        selectRangeFromAnchor(anchor, index);
        return;
      }
      setPreviewSelection({ start: index, end: index });
    },
    [previewSelection, selectRangeFromAnchor],
  );

  const handleLineMouseDown = useCallback(
    (index: number, event: MouseEvent<HTMLButtonElement>) => {
      if (previewKind !== "text" || event.button !== 0) {
        return;
      }
      event.preventDefault();
      setIsDragSelecting(true);
      const anchor =
        event.shiftKey && previewSelection ? previewSelection.start : index;
      dragAnchorLineRef.current = anchor;
      dragMovedRef.current = false;
      selectRangeFromAnchor(anchor, index);
    },
    [previewKind, previewSelection, selectRangeFromAnchor],
  );

  const handleLineMouseEnter = useCallback(
    (index: number, _event: MouseEvent<HTMLButtonElement>) => {
      if (!isDragSelecting) {
        return;
      }
      const anchor = dragAnchorLineRef.current;
      if (anchor === null) {
        return;
      }
      if (anchor !== index) {
        dragMovedRef.current = true;
      }
      selectRangeFromAnchor(anchor, index);
    },
    [isDragSelecting, selectRangeFromAnchor],
  );

  const handleLineMouseUp = useCallback(() => {
    if (!isDragSelecting) {
      return;
    }
    setIsDragSelecting(false);
    dragAnchorLineRef.current = null;
  }, [isDragSelecting]);

  const selectionHints = useMemo(
    () =>
      previewKind === "text"
        ? ["Shift + click or drag + click", "for multi-line selection"]
        : [],
    [previewKind],
  );

  const handleAddSelection = useCallback(() => {
    if (
      !canInsertText ||
      previewKind !== "text" ||
      !previewPath ||
      !previewSelection ||
      !onInsertText
    ) {
      return;
    }
    const lines = previewContent.split("\n");
    const selected = lines.slice(previewSelection.start, previewSelection.end + 1);
    const language = languageFromPath(previewPath);
    const fence = language ? `\`\`\`${language}` : "```";
    const start = previewSelection.start + 1;
    const end = previewSelection.end + 1;
    const rangeLabel = start === end ? `L${start}` : `L${start}-L${end}`;
    const snippet = `${previewPath}:${rangeLabel}\n${fence}\n${selected.join("\n")}\n\`\`\``;
    onInsertText(snippet);
    closePreview();
  }, [
    canInsertText,
    previewContent,
    previewKind,
    previewPath,
    previewSelection,
    onInsertText,
    closePreview,
  ]);

  const showMenu = useCallback(
    async (event: MouseEvent<HTMLButtonElement>, relativePath: string) => {
      event.preventDefault();
      event.stopPropagation();
      const menu = await Menu.new({
        items: [
          await MenuItem.new({
            text: "Add to chat",
            enabled: canInsertText,
            action: async () => {
              if (!canInsertText) {
                return;
              }
              onInsertText?.(relativePath);
            },
          }),
          ...(pairedHost ? [] : [await MenuItem.new({
            text: revealInFileManagerLabel(),
            action: async () => {
              await revealItemInDir(resolvePath(relativePath));
            },
          })]),
        ],
      });
      const window = getCurrentWindow();
      const position = new LogicalPosition(event.clientX, event.clientY);
      await menu.popup(position, window);
    },
    [canInsertText, onInsertText, resolvePath],
  );

  const renderRow = (entry: FileTreeRowEntry) => {
    const { node, depth, isFolder, isExpanded } = entry;
    const fileTypeIconUrl = isFolder ? null : getFileTypeIconUrl(node.path);
    return (
      <div className="file-tree-row-wrap">
        <button
          type="button"
          className={`file-tree-row${isFolder ? " is-folder" : " is-file"}`}
          aria-expanded={isFolder ? isExpanded : undefined}
          style={{ paddingLeft: `${depth * 10}px` }}
          onClick={(event) => {
            if (isFolder) {
              toggleFolder(node.path);
              return;
            }
            openPreview(node.path, event.currentTarget);
          }}
          onContextMenu={(event) => {
            void showMenu(event, node.path);
          }}
        >
          {isFolder ? (
            <span className={`file-tree-chevron${isExpanded ? " is-open" : ""}`}>
              ›
            </span>
          ) : (
            <span className="file-tree-spacer" aria-hidden />
          )}
          <span className="file-tree-icon" aria-hidden>
            {isFolder ? (
              <Folder size={12} />
            ) : fileTypeIconUrl ? (
              <img
                className="file-tree-icon-image"
                src={fileTypeIconUrl}
                alt=""
                loading="lazy"
                decoding="async"
              />
            ) : (
              <File size={12} />
            )}
          </span>
          <span className="file-tree-name">{node.name}</span>
          {loadExpandedFolders && isFolder && isExpanded && folderStatus.get(node.path) && (
            <small role="status">{folderStatus.get(node.path)}</small>
          )}
        </button>
        {!isFolder && (
          <button
            type="button"
            className="ghost icon-button file-tree-action"
            onClick={(event) => {
              event.stopPropagation();
              if (!canInsertText) {
                return;
              }
              onInsertText?.(node.path);
            }}
            disabled={!canInsertText}
            aria-label={`Mention ${node.name}`}
            title="Mention in chat"
          >
            <Plus size={10} aria-hidden />
          </button>
        )}
      </div>
    );
  };

  return (
    <PanelShell
      filePanelMode={filePanelMode}
      onFilePanelModeChange={onFilePanelModeChange}
      className="file-tree-panel"
      headerClassName="git-panel-header"
      headerRight={
        <PanelMeta className="file-tree-meta">
          <div className="file-tree-count">
            {displayedError ? (paths.length ? "Cached files" : "Files unavailable") : visibleEntries.length
              ? normalizedQuery
                ? `${visibleEntries.length} match${visibleEntries.length === 1 ? "" : "es"}`
                : filterMode === "modified"
                  ? `${visibleEntries.length} modified`
                  : `${visibleEntries.length} ${loadExpandedFolders ? "item" : "file"}${visibleEntries.length === 1 ? "" : "s"}`
              : showLoading
                ? "Loading files"
                : filterMode === "modified"
                  ? "No modified"
                  : "No files"}
          </div>
          {canRefresh && (
            <button
              type="button"
              className="ghost icon-button file-tree-toggle"
              onClick={refreshTree}
              disabled={displayedLoading}
              aria-label="Refresh files"
              title="Refresh files"
            >
              <RefreshCw aria-hidden />
            </button>
          )}
          {hasFolders && !loadExpandedFolders ? (
            <button
              type="button"
              className="ghost icon-button file-tree-toggle"
              onClick={toggleAllFolders}
              aria-label={allVisibleExpanded ? "Collapse all folders" : "Expand all folders"}
              title={allVisibleExpanded ? "Collapse all folders" : "Expand all folders"}
            >
              <ChevronsUpDown aria-hidden />
            </button>
          ) : null}
        </PanelMeta>
      }
      search={
        <PanelSearchField
          className="file-tree-search"
          inputClassName="file-tree-search-input"
          placeholder={lazy && !searchListing ? "Filter loaded items" : "Filter files and folders"}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Filter files and folders"
          icon={<Search aria-hidden />}
          trailing={<>
            {onShowInternalChange && (
              <button
                type="button"
                className={`ghost icon-button file-tree-search-filter${showInternal ? " is-active" : ""}`}
                onClick={() => onShowInternalChange(!showInternal)}
                aria-pressed={showInternal}
                aria-label="Show internal files"
                title="Show internal files"
              >
                <Eye size={14} aria-hidden />
              </button>
            )}
            <button
              type="button"
              className={`ghost icon-button file-tree-search-filter${filterMode === "modified" ? " is-active" : ""}`}
              onClick={() => {
                setFilterMode((prev) => (prev === "all" ? "modified" : "all"));
              }}
              aria-pressed={filterMode === "modified"}
              aria-label={
                filterMode === "modified" ? "Show all files" : "Show modified files only"
              }
              title={filterMode === "modified" ? "Show all files" : "Show modified files only"}
            >
              <GitBranch size={14} aria-hidden />
            </button>
          </>}
        />
      }
    >
      {displayedError && (
        <div role="status" className="file-tree-notice">
          <span>{displayedError}</span>
          {canRefresh && <button className="ghost" type="button" onClick={refreshTree} disabled={displayedLoading}>Retry</button>}
        </div>
      )}
      <div
        className="file-tree-list"
        ref={listRef}
        onScroll={(event) => {
          if (isFiltered || !flatNodes.length) return;
          const list = event.currentTarget;
          // A partially loaded tree may clamp the offset until more rows arrive.
          if (restoringScroll.current && list.scrollTop < scrollTop.current
              && list.scrollTop === Math.max(0, list.scrollHeight - list.clientHeight)) return;
          restoringScroll.current = false;
          scrollTop.current = list.scrollTop;
          window.clearTimeout(scrollSaveTimer.current);
          scrollSaveTimer.current = window.setTimeout(() => {
            scrollSaveTimer.current = undefined;
            persistView();
          }, 150);
        }}
        style={{ ["--file-tree-row-height" as string]: `${FILE_TREE_ROW_HEIGHT}px` }}
      >
        {showLoading ? (
          <div className="file-tree-skeleton">
            {Array.from({ length: 8 }).map((_, index) => (
              <div
                className="file-tree-skeleton-row"
                key={`file-tree-skeleton-${index}`}
                style={{ width: `${68 + index * 3}%` }}
              />
            ))}
          </div>
        ) : displayedError && !paths.length ? null : nodes.length === 0 ? (
          <div className="file-tree-empty">
            {normalizedQuery
              ? filterMode === "modified"
                ? "No modified files match your filter."
                : "No matches found."
              : filterMode === "modified"
                ? "No modified files."
                : "No files available."}
          </div>
        ) : (
          <div
            className="file-tree-virtual"
            style={{ height: rowVirtualizer.getTotalSize() }}
          >
            {virtualRows.map((virtualRow) => {
              const entry = flatNodes[virtualRow.index];
              if (!entry) {
                return null;
              }
              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  {renderRow(entry)}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {previewPath && previewAnchor
        ? createPortal(
            <FilePreviewPopover
              path={previewPath}
              absolutePath={resolvePath(previewPath)}
              content={previewContent}
              truncated={previewTruncated}
              previewKind={previewKind}
              imageSrc={previewImageSrc}
              openTargets={openTargets}
              openAppIconById={openAppIconById}
              selectedOpenAppId={selectedOpenAppId}
              onSelectOpenAppId={onSelectOpenAppId}
              selection={previewSelection}
              onSelectLine={handleSelectLine}
              onLineMouseDown={handleLineMouseDown}
              onLineMouseEnter={handleLineMouseEnter}
              onLineMouseUp={handleLineMouseUp}
              onClearSelection={() => setPreviewSelection(null)}
              onAddSelection={handleAddSelection}
              canInsertText={canInsertText}
              onClose={closePreview}
              selectionHints={selectionHints}
              style={{
                position: "fixed",
                top: previewAnchor.top,
                left: previewAnchor.left,
                width: 640,
                maxHeight: previewAnchor.height,
                ["--file-preview-arrow-top" as string]: `${previewAnchor.arrowTop}px`,
              }}
              isLoading={previewLoading}
              error={previewError}
            />,
            document.body,
          )
        : null}
    </PanelShell>
  );
}
