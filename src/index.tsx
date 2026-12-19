import React, { useCallback, useEffect, useRef, useState } from "react";
import { addEventListener, removeEventListener, tabsHook, toaster } from "@decky/api";
import {
  Focusable,
  GamepadButton,
  GamepadEvent,
  Navigation,
  QuickAccessTab,
  Router,
  definePlugin,
  showModal,
} from "@decky/ui";
import { FaPhotoVideo, FaQuestionCircle, FaRecordVinyl, FaShareAlt, FaVideo } from "react-icons/fa";
import {
  BackButtonSetting,
  BackendState,
  CompletedRecording,
  PluginSettings,
  RecordingItem,
  RecoverableItem,
  SnapshotItem,
  StorageTarget,
  addLiveBookmark,
  cancelCompression,
  clearVideoThumbnail,
  deleteRecording,
  deleteRecordings,
  deleteSnapshot,
  deleteSnapshots,
  discardRecoverable,
  enqueueCompression,
  getSettings,
  getState,
  getStorageTargets,
  listRecordings,
  listRecoverable,
  listSnapshots,
  mergeRecordings,
  recoverRecording,
  renameRecording,
  renameSnapshot,
  saveReplay,
  saveSettings,
  setActiveGame,
  setGameBackButton,
  setVideoThumbnailFromImage,
  startCompression,
  startRecording,
  stopRecording,
} from "./api";
import { invalidateThumbnailForPath } from "./thumbCache";
import { ExportTab } from "./components/ExportTab";
import { LibraryTab } from "./components/LibraryTab";
import { ManualModal } from "./components/ManualSection";
import { RecordingControls, RunningGameInfo } from "./components/RecordingControls";
import { SettingsSection } from "./components/SettingsSection";
import { DeckRecStyles, KeyBadge, formatClockMMSS } from "./components/ui";
import { T, syncSteamLanguage, useI18n } from "./i18n";

interface HotkeyEventPayload {
  hide_at?: number;
  saved_at?: number;
  recording?: CompletedRecording | null;
  action?: "starting" | "started" | "stopped" | "auto_stopped" | "error";
  reason?: string;
  error?: string;
}

const hotkeyUiListeners = new Set<() => void>();
let persistedActiveTab: "record" | "library" | "export" = "record";
const DECKREC_QAM_TAB_ID = 0x445243;
let sidebarTabRegistered = false;

interface DeckyTabsHookLike {
  tabs?: Array<{ id: QuickAccessTab | number }>;
  qamState?: { _tabs?: Array<{ id: QuickAccessTab | number }> };
  add: (tab: { id: QuickAccessTab | number; title: React.ReactNode; content: React.ReactNode; icon: React.ReactNode }) => void;
  removeById: (id: QuickAccessTab | number) => void;
}

function resolveTabsHook(): DeckyTabsHookLike | null {
  const candidates: unknown[] = [
    tabsHook,
    (window as unknown as { __TABS_HOOK_INSTANCE?: unknown }).__TABS_HOOK_INSTANCE,
    (window as unknown as { DeckyPluginLoader?: { tabsHook?: unknown } }).DeckyPluginLoader?.tabsHook,
  ];
  for (const cand of candidates) {
    if (
      cand &&
      typeof (cand as DeckyTabsHookLike).add === "function" &&
      typeof (cand as DeckyTabsHookLike).removeById === "function"
    ) {
      return cand as DeckyTabsHookLike;
    }
  }
  return null;
}

function getRegisteredTabs(hook: DeckyTabsHookLike): Array<{ id: QuickAccessTab | number }> | null {
  if (Array.isArray(hook.tabs)) return hook.tabs;
  if (Array.isArray(hook.qamState?._tabs)) return hook.qamState._tabs;
  return null;
}

function syncSidebarShortcut(enabled: boolean): { ok: boolean; active: boolean } {
  try {
    const hook = resolveTabsHook();
    if (!hook) {
      sidebarTabRegistered = false;
      return { ok: false, active: false };
    }
    const existing = getRegisteredTabs(hook);
    if (enabled) {
      if (existing?.some((t) => t?.id === DECKREC_QAM_TAB_ID)) {
        sidebarTabRegistered = true;
        return { ok: true, active: true };
      }
      try {
        hook.removeById(DECKREC_QAM_TAB_ID);
      } catch {
        // ignore defensive cleanup errors
      }
      hook.add({
        id: DECKREC_QAM_TAB_ID,
        title: T.title,
        content: <Content isDirectTab />,
        icon: <FaVideo size={20} />,
      });
      const after = getRegisteredTabs(hook);
      const verified = after ? after.some((t) => t?.id === DECKREC_QAM_TAB_ID) : true;
      sidebarTabRegistered = verified;
      return { ok: verified, active: verified };
    }

    if (sidebarTabRegistered || existing?.some((t) => t?.id === DECKREC_QAM_TAB_ID)) {
      hook.removeById(DECKREC_QAM_TAB_ID);
    }
    sidebarTabRegistered = false;
    return { ok: true, active: false };
  } catch (e) {
    console.warn("[DeckRec Pro] syncSidebarShortcut failed:", e);
    sidebarTabRegistered = false;
    return { ok: false, active: false };
  }
}

function getRunningAppInfo(): RunningGameInfo | null {
  try {
    const app = Router.MainRunningApp;
    if (app && typeof app.appid === "number" && app.appid > 0) {
      return {
        appid: app.appid,
        name: app.display_name || `App ${app.appid}`,
      };
    }
  } catch {
    // ignore if Router unavailable outside GamepadUI
  }
  return null;
}

const Content: React.FC<{ isDirectTab?: boolean }> = ({ isDirectTab }) => {
  const { T: strings } = useI18n();
  const [activeTab, setActiveTabState] = useState<"record" | "library" | "export">(persistedActiveTab);
  const [state, setState] = useState<BackendState | null>(null);
  const [targets, setTargets] = useState<StorageTarget[]>([]);
  const [recordings, setRecordings] = useState<RecordingItem[]>([]);
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([]);
  const [recoverable, setRecoverable] = useState<RecoverableItem[]>([]);
  const [runningApp, setRunningApp] = useState<RunningGameInfo | null>(() => getRunningAppInfo());
  const [busy, setBusy] = useState(false);
  const [pendingExportPaths, setPendingExportPaths] = useState<string[]>([]);
  const [exportActive, setExportActive] = useState(false);

  const tabNodes = useRef<Record<string, HTMLDivElement | null>>({});
  const prevRecRef = useRef<boolean>(false);
  const prevCompRef = useRef<boolean>(false);

  useEffect(() => {
    void syncSteamLanguage();
  }, []);

  const setActiveTab = useCallback((tab: "record" | "library" | "export") => {
    if (persistedActiveTab === tab) return;
    persistedActiveTab = tab;
    setActiveTabState(tab);
    if (tab !== "record") {
      void Promise.all([
        listRecordings().then(setRecordings).catch(() => undefined),
        listSnapshots().then(setSnapshots).catch(() => undefined),
      ]);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const app = getRunningAppInfo();
      setRunningApp(app);
      await setActiveGame(app ? app.appid : 0, app ? app.name : "");
      const [st, tgt, recs, snaps, recov] = await Promise.all([
        getState(),
        getStorageTargets(),
        listRecordings(),
        listSnapshots().catch(() => [] as SnapshotItem[]),
        listRecoverable().catch(() => [] as RecoverableItem[]),
      ]);
      setState(st);
      setTargets(tgt);
      setRecordings(recs);
      setSnapshots(snaps);
      setRecoverable(recov);
      prevRecRef.current = st.recorder.recording || st.recorder.finalizing;
      prevCompRef.current = st.compression.active;
    } catch (e) {
      console.error("[DeckRec Pro] refreshAll failed:", e);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    const onNotify = () => {
      void refreshAll();
    };
    hotkeyUiListeners.add(onNotify);
    return () => {
      hotkeyUiListeners.delete(onNotify);
    };
  }, [refreshAll]);

  useEffect(() => {
    const active = Boolean(state?.recorder.recording || state?.recorder.finalizing || state?.compression.active);
    if (!active) return;

    const id = window.setInterval(async () => {
      try {
        const st = await getState();
        setState(st);

        if (prevRecRef.current && !st.recorder.recording && !st.recorder.finalizing) {
          prevRecRef.current = false;
          const [recs, tgt] = await Promise.all([listRecordings(), getStorageTargets()]);
          setRecordings(recs);
          setTargets(tgt);
        } else {
          prevRecRef.current = st.recorder.recording || st.recorder.finalizing;
        }

        if (prevCompRef.current && !st.compression.active) {
          prevCompRef.current = false;
          if (st.compression.completed_result) {
            const r = st.compression.completed_result;
            const savedVal = (r.total_saved_mb ?? r.saved_mb).toFixed(1);
            const body =
              r.batch_count && r.batch_count > 1
                ? `${r.batch_count} videos • ${T.savedLabel}: ${savedVal} MB`
                : `${r.filename} (${r.output_mb.toFixed(1)} MB • ${T.savedLabel}: ${savedVal} MB)`;
            toaster.toast({ title: T.toastCompDone, body });
          }
          const [recs, tgt] = await Promise.all([listRecordings(), getStorageTargets()]);
          setRecordings(recs);
          setTargets(tgt);
        } else {
          prevCompRef.current = st.compression.active;
        }
      } catch (e) {
        console.error("[DeckRec Pro] poll failed:", e);
      }
    }, 1000);

    return () => window.clearInterval(id);
  }, [state?.recorder.recording, state?.recorder.finalizing, state?.compression.active]);

  useEffect(() => {
    if (state?.settings.sidebar_shortcut && !sidebarTabRegistered) {
      syncSidebarShortcut(true);
    }
  }, [state?.settings.sidebar_shortcut]);

  const handleSettingsChange = useCallback(async (patch: Partial<PluginSettings>) => {
    try {
      const updated = await saveSettings(patch);
      setState((prev) => (prev ? { ...prev, settings: updated } : prev));
      if ("sidebar_shortcut" in patch) {
        const nextSidebar = Boolean(updated.sidebar_shortcut);
        const res = syncSidebarShortcut(nextSidebar);
        if (nextSidebar && !res.ok) {
          toaster.toast({
            title: T.title,
            body: T.toastSidebarUnavailable,
          });
        } else {
          toaster.toast({
            title: T.title,
            body: res.active ? T.toastSidebarAdded : T.toastSidebarRemoved,
          });
        }
      }
      if (patch.output_dir) {
        const [recs, tgt, recov] = await Promise.all([
          listRecordings(),
          getStorageTargets(),
          listRecoverable().catch(() => [] as RecoverableItem[]),
        ]);
        setRecordings(recs);
        setTargets(tgt);
        setRecoverable(recov);
      }
    } catch (e) {
      console.error("[DeckRec Pro] saveSettings failed:", e);
    }
  }, []);

  const handleAssignBackButton = useCallback(async (btn: BackButtonSetting | null) => {
    const app = getRunningAppInfo();
    setRunningApp(app);
    if (!app) {
      toaster.toast({ title: T.bindBackBtnTitle, body: T.bindBackBtnNoGame });
      return;
    }
    try {
      await setActiveGame(app.appid, app.name);
      const res = await setGameBackButton(app.appid, btn);
      setState((prev) =>
        prev
          ? {
              ...prev,
              settings: res.settings,
              active_app_id: app.appid,
              hotkey: { ...prev.hotkey, active_back_button: res.active_back_button },
            }
          : prev
      );
      const body =
        btn === "NONE"
          ? `${T.bindBackBtnDisabledToast} (${app.name})`
          : btn
            ? `${T.bindBackBtnSaved} ${btn} (${app.name})`
            : T.bindBackBtnCleared;
      toaster.toast({ title: T.bindBackBtnTitle, body });
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    }
  }, []);

  const handleStart = useCallback(async () => {
    setBusy(true);
    try {
      const rec = await startRecording();
      setState((prev) => (prev ? { ...prev, recorder: rec } : prev));
      prevRecRef.current = rec.recording;
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    } finally {
      setBusy(false);
    }
  }, []);

  const handleStop = useCallback(async () => {
    setBusy(true);
    try {
      await stopRecording();
      const [st, recs, tgt] = await Promise.all([getState(), listRecordings(), getStorageTargets()]);
      setState(st);
      setRecordings(recs);
      setTargets(tgt);
      prevRecRef.current = false;
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    } finally {
      setBusy(false);
    }
  }, []);

  const handleSaveReplay = useCallback(async () => {
    setBusy(true);
    try {
      const saved = await saveReplay();
      toaster.toast({
        title: T.toastSaved,
        body: `${saved.filename} (${saved.size_mb.toFixed(1)} MB)`,
      });
      const recs = await listRecordings();
      setRecordings(recs);
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    } finally {
      setBusy(false);
    }
  }, []);

  const handleAddBookmark = useCallback(async () => {
    try {
      const res = await addLiveBookmark();
      setState((prev) =>
        prev
          ? {
              ...prev,
              recorder: { ...prev.recorder, live_bookmarks_count: res.count },
            }
          : prev
      );
      toaster.toast({
        title: T.toastBookmarkAdded,
        body: `★ ${formatClockMMSS(res.t)} (${res.count})`,
        duration: 1500,
        playSound: false,
      });
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    }
  }, []);

  const handleRecover = useCallback(async (path: string) => {
    setBusy(true);
    try {
      const item = await recoverRecording(path);
      toaster.toast({ title: T.toastRecovered, body: item.filename });
      await refreshAll();
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    } finally {
      setBusy(false);
    }
  }, [refreshAll]);

  const handleDiscardRecoverable = useCallback(async (path: string) => {
    setBusy(true);
    try {
      await discardRecoverable(path);
      await refreshAll();
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    } finally {
      setBusy(false);
    }
  }, [refreshAll]);

  const handleCompress = useCallback(
    async (path: string) => {
      try {
        const comp = state?.compression.active
          ? await enqueueCompression(
              [path],
              state?.settings.compression_preset,
              state?.settings.replace_original_on_compress
            )
          : await startCompression(
              path,
              state?.settings.compression_preset,
              state?.settings.replace_original_on_compress
            );
        setState((prev) => (prev ? { ...prev, compression: comp } : prev));
        prevCompRef.current = comp.active;
      } catch (e) {
        toaster.toast({ title: T.title, body: String(e) });
      }
    },
    [state?.compression.active, state?.settings.compression_preset, state?.settings.replace_original_on_compress]
  );

  const handleShareCompress = useCallback(
    async (path: string) => {
      try {
        const comp = state?.compression.active
          ? await enqueueCompression([path], "share_discord_25mb", false)
          : await startCompression(path, "share_discord_25mb", false);
        setState((prev) => (prev ? { ...prev, compression: comp } : prev));
        prevCompRef.current = comp.active;
      } catch (e) {
        toaster.toast({ title: T.title, body: String(e) });
      }
    },
    [state?.compression.active]
  );

  const handleCompressBatch = useCallback(
    async (paths: string[]) => {
      try {
        const comp = await enqueueCompression(
          paths,
          state?.settings.compression_preset,
          state?.settings.replace_original_on_compress
        );
        setState((prev) => (prev ? { ...prev, compression: comp } : prev));
        prevCompRef.current = comp.active;
      } catch (e) {
        toaster.toast({ title: T.title, body: String(e) });
      }
    },
    [state?.settings.compression_preset, state?.settings.replace_original_on_compress]
  );

  const handleCancelCompress = useCallback(async () => {
    try {
      const comp = await cancelCompression();
      setState((prev) => (prev ? { ...prev, compression: comp } : prev));
      prevCompRef.current = false;
    } catch (e) {
      console.error(e);
    }
  }, []);

  const handleDelete = useCallback(async (path: string) => {
    try {
      await deleteRecording(path);
      const recs = await listRecordings();
      setRecordings(recs);
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    }
  }, []);

  const handleDeleteBatch = useCallback(async (paths: string[]) => {
    try {
      const res = await deleteRecordings(paths);
      const recs = await listRecordings();
      setRecordings(recs);
      if (res.deleted.length > 0) {
        toaster.toast({
          title: T.title,
          body: `${T.toastDeletedCount}: ${res.deleted.length}`,
        });
      }
      if (res.failed.length > 0) {
        toaster.toast({
          title: T.title,
          body: res.failed[0].error,
        });
      }
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    }
  }, []);

  const handleRename = useCallback(async (path: string, newName: string) => {
    const updated = await renameRecording(path, newName);
    const recs = await listRecordings();
    setRecordings(recs);
    toaster.toast({
      title: T.toastRenamed,
      body: updated.filename,
    });
  }, []);

  const handleRenameSnapshot = useCallback(async (path: string, newName: string) => {
    const updated = await renameSnapshot(path, newName);
    const snaps = await listSnapshots();
    setSnapshots(snaps);
    toaster.toast({
      title: T.toastRenamed,
      body: updated.filename,
    });
  }, []);

  const handleDeleteSnapshot = useCallback(async (path: string) => {
    try {
      await deleteSnapshot(path);
      const snaps = await listSnapshots();
      setSnapshots(snaps);
      toaster.toast({ title: T.title, body: T.photoDeletedToast });
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    }
  }, []);

  const handleDeleteSnapshotsBatch = useCallback(async (paths: string[]) => {
    try {
      const res = await deleteSnapshots(paths);
      const snaps = await listSnapshots();
      setSnapshots(snaps);
      if (res.deleted.length > 0) {
        toaster.toast({
          title: T.title,
          body: `${T.toastDeletedCount}: ${res.deleted.length}`,
        });
      }
      if (res.failed.length > 0) {
        toaster.toast({
          title: T.title,
          body: res.failed[0].error,
        });
      }
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    }
  }, []);

  const handleMergeSelected = useCallback(async (paths: string[]) => {
    try {
      const res = await mergeRecordings(paths);
      const [recs, tgt] = await Promise.all([listRecordings(), getStorageTargets()]);
      setRecordings(recs);
      setTargets(tgt);
      toaster.toast({
        title: T.toastMergeSaved,
        body: `${res.recording.filename} (${res.recording.size_mb.toFixed(1)} MB)`,
      });
    } catch (e) {
      const raw = String(e);
      const body = raw.includes("NEED_TWO_CLIPS")
        ? T.mergeNeedTwoErr
        : raw.includes("INCOMPATIBLE_CLIPS")
          ? T.mergeIncompatibleErr
          : raw;
      toaster.toast({ title: T.title, body });
    }
  }, []);

  const handleSetVideoThumbFromImage = useCallback(async (videoPath: string, imagePath: string) => {
    try {
      await setVideoThumbnailFromImage(videoPath, imagePath);
      invalidateThumbnailForPath(videoPath);
      const recs = await listRecordings();
      setRecordings(recs);
      toaster.toast({ title: T.title, body: T.toastThumbUpdated });
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    }
  }, []);

  const handleClearVideoThumb = useCallback(async (videoPath: string) => {
    try {
      await clearVideoThumbnail(videoPath);
      invalidateThumbnailForPath(videoPath);
      const recs = await listRecordings();
      setRecordings(recs);
      toaster.toast({ title: T.title, body: T.toastThumbRestored });
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    }
  }, []);

  const handleExportFromLibrary = useCallback(
    (paths: string[]) => {
      setPendingExportPaths(paths);
      setActiveTab("export");
      window.setTimeout(() => tabNodes.current.export?.focus(), 30);
    },
    [setActiveTab]
  );

  const handleConsumeExportSelection = useCallback(() => {
    setPendingExportPaths([]);
  }, []);

  const handleBeforeOpenPlayer = useCallback(() => {
    persistedActiveTab = "library";
    try {
      Navigation.CloseSideMenus();
    } catch {
      // ignore if outside GamepadUI side menu
    }
  }, []);

  const handleReturnToLibrary = useCallback(() => {
    persistedActiveTab = "library";
    window.setTimeout(() => {
      try {
        const targetTab =
          isDirectTab && sidebarTabRegistered
            ? (DECKREC_QAM_TAB_ID as unknown as QuickAccessTab)
            : QuickAccessTab.Decky;
        Navigation.OpenQuickAccessMenu(targetTab);
        hotkeyUiListeners.forEach((cb) => cb());
      } catch {
        // ignore outside GamepadUI
      }
    }, 60);
  }, [isDirectTab]);

  const handleRootButtonDown = useCallback(
    (evt: GamepadEvent) => {
      const btn = evt.detail?.button;
      if (btn === GamepadButton.BUMPER_LEFT || btn === GamepadButton.BUMPER_RIGHT) {
        evt.stopPropagation();
        const tabs = ["record", "library", "export"] as const;
        const next = tabs[(tabs.indexOf(activeTab) + (btn === GamepadButton.BUMPER_LEFT ? 2 : 1)) % 3];
        setActiveTab(next);
        tabNodes.current[next]?.focus();
      }
    },
    [activeTab, setActiveTab]
  );

  const openManual = useCallback(() => {
    showModal(<ManualModal />);
  }, []);

  if (!state) {
    return (
      <div style={{ padding: "14px 16px", fontSize: "12px", color: "#94a3b8" }}>
        {strings.loadingPlugin}
      </div>
    );
  }

  const assignedBackButton: BackButtonSetting =
    runningApp && state.settings.game_back_buttons?.[String(runningApp.appid)]
      ? state.settings.game_back_buttons[String(runningApp.appid)]
      : "";

  const isRec = state.recorder.recording;
  const isReplay = Boolean(state.recorder.replay_active);
  const isComp = state.compression.active;

  return (
    <Focusable onButtonDown={handleRootButtonDown}>
      <DeckRecStyles />

      <div style={{ padding: "8px 16px 6px", display: "flex", flexDirection: "column", gap: "8px" }}>
        {/* Compact Brand + Live Status + Guide Bar */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "7px", minWidth: 0 }}>
            <FaVideo size={13} color="#38bdf8" style={{ flexShrink: 0 }} />
            <span style={{ fontSize: "13px", fontWeight: 800, color: "#f8fafc", letterSpacing: "0.2px" }}>
              {strings.title}
            </span>
            {isRec ? (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                  fontSize: "10px",
                  fontWeight: 800,
                  padding: "1px 6px",
                  borderRadius: "999px",
                  background: isReplay ? "rgba(14, 165, 233, 0.24)" : "rgba(239, 68, 68, 0.24)",
                  color: isReplay ? "#7dd3fc" : "#fca5a5",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                <span className="dr-live-dot" style={{ width: "6px", height: "6px", background: isReplay ? "#38bdf8" : "#ef4444" }} />
                {isReplay ? "REPLAY" : formatClockMMSS(state.recorder.elapsed_sec)}
              </span>
            ) : (
              <span
                style={{
                  fontSize: "9.5px",
                  fontWeight: 700,
                  padding: "1px 5px",
                  borderRadius: "999px",
                  background: "rgba(255, 255, 255, 0.08)",
                  color: "#94a3b8",
                }}
              >
                v4.1.2-test.1
              </span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
            <KeyBadge label="L1" size="xs" />
            <KeyBadge label="R1" size="xs" />
            <Focusable
              role="button"
              tabIndex={0}
              noFocusRing
              className="dr-seg-btn"
              focusClassName="dr-focus"
              aria-label={strings.manualTitle}
              onClick={openManual}
              onOKButton={(e) => {
                e.stopPropagation();
                openManual();
              }}
              style={{
                padding: "3px 7px",
                borderRadius: "999px",
                marginLeft: "2px",
                fontSize: "10.5px",
              }}
            >
              <FaQuestionCircle size={11} color="#7dd3fc" />
            </Focusable>
          </div>
        </div>

        {/* 3-Tab Segmented Navigation (never switches on focus; only on OK/Click or L1/R1) */}
        <Focusable
          flow-children="row"
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: "5px",
            width: "100%",
          }}
        >
          {([
            {
              id: "record" as const,
              label: strings.tabRecord,
              icon: <FaRecordVinyl size={10} />,
              dotColor: isRec ? (isReplay ? "#38bdf8" : "#ef4444") : null,
            },
            {
              id: "library" as const,
              label: recordings.length > 0 ? `${strings.tabLibrary} (${recordings.length})` : strings.tabLibrary,
              icon: <FaPhotoVideo size={10} />,
              dotColor: isComp ? "#38bdf8" : null,
            },
            {
              id: "export" as const,
              label: strings.tabExport,
              icon: <FaShareAlt size={10} />,
              dotColor: exportActive ? "#22c55e" : null,
            },
          ]).map((tab) => (
            <Focusable
              key={tab.id}
              role="button"
              tabIndex={0}
              noFocusRing
              ref={(node) => {
                tabNodes.current[tab.id] = node;
              }}
              className="dr-seg-btn dr-tab"
              focusClassName="dr-focus"
              aria-pressed={activeTab === tab.id}
              onClick={() => {
                setActiveTab(tab.id);
                tabNodes.current[tab.id]?.focus();
              }}
              onOKButton={(e) => {
                e.stopPropagation();
                setActiveTab(tab.id);
              }}
              style={{ padding: "7px 4px", fontSize: "10.5px" }}
            >
              {tab.dotColor ? (
                <span className="dr-live-dot" style={{ width: "6px", height: "6px", background: tab.dotColor }} />
              ) : (
                tab.icon
              )}
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {tab.label}
              </span>
            </Focusable>
          ))}
        </Focusable>
      </div>

      {activeTab === "record" ? (
        <>
          <RecordingControls
            recorder={state.recorder}
            settings={state.settings}
            displayInfo={state.display_info}
            targets={targets}
            recoverable={recoverable}
            runningApp={runningApp}
            assignedBackButton={assignedBackButton}
            defaultBackButton={state.settings.default_back_button || ""}
            busy={busy}
            onStart={handleStart}
            onStop={handleStop}
            onSaveReplay={handleSaveReplay}
            onAddBookmark={handleAddBookmark}
            onRecover={handleRecover}
            onDiscardRecoverable={handleDiscardRecoverable}
            onAssignBackButton={handleAssignBackButton}
          />
          <SettingsSection
            settings={state.settings}
            targets={targets}
            displayInfo={state.display_info}
            capabilities={state.capabilities}
            disabled={state.recorder.recording || state.recorder.finalizing}
            onChange={handleSettingsChange}
          />
        </>
      ) : activeTab === "export" ? (
        <ExportTab
          recordings={recordings}
          snapshots={snapshots}
          refresh={refreshAll}
          initialSelectedPaths={pendingExportPaths}
          onConsumeInitialSelection={handleConsumeExportSelection}
          onActiveChange={setExportActive}
        />
      ) : (
        <LibraryTab
          settings={state.settings}
          recordings={recordings}
          snapshots={snapshots}
          compression={state.compression}
          runningApp={runningApp}
          onSettingChange={handleSettingsChange}
          onRefresh={refreshAll}
          onCompress={handleCompress}
          onShareCompress={handleShareCompress}
          onCompressBatch={handleCompressBatch}
          onCancelCompress={handleCancelCompress}
          onDelete={handleDelete}
          onDeleteBatch={handleDeleteBatch}
          onRename={handleRename}
          onRenameSnapshot={handleRenameSnapshot}
          onDeleteSnapshot={handleDeleteSnapshot}
          onDeleteSnapshots={handleDeleteSnapshotsBatch}
          onMergeSelected={handleMergeSelected}
          onSetVideoThumbFromImage={handleSetVideoThumbFromImage}
          onClearVideoThumb={handleClearVideoThumb}
          onExportPaths={handleExportFromLibrary}
          onBeforeOpenPlayer={handleBeforeOpenPlayer}
          onReturnToLibrary={handleReturnToLibrary}
        />
      )}
    </Focusable>
  );
};

export default definePlugin(() => {
  void syncSteamLanguage();

  let notice: ReturnType<typeof toaster.toast> | undefined;
  let dismissTimer: number | undefined;
  let lastStart = 0;
  const dismissNotice = () => {
    window.clearTimeout(dismissTimer);
    notice?.dismiss();
    notice = undefined;
  };
  const onHotkeyEvent = (payload: HotkeyEventPayload) => {
    if (payload.action === "starting") {
      dismissNotice();
      const deadline = payload.hide_at ?? 0;
      lastStart = deadline - 1100;
      const duration = Math.min(2500, Math.max(300, deadline - Date.now()));
      if (duration > 0) {
        notice = toaster.toast({ title: T.title, body: T.toastStarting, duration, playSound: false });
        dismissTimer = window.setTimeout(dismissNotice, duration);
      }
      return;
    }
    if (payload.action === "started") dismissNotice();
    if (payload.action === "auto_stopped") {
      dismissNotice();
      const body =
        payload.reason === "DISPLAY_LOST" ? T.captureNotice("Display disconnected.") :
        payload.reason === "CAPTURE_FAILED" ? T.captureNotice("Capture interrupted.") :
        payload.reason === "LOW_DISK"
          ? T.toastAutoStopLowDisk
          : payload.reason === "MAX_DURATION"
            ? T.toastAutoStopMaxDur
            : T.toastSaved;
      notice = toaster.toast({ title: T.title, body, playSound: false });
      dismissTimer = window.setTimeout(dismissNotice, 4500);
    } else if (payload.error) {
      toaster.toast({ title: T.title, body: payload.error });
    } else if (payload.action === "stopped" && payload.recording && (payload.saved_at ?? 0) >= lastStart) {
      dismissNotice();
      const r = payload.recording;
      notice = toaster.toast({
        title: T.toastSaved,
        body: `${r.filename} (${r.size_mb.toFixed(1)} MB)`,
        playSound: false,
      });
      dismissTimer = window.setTimeout(dismissNotice, 3000);
    }
    hotkeyUiListeners.forEach((cb) => cb());
  };

  addEventListener("deckrec_hotkey_event", onHotkeyEvent);

  let lastAppId = -1;
  let lastAppName = "";
  const syncApp = () => {
    const app = getRunningAppInfo();
    const aid = app ? app.appid : 0;
    const aname = app ? app.name : "";
    if (aid !== lastAppId || aname !== lastAppName) {
      lastAppId = aid;
      lastAppName = aname;
      void setActiveGame(aid, aname)
        .then(() => {
          hotkeyUiListeners.forEach((cb) => cb());
        })
        .catch(() => undefined);
    }
  };
  syncApp();
  const appPollId = window.setInterval(syncApp, 1500);
  void getSettings()
    .then((cfg) => {
      syncSidebarShortcut(Boolean(cfg.sidebar_shortcut));
    })
    .catch(() => undefined);

  return {
    name: T.title,
    version: "4.1.2-test.1",
    icon: <FaVideo />,
    content: <Content />,
    onDismount() {
      syncSidebarShortcut(false);
      dismissNotice();
      window.clearInterval(appPollId);
      removeEventListener("deckrec_hotkey_event", onHotkeyEvent);
    },
  };
});
