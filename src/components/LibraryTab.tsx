import React, { useEffect, useMemo, useState } from "react";
import {
  ConfirmModal,
  DialogButton,
  DropdownItem,
  Focusable,
  GamepadEvent,
  PanelSection,
  PanelSectionRow,
  SingleDropdownOption,
  ToggleField,
  showModal,
} from "@decky/ui";
import {
  FaArrowLeft,
  FaCheckCircle,
  FaCompressArrowsAlt,
  FaEllipsisV,
  FaEye,
  FaFilm,
  FaFilter,
  FaHdd,
  FaImage,
  FaImages,
  FaLayerGroup,
  FaPaperPlane,
  FaPen,
  FaPlay,
  FaRegCircle,
  FaShareAlt,
  FaStar,
  FaSync,
  FaTimes,
  FaTrash,
  FaUndo,
} from "react-icons/fa";
import {
  CompPreset,
  CompressionStatus,
  PluginSettings,
  RecordingItem,
  SnapshotItem,
  getFilmstrip,
} from "../api";
import { useI18n } from "../i18n";
import { requestThumbnail, snapshotThumbnailCache, thumbCacheKey } from "../thumbCache";
import { ActionMenuItem, ActionMenuModal } from "./ActionMenuModal";
import { PhotoViewerModal } from "./PhotoViewerModal";
import { RunningGameInfo } from "./RecordingControls";
import { RenameModal } from "./RenameModal";
import { VideoPickerModal } from "./VideoPickerModal";
import { VideoPlayerModal } from "./VideoPlayerModal";
import {
  CollapsibleSection,
  ProgressCard,
  StatusBanner,
  extractGameGroup,
  formatBytes,
  formatDuration,
  formatRecordingTitle,
  formatRelativeDate,
} from "./ui";

const filmstripFramesCache = new Map<string, string[]>();

type FilterMode = "all" | "game" | "uncompressed" | "compressed";
type SortMode = "recent" | "size" | "duration";
type LibraryView = "videos" | "photos";

interface Props {
  settings: PluginSettings;
  recordings: RecordingItem[];
  snapshots: SnapshotItem[];
  compression: CompressionStatus;
  runningApp: RunningGameInfo | null;
  onSettingChange: (patch: Partial<PluginSettings>) => void;
  onRefresh: () => void;
  onCompress: (path: string) => void;
  onShareCompress?: (path: string) => void;
  onCompressBatch: (paths: string[]) => Promise<void> | void;
  onCancelCompress: () => void;
  onDelete: (path: string) => Promise<void> | void;
  onDeleteBatch: (paths: string[]) => Promise<void> | void;
  onRename: (path: string, newName: string) => Promise<void>;
  onRenameSnapshot: (path: string, newName: string) => Promise<void>;
  onDeleteSnapshot: (path: string) => Promise<void> | void;
  onDeleteSnapshots: (paths: string[]) => Promise<void> | void;
  onMergeSelected?: (paths: string[]) => Promise<void> | void;
  onSetVideoThumbFromImage?: (videoPath: string, imagePath: string) => Promise<void> | void;
  onClearVideoThumb?: (videoPath: string) => Promise<void> | void;
  onExportPaths: (paths: string[]) => void;
  onBeforeOpenPlayer: () => void;
  onReturnToLibrary: () => void;
}

function resLabel(width: number, height: number): string {
  if (!width || !height) return "";
  if (height >= 2160) return "4K";
  return `${height}p`;
}

function normalizeGameNeedle(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function fileStem(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(0, dot) : filename;
}

export const LibraryTab: React.FC<Props> = ({
  settings,
  recordings,
  snapshots,
  compression,
  runningApp,
  onSettingChange,
  onRefresh,
  onCompress,
  onShareCompress,
  onCompressBatch,
  onCancelCompress,
  onDelete,
  onDeleteBatch,
  onRename,
  onRenameSnapshot,
  onDeleteSnapshot,
  onDeleteSnapshots,
  onMergeSelected,
  onSetVideoThumbFromImage,
  onClearVideoThumb,
  onExportPaths,
  onBeforeOpenPlayer,
  onReturnToLibrary,
}) => {
  const { isEs, T } = useI18n();
  const [viewMode, setViewMode] = useState<LibraryView>("videos");
  const [photoVideoStem, setPhotoVideoStem] = useState<string | null>(null);
  const [photoVideoTitle, setPhotoVideoTitle] = useState<string>("");

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>(() => snapshotThumbnailCache(recordings));
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [sortMode, setSortMode] = useState<SortMode>("recent");
  const [gameGroupFilter, setGameGroupFilter] = useState<string>("__all__");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [animPreview, setAnimPreview] = useState<{ path: string; frames: string[]; idx: number } | null>(null);
  const [merging, setMerging] = useState(false);

  const animatedEnabled = settings.animated_preview !== false;

  const isPathBusy = (path: string): boolean => {
    if (!compression.active) return false;
    if (compression.source_path === path) return true;
    return Boolean(compression.queued_paths?.includes(path));
  };

  useEffect(() => {
    const valid = new Set([
      ...recordings.map((r) => r.path),
      ...snapshots.map((s) => s.path),
    ]);
    setSelectedPaths((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((p) => {
        if (valid.has(p)) {
          next.add(p);
        } else {
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [recordings, snapshots]);

  useEffect(() => {
    if (selectionMode && selectedPaths.size === 0) {
      setSelectionMode(false);
    }
  }, [selectionMode, selectedPaths.size]);

  useEffect(() => {
    let cancelled = false;
    const snap = snapshotThumbnailCache(recordings);
    setThumbs(snap);
    const queue = recordings.filter((item) => !snap[thumbCacheKey(item)]);
    let cursor = 0;
    const retry: RecordingItem[] = [];
    let timer: number | undefined;
    const worker = async () => {
      while (!cancelled && cursor < queue.length) {
        const item = queue[cursor++];
        const url = await requestThumbnail(item);
        if (cancelled) return;
        if (!url) {
          retry.push(item);
          continue;
        }
        setThumbs((prev) => ({ ...prev, [thumbCacheKey(item)]: url }));
      }
    };
    const run = () => Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
    void run().then(() => {
      if (cancelled || !retry.length) return;
      timer = window.setTimeout(() => {
        queue.splice(0, queue.length, ...retry);
        cursor = 0;
        void run();
      }, 1200);
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [recordings]);

  // Battery-friendly animated thumbnail preview (active only when enabled + card focused)
  useEffect(() => {
    if (!animatedEnabled || selectionMode || viewMode !== "videos" || !focusedPath) {
      setAnimPreview(null);
      return;
    }
    const targetItem = recordings.find((r) => r.path === focusedPath);
    if (!targetItem) {
      setAnimPreview(null);
      return;
    }
    const cacheKey = `${targetItem.path}:${targetItem.mtime}:${targetItem.size_bytes}`;
    let cancelled = false;
    let cycleTimer: number | undefined;

    const startCycle = (frames: string[]) => {
      if (cancelled || frames.length <= 1) return;
      setAnimPreview({ path: targetItem.path, frames, idx: 0 });
      cycleTimer = window.setInterval(() => {
        setAnimPreview((cur) =>
          cur && cur.path === targetItem.path
            ? { ...cur, idx: (cur.idx + 1) % cur.frames.length }
            : cur
        );
      }, 650);
    };

    const delayTimer = window.setTimeout(() => {
      const cached = filmstripFramesCache.get(cacheKey);
      if (cached && cached.length > 0) {
        startCycle(cached);
        return;
      }
      void getFilmstrip(targetItem.path)
        .then((info) => {
          if (cancelled || !info?.frames?.length) return;
          filmstripFramesCache.set(cacheKey, info.frames);
          startCycle(info.frames);
        })
        .catch(() => undefined);
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(delayTimer);
      window.clearInterval(cycleTimer);
      setAnimPreview(null);
    };
  }, [animatedEnabled, focusedPath, recordings, selectionMode, viewMode]);

  const gameGroups = useMemo(() => {
    const counts = new Map<string, number>();
    const list = viewMode === "photos" ? snapshots : recordings;
    for (const entry of list) {
      const grp = extractGameGroup(entry.filename, T.gameGroupGeneral);
      counts.set(grp, (counts.get(grp) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [T.gameGroupGeneral, recordings, snapshots, viewMode]);

  useEffect(() => {
    if (gameGroupFilter !== "__all__" && !gameGroups.some((g) => g.name === gameGroupFilter)) {
      setGameGroupFilter("__all__");
    }
  }, [gameGroupFilter, gameGroups]);

  const visibleRecordings = useMemo(() => {
    const needle = runningApp ? normalizeGameNeedle(runningApp.name) : "";
    const filtered = recordings.filter((item) => {
      if (gameGroupFilter !== "__all__") {
        if (extractGameGroup(item.filename, T.gameGroupGeneral) !== gameGroupFilter) return false;
      }
      if (filterMode === "uncompressed") return !item.already_compressed;
      if (filterMode === "compressed") return item.already_compressed;
      if (filterMode === "game" && needle) {
        return item.filename.toLowerCase().includes(needle);
      }
      return true;
    });
    const sorted = filtered.slice();
    if (sortMode === "size") {
      sorted.sort((a, b) => b.size_bytes - a.size_bytes);
    } else if (sortMode === "duration") {
      sorted.sort((a, b) => b.duration_sec - a.duration_sec);
    } else {
      sorted.sort((a, b) => b.mtime - a.mtime);
    }
    return sorted;
  }, [T.gameGroupGeneral, filterMode, gameGroupFilter, recordings, runningApp, sortMode]);

  const visibleSnapshots = useMemo(() => {
    return snapshots.filter((s) => {
      if (photoVideoStem) {
        if (
          s.source_stem !== photoVideoStem &&
          !s.filename.startsWith(`${photoVideoStem}_snap_`) &&
          !s.filename.startsWith(`${photoVideoStem}_gif_`)
        ) {
          return false;
        }
      }
      if (gameGroupFilter !== "__all__") {
        if (extractGameGroup(s.filename, T.gameGroupGeneral) !== gameGroupFilter) return false;
      }
      return true;
    });
  }, [T.gameGroupGeneral, gameGroupFilter, photoVideoStem, snapshots]);

  const storageByGame = useMemo(() => {
    const groups = new Map<
      string,
      { name: string; count: number; totalBytes: number; uncompressedPaths: string[]; uncompressedBytes: number }
    >();
    let grandTotal = 0;
    for (const r of recordings) {
      grandTotal += r.size_bytes;
      const name = extractGameGroup(r.filename, T.gameGroupGeneral);
      let g = groups.get(name);
      if (!g) {
        g = { name, count: 0, totalBytes: 0, uncompressedPaths: [], uncompressedBytes: 0 };
        groups.set(name, g);
      }
      g.count += 1;
      g.totalBytes += r.size_bytes;
      if (!r.already_compressed) {
        g.uncompressedPaths.push(r.path);
        g.uncompressedBytes += r.size_bytes;
      }
    }
    const list = Array.from(groups.values())
      .map((g) => ({
        ...g,
        estSavingsBytes: Math.round(g.uncompressedBytes * 0.45),
        sharePct: grandTotal > 0 ? Math.min(100, (g.totalBytes / grandTotal) * 100) : 0,
      }))
      .sort((a, b) => b.totalBytes - a.totalBytes);
    const totalEstSavings = list.reduce((acc, g) => acc + g.estSavingsBytes, 0);
    return { list, grandTotal, totalEstSavings };
  }, [T.gameGroupGeneral, recordings]);

  const totalBytes = useMemo(() => {
    const list = viewMode === "photos" ? visibleSnapshots : visibleRecordings;
    return list.reduce((acc, r) => acc + r.size_bytes, 0);
  }, [viewMode, visibleRecordings, visibleSnapshots]);

  const compOpts: SingleDropdownOption[] = useMemo(
    () =>
      (Object.keys(T.compOptions) as CompPreset[]).map((k) => ({
        data: k,
        label: T.compOptions[k],
      })),
    [T.compOptions]
  );

  const threadOpts: SingleDropdownOption[] = useMemo(
    () => [
      { data: 4, label: T.compThreadOptions["4"] },
      { data: 2, label: T.compThreadOptions["2"] },
      { data: 0, label: T.compThreadOptions["0"] },
    ],
    [T.compThreadOptions]
  );

  const switchView = (mode: LibraryView, stem: string | null = null, title = "") => {
    setViewMode(mode);
    setPhotoVideoStem(stem);
    setPhotoVideoTitle(title);
    setSelectionMode(false);
    setSelectedPaths(new Set());
    setFocusedPath(null);
  };

  const countSnapshotsForVideo = (item: RecordingItem): number => {
    const stem = fileStem(item.filename);
    return snapshots.filter(
      (s) =>
        s.source_stem === stem ||
        s.filename.startsWith(`${stem}_snap_`) ||
        s.filename.startsWith(`${stem}_gif_`)
    ).length;
  };

  const toggleSelect = (path: string, enterModeIfSelected = false) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
        if (next.size === 0) {
          setSelectionMode(false);
        }
      } else {
        next.add(path);
        if (enterModeIfSelected) {
          setSelectionMode(true);
        }
      }
      return next;
    });
  };

  const activeItemsList = viewMode === "photos" ? visibleSnapshots : visibleRecordings;

  const selectAll = () => {
    if (activeItemsList.length === 0) return;
    setSelectionMode(true);
    setSelectedPaths(new Set(activeItemsList.map((r) => r.path)));
  };

  const deselectAll = () => {
    setSelectedPaths(new Set());
    setSelectionMode(false);
  };

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelectedPaths(new Set());
  };

  const openPlayer = (item: RecordingItem) => {
    onBeforeOpenPlayer();
    showModal(
      <VideoPlayerModal
        item={item}
        onReturnToLibrary={onReturnToLibrary}
        onClipsChanged={onRefresh}
      />
    );
  };

  const openPhotoViewer = (index: number) => {
    if (visibleSnapshots.length === 0) return;
    onBeforeOpenPlayer();
    showModal(
      <PhotoViewerModal
        items={visibleSnapshots}
        initialIndex={index}
        recordings={recordings}
        thumbs={thumbs}
        onSetVideoThumbnail={
          onSetVideoThumbFromImage
            ? async (videoPath, imagePath) => {
                await onSetVideoThumbFromImage(videoPath, imagePath);
              }
            : undefined
        }
        onDelete={async (path) => {
          await onDeleteSnapshot(path);
        }}
        onReturnToLibrary={onReturnToLibrary}
      />
    );
  };

  const openRenameVideo = (item: RecordingItem) => {
    showModal(<RenameModal item={item} onRename={onRename} />);
  };

  const openRenamePhoto = (item: SnapshotItem) => {
    showModal(<RenameModal item={item} onRename={onRenameSnapshot} />);
  };

  const confirmDeleteSingle = (item: RecordingItem) => {
    showModal(
      <ConfirmModal
        strTitle={T.confirmDelTitle}
        strDescription={`${T.confirmDelDesc}\n${item.filename}`}
        onOK={() => onDelete(item.path)}
      />
    );
  };

  const confirmDeletePhoto = (item: SnapshotItem) => {
    showModal(
      <ConfirmModal
        strTitle={T.confirmDelPhotoTitle}
        strDescription={`${T.confirmDelPhotoDesc}\n${item.filename}`}
        onOK={() => onDeleteSnapshot(item.path)}
      />
    );
  };

  const confirmDeleteSelected = () => {
    const paths = Array.from(selectedPaths);
    if (paths.length === 0) return;
    showModal(
      <ConfirmModal
        strTitle={viewMode === "photos" ? T.confirmBatchDelPhotoTitle : T.confirmBatchDelTitle}
        strDescription={`${viewMode === "photos" ? T.confirmBatchDelPhotoDesc : T.confirmBatchDelDesc} (${paths.length})`}
        onOK={async () => {
          if (viewMode === "photos") {
            await onDeleteSnapshots(paths);
          } else {
            await onDeleteBatch(paths);
          }
          setSelectedPaths(new Set());
          setSelectionMode(false);
        }}
      />
    );
  };

  const handleCompressSelected = async () => {
    const paths = Array.from(selectedPaths);
    if (paths.length === 0) return;
    await onCompressBatch(paths);
    setSelectedPaths(new Set());
    setSelectionMode(false);
  };

  const handleExportSelected = () => {
    const paths = Array.from(selectedPaths);
    if (paths.length === 0) return;
    setSelectedPaths(new Set());
    setSelectionMode(false);
    onExportPaths(paths);
  };

  const handleMergeSelectedClick = async () => {
    if (!onMergeSelected || merging) return;
    const paths = Array.from(selectedPaths);
    if (paths.length < 2) return;
    setMerging(true);
    try {
      await onMergeSelected(paths);
      setSelectedPaths(new Set());
      setSelectionMode(false);
    } finally {
      setMerging(false);
    }
  };

  const openVideoContextMenu = (item: RecordingItem) => {
    const busyItem = isPathBusy(item.path);
    const snapCount = countSnapshotsForVideo(item);
    const stem = fileStem(item.filename);
    const parsed = formatRecordingTitle(item.filename);
    const subParts = [formatDuration(item.duration_sec), formatBytes(item.size_bytes)];
    if (parsed.badgeDate) subParts.push(parsed.badgeDate);

    const actions: ActionMenuItem[] = [
      {
        id: "play",
        label: T.playBtn,
        icon: <FaPlay size={11} color="#86efac" />,
        onSelect: () => openPlayer(item),
      },
      {
        id: "images",
        label: snapCount > 0 ? `${T.imagesBtn} (${snapCount})` : T.imagesBtn,
        icon: <FaImages size={11} color="#7dd3fc" />,
        onSelect: () => switchView("photos", stem, parsed.title),
      },
      {
        id: "rename",
        label: T.renameBtn,
        icon: <FaPen size={11} color="#fcd34d" />,
        disabled: busyItem,
        onSelect: () => openRenameVideo(item),
      },
      {
        id: "compress",
        label: T.compressBtn,
        icon: <FaCompressArrowsAlt size={11} color="#93c5fd" />,
        disabled: busyItem,
        onSelect: () => onCompress(item.path),
      },
      ...(onShareCompress
        ? [
            {
              id: "share25",
              label: T.shareCompress25Btn,
              icon: <FaPaperPlane size={11} color="#a78bfa" />,
              disabled: busyItem,
              onSelect: () => onShareCompress(item.path),
            },
          ]
        : []),
      {
        id: "export",
        label: T.exportBtn,
        icon: <FaShareAlt size={11} color="#6ee7b7" />,
        onSelect: () => onExportPaths([item.path]),
      },
      {
        id: "select",
        label: T.selectBtn,
        icon: <FaCheckCircle size={11} color="#60a5fa" />,
        onSelect: () => {
          setSelectionMode(true);
          setSelectedPaths((prev) => {
            const next = new Set(prev);
            next.add(item.path);
            return next;
          });
        },
      },
      ...(item.has_custom_thumb && onClearVideoThumb
        ? [
            {
              id: "restore-thumb",
              label: T.restoreAutoThumbBtn,
              icon: <FaUndo size={11} color="#94a3b8" />,
              onSelect: () => void onClearVideoThumb(item.path),
            },
          ]
        : []),
      {
        id: "delete",
        label: T.deleteBtn,
        icon: <FaTrash size={11} />,
        tone: "destructive",
        disabled: busyItem,
        separatorBefore: true,
        onSelect: () => confirmDeleteSingle(item),
      },
    ];

    showModal(
      <ActionMenuModal title={parsed.title} subtitle={subParts.join(" · ")} items={actions} />
    );
  };

  const openPhotoContextMenu = (item: SnapshotItem, index: number) => {
    const parsed = formatRecordingTitle(item.filename);
    const extTag = (item.filename.split(".").pop() || "PNG").toUpperCase();
    const subtitle = `${extTag} · ${formatBytes(item.size_bytes)}${parsed.badgeDate ? ` · ${parsed.badgeDate}` : ""}`;

    const actions: ActionMenuItem[] = [
      {
        id: "view",
        label: T.viewPhotoBtn,
        icon: <FaEye size={11} color="#86efac" />,
        onSelect: () => openPhotoViewer(index),
      },
      ...(recordings.length > 0 && onSetVideoThumbFromImage
        ? [
            {
              id: "set-thumb",
              label: T.setAsThumbBtn,
              icon: <FaImage size={11} color="#38bdf8" />,
              onSelect: () => {
                showModal(
                  <VideoPickerModal
                    recordings={recordings}
                    thumbs={thumbs}
                    sourceStem={item.source_stem}
                    onPick={async (rec) => {
                      await onSetVideoThumbFromImage(rec.path, item.path);
                    }}
                  />
                );
              },
            },
          ]
        : []),
      {
        id: "rename",
        label: T.renameBtn,
        icon: <FaPen size={11} color="#fcd34d" />,
        onSelect: () => openRenamePhoto(item),
      },
      {
        id: "export",
        label: T.exportBtn,
        icon: <FaShareAlt size={11} color="#6ee7b7" />,
        onSelect: () => onExportPaths([item.path]),
      },
      {
        id: "select",
        label: T.selectBtn,
        icon: <FaCheckCircle size={11} color="#60a5fa" />,
        onSelect: () => {
          setSelectionMode(true);
          setSelectedPaths((prev) => {
            const next = new Set(prev);
            next.add(item.path);
            return next;
          });
        },
      },
      {
        id: "delete",
        label: T.deleteBtn,
        icon: <FaTrash size={11} />,
        tone: "destructive",
        separatorBefore: true,
        onSelect: () => confirmDeletePhoto(item),
      },
    ];

    showModal(<ActionMenuModal title={parsed.title} subtitle={subtitle} items={actions} />);
  };

  const selCount = selectedPaths.size;
  const anySelectedBusy = viewMode === "videos" && Array.from(selectedPaths).some((p) => isPathBusy(p));
  const hasActiveFilters = filterMode !== "all" || sortMode !== "recent" || gameGroupFilter !== "__all__";

  const filterChoices: { id: FilterMode; label: string }[] = [
    { id: "all", label: T.filterAll },
    ...(runningApp ? [{ id: "game" as FilterMode, label: T.filterGame }] : []),
    { id: "uncompressed", label: T.filterUncompressed },
    { id: "compressed", label: T.filterCompressed },
  ];

  const sortChoices: { id: SortMode; label: string }[] = [
    { id: "recent", label: T.sortRecent },
    { id: "size", label: T.sortSize },
    { id: "duration", label: T.sortDuration },
  ];

  const queueBadge =
    compression.queue_total && compression.queue_total > 1
      ? `${compression.queue_index || 1}/${compression.queue_total}`
      : undefined;

  const compPresetShort = T.compShort[settings.compression_preset] || settings.compression_preset;
  const compThreadsShort = (settings.compression_threads ?? 4) === 0 ? "max" : `${settings.compression_threads ?? 4}h`;
  const compSummary = `${compPresetShort} · ${compThreadsShort} · ${
    settings.replace_original_on_compress ? T.replaceOriginalShort : T.keepOriginalShort
  }`;

  const allSelected = activeItemsList.length > 0 && selCount === activeItemsList.length;

  const sectionHeaderCount =
    viewMode === "photos"
      ? `${visibleSnapshots.length}/${snapshots.length}`
      : `${visibleRecordings.length}/${recordings.length}`;

  return (
    <PanelSection title={`${T.sectionRecordings} (${sectionHeaderCount} · ${formatBytes(totalBytes)})`}>
      {compression.active && (
        <PanelSectionRow>
          <ProgressCard
            title={T.compressing}
            subtitle={compression.current_filename}
            percent={compression.percent}
            badge={queueBadge}
            metaLeft={compression.speed ? `${compression.speed}` : undefined}
            metaRight={compression.eta_sec > 0 ? `ETA ~${Math.ceil(compression.eta_sec)}s` : undefined}
            actionLabel={T.cancelComp}
            onAction={onCancelCompress}
          />
        </PanelSectionRow>
      )}

      {compression.error && !compression.active && (
        <PanelSectionRow>
          <StatusBanner tone="error" title={T.compressing} body={compression.error} />
        </PanelSectionRow>
      )}

      {!selectionMode ? (
        <PanelSectionRow>
          <Focusable
            flow-children="row"
            style={{
              display: "grid",
              gridTemplateColumns: viewMode === "videos" ? "1fr 1fr 34px 34px" : "1fr 1fr 34px",
              gap: "5px",
              width: "100%",
            }}
          >
            <Focusable
              role="button"
              tabIndex={0}
              noFocusRing
              className="dr-seg-btn"
              focusClassName="dr-focus"
              aria-pressed={viewMode === "videos"}
              style={{ fontSize: "10.5px", padding: "6px 4px" }}
              onClick={() => switchView("videos")}
              onOKButton={(e) => {
                e.stopPropagation();
                switchView("videos");
              }}
            >
              <FaFilm size={10} />
              <span>
                {T.viewVideos} ({recordings.length})
              </span>
            </Focusable>

            <Focusable
              role="button"
              tabIndex={0}
              noFocusRing
              className="dr-seg-btn"
              focusClassName="dr-focus"
              aria-pressed={viewMode === "photos"}
              style={{ fontSize: "10.5px", padding: "6px 4px" }}
              onClick={() => switchView("photos", null, "")}
              onOKButton={(e) => {
                e.stopPropagation();
                switchView("photos", null, "");
              }}
            >
              <FaImages size={10} />
              <span>
                {T.viewImages} ({snapshots.length})
              </span>
            </Focusable>

            {viewMode === "videos" && (
              <Focusable
                role="button"
                tabIndex={0}
                noFocusRing
                className="dr-seg-btn"
                focusClassName="dr-focus"
                aria-label={T.filtersBtn}
                aria-pressed={filtersOpen || hasActiveFilters}
                aria-disabled={recordings.length === 0}
                style={{ position: "relative", padding: "6px 0" }}
                onClick={() => {
                  if (recordings.length > 0) setFiltersOpen((v) => !v);
                }}
                onOKButton={(e) => {
                  e.stopPropagation();
                  if (recordings.length > 0) setFiltersOpen((v) => !v);
                }}
              >
                <FaFilter size={10} />
                {hasActiveFilters ? (
                  <span
                    style={{
                      position: "absolute",
                      top: "4px",
                      right: "4px",
                      width: "5px",
                      height: "5px",
                      borderRadius: "999px",
                      background: "#38bdf8",
                    }}
                  />
                ) : null}
              </Focusable>
            )}

            <Focusable
              role="button"
              tabIndex={0}
              noFocusRing
              className="dr-seg-btn"
              focusClassName="dr-focus"
              aria-label={T.refreshBtn}
              style={{ padding: "6px 0" }}
              onClick={onRefresh}
              onOKButton={(e) => {
                e.stopPropagation();
                onRefresh();
              }}
            >
              <FaSync size={10} />
            </Focusable>
          </Focusable>
        </PanelSectionRow>
      ) : (
        <PanelSectionRow>
          <div className="dr-card" style={{ gap: "7px", borderColor: "rgba(56, 189, 248, 0.4)" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
              <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#bae6fd" }}>
                {selCount} {T.selectedCount}
              </span>
              <Focusable flow-children="row" style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                <Focusable
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  style={{ padding: "4px 8px", fontSize: "10.5px" }}
                  onClick={allSelected ? deselectAll : selectAll}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    if (allSelected) deselectAll();
                    else selectAll();
                  }}
                >
                  {allSelected ? T.deselectAll : T.selectAll}
                </Focusable>
                <Focusable
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  style={{ padding: "4px 8px", fontSize: "10.5px" }}
                  onClick={exitSelectionMode}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    exitSelectionMode();
                  }}
                >
                  <FaTimes size={9} />
                  <span>{T.exitSelectMode}</span>
                </Focusable>
              </Focusable>
            </div>

            <Focusable
              flow-children="row"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                gap: "5px",
                width: "100%",
              }}
            >
              {viewMode === "videos" && (
                <Focusable
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-cta-btn dr-cta-accent"
                  focusClassName="dr-focus"
                  aria-disabled={selCount === 0}
                  style={{ minHeight: "32px", padding: "5px 4px", fontSize: "10.5px" }}
                  onClick={() => {
                    if (selCount > 0) void handleCompressSelected();
                  }}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    if (selCount > 0) void handleCompressSelected();
                  }}
                >
                  <FaCompressArrowsAlt size={10} />
                  <span>{T.compressSelected}</span>
                </Focusable>
              )}

              {viewMode === "videos" && onMergeSelected && (
                <Focusable
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-cta-btn dr-cta-accent"
                  focusClassName="dr-focus"
                  aria-disabled={selCount < 2 || anySelectedBusy || merging}
                  style={{ minHeight: "32px", padding: "5px 4px", fontSize: "10.5px" }}
                  onClick={() => {
                    if (selCount >= 2 && !anySelectedBusy && !merging) void handleMergeSelectedClick();
                  }}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    if (selCount >= 2 && !anySelectedBusy && !merging) void handleMergeSelectedClick();
                  }}
                >
                  <FaLayerGroup size={10} />
                  <span>{merging ? T.mergingClips : T.mergeSelectedBtn}</span>
                </Focusable>
              )}

              <Focusable
                role="button"
                tabIndex={0}
                noFocusRing
                className="dr-cta-btn dr-cta-ok"
                focusClassName="dr-focus"
                aria-disabled={selCount === 0}
                style={{ minHeight: "32px", padding: "5px 4px", fontSize: "10.5px" }}
                onClick={() => {
                  if (selCount > 0) handleExportSelected();
                }}
                onOKButton={(e) => {
                  e.stopPropagation();
                  if (selCount > 0) handleExportSelected();
                }}
              >
                <FaShareAlt size={10} />
                <span>{T.exportSelected}</span>
              </Focusable>

              <Focusable
                role="button"
                tabIndex={0}
                noFocusRing
                className="dr-cta-btn dr-cta-danger"
                focusClassName="dr-focus"
                aria-disabled={selCount === 0 || anySelectedBusy}
                style={{ minHeight: "32px", padding: "5px 4px", fontSize: "10.5px" }}
                onClick={() => {
                  if (selCount > 0 && !anySelectedBusy) confirmDeleteSelected();
                }}
                onOKButton={(e) => {
                  e.stopPropagation();
                  if (selCount > 0 && !anySelectedBusy) confirmDeleteSelected();
                }}
              >
                <FaTrash size={10} />
                <span>{T.deleteSelected}</span>
              </Focusable>
            </Focusable>
          </div>
        </PanelSectionRow>
      )}

      {viewMode === "videos" && !selectionMode && filtersOpen && recordings.length > 0 && (
        <PanelSectionRow>
          <div className="dr-card" style={{ gap: "7px" }}>
            <Focusable
              role="button"
              tabIndex={0}
              noFocusRing
              className="dr-seg-btn"
              focusClassName="dr-focus"
              aria-pressed={animatedEnabled}
              style={{ width: "100%", fontSize: "10.5px", padding: "5px 9px", justifyContent: "space-between" }}
              onClick={() => onSettingChange({ animated_preview: !animatedEnabled })}
              onOKButton={(e) => {
                e.stopPropagation();
                onSettingChange({ animated_preview: !animatedEnabled });
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <FaFilm size={10} color={animatedEnabled ? "#38bdf8" : "#64748b"} />
                <span>{T.animatedPreview}</span>
              </span>
              <span
                style={{
                  fontSize: "9.5px",
                  fontWeight: 800,
                  padding: "1px 6px",
                  borderRadius: "999px",
                  background: animatedEnabled ? "rgba(34, 197, 94, 0.2)" : "rgba(100, 116, 139, 0.25)",
                  color: animatedEnabled ? "#86efac" : "#94a3b8",
                }}
              >
                {animatedEnabled ? "ON" : "OFF"}
              </span>
            </Focusable>
            <Focusable
              flow-children="row"
              style={{
                display: "grid",
                gridTemplateColumns: `repeat(${filterChoices.length}, minmax(0, 1fr))`,
                gap: "4px",
                width: "100%",
              }}
            >
              {filterChoices.map((f) => (
                <Focusable
                  key={f.id}
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  aria-pressed={filterMode === f.id}
                  style={{ fontSize: "10px", padding: "5px 3px" }}
                  onClick={() => setFilterMode(f.id)}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    setFilterMode(f.id);
                  }}
                >
                  {f.label}
                </Focusable>
              ))}
            </Focusable>

            <Focusable
              flow-children="row"
              style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "4px", width: "100%" }}
            >
              {sortChoices.map((s) => (
                <Focusable
                  key={s.id}
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  aria-pressed={sortMode === s.id}
                  style={{ fontSize: "10px", padding: "5px 3px" }}
                  onClick={() => setSortMode(s.id)}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    setSortMode(s.id);
                  }}
                >
                  {s.label}
                </Focusable>
              ))}
            </Focusable>

            {gameGroups.length > 1 && (
              <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                <span style={{ fontSize: "9.5px", color: "#94a3b8", fontWeight: 700 }}>
                  {T.gameFilterHeading}
                </span>
                <Focusable
                  flow-children="row"
                  style={{ display: "flex", flexWrap: "wrap", gap: "4px", width: "100%" }}
                >
                  <Focusable
                    role="button"
                    tabIndex={0}
                    noFocusRing
                    className="dr-seg-btn"
                    focusClassName="dr-focus"
                    aria-pressed={gameGroupFilter === "__all__"}
                    style={{ fontSize: "9.5px", padding: "4px 7px" }}
                    onClick={() => setGameGroupFilter("__all__")}
                    onOKButton={(e) => {
                      e.stopPropagation();
                      setGameGroupFilter("__all__");
                    }}
                  >
                    {T.gameGroupAll}
                  </Focusable>
                  {gameGroups.map((g) => (
                    <Focusable
                      key={g.name}
                      role="button"
                      tabIndex={0}
                      noFocusRing
                      className="dr-seg-btn"
                      focusClassName="dr-focus"
                      aria-pressed={gameGroupFilter === g.name}
                      style={{ fontSize: "9.5px", padding: "4px 7px", maxWidth: "100%" }}
                      onClick={() => setGameGroupFilter(g.name)}
                      onOKButton={(e) => {
                        e.stopPropagation();
                        setGameGroupFilter(g.name);
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {g.name} ({g.count})
                      </span>
                    </Focusable>
                  ))}
                </Focusable>
              </div>
            )}
          </div>
        </PanelSectionRow>
      )}

      {viewMode === "photos" && photoVideoStem && (
        <PanelSectionRow>
          <div className="dr-card" style={{ gap: "6px", padding: "7px 9px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
              <span
                style={{
                  fontSize: "10.5px",
                  fontWeight: 700,
                  color: "#7dd3fc",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {photoVideoTitle || photoVideoStem}
              </span>
              <Focusable flow-children="row" style={{ display: "flex", gap: "4px", flexShrink: 0 }}>
                <Focusable
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  style={{ padding: "3px 7px", fontSize: "9.5px" }}
                  onClick={() => switchView("photos", null, "")}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    switchView("photos", null, "");
                  }}
                >
                  {T.allImagesBtn} ({snapshots.length})
                </Focusable>
                <Focusable
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  style={{ padding: "3px 7px", fontSize: "9.5px" }}
                  onClick={() => switchView("videos")}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    switchView("videos");
                  }}
                >
                  <FaArrowLeft size={8} />
                  <span>{T.backToVideos}</span>
                </Focusable>
              </Focusable>
            </div>
          </div>
        </PanelSectionRow>
      )}

      {viewMode === "photos" && !photoVideoStem && gameGroups.length > 1 && (
        <PanelSectionRow>
          <Focusable
            flow-children="row"
            style={{ display: "flex", flexWrap: "wrap", gap: "4px", width: "100%" }}
          >
            <Focusable
              role="button"
              tabIndex={0}
              noFocusRing
              className="dr-seg-btn"
              focusClassName="dr-focus"
              aria-pressed={gameGroupFilter === "__all__"}
              style={{ fontSize: "9.5px", padding: "4px 7px" }}
              onClick={() => setGameGroupFilter("__all__")}
              onOKButton={(e) => {
                e.stopPropagation();
                setGameGroupFilter("__all__");
              }}
            >
              {T.gameGroupAll}
            </Focusable>
            {gameGroups.map((g) => (
              <Focusable
                key={g.name}
                role="button"
                tabIndex={0}
                noFocusRing
                className="dr-seg-btn"
                focusClassName="dr-focus"
                aria-pressed={gameGroupFilter === g.name}
                style={{ fontSize: "9.5px", padding: "4px 7px" }}
                onClick={() => setGameGroupFilter(g.name)}
                onOKButton={(e) => {
                  e.stopPropagation();
                  setGameGroupFilter(g.name);
                }}
              >
                {g.name} ({g.count})
              </Focusable>
            ))}
          </Focusable>
        </PanelSectionRow>
      )}

      {viewMode === "photos" ? (
        visibleSnapshots.length === 0 ? (
          <PanelSectionRow>
            <div className="dr-card" style={{ alignItems: "center", textAlign: "center", padding: "18px 12px", color: "#94a3b8" }}>
              <FaImage size={22} color="#475569" />
              <div style={{ fontSize: "11.5px" }}>
                {photoVideoStem ? T.noImagesForVideo : T.noImages}
              </div>
            </div>
          </PanelSectionRow>
        ) : (
          <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: "9px", padding: "4px 0" }}>
            {visibleSnapshots.map((snap, idx) => {
              const isSelected = selectedPaths.has(snap.path);
              const isFocused = focusedPath === snap.path;
              const parsed = formatRecordingTitle(snap.filename);
              const relDate = formatRelativeDate(snap.mtime, isEs);

              return (
                <div
                  key={snap.path}
                  className="dr-video-card"
                  data-focused={isFocused ? "true" : "false"}
                  data-selected={isSelected ? "true" : "false"}
                  onMouseEnter={() => setFocusedPath(snap.path)}
                  onMouseLeave={() => setFocusedPath((cur) => (cur === snap.path ? null : cur))}
                >
                  <DialogButton
                    noFocusRing
                    onGamepadFocus={() => setFocusedPath(snap.path)}
                    onGamepadBlur={() => setFocusedPath((cur) => (cur === snap.path ? null : cur))}
                    onOKActionDescription={
                      selectionMode ? (isSelected ? T.deselectBtn : T.selectBtn) : T.viewPhotoBtn
                    }
                    onMenuActionDescription={T.openMenuHint}
                    onSecondaryActionDescription={isSelected ? T.deselectBtn : T.selectBtn}
                    onOptionsActionDescription={T.renameBtn}
                    onMenuButton={(evt: GamepadEvent) => {
                      evt.stopPropagation();
                      openPhotoContextMenu(snap, idx);
                    }}
                    onSecondaryButton={(evt: GamepadEvent) => {
                      evt.stopPropagation();
                      toggleSelect(snap.path, true);
                    }}
                    onOptionsButton={(evt: GamepadEvent) => {
                      evt.stopPropagation();
                      openRenamePhoto(snap);
                    }}
                    onClick={() => {
                      if (selectionMode) {
                        toggleSelect(snap.path);
                      } else {
                        openPhotoViewer(idx);
                      }
                    }}
                    style={{
                      padding: 0,
                      width: "100%",
                      minWidth: 0,
                      borderRadius: "7px",
                      overflow: "hidden",
                      background: "#0b1220",
                      display: "block",
                    }}
                  >
                    <div
                      style={{
                        position: "relative",
                        width: "100%",
                        aspectRatio: "16 / 9",
                        background: "#0b1220",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        overflow: "hidden",
                      }}
                    >
                      {snap.image_url ? (
                        <img
                          src={snap.image_url}
                          alt={snap.filename}
                          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                        />
                      ) : (
                        <FaImage size={26} color="#475569" />
                      )}

                      <div
                        style={{
                          position: "absolute",
                          inset: 0,
                          background: "linear-gradient(180deg, rgba(2,6,23,0) 48%, rgba(2,6,23,0.8) 100%)",
                          pointerEvents: "none",
                        }}
                      />

                      {isFocused && !selectionMode && (
                        <span
                          style={{
                            position: "absolute",
                            width: "34px",
                            height: "34px",
                            borderRadius: "999px",
                            background: "rgba(15, 23, 42, 0.72)",
                            border: "1.5px solid rgba(255, 255, 255, 0.75)",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            pointerEvents: "none",
                          }}
                        >
                          <FaEye size={12} color="#ffffff" />
                        </span>
                      )}

                      {(selectionMode || isSelected) && (
                        <span
                          style={{
                            position: "absolute",
                            top: "6px",
                            left: "6px",
                            borderRadius: "999px",
                            background: "rgba(2, 6, 23, 0.82)",
                            padding: "3px",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          {isSelected ? (
                            <FaCheckCircle size={14} color="#38bdf8" />
                          ) : (
                            <FaRegCircle size={14} color="#cbd5e1" />
                          )}
                        </span>
                      )}

                      {(() => {
                        const ext = (snap.filename.split(".").pop() || "PNG").toUpperCase();
                        const isGif = ext === "GIF";
                        return (
                          <span
                            style={{
                              position: "absolute",
                              bottom: "6px",
                              left: "6px",
                              fontSize: "9.5px",
                              fontWeight: 700,
                              padding: "2px 6px",
                              borderRadius: "4px",
                              background: isGif ? "rgba(14, 165, 233, 0.85)" : "rgba(2, 6, 23, 0.78)",
                              color: isGif ? "#f0f9ff" : "#e2e8f0",
                            }}
                          >
                            {snap.width && snap.height ? `${snap.width}×${snap.height} · ` : ""}
                            {ext}
                          </span>
                        );
                      })()}
                    </div>
                  </DialogButton>

                  <div style={{ display: "flex", flexDirection: "column", gap: "2px", padding: "0 2px" }}>
                    <div
                      title={snap.filename}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "6px",
                        fontSize: "11.5px",
                        fontWeight: 700,
                        color: isFocused ? "#e0f2fe" : "#f8fafc",
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {parsed.title}
                      </span>
                      <span
                        role="button"
                        aria-label={T.openMenuHint}
                        onClick={(e) => {
                          e.stopPropagation();
                          openPhotoContextMenu(snap, idx);
                        }}
                        style={{ padding: "2px 4px", color: "#94a3b8", cursor: "pointer", flexShrink: 0, display: "inline-flex" }}
                      >
                        <FaEllipsisV size={10} />
                      </span>
                    </div>
                    <div style={{ fontSize: "10px", color: "#94a3b8", display: "flex", justifyContent: "space-between", gap: "6px" }}>
                      <span>{formatBytes(snap.size_bytes)}</span>
                      <span style={{ flexShrink: 0 }}>{parsed.badgeDate || relDate}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : visibleRecordings.length === 0 ? (
        <PanelSectionRow>
          <div className="dr-card" style={{ alignItems: "center", textAlign: "center", padding: "18px 12px", color: "#94a3b8" }}>
            <FaFilm size={22} color="#475569" />
            <div style={{ fontSize: "11.5px" }}>
              {recordings.length === 0 ? T.noRecordings : T.noMatchingFilter}
            </div>
          </div>
        </PanelSectionRow>
      ) : (
        <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: "9px", padding: "4px 0" }}>
          {visibleRecordings.map((item) => {
            const isSelected = selectedPaths.has(item.path);
            const isFocused = focusedPath === item.path;
            const isActiveComp = compression.active && compression.source_path === item.path;
            const busyItem = isPathBusy(item.path);
            const isCycling =
              animatedEnabled && animPreview !== null && animPreview.path === item.path && animPreview.frames.length > 0;
            const tUrl = isCycling ? animPreview.frames[animPreview.idx] : thumbs[thumbCacheKey(item)];
            const rTxt = resLabel(item.width, item.height);
            const parsed = formatRecordingTitle(item.filename);
            const relDate = formatRelativeDate(item.mtime, isEs);

            return (
              <div
                key={item.path}
                className="dr-video-card"
                data-focused={isFocused ? "true" : "false"}
                data-selected={isSelected ? "true" : "false"}
                onMouseEnter={() => setFocusedPath(item.path)}
                onMouseLeave={() => setFocusedPath((cur) => (cur === item.path ? null : cur))}
              >
                <DialogButton
                  noFocusRing
                  onGamepadFocus={() => setFocusedPath(item.path)}
                  onGamepadBlur={() => setFocusedPath((cur) => (cur === item.path ? null : cur))}
                  onOKActionDescription={
                    selectionMode ? (isSelected ? T.deselectBtn : T.selectBtn) : T.playBtn
                  }
                  onMenuActionDescription={T.openMenuHint}
                  onSecondaryActionDescription={isSelected ? T.deselectBtn : T.selectBtn}
                  onOptionsActionDescription={T.renameBtn}
                  onMenuButton={(evt: GamepadEvent) => {
                    evt.stopPropagation();
                    openVideoContextMenu(item);
                  }}
                  onSecondaryButton={(evt: GamepadEvent) => {
                    evt.stopPropagation();
                    toggleSelect(item.path, true);
                  }}
                  onOptionsButton={(evt: GamepadEvent) => {
                    evt.stopPropagation();
                    if (!busyItem) {
                      openRenameVideo(item);
                    }
                  }}
                  onClick={() => {
                    if (selectionMode) {
                      toggleSelect(item.path);
                    } else {
                      openPlayer(item);
                    }
                  }}
                  style={{
                    padding: 0,
                    width: "100%",
                    minWidth: 0,
                    borderRadius: "7px",
                    overflow: "hidden",
                    background: "#0b1220",
                    display: "block",
                  }}
                >
                  <div
                    style={{
                      position: "relative",
                      width: "100%",
                      aspectRatio: "16 / 9",
                      background: "#0b1220",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      overflow: "hidden",
                    }}
                  >
                    {tUrl ? (
                      <img
                        src={tUrl}
                        alt={item.filename}
                        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                      />
                    ) : (
                      <FaFilm size={26} color="#475569" />
                    )}

                    {isCycling && (
                      <div
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          right: 0,
                          height: "2px",
                          background: "rgba(255,255,255,0.22)",
                        }}
                      >
                        <div
                          style={{
                            width: `${((animPreview.idx + 1) / animPreview.frames.length) * 100}%`,
                            height: "100%",
                            background: "#38bdf8",
                            transition: "width 180ms linear",
                          }}
                        />
                      </div>
                    )}

                    <div
                      style={{
                        position: "absolute",
                        inset: 0,
                        background: "linear-gradient(180deg, rgba(2,6,23,0) 48%, rgba(2,6,23,0.82) 100%)",
                        pointerEvents: "none",
                      }}
                    />

                    {isFocused && !selectionMode && !busyItem && (
                      <span
                        style={{
                          position: "absolute",
                          width: "34px",
                          height: "34px",
                          borderRadius: "999px",
                          background: "rgba(15, 23, 42, 0.72)",
                          border: "1.5px solid rgba(255, 255, 255, 0.75)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          pointerEvents: "none",
                        }}
                      >
                        <FaPlay size={11} color="#ffffff" style={{ marginLeft: "2px" }} />
                      </span>
                    )}

                    {(selectionMode || isSelected) && (
                      <span
                        style={{
                          position: "absolute",
                          top: "6px",
                          left: "6px",
                          borderRadius: "999px",
                          background: "rgba(2, 6, 23, 0.82)",
                          padding: "3px",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        {isSelected ? (
                          <FaCheckCircle size={14} color="#38bdf8" />
                        ) : (
                          <FaRegCircle size={14} color="#cbd5e1" />
                        )}
                      </span>
                    )}

                    {item.already_compressed && !busyItem && (
                      <span
                        style={{
                          position: "absolute",
                          top: "6px",
                          right: "6px",
                          fontSize: "9.5px",
                          fontWeight: 700,
                          padding: "2px 6px",
                          borderRadius: "4px",
                          background: "rgba(22, 163, 74, 0.88)",
                          color: "#f0fdf4",
                        }}
                      >
                        ✓ {T.compressedBadge}
                      </span>
                    )}

                    {busyItem && (
                      <span
                        style={{
                          position: "absolute",
                          top: "6px",
                          right: "6px",
                          fontSize: "9.5px",
                          fontWeight: 700,
                          padding: "2px 6px",
                          borderRadius: "4px",
                          background: "rgba(14, 165, 233, 0.9)",
                          color: "#f0f9ff",
                        }}
                      >
                        {isActiveComp ? `${compression.percent.toFixed(0)}%` : T.queuedBadge}
                      </span>
                    )}

                    {rTxt ? (
                      <span
                        style={{
                          position: "absolute",
                          bottom: "6px",
                          left: "6px",
                          fontSize: "9.5px",
                          fontWeight: 700,
                          padding: "2px 6px",
                          borderRadius: "4px",
                          background: "rgba(2, 6, 23, 0.78)",
                          color: "#e2e8f0",
                        }}
                      >
                        {rTxt} · {item.fps || 60}fps
                      </span>
                    ) : null}

                    {(item.marker_count ?? 0) > 0 && !selectionMode && !isSelected && (
                      <span
                        style={{
                          position: "absolute",
                          top: "6px",
                          left: "6px",
                          fontSize: "9.5px",
                          fontWeight: 800,
                          padding: "2px 6px",
                          borderRadius: "4px",
                          background: "rgba(234, 179, 8, 0.9)",
                          color: "#1e293b",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "3px",
                        }}
                      >
                        <FaStar size={8} />
                        {item.marker_count}
                      </span>
                    )}

                    <span
                      style={{
                        position: "absolute",
                        bottom: "6px",
                        right: "6px",
                        fontSize: "10px",
                        fontWeight: 700,
                        padding: "2px 6px",
                        borderRadius: "4px",
                        background: "rgba(2, 6, 23, 0.82)",
                        color: "#f8fafc",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {formatDuration(item.duration_sec)}
                    </span>

                    {isActiveComp && (
                      <div
                        style={{
                          position: "absolute",
                          left: 0,
                          right: 0,
                          bottom: 0,
                          height: "3px",
                          background: "rgba(255,255,255,0.2)",
                        }}
                      >
                        <div
                          style={{
                            width: `${Math.max(0, Math.min(100, compression.percent))}%`,
                            height: "100%",
                            background: "#38bdf8",
                          }}
                        />
                      </div>
                    )}
                  </div>
                </DialogButton>

                <div style={{ display: "flex", flexDirection: "column", gap: "2px", padding: "0 2px" }}>
                  <div
                    title={item.filename}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "6px",
                      fontSize: "11.5px",
                      fontWeight: 700,
                      color: isFocused ? "#e0f2fe" : "#f8fafc",
                    }}
                  >
                    <span
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {parsed.title}
                    </span>
                    <span
                      role="button"
                      aria-label={T.openMenuHint}
                      onClick={(e) => {
                        e.stopPropagation();
                        openVideoContextMenu(item);
                      }}
                      style={{ padding: "2px 4px", color: "#94a3b8", cursor: "pointer", flexShrink: 0, display: "inline-flex" }}
                    >
                      <FaEllipsisV size={10} />
                    </span>
                  </div>

                  <div
                    style={{
                      fontSize: "10px",
                      color: "#94a3b8",
                      display: "flex",
                      justifyContent: "space-between",
                      gap: "6px",
                    }}
                  >
                    <span>
                      {formatBytes(item.size_bytes)} · {item.video_codec ? item.video_codec.toUpperCase() : "?"}
                    </span>
                    <span style={{ flexShrink: 0 }}>
                      {isActiveComp
                        ? `${T.compressing}…`
                        : parsed.badgeDate || relDate}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {viewMode === "videos" && (
        <CollapsibleSection
          icon={<FaCompressArrowsAlt size={11} />}
          title={T.sectionCompression}
          summary={compSummary}
          storageKey="compression"
        >
          <PanelSectionRow>
            <DropdownItem
              label={T.compPreset}
              rgOptions={compOpts}
              selectedOption={settings.compression_preset}
              disabled={compression.active}
              onChange={(opt) => onSettingChange({ compression_preset: opt.data as CompPreset })}
            />
          </PanelSectionRow>

          <PanelSectionRow>
            <DropdownItem
              label={T.compThreads}
              rgOptions={threadOpts}
              selectedOption={settings.compression_threads ?? 4}
              disabled={compression.active}
              onChange={(opt) => onSettingChange({ compression_threads: Number(opt.data) })}
            />
          </PanelSectionRow>

          <PanelSectionRow>
            <ToggleField
              label={T.replaceOrig}
              description={T.replaceOrigDesc}
              checked={settings.replace_original_on_compress}
              disabled={compression.active}
              onChange={(val) => onSettingChange({ replace_original_on_compress: val })}
            />
          </PanelSectionRow>
        </CollapsibleSection>
      )}

      {recordings.length > 0 && (
        <CollapsibleSection
          icon={<FaHdd size={11} />}
          title={T.storageByGameTitle}
          summary={
            storageByGame.totalEstSavings > 0
              ? `${formatBytes(storageByGame.grandTotal)} · ~${formatBytes(storageByGame.totalEstSavings)} ${T.storageSavingsEst}`
              : formatBytes(storageByGame.grandTotal)
          }
          storageKey="storage_by_game"
        >
          <PanelSectionRow>
            <div style={{ display: "flex", flexDirection: "column", gap: "6px", width: "100%" }}>
              {storageByGame.list.map((g) => (
                <div key={g.name} className="dr-card" style={{ gap: "5px", padding: "8px 9px" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                    <span
                      style={{
                        fontSize: "11px",
                        fontWeight: 700,
                        color: "#f1f5f9",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {g.name} ({g.count})
                    </span>
                    <span style={{ fontSize: "10.5px", fontWeight: 700, color: "#7dd3fc", flexShrink: 0 }}>
                      {formatBytes(g.totalBytes)}
                    </span>
                  </div>

                  <div className="dr-progress-track" style={{ height: "5px" }}>
                    <div
                      className="dr-progress-fill"
                      style={{
                        width: `${Math.max(4, g.sharePct)}%`,
                        background: g.uncompressedPaths.length > 0 ? "#38bdf8" : "#22c55e",
                      }}
                    />
                  </div>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                    {g.uncompressedPaths.length > 0 ? (
                      <>
                        <span style={{ fontSize: "9.5px", color: "#94a3b8" }}>
                          {g.uncompressedPaths.length} · ~{formatBytes(g.estSavingsBytes)} {T.storageSavingsEst}
                        </span>
                        <Focusable
                          role="button"
                          tabIndex={compression.active ? -1 : 0}
                          noFocusRing
                          className="dr-cta-btn dr-cta-accent"
                          focusClassName="dr-focus"
                          aria-disabled={compression.active}
                          style={{ width: "auto", minHeight: "24px", padding: "3px 9px", fontSize: "10px" }}
                          onClick={() => {
                            if (!compression.active) void onCompressBatch(g.uncompressedPaths);
                          }}
                          onOKButton={(e) => {
                            e.stopPropagation();
                            if (!compression.active) void onCompressBatch(g.uncompressedPaths);
                          }}
                        >
                          <FaCompressArrowsAlt size={9} />
                          <span>
                            {T.compressGameBtn} ({g.uncompressedPaths.length})
                          </span>
                        </Focusable>
                      </>
                    ) : (
                      <span style={{ fontSize: "9.5px", color: "#86efac", fontWeight: 700 }}>
                        ✓ {T.allCompressedBadge}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </PanelSectionRow>
        </CollapsibleSection>
      )}
    </PanelSection>
  );
};
