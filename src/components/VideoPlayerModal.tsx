import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Focusable,
  GamepadButton,
  GamepadEvent,
  ModalRoot,
} from "@decky/ui";
import {
  FaChevronLeft,
  FaChevronRight,
  FaCut,
  FaFilm,
  FaImage,
  FaPause,
  FaPlay,
  FaRedo,
  FaSave,
  FaStar,
  FaTachometerAlt,
  FaTimes,
  FaUndo,
  FaVolumeMute,
  FaVolumeUp,
} from "react-icons/fa";
import { toaster } from "@decky/api";
import {
  FilmstripInfo,
  RecordingItem,
  VideoMarker,
  VideoUrls,
  addMarker,
  exportGif,
  extractSnapshot,
  getFilmstrip,
  getMarkers,
  getVideoUrls,
  removeMarker,
  trimRecording,
} from "../api";
import { T, useI18n } from "../i18n";
import { formatRecordingTitle } from "./ui";

interface Props {
  item: RecordingItem;
  onReturnToLibrary?: () => void;
  onClipsChanged?: () => void;
  closeModal?: () => void;
}

const SPEEDS = [0.5, 1, 1.5, 2] as const;

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

interface PlayerButtonProps {
  label: string;
  action: () => void;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}

// Keep Steam navigation while drawing the focus indicator ourselves.
const PlayerButton = React.forwardRef<HTMLDivElement, PlayerButtonProps>(
  ({ label, action, children, className, style }, ref) => (
    <Focusable
      ref={ref}
      role="button"
      aria-label={label}
      tabIndex={0}
      noFocusRing
      className={`deckrec-player-button${className ? ` ${className}` : ""}`}
      focusClassName="deckrec-selected"
      style={style}
      onClick={action}
      onOKButton={(event) => {
        event.stopPropagation();
        action();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) action();
        }
      }}
    >
      {children}
    </Focusable>
  )
);

const KeyPill: React.FC<{ k: string; compact?: boolean }> = ({ k, compact }) => (
  <span
    style={{
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      minWidth: compact ? "1.35em" : "1.5em",
      padding: compact ? "0px 0.3em" : "1px 0.38em",
      borderRadius: "4px",
      background: "rgba(15, 23, 42, 0.65)",
      border: "1px solid rgba(255, 255, 255, 0.72)",
      boxShadow: "0 1px 3px rgba(0,0,0,0.8)",
      color: "#ffffff",
      fontSize: compact ? "9.5px" : "0.9em",
      fontWeight: 800,
      lineHeight: 1.25,
    }}
  >
    {k}
  </span>
);

const HudKey: React.FC<{ k: string; label: string }> = ({ k, label }) => (
  <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "min(1.3vw, 10.5px)", color: "#e2e8f0" }}>
    <KeyPill k={k} />
    <span>{label}</span>
  </span>
);

export const VideoPlayerModal: React.FC<Props> = ({ item, onReturnToLibrary, onClipsChanged, closeModal }) => {
  const { T } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cleanSinkRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const trimInRef = useRef<HTMLDivElement | null>(null);
  const trimToggleRef = useRef<HTMLDivElement | null>(null);
  const playPauseRef = useRef<HTMLDivElement | null>(null);
  const cancelReplaceRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const closedRef = useRef(false);
  const osdTimerRef = useRef<number | undefined>(undefined);

  const [urls, setUrls] = useState<VideoUrls | null>(null);
  const [compatMode, setCompatMode] = useState(false);
  const [compatOffset, setCompatOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(item.duration_sec || 0);
  const [speedIdx, setSpeedIdx] = useState(1);

  const [trimMode, setTrimMode] = useState(false);
  const [trimStart, setTrimStart] = useState<number | null>(null);
  const [trimEnd, setTrimEnd] = useState<number | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [editNotice, setEditNotice] = useState("");

  const [focusArea, setFocusArea] = useState<"timeline" | "trim" | "controls">("timeline");
  const [fullscreenClean, setFullscreenClean] = useState(false);
  const [osdText, setOsdText] = useState<string | null>(null);
  const [markers, setMarkers] = useState<VideoMarker[]>([]);
  const [filmstrip, setFilmstrip] = useState<FilmstripInfo | null>(null);

  const parsedTitle = formatRecordingTitle(item.filename);

  const triggerOsd = useCallback((text: string) => {
    window.clearTimeout(osdTimerRef.current);
    setOsdText(text);
    osdTimerRef.current = window.setTimeout(() => {
      setOsdText(null);
    }, 780);
  }, []);

  useLayoutEffect(() => {
    const el = containerRef.current;
    // Keep Decky's focus tree, but escape transformed and clipped Steam wrappers.
    if (!el || typeof el.showPopover !== "function") return;
    el.setAttribute("popover", "manual");
    try {
      el.showPopover();
    } catch {
      el.removeAttribute("popover");
      return;
    }
    return () => {
      if (el.matches(":popover-open")) el.hidePopover();
      el.removeAttribute("popover");
    };
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      timelineRef.current?.focus();
    }, 50);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    setCompatMode(false);
    getVideoUrls(item.path)
      .then((res) => {
        if (!cancelled) setUrls(res);
      })
      .catch((e) => {
        if (!cancelled) {
          setError(String(e));
          setLoading(false);
        }
      });
    void getMarkers(item.path)
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setMarkers(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [item.path]);

  useEffect(() => {
    return () => {
      window.clearTimeout(osdTimerRef.current);
      const v = videoRef.current;
      if (v) {
        try {
          v.pause();
          v.removeAttribute("src");
          v.load();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const handleClose = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    const v = videoRef.current;
    if (v) {
      try {
        v.pause();
        v.removeAttribute("src");
        v.load();
      } catch {
        // ignore
      }
    }
    closeModal?.();
    onReturnToLibrary?.();
  }, [closeModal, onReturnToLibrary]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => undefined);
      if (fullscreenClean) triggerOsd(`▶ ${T.playerOsdPlaying}`);
    } else {
      v.pause();
      if (fullscreenClean) triggerOsd(`⏸ ${T.playerOsdPaused}`);
    }
  }, [fullscreenClean, triggerOsd]);

  const seekBy = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      const maxD =
        Number.isFinite(v.duration) && v.duration > 0 ? v.duration : (item.duration_sec || 0);
      const basePos = compatMode ? compatOffset + v.currentTime : v.currentTime;
      const next = Math.max(0, Math.min(maxD || Number.MAX_SAFE_INTEGER, basePos + delta));
      if (fullscreenClean && Math.abs(delta) >= 5) {
        triggerOsd(delta > 0 ? `⏩ +${delta}s` : `⏪ ${delta}s`);
      }
      if (compatMode) {
        setCompatOffset(next);
        setCurrentTime(next);
        setLoading(true);
        return;
      }
      v.currentTime = next;
      setCurrentTime(next);
    },
    [compatMode, compatOffset, fullscreenClean, item.duration_sec, triggerOsd]
  );

  const heldSeek = useRef<{ direction: number; timer: number } | null>(null);
  const releaseSeek = useCallback((direction?: number) => {
    const held = heldSeek.current;
    if (!held || (direction !== undefined && held.direction !== direction)) return;
    window.clearTimeout(held.timer);
    heldSeek.current = null;
  }, []);

  const pressSeek = useCallback((direction: -1 | 1) => {
    if (heldSeek.current?.direction === direction) return;
    releaseSeek();
    seekBy(direction);
    const start = performance.now();
    const repeat = () => {
      const held = heldSeek.current;
      if (!held || held.direction !== direction) return;
      const elapsed = performance.now() - start;
      seekBy(direction * (elapsed >= 2500 ? 5 : elapsed >= 1200 ? 2 : 1));
      held.timer = window.setTimeout(repeat, 150);
    };
    heldSeek.current = { direction, timer: window.setTimeout(repeat, 400) };
  }, [releaseSeek, seekBy]);

  useEffect(() => {
    const win = containerRef.current?.ownerDocument.defaultView || window;
    const reset = () => releaseSeek();
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") releaseSeek(-1);
      if (event.key === "ArrowRight") releaseSeek(1);
    };
    win.addEventListener("keyup", onKeyUp);
    win.addEventListener("blur", reset);
    return () => {
      reset();
      win.removeEventListener("keyup", onKeyUp);
      win.removeEventListener("blur", reset);
    };
  }, [releaseSeek, focusArea, fullscreenClean]);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
    if (fullscreenClean) triggerOsd(v.muted ? `🔇 ${T.playerOsdMuted}` : `🔊 ${T.playerOsdUnmuted}`);
  }, [fullscreenClean, triggerOsd]);

  const cycleSpeed = useCallback(() => {
    setSpeedIdx((prev) => {
      const nextIdx = (prev + 1) % SPEEDS.length;
      if (videoRef.current) {
        videoRef.current.playbackRate = SPEEDS[nextIdx];
      }
      if (fullscreenClean) triggerOsd(`${SPEEDS[nextIdx]}×`);
      return nextIdx;
    });
  }, [fullscreenClean, triggerOsd]);

  const enterFullscreenClean = useCallback(() => {
    setFullscreenClean(true);
    setConfirmReplace(false);
    window.setTimeout(() => {
      cleanSinkRef.current?.focus();
    }, 15);
  }, []);

  const exitFullscreenToTimeline = useCallback(() => {
    setFullscreenClean(false);
    setOsdText(null);
    setFocusArea("timeline");
    window.setTimeout(() => {
      timelineRef.current?.focus();
    }, 20);
  }, []);

  // Poll Right Stick Y axis via standard Gamepad API for Up -> clean fullscreen / Down -> timeline
  useEffect(() => {
    let lastStickDir = 0;
    const id = window.setInterval(() => {
      if (confirmReplace) return;
      let pads: (Gamepad | null)[] = [];
      try {
        pads = navigator.getGamepads ? Array.from(navigator.getGamepads()) : [];
      } catch {
        return;
      }
      let y = 0;
      for (const p of pads) {
        if (p && p.connected && p.axes && p.axes.length >= 4) {
          const ay = p.axes[3];
          if (Math.abs(ay) > Math.abs(y)) {
            y = ay;
          }
        }
      }
      if (y < -0.6) {
        if (lastStickDir !== -1) {
          lastStickDir = -1;
          if (!fullscreenClean) {
            enterFullscreenClean();
          }
        }
      } else if (y > 0.6) {
        if (lastStickDir !== 1) {
          lastStickDir = 1;
          if (fullscreenClean) {
            exitFullscreenToTimeline();
          }
        }
      } else if (Math.abs(y) < 0.3) {
        lastStickDir = 0;
      }
    }, 60);

    return () => window.clearInterval(id);
  }, [confirmReplace, enterFullscreenClean, exitFullscreenToTimeline, fullscreenClean]);

  const dismissConfirmReplace = useCallback(() => {
    setConfirmReplace(false);
    window.setTimeout(() => {
      (trimMode ? trimInRef.current : playPauseRef.current)?.focus();
    }, 20);
  }, [trimMode]);

  const exitTrimMode = useCallback(() => {
    setConfirmReplace(false);
    setTrimMode(false);
    setFocusArea("controls");
    window.setTimeout(() => {
      trimToggleRef.current?.focus();
    }, 20);
  }, []);

  useEffect(() => {
    const ownerWin = containerRef.current?.ownerDocument.defaultView || window;
    const onKeyDown = (e: KeyboardEvent) => {
      if (confirmReplace) {
        if (e.key === "Escape" || e.key === "Backspace") {
          e.preventDefault();
          dismissConfirmReplace();
        }
        return;
      }
      if (e.key === "Escape" || e.key === "Backspace") {
        e.preventDefault();
        if (trimMode) {
          exitTrimMode();
        } else {
          handleClose();
        }
      } else if (e.key === " " || e.key === "k" || e.key === "K") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (focusArea === "controls") {
          if (trimMode) {
            setFocusArea("trim");
            trimInRef.current?.focus();
          } else {
            setFocusArea("timeline");
            timelineRef.current?.focus();
          }
        } else if (focusArea === "trim") {
          setFocusArea("timeline");
          timelineRef.current?.focus();
        } else {
          enterFullscreenClean();
        }
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        if (fullscreenClean) {
          exitFullscreenToTimeline();
        } else if (focusArea === "timeline") {
          if (trimMode) {
            setFocusArea("trim");
            trimInRef.current?.focus();
          } else {
            setFocusArea("controls");
            playPauseRef.current?.focus();
          }
        } else if (focusArea === "trim") {
          setFocusArea("controls");
          playPauseRef.current?.focus();
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (!e.repeat) pressSeek(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (!e.repeat) pressSeek(1);
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        toggleMute();
      }
    };
    ownerWin.addEventListener("keydown", onKeyDown);
    return () => ownerWin.removeEventListener("keydown", onKeyDown);
  }, [
    confirmReplace,
    dismissConfirmReplace,
    enterFullscreenClean,
    exitFullscreenToTimeline,
    exitTrimMode,
    focusArea,
    fullscreenClean,
    handleClose,
    pressSeek,
    toggleMute,
    togglePlay,
    trimMode,
  ]);

  const handleGlobalGamepadButtonDown = (evt: GamepadEvent) => {
    const btn = evt.detail?.button;
    if (confirmReplace) {
      if (btn === GamepadButton.CANCEL) {
        evt.stopPropagation();
        dismissConfirmReplace();
      }
      return;
    }
    if (btn === GamepadButton.CANCEL) {
      evt.stopPropagation();
      if (trimMode && !fullscreenClean) {
        exitTrimMode();
      } else {
        handleClose();
      }
    } else if (btn === GamepadButton.BUMPER_LEFT) {
      evt.stopPropagation();
      seekBy(-10);
    } else if (btn === GamepadButton.BUMPER_RIGHT) {
      evt.stopPropagation();
      seekBy(10);
    } else if (btn === GamepadButton.TRIGGER_LEFT) {
      evt.stopPropagation();
      seekBy(-30);
    } else if (btn === GamepadButton.TRIGGER_RIGHT) {
      evt.stopPropagation();
      seekBy(30);
    } else if (btn === GamepadButton.SECONDARY) {
      evt.stopPropagation();
      toggleMute();
    } else if (btn === GamepadButton.OPTIONS) {
      evt.stopPropagation();
      void toggleMarkerHere();
    } else if (fullscreenClean) {
      if (btn === GamepadButton.DIR_DOWN) {
        evt.stopPropagation();
        exitFullscreenToTimeline();
      } else if (btn === GamepadButton.OK) {
        evt.stopPropagation();
        togglePlay();
      }
    }
  };

  const handleTimelineButtonDown = (evt: GamepadEvent) => {
    if (fullscreenClean || confirmReplace) return;
    const btn = evt.detail?.button;
    if (btn === GamepadButton.DIR_LEFT) {
      evt.stopPropagation();
      if (!evt.detail.is_repeat) pressSeek(-1);
    } else if (btn === GamepadButton.DIR_RIGHT) {
      evt.stopPropagation();
      if (!evt.detail.is_repeat) pressSeek(1);
    } else if (btn === GamepadButton.DIR_UP) {
      evt.stopPropagation();
      enterFullscreenClean();
    } else if (btn === GamepadButton.DIR_DOWN) {
      evt.stopPropagation();
      if (trimMode) {
        setFocusArea("trim");
        window.setTimeout(() => trimInRef.current?.focus(), 20);
      } else {
        setFocusArea("controls");
        window.setTimeout(() => playPauseRef.current?.focus(), 20);
      }
    } else if (btn === GamepadButton.OK) {
      evt.stopPropagation();
      togglePlay();
    }
  };

  const handleTrimButtonDown = (evt: GamepadEvent) => {
    if (fullscreenClean || confirmReplace) return;
    const btn = evt.detail?.button;
    if (btn === GamepadButton.DIR_UP) {
      evt.stopPropagation();
      setFocusArea("timeline");
      window.setTimeout(() => timelineRef.current?.focus(), 20);
    } else if (btn === GamepadButton.DIR_DOWN) {
      evt.stopPropagation();
      setFocusArea("controls");
      window.setTimeout(() => playPauseRef.current?.focus(), 20);
    }
  };

  const handleControlsButtonDown = (evt: GamepadEvent) => {
    if (fullscreenClean || confirmReplace) return;
    const btn = evt.detail?.button;
    if (btn === GamepadButton.DIR_UP) {
      evt.stopPropagation();
      if (trimMode) {
        setFocusArea("trim");
        window.setTimeout(() => trimInRef.current?.focus(), 20);
      } else {
        setFocusArea("timeline");
        window.setTimeout(() => timelineRef.current?.focus(), 20);
      }
    }
  };

  const activeSrc = urls
    ? compatMode
      ? `${urls.compat_url}${compatOffset > 0.05 ? `&t=${compatOffset.toFixed(2)}` : ""}`
      : urls.direct_url
    : "";
  const effectiveDuration =
    Number.isFinite(duration) && duration > 0 ? duration : (item.duration_sec || 0);
  const progressPct =
    effectiveDuration > 0 ? Math.min(100, Math.max(0, (currentTime / effectiveDuration) * 100)) : 0;
  const trimStartPct =
    trimStart !== null && effectiveDuration > 0
      ? Math.min(100, Math.max(0, (trimStart / effectiveDuration) * 100))
      : null;
  const trimEndPct =
    trimEnd !== null && effectiveDuration > 0
      ? Math.min(100, Math.max(0, (trimEnd / effectiveDuration) * 100))
      : null;
  const canSaveTrim =
    !editBusy &&
    trimStart !== null &&
    trimEnd !== null &&
    trimEnd - trimStart >= 0.25;
  const showOverlay = !fullscreenClean || Boolean(error) || editBusy;

  const markTrimIn = useCallback(() => {
    const t = Math.max(0, currentTime);
    setTrimStart(t);
    if (trimEnd !== null && trimEnd <= t) {
      setTrimEnd(null);
    }
    setEditNotice(`[ ${formatClock(t)}`);
  }, [currentTime, trimEnd]);

  const markTrimOut = useCallback(() => {
    const t = Math.max(0, currentTime);
    if (trimStart !== null && t <= trimStart) {
      setTrimStart(Math.max(0, t - 1));
    }
    setTrimEnd(t);
    setEditNotice(`] ${formatClock(t)}`);
  }, [currentTime, trimStart]);

  const clearTrimMarks = useCallback(() => {
    setTrimStart(null);
    setTrimEnd(null);
    setConfirmReplace(false);
    setEditNotice("");
  }, []);

  const toggleTrimMode = useCallback(() => {
    setTrimMode((prev) => {
      const next = !prev;
      if (next) {
        setFocusArea("trim");
        window.setTimeout(() => trimInRef.current?.focus(), 25);
        if (!filmstrip) {
          void getFilmstrip(item.path)
            .then((info) => {
              if (info?.frames?.length) setFilmstrip(info);
            })
            .catch(() => undefined);
        }
      } else {
        setConfirmReplace(false);
      }
      return next;
    });
  }, [filmstrip, item.path]);

  const jumpToTime = useCallback(
    (targetSec: number) => {
      const v = videoRef.current;
      const maxD =
        v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : (item.duration_sec || 0);
      const next = Math.max(0, Math.min(maxD || Number.MAX_SAFE_INTEGER, targetSec));
      if (compatMode) {
        setCompatOffset(next);
        setCurrentTime(next);
        setLoading(true);
        return;
      }
      if (v) v.currentTime = next;
      setCurrentTime(next);
    },
    [compatMode, item.duration_sec]
  );

  const nearMarker = markers.find((m) => Math.abs(m.t - currentTime) <= 1.0);

  const toggleMarkerHere = useCallback(async () => {
    try {
      const updated = nearMarker
        ? await removeMarker(item.path, nearMarker.t)
        : await addMarker(item.path, currentTime, "");
      setMarkers(updated);
      const label = nearMarker ? `- ★ ${formatClock(nearMarker.t)}` : `★ ${formatClock(currentTime)}`;
      setEditNotice(label);
      if (fullscreenClean) triggerOsd(label);
      onClipsChanged?.();
    } catch (e) {
      toaster.toast({ title: T.title, body: String(e) });
    }
  }, [currentTime, fullscreenClean, item.path, nearMarker, onClipsChanged, triggerOsd]);

  const jumpMarker = useCallback(
    (dir: -1 | 1) => {
      if (markers.length === 0) return;
      if (dir === 1) {
        const next = markers.find((m) => m.t > currentTime + 0.6) ?? markers[0];
        jumpToTime(next.t);
        setEditNotice(`★ ${formatClock(next.t)}`);
      } else {
        const prevList = markers.filter((m) => m.t < currentTime - 0.6);
        const target = prevList.length > 0 ? prevList[prevList.length - 1] : markers[markers.length - 1];
        jumpToTime(target.t);
        setEditNotice(`★ ${formatClock(target.t)}`);
      }
    },
    [currentTime, jumpToTime, markers]
  );

  const quickTrimAroundPlayhead = useCallback(() => {
    const start = Math.max(0, currentTime - 15);
    const maxD = effectiveDuration > 0 ? effectiveDuration : currentTime + 15;
    const end = Math.min(maxD, Math.max(start + 1, currentTime + 15));
    setTrimStart(start);
    setTrimEnd(end);
    setEditNotice(`${formatClock(start)}–${formatClock(end)}`);
  }, [currentTime, effectiveDuration]);

  const handleSaveTrim = useCallback(
    async (replaceOriginal: boolean) => {
      if (editBusy || trimStart === null || trimEnd === null || trimEnd - trimStart < 0.25) return;
      videoRef.current?.pause();
      setConfirmReplace(false);
      setEditBusy(true);
      setEditNotice(T.playerTrimming);
      try {
        const res = await trimRecording(item.path, trimStart, trimEnd, replaceOriginal);
        toaster.toast({
          title: T.toastTrimSaved,
          body: `${res.recording.filename} (${res.recording.size_mb.toFixed(1)} MB)`,
        });
        setTrimStart(null);
        setTrimEnd(null);
        setTrimMode(false);
        setEditNotice(`✓ ${res.recording.filename}`);
        onClipsChanged?.();
        if (replaceOriginal) {
          handleClose();
        }
      } catch (e) {
        const msg = String(e);
        setEditNotice(msg);
        toaster.toast({ title: T.title, body: msg });
      } finally {
        setEditBusy(false);
      }
    },
    [editBusy, handleClose, item.path, onClipsChanged, trimEnd, trimStart]
  );

  const handleSnapshot = useCallback(async () => {
    if (editBusy) return;
    setEditBusy(true);
    try {
      const res = await extractSnapshot(item.path, currentTime);
      setEditNotice(`PNG ✓ ${res.filename}`);
      toaster.toast({ title: T.toastSnapshotSaved, body: res.filename });
      onClipsChanged?.();
    } catch (e) {
      const msg = String(e);
      setEditNotice(msg);
      toaster.toast({ title: T.title, body: msg });
    } finally {
      setEditBusy(false);
    }
  }, [currentTime, editBusy, item.path, onClipsChanged]);

  const handleExportGif = useCallback(async () => {
    if (editBusy || trimStart === null || trimEnd === null || trimEnd - trimStart < 0.25) return;
    if (trimEnd - trimStart > 15.05) {
      toaster.toast({ title: T.title, body: T.gifTooLongErr });
      return;
    }
    videoRef.current?.pause();
    setEditBusy(true);
    setEditNotice(T.playerExportingGif);
    try {
      const res = await exportGif(item.path, trimStart, trimEnd);
      setEditNotice(`GIF ✓ ${res.filename}`);
      toaster.toast({
        title: T.toastGifSaved,
        body: `${res.filename} (${res.size_mb.toFixed(1)} MB)`,
      });
      onClipsChanged?.();
    } catch (e) {
      const raw = String(e);
      const msg = raw.includes("GIF_MAX_15S") ? T.gifTooLongErr : raw;
      setEditNotice(msg);
      toaster.toast({ title: T.title, body: msg });
    } finally {
      setEditBusy(false);
    }
  }, [editBusy, item.path, onClipsChanged, trimEnd, trimStart]);

  const frameStepSec = 1 / Math.max(24, Math.min(120, item.fps || 60));

  const stepFrame = useCallback(
    (dir: -1 | 1) => {
      const v = videoRef.current;
      if (!v) return;
      if (compatMode) {
        setEditNotice(T.frameStepCompatWarn);
        return;
      }
      if (!v.paused) v.pause();
      const maxD =
        Number.isFinite(v.duration) && v.duration > 0 ? v.duration : (item.duration_sec || 0);
      const next = Math.max(0, Math.min(maxD || Number.MAX_SAFE_INTEGER, v.currentTime + dir * frameStepSec));
      v.currentTime = next;
      setCurrentTime(next);
      setEditNotice(`${dir > 0 ? "+1f" : "-1f"} ${next.toFixed(2)}s`);
    },
    [compatMode, frameStepSec, item.duration_sec]
  );

  const handleVideoError = () => {
    if (!compatMode && urls?.compat_url) {
      setCompatMode(true);
      setLoading(true);
      setError("");
      return;
    }
    setLoading(false);
    setError(T.playerError);
  };

  const handleSeekBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const v = videoRef.current;
    if (!v || effectiveDuration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const target = ratio * effectiveDuration;
    if (compatMode) {
      setCompatOffset(target);
      setCurrentTime(target);
      setLoading(true);
      return;
    }
    v.currentTime = target;
    setCurrentTime(target);
  };

  return (
    <ModalRoot
      bAllowFullSize
      bHideCloseIcon
      className="deckrec-fullscreen-dialog"
      modalClassName="deckrec-fullscreen-modal"
      closeModal={handleClose}
      onCancel={() => {
        if (confirmReplace) dismissConfirmReplace();
        else if (trimMode && !fullscreenClean) exitTrimMode();
        else handleClose();
      }}
    >
      <style>{`
        .deckrec-player-hud {
          text-shadow: 0 1px 3px #000, 0 0 3px #000;
        }
        .deckrec-player-hud .deckrec-player-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          min-width: 40px;
          height: 38px;
          padding: 0 10px;
          box-sizing: border-box;
          cursor: pointer;
          background: rgba(255, 255, 255, 0.08) !important;
          color: #f8fafc !important;
          font-size: 12.5px;
          font-weight: 700;
          border: 1.5px solid rgba(255, 255, 255, 0.14);
          border-radius: 8px;
          outline: none;
          box-shadow: none;
          transition: background 110ms ease, border-color 110ms ease, color 110ms ease;
        }
        .deckrec-player-hud .deckrec-player-button.deckrec-player-primary {
          min-width: 50px;
          height: 44px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.16) !important;
          border-color: rgba(255, 255, 255, 0.28);
        }
        .deckrec-player-hud .deckrec-player-button.deckrec-player-active {
          background: rgba(56, 189, 248, 0.24) !important;
          border-color: #38bdf8;
          color: #e0f2fe !important;
        }
        .deckrec-player-hud .deckrec-player-button.deckrec-player-danger {
          background: rgba(220, 38, 38, 0.28) !important;
          border-color: rgba(248, 113, 113, 0.65);
          color: #fecaca !important;
        }
        .deckrec-player-hud .deckrec-player-button svg {
          fill: currentColor;
          filter: drop-shadow(0 1px 2px #000);
        }
        .deckrec-player-hud .deckrec-player-button:is(:hover, :focus, :active, .deckrec-selected) {
          background: rgba(250, 204, 21, 0.18) !important;
          color: #facc15 !important;
          border-color: #facc15 !important;
          box-shadow: 0 0 0 2px rgba(250, 204, 21, 0.35), 0 2px 8px rgba(0, 0, 0, 0.7);
        }
        .deckrec-fullscreen-dialog, .deckrec-fullscreen-modal {
          margin: 0 !important;
          padding: 0 !important;
          border: 0 !important;
          transform: none !important;
          overflow: visible !important;
        }
        .deckrec-player-viewport {
          position: fixed !important;
          inset: 0 !important;
          width: 100vw !important;
          height: 100vh !important;
          max-width: none !important;
          max-height: none !important;
          margin: 0 !important;
          padding: 0 !important;
          border: 0 !important;
          transform: none !important;
          z-index: 2147483647;
        }
      `}</style>
      <Focusable
        ref={containerRef}
        className="deckrec-player-viewport"
        noFocusRing
        tabIndex={-1}
        onButtonDown={handleGlobalGamepadButtonDown}
        onButtonUp={(evt: GamepadEvent) => {
          if (evt.detail.button === GamepadButton.DIR_LEFT) releaseSeek(-1);
          if (evt.detail.button === GamepadButton.DIR_RIGHT) releaseSeek(1);
        }}
        style={{
          background: "#000000",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: "center",
          overflow: "hidden",
          boxSizing: "border-box",
          outline: "none",
        }}
      >
        {/* Invisible FocusNav leaf so fullscreenClean keeps focus inside popover for reliable ↓ recovery */}
        {fullscreenClean && (
          <Focusable
            ref={cleanSinkRef}
            noFocusRing
            preferredFocus
            tabIndex={0}
            onActivate={togglePlay}
            onButtonDown={handleGlobalGamepadButtonDown}
            style={{
              position: "fixed",
              top: "-9999px",
              left: "-9999px",
              width: "1px",
              height: "1px",
              opacity: 0,
              pointerEvents: "none",
            }}
          >
            {null}
          </Focusable>
        )}

        {activeSrc ? (
          <video
            ref={videoRef}
            src={activeSrc}
            autoPlay
            playsInline
            onClick={() => {
              if (fullscreenClean) exitFullscreenToTimeline();
              else togglePlay();
            }}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              v.playbackRate = SPEEDS[speedIdx];
              if (!compatMode && Number.isFinite(v.duration) && v.duration > 0) {
                setDuration(v.duration);
              }
              setLoading(false);
            }}
            onCanPlay={() => setLoading(false)}
            onTimeUpdate={(e) =>
              setCurrentTime(compatMode ? compatOffset + e.currentTarget.currentTime : e.currentTarget.currentTime)
            }
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onError={handleVideoError}
            style={{
              width: "100%",
              height: "100%",
              position: "absolute",
              inset: 0,
              objectFit: "contain",
              objectPosition: "center",
              background: "#000000",
              cursor: "pointer",
            }}
          />
        ) : null}

        {loading && !error ? (
          <div
            style={{
              position: "absolute",
              padding: "12px 20px",
              borderRadius: "10px",
              background: "rgba(14, 20, 27, 0.88)",
              border: "1px solid rgba(255, 255, 255, 0.14)",
              color: "#e2e8f0",
              fontSize: "14px",
              fontWeight: 600,
            }}
          >
            {T.playerLoading}
          </div>
        ) : null}

        {error ? (
          <div
            style={{
              position: "absolute",
              padding: "16px 24px",
              borderRadius: "10px",
              background: "rgba(14, 20, 27, 0.92)",
              border: "1px solid rgba(248, 113, 113, 0.45)",
              color: "#fca5a5",
              fontSize: "14px",
              maxWidth: "80vw",
              textAlign: "center",
            }}
          >
            {error}
          </div>
        ) : null}

        {/* Fleeting OSD pill during clean fullscreen */}
        {fullscreenClean && osdText && !error && !editBusy && (
          <div
            style={{
              position: "absolute",
              top: "26px",
              padding: "8px 16px",
              borderRadius: "999px",
              background: "rgba(10, 15, 24, 0.78)",
              border: "1px solid rgba(255, 255, 255, 0.2)",
              color: "#f8fafc",
              fontSize: "14px",
              fontWeight: 800,
              letterSpacing: "0.3px",
              boxShadow: "0 4px 16px rgba(0,0,0,0.5)",
              pointerEvents: "none",
            }}
          >
            {osdText}
          </div>
        )}

        {/* Inline replacement confirmation inside popover (avoids nested Steam ModalRoot layering issues) */}
        {confirmReplace && (
          <div
            className="deckrec-player-hud"
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(2, 6, 23, 0.72)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "24px",
              zIndex: 10,
            }}
          >
            <div
              style={{
                maxWidth: "420px",
                width: "100%",
                padding: "18px 20px",
                borderRadius: "12px",
                background: "rgba(15, 23, 42, 0.96)",
                border: "1px solid rgba(248, 113, 113, 0.48)",
                boxShadow: "0 12px 32px rgba(0, 0, 0, 0.7)",
                display: "flex",
                flexDirection: "column",
                gap: "12px",
              }}
            >
              <div style={{ fontSize: "16px", fontWeight: 800, color: "#fecaca" }}>
                {T.playerTrimConfirmTitle}
              </div>
              <div style={{ fontSize: "13px", color: "#cbd5e1", lineHeight: 1.45 }}>
                {T.playerTrimConfirmBody}
              </div>
              <Focusable
                flow-children="row"
                style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginTop: "4px" }}
              >
                <PlayerButton ref={cancelReplaceRef} label={T.renameCancel} action={dismissConfirmReplace}>
                  <span>{T.renameCancel}</span>
                </PlayerButton>
                <PlayerButton
                  className="deckrec-player-danger"
                  label={T.playerTrimConfirmYes}
                  action={() => void handleSaveTrim(true)}
                >
                  <span>{T.playerTrimConfirmYes}</span>
                </PlayerButton>
              </Focusable>
            </div>
          </div>
        )}

        {/* Unmounted completely when fullscreenClean so zero Steam focus rings appear */}
        {showOverlay && (
          <>
            {/* Top gradient header */}
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                boxSizing: "border-box",
                padding: "18px 28px 36px",
                background: "linear-gradient(180deg, rgba(8, 12, 18, 0.9) 0%, rgba(8, 12, 18, 0) 100%)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "12px",
                pointerEvents: "none",
              }}
            >
              <div
                style={{
                  fontSize: "16px",
                  fontWeight: 700,
                  color: "#f8fafc",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  textShadow: "0 1px 4px rgba(0,0,0,0.85)",
                }}
              >
                {parsedTitle.title}
              </div>
              <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
                <span
                  style={{
                    fontSize: "11px",
                    fontWeight: 700,
                    padding: "3px 9px",
                    borderRadius: "6px",
                    background: "rgba(255, 255, 255, 0.14)",
                    border: "1px solid rgba(255, 255, 255, 0.14)",
                    color: "#e2e8f0",
                  }}
                >
                  {item.width}×{item.height} · {item.fps || 60}fps
                  {item.video_codec ? ` · ${item.video_codec.toUpperCase()}` : ""}
                </span>
                {compatMode ? (
                  <span
                    style={{
                      fontSize: "11px",
                      fontWeight: 700,
                      padding: "3px 8px",
                      borderRadius: "6px",
                      background: "rgba(234, 179, 8, 0.25)",
                      color: "#fde047",
                    }}
                  >
                    {T.playerCompatMode}
                  </span>
                ) : null}
              </div>
            </div>

            <div
              className="deckrec-player-hud"
              style={{
                position: "absolute",
                bottom: 0,
                left: 0,
                right: 0,
                boxSizing: "border-box",
                padding: "44px 28px 16px",
                background: "linear-gradient(0deg, rgba(8, 12, 18, 0.94) 0%, rgba(8, 12, 18, 0.62) 58%, rgba(8, 12, 18, 0) 100%)",
                display: "flex",
                flexDirection: "column",
                gap: "10px",
              }}
            >
              {/* Timeline bar */}
              <div style={{ width: "100%" }}>
                <Focusable
                  ref={timelineRef}
                  noFocusRing
                  preferredFocus
                  tabIndex={0}
                  onGamepadFocus={() => setFocusArea("timeline")}
                  onButtonDown={handleTimelineButtonDown}
                  onGamepadBlur={() => releaseSeek()}
                  onClick={handleSeekBarClick}
                  style={{
                    flex: 1,
                    padding: "8px 6px",
                    borderRadius: "8px",
                    background: focusArea === "timeline" ? "rgba(250, 204, 21, 0.08)" : "transparent",
                    boxShadow: focusArea === "timeline" ? "0 0 4px #000" : "none",
                    border: focusArea === "timeline" ? "2px solid #facc15" : "2px solid transparent",
                    cursor: "pointer",
                    outline: "none",
                  }}
                >
                  <div
                    style={{
                      position: "relative",
                      width: "100%",
                      height: trimMode && filmstrip?.frames.length ? "28px" : "8px",
                      borderRadius: "4px",
                      background: "rgba(255, 255, 255, 0.38)",
                      boxShadow: "0 0 4px #000",
                      overflow: trimMode && filmstrip?.frames.length ? "hidden" : "visible",
                      transition: "height 140ms ease",
                    }}
                  >
                    {trimMode && filmstrip && filmstrip.frames.length > 0 && (
                      <div
                        style={{
                          position: "absolute",
                          inset: 0,
                          display: "grid",
                          gridTemplateColumns: `repeat(${filmstrip.frames.length}, minmax(0, 1fr))`,
                          pointerEvents: "none",
                        }}
                      >
                        {filmstrip.frames.map((src, i) => (
                          <img
                            key={i}
                            src={src}
                            alt=""
                            style={{ width: "100%", height: "100%", objectFit: "cover", opacity: 0.78, display: "block" }}
                          />
                        ))}
                      </div>
                    )}

                    <div
                      style={{
                        position: trimMode && filmstrip?.frames.length ? "absolute" : "relative",
                        bottom: trimMode && filmstrip?.frames.length ? 0 : undefined,
                        left: trimMode && filmstrip?.frames.length ? 0 : undefined,
                        width: `${progressPct}%`,
                        height: trimMode && filmstrip?.frames.length ? "4px" : "100%",
                        borderRadius: "3px",
                        background: "linear-gradient(90deg, #eab308 0%, #facc15 100%)",
                        transition: "width 90ms linear",
                        zIndex: 2,
                      }}
                    />

                    {/* Key moment markers along timeline */}
                    {effectiveDuration > 0 &&
                      markers.map((m, mi) => {
                        const pct = Math.min(100, Math.max(0, (m.t / effectiveDuration) * 100));
                        return (
                          <div
                            key={`${m.t}-${mi}`}
                            title={m.label || formatClock(m.t)}
                            style={{
                              position: "absolute",
                              top: "-5px",
                              left: `${pct}%`,
                              width: "8px",
                              height: "8px",
                              background: "#facc15",
                              border: "1px solid #0f172a",
                              transform: "translateX(-50%) rotate(45deg)",
                              boxShadow: "0 0 4px rgba(250, 204, 21, 0.9)",
                              pointerEvents: "none",
                              zIndex: 3,
                            }}
                          />
                        );
                      })}

                    {/* Lossless trim range overlay */}
                    {trimStartPct !== null && trimEndPct !== null && trimEndPct > trimStartPct && (
                      <div
                        style={{
                          position: "absolute",
                          top: 0,
                          left: `${trimStartPct}%`,
                          width: `${trimEndPct - trimStartPct}%`,
                          height: "100%",
                          background: trimMode && filmstrip?.frames.length ? "rgba(56, 189, 248, 0.28)" : "rgba(56, 189, 248, 0.76)",
                          borderTop: "2px solid #38bdf8",
                          borderBottom: "2px solid #38bdf8",
                          boxSizing: "border-box",
                          borderRadius: "2px",
                          pointerEvents: "none",
                          zIndex: 2,
                        }}
                      />
                    )}
                    {trimStartPct !== null && (
                      <div
                        style={{
                          position: "absolute",
                          top: "-4px",
                          left: `${trimStartPct}%`,
                          width: "3px",
                          height: trimMode && filmstrip?.frames.length ? "36px" : "16px",
                          background: "#38bdf8",
                          transform: "translateX(-50%)",
                          pointerEvents: "none",
                          zIndex: 3,
                        }}
                      />
                    )}
                    {trimEndPct !== null && (
                      <div
                        style={{
                          position: "absolute",
                          top: "-4px",
                          left: `${trimEndPct}%`,
                          width: "3px",
                          height: trimMode && filmstrip?.frames.length ? "36px" : "16px",
                          background: "#38bdf8",
                          transform: "translateX(-50%)",
                          pointerEvents: "none",
                          zIndex: 3,
                        }}
                      />
                    )}

                    {/* Tick marks */}
                    {[0, 20, 40, 60, 80, 100].map((pct) => (
                      <div
                        key={pct}
                        style={{
                          position: "absolute",
                          top: "8px",
                          left: `${pct}%`,
                          width: "1px",
                          height: "4px",
                          background: "rgba(255, 255, 255, 0.45)",
                          transform: "translateX(-50%)",
                        }}
                      />
                    ))}

                    {/* White needle playhead */}
                    <div
                      style={{
                        position: "absolute",
                        top: "-5px",
                        left: `${progressPct}%`,
                        transform: "translateX(-50%)",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        pointerEvents: "none",
                      }}
                    >
                      <div
                        style={{
                          width: 0,
                          height: 0,
                          borderLeft: "5px solid transparent",
                          borderRight: "5px solid transparent",
                          borderTop: "6px solid #ffffff",
                        }}
                      />
                      <div
                        style={{
                          width: "2px",
                          height: "13px",
                          background: "#ffffff",
                          boxShadow: "0 0 4px rgba(0,0,0,0.8)",
                        }}
                      />
                    </div>
                  </div>
                </Focusable>
              </div>

              {/* Dedicated Lossless Trim Sub-bar */}
              {trimMode && (
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "6px" }}>
                  {filmstrip?.frame_base_url && (trimStart !== null || trimEnd !== null) && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: "12px",
                        pointerEvents: "none",
                      }}
                    >
                      {trimStart !== null && (
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            gap: "2px",
                            padding: "4px",
                            borderRadius: "7px",
                            background: "rgba(8, 12, 18, 0.85)",
                            border: "1px solid rgba(56, 189, 248, 0.55)",
                          }}
                        >
                          <img
                            src={`${filmstrip.frame_base_url}${trimStart.toFixed(2)}`}
                            alt=""
                            style={{ width: "92px", height: "52px", objectFit: "cover", borderRadius: "4px", display: "block" }}
                          />
                          <span style={{ fontSize: "10px", fontWeight: 800, color: "#7dd3fc" }}>
                            {T.trimPreviewStart} {formatClock(trimStart)}
                          </span>
                        </div>
                      )}
                      {trimEnd !== null && (
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            gap: "2px",
                            padding: "4px",
                            borderRadius: "7px",
                            background: "rgba(8, 12, 18, 0.85)",
                            border: "1px solid rgba(56, 189, 248, 0.55)",
                          }}
                        >
                          <img
                            src={`${filmstrip.frame_base_url}${trimEnd.toFixed(2)}`}
                            alt=""
                            style={{ width: "92px", height: "52px", objectFit: "cover", borderRadius: "4px", display: "block" }}
                          />
                          <span style={{ fontSize: "10px", fontWeight: 800, color: "#7dd3fc" }}>
                            {T.trimPreviewEnd} {formatClock(trimEnd)}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  <Focusable
                    flow-children="row"
                    onGamepadFocus={() => setFocusArea("trim")}
                    onButtonDown={handleTrimButtonDown}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexWrap: "wrap",
                      gap: "7px",
                      padding: "7px 12px",
                      borderRadius: "10px",
                      background: "rgba(14, 165, 233, 0.14)",
                      border: "1px solid rgba(56, 189, 248, 0.38)",
                    }}
                  >
                    <PlayerButton ref={trimInRef} label={T.playerMarkIn} action={markTrimIn}>
                      <span>{T.playerMarkIn}</span>
                      {trimStart !== null && <span style={{ color: "#7dd3fc" }}>{formatClock(trimStart)}</span>}
                    </PlayerButton>

                    <PlayerButton label={T.playerMarkOut} action={markTrimOut}>
                      <span>{T.playerMarkOut}</span>
                      {trimEnd !== null && <span style={{ color: "#7dd3fc" }}>{formatClock(trimEnd)}</span>}
                    </PlayerButton>

                    <PlayerButton label={T.playerTrimAroundMarker} action={quickTrimAroundPlayhead}>
                      <span>{T.playerTrimAroundMarker}</span>
                    </PlayerButton>

                    {markers.length > 0 && (
                      <>
                        <PlayerButton label={T.playerPrevMarker} action={() => jumpMarker(-1)}>
                          <FaChevronLeft size={10} />
                          <FaStar size={11} color="#facc15" />
                        </PlayerButton>
                        <PlayerButton label={T.playerNextMarker} action={() => jumpMarker(1)}>
                          <FaStar size={11} color="#facc15" />
                          <FaChevronRight size={10} />
                        </PlayerButton>
                      </>
                    )}

                    {canSaveTrim && trimStart !== null && trimEnd !== null && (
                      <>
                        <span
                          style={{
                            fontSize: "11.5px",
                            fontWeight: 800,
                            padding: "4px 9px",
                            borderRadius: "6px",
                            background: "rgba(2, 6, 23, 0.65)",
                            color: "#bae6fd",
                            fontVariantNumeric: "tabular-nums",
                          }}
                        >
                          {T.playerTrimDuration}: {formatClock(trimEnd - trimStart)}
                        </span>

                        <PlayerButton
                          className="deckrec-player-active"
                          label={T.playerSaveClip}
                          action={() => void handleSaveTrim(false)}
                        >
                          <FaCut size={13} />
                          <span>{T.playerSaveClip}</span>
                        </PlayerButton>

                        <PlayerButton
                          className={(trimEnd - trimStart) <= 15.05 ? "deckrec-player-active" : undefined}
                          label={T.playerExportGif}
                          action={() => void handleExportGif()}
                        >
                          <FaFilm size={12} />
                          <span>{T.playerExportGif}</span>
                        </PlayerButton>

                        <PlayerButton
                          className="deckrec-player-danger"
                          label={T.playerTrimReplace}
                          action={() => {
                            setConfirmReplace(true);
                            window.setTimeout(() => cancelReplaceRef.current?.focus(), 25);
                          }}
                        >
                          <FaSave size={13} />
                          <span>{T.playerTrimReplace}</span>
                        </PlayerButton>
                      </>
                    )}

                    {(trimStart !== null || trimEnd !== null) && (
                      <PlayerButton label={T.playerClearMarks} action={clearTrimMarks}>
                        <FaTimes size={12} />
                        <span>{T.playerClearMarks}</span>
                      </PlayerButton>
                    )}
                  </Focusable>
                </div>
              )}

              {/* Row 2: 3-column non-overlapping Transport Controls */}
              <Focusable
                flow-children="row"
                onGamepadFocus={() => setFocusArea("controls")}
                onButtonDown={handleControlsButtonDown}
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr auto 1fr",
                  alignItems: "center",
                  width: "100%",
                  gap: "12px",
                }}
              >
                {/* Left: Trim toggle, Bookmark ★ & PNG Snapshot */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-start", gap: "8px", minWidth: 0 }}>
                  <PlayerButton
                    ref={trimToggleRef}
                    className={trimMode || trimStart !== null || trimEnd !== null ? "deckrec-player-active" : undefined}
                    label={T.playerTrimMode}
                    action={toggleTrimMode}
                  >
                    <FaCut size={13} />
                    <span>{T.playerTrimMode}</span>
                  </PlayerButton>
                  <PlayerButton
                    className={nearMarker ? "deckrec-player-active" : undefined}
                    label={nearMarker ? T.playerRemoveMarker : T.playerAddMarker}
                    action={() => void toggleMarkerHere()}
                  >
                    <FaStar size={13} color="#facc15" />
                    {markers.length > 0 && <span style={{ fontSize: "11px" }}>{markers.length}</span>}
                  </PlayerButton>
                  <PlayerButton label={T.playerSnapshot} action={() => void handleSnapshot()}>
                    <FaImage size={14} />
                  </PlayerButton>
                </div>

                {/* Center: Frame step (paused) / Rewind / PlayPause / Forward + Clock */}
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "5px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    {!playing && !compatMode && (
                      <PlayerButton
                        label={T.playerPrevFrame}
                        action={() => stepFrame(-1)}
                        style={{ minWidth: "36px", padding: "0 7px", fontSize: "11px" }}
                      >
                        <span>-1f</span>
                      </PlayerButton>
                    )}
                    <PlayerButton label={T.playerRewind} action={() => seekBy(-10)}>
                      <FaUndo size={15} />
                    </PlayerButton>
                    <PlayerButton
                      ref={playPauseRef}
                      className="deckrec-player-primary"
                      label={playing ? T.playerPause : T.playBtn}
                      action={togglePlay}
                    >
                      {playing ? <FaPause size={18} /> : <FaPlay size={18} style={{ marginLeft: "2px" }} />}
                    </PlayerButton>
                    <PlayerButton label={T.playerForward} action={() => seekBy(10)}>
                      <FaRedo size={15} />
                    </PlayerButton>
                    {!playing && !compatMode && (
                      <PlayerButton
                        label={T.playerNextFrame}
                        action={() => stepFrame(1)}
                        style={{ minWidth: "36px", padding: "0 7px", fontSize: "11px" }}
                      >
                        <span>+1f</span>
                      </PlayerButton>
                    )}
                  </div>

                  <div
                    style={{
                      fontSize: "11.5px",
                      fontWeight: 700,
                      color: "#f8fafc",
                      letterSpacing: "0.3px",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {formatClock(currentTime)} / {formatClock(effectiveDuration)}
                    {editNotice ? (
                      <span style={{ color: "#7dd3fc", marginLeft: "8px" }}>· {editNotice}</span>
                    ) : null}
                  </div>
                </div>

                {/* Right: Mute & Speed */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "8px", minWidth: 0 }}>
                  <PlayerButton label={muted ? T.playerUnmute : T.playerMute} action={toggleMute}>
                    {muted ? <FaVolumeMute size={16} color="#fca5a5" /> : <FaVolumeUp size={16} />}
                  </PlayerButton>
                  <PlayerButton label={`${T.playerHudSpeed} ${SPEEDS[speedIdx]}×`} action={cycleSpeed}>
                    <FaTachometerAlt size={15} />
                    <span>{SPEEDS[speedIdx]}×</span>
                  </PlayerButton>
                </div>
              </Focusable>

              {/* Row 3: Legend bar */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexWrap: "nowrap",
                  whiteSpace: "nowrap",
                  gap: "min(1vw, 12px)",
                  paddingTop: "2px",
                }}
              >
                <HudKey k="A" label={T.playerHudPlayPause} />
                <HudKey k="◀ ▶" label={T.playerHudScrub} />
                <HudKey k="L1 / R1" label={T.playerHudSeek10} />
                <HudKey k="L2 / R2" label={T.playerHudSeek30} />
                <HudKey k="X" label={T.playerHudMute} />
                <HudKey k="Y" label={T.playerHudBookmark} />
                <HudKey k="↑ / ↓" label={T.playerHudFullscreen} />
                <HudKey k="B" label={trimMode ? T.playerHudExitTrim : T.playerClose} />
              </div>
            </div>
          </>
        )}
      </Focusable>
    </ModalRoot>
  );
};
