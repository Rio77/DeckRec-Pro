import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Focusable, GamepadButton, GamepadEvent, ModalRoot } from "@decky/ui";
import {
  FaChevronLeft,
  FaChevronRight,
  FaFilm,
  FaImage,
  FaSearchPlus,
  FaTimes,
  FaTrash,
} from "react-icons/fa";
import { RecordingItem, SnapshotItem } from "../api";
import { useI18n } from "../i18n";
import { thumbCacheKey } from "../thumbCache";
import { formatBytes, formatDuration, formatRecordingTitle, formatRelativeDate } from "./ui";

interface Props {
  items: SnapshotItem[];
  initialIndex: number;
  recordings?: RecordingItem[];
  thumbs?: Record<string, string>;
  onSetVideoThumbnail?: (videoPath: string, imagePath: string) => Promise<void>;
  onDelete?: (path: string) => Promise<void>;
  onReturnToLibrary?: () => void;
  closeModal?: () => void;
}

const ZOOM_LEVELS = [1, 1.75, 2.5] as const;

const KeyPill: React.FC<{ k: string }> = ({ k }) => (
  <span
    style={{
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      minWidth: "1.5em",
      padding: "1px 0.38em",
      borderRadius: "4px",
      background: "rgba(15, 23, 42, 0.65)",
      border: "1px solid rgba(255, 255, 255, 0.72)",
      boxShadow: "0 1px 3px rgba(0,0,0,0.8)",
      color: "#ffffff",
      fontSize: "0.9em",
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

const ViewerButton = React.forwardRef<
  HTMLDivElement,
  {
    label: string;
    action: () => void;
    className?: string;
    style?: React.CSSProperties;
    children: React.ReactNode;
  }
>(({ label, action, className, style, children }, ref) => (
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
    onOKButton={(e) => {
      e.stopPropagation();
      action();
    }}
    onKeyDown={(e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) action();
      }
    }}
  >
    {children}
  </Focusable>
));

export const PhotoViewerModal: React.FC<Props> = ({
  items,
  initialIndex,
  recordings,
  thumbs,
  onSetVideoThumbnail,
  onDelete,
  onReturnToLibrary,
  closeModal,
}) => {
  const { isEs, T } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cleanSinkRef = useRef<HTMLDivElement | null>(null);
  const zoomBtnRef = useRef<HTMLDivElement | null>(null);
  const cancelDelRef = useRef<HTMLDivElement | null>(null);
  const pickFirstRef = useRef<HTMLDivElement | null>(null);
  const closedRef = useRef(false);

  const [localItems, setLocalItems] = useState<SnapshotItem[]>(() => items);
  const [idx, setIdx] = useState(() =>
    Math.max(0, Math.min(items.length - 1, initialIndex || 0))
  );
  const [zoomIdx, setZoomIdx] = useState(0);
  const [fullscreenClean, setFullscreenClean] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pickVideoOpen, setPickVideoOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const current = localItems[idx];

  const sortedRecordings = useMemo(() => {
    const list = recordings || [];
    const stem = current?.source_stem || "";
    if (!stem) return list;
    return [...list].sort((a, b) => {
      const am = a.filename.startsWith(`${stem}.`) ? 1 : 0;
      const bm = b.filename.startsWith(`${stem}.`) ? 1 : 0;
      return bm - am;
    });
  }, [current?.source_stem, recordings]);

  useLayoutEffect(() => {
    const el = containerRef.current;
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
      zoomBtnRef.current?.focus();
    }, 50);
    return () => window.clearTimeout(t);
  }, []);

  const handleClose = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    closeModal?.();
    onReturnToLibrary?.();
  }, [closeModal, onReturnToLibrary]);

  const stepPhoto = useCallback(
    (delta: number) => {
      if (localItems.length <= 1) return;
      setIdx((prev) => (prev + delta + localItems.length) % localItems.length);
      setZoomIdx(0);
    },
    [localItems.length]
  );

  const cycleZoom = useCallback(() => {
    setZoomIdx((prev) => (prev + 1) % ZOOM_LEVELS.length);
  }, []);

  const enterFullscreenClean = useCallback(() => {
    setConfirmDelete(false);
    setFullscreenClean(true);
    window.setTimeout(() => {
      cleanSinkRef.current?.focus();
    }, 15);
  }, []);

  const exitFullscreenToHud = useCallback(() => {
    setFullscreenClean(false);
    window.setTimeout(() => {
      zoomBtnRef.current?.focus();
    }, 25);
  }, []);

  const openConfirmDelete = useCallback(() => {
    if (!onDelete || !current || busy) return;
    setFullscreenClean(false);
    setPickVideoOpen(false);
    setConfirmDelete(true);
    window.setTimeout(() => cancelDelRef.current?.focus(), 20);
  }, [busy, current, onDelete]);

  const dismissConfirmDelete = useCallback(() => {
    setConfirmDelete(false);
    window.setTimeout(() => zoomBtnRef.current?.focus(), 20);
  }, []);

  const openPickVideo = useCallback(() => {
    if (!onSetVideoThumbnail || !sortedRecordings.length || !current || busy) return;
    setFullscreenClean(false);
    setConfirmDelete(false);
    setPickVideoOpen(true);
    window.setTimeout(() => pickFirstRef.current?.focus(), 25);
  }, [busy, current, onSetVideoThumbnail, sortedRecordings.length]);

  const dismissPickVideo = useCallback(() => {
    setPickVideoOpen(false);
    window.setTimeout(() => zoomBtnRef.current?.focus(), 20);
  }, []);

  const chooseVideoThumbnail = useCallback(
    async (rec: RecordingItem) => {
      if (!onSetVideoThumbnail || !current || busy) return;
      setBusy(true);
      try {
        await onSetVideoThumbnail(rec.path, current.path);
        setPickVideoOpen(false);
        window.setTimeout(() => zoomBtnRef.current?.focus(), 25);
      } finally {
        setBusy(false);
      }
    },
    [busy, current, onSetVideoThumbnail]
  );

  const performDelete = useCallback(async () => {
    if (!onDelete || !current || busy) return;
    setBusy(true);
    try {
      await onDelete(current.path);
      const remaining = localItems.filter((it) => it.path !== current.path);
      setConfirmDelete(false);
      if (remaining.length === 0) {
        handleClose();
        return;
      }
      setLocalItems(remaining);
      setIdx((prev) => Math.min(prev, remaining.length - 1));
      setZoomIdx(0);
      window.setTimeout(() => zoomBtnRef.current?.focus(), 25);
    } finally {
      setBusy(false);
    }
  }, [busy, current, handleClose, localItems, onDelete]);

  // Right Stick Y polling: Up -> hide HUD, Down -> restore HUD
  useEffect(() => {
    let lastStickDir = 0;
    const id = window.setInterval(() => {
      if (confirmDelete || pickVideoOpen) return;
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
          if (Math.abs(ay) > Math.abs(y)) y = ay;
        }
      }
      if (y < -0.6) {
        if (lastStickDir !== -1) {
          lastStickDir = -1;
          if (!fullscreenClean) enterFullscreenClean();
        }
      } else if (y > 0.6) {
        if (lastStickDir !== 1) {
          lastStickDir = 1;
          if (fullscreenClean) exitFullscreenToHud();
        }
      } else if (Math.abs(y) < 0.3) {
        lastStickDir = 0;
      }
    }, 60);
    return () => window.clearInterval(id);
  }, [confirmDelete, pickVideoOpen, enterFullscreenClean, exitFullscreenToHud, fullscreenClean]);

  useEffect(() => {
    const ownerWin = containerRef.current?.ownerDocument.defaultView || window;
    const onKeyDown = (e: KeyboardEvent) => {
      if (confirmDelete) {
        if (e.key === "Escape" || e.key === "Backspace") {
          e.preventDefault();
          dismissConfirmDelete();
        }
        return;
      }
      if (pickVideoOpen) {
        if (e.key === "Escape" || e.key === "Backspace") {
          e.preventDefault();
          dismissPickVideo();
        }
        return;
      }
      if (e.key === "Escape" || e.key === "Backspace") {
        e.preventDefault();
        handleClose();
      } else if (e.key === "ArrowLeft" && fullscreenClean) {
        e.preventDefault();
        stepPhoto(-1);
      } else if (e.key === "ArrowRight" && fullscreenClean) {
        e.preventDefault();
        stepPhoto(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (!fullscreenClean) enterFullscreenClean();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        if (fullscreenClean) exitFullscreenToHud();
      } else if (e.key === " " || e.key === "z" || e.key === "Z") {
        e.preventDefault();
        cycleZoom();
      }
    };
    ownerWin.addEventListener("keydown", onKeyDown);
    return () => ownerWin.removeEventListener("keydown", onKeyDown);
  }, [confirmDelete, pickVideoOpen, cycleZoom, dismissConfirmDelete, dismissPickVideo, enterFullscreenClean, exitFullscreenToHud, fullscreenClean, handleClose, stepPhoto]);

  const handleGlobalButtonDown = (evt: GamepadEvent) => {
    const btn = evt.detail?.button;
    if (confirmDelete) {
      if (btn === GamepadButton.CANCEL) {
        evt.stopPropagation();
        dismissConfirmDelete();
      }
      return;
    }
    if (pickVideoOpen) {
      if (btn === GamepadButton.CANCEL) {
        evt.stopPropagation();
        dismissPickVideo();
      }
      return;
    }
    if (btn === GamepadButton.CANCEL) {
      evt.stopPropagation();
      handleClose();
    } else if (btn === GamepadButton.BUMPER_LEFT) {
      evt.stopPropagation();
      stepPhoto(-1);
    } else if (btn === GamepadButton.BUMPER_RIGHT) {
      evt.stopPropagation();
      stepPhoto(1);
    } else if (btn === GamepadButton.OPTIONS) {
      evt.stopPropagation();
      cycleZoom();
    } else if (btn === GamepadButton.SECONDARY) {
      evt.stopPropagation();
      openConfirmDelete();
    } else if (btn === GamepadButton.DIR_UP) {
      evt.stopPropagation();
      if (!fullscreenClean) enterFullscreenClean();
    } else if (btn === GamepadButton.DIR_DOWN) {
      evt.stopPropagation();
      if (fullscreenClean) exitFullscreenToHud();
    } else if (fullscreenClean) {
      if (btn === GamepadButton.DIR_LEFT) {
        evt.stopPropagation();
        stepPhoto(-1);
      } else if (btn === GamepadButton.DIR_RIGHT) {
        evt.stopPropagation();
        stepPhoto(1);
      } else if (btn === GamepadButton.OK) {
        evt.stopPropagation();
        cycleZoom();
      }
    }
  };

  if (!current) {
    return null;
  }

  const scale = ZOOM_LEVELS[zoomIdx];
  const parsed = formatRecordingTitle(current.filename);
  const extTag = (current.filename.split(".").pop() || "PNG").toUpperCase();
  const showOverlay = !fullscreenClean;

  return (
    <ModalRoot
      bAllowFullSize
      bHideCloseIcon
      className="deckrec-fullscreen-dialog"
      modalClassName="deckrec-fullscreen-modal"
      closeModal={handleClose}
      onCancel={() => {
        if (confirmDelete) dismissConfirmDelete();
        else if (pickVideoOpen) dismissPickVideo();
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
        }
        .deckrec-player-hud .deckrec-player-button.deckrec-player-danger {
          background: rgba(220, 38, 38, 0.28) !important;
          border-color: rgba(248, 113, 113, 0.65);
          color: #fecaca !important;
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
        onButtonDown={handleGlobalButtonDown}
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
        {/* Invisible FocusNav leaf so fullscreenClean never drops focus outside the popover */}
        {fullscreenClean && (
          <Focusable
            ref={cleanSinkRef}
            noFocusRing
            preferredFocus
            tabIndex={0}
            onActivate={cycleZoom}
            onButtonDown={handleGlobalButtonDown}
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

        <img
          src={current.image_url}
          alt={current.filename}
          onClick={() => {
            if (fullscreenClean) exitFullscreenToHud();
            else cycleZoom();
          }}
          style={{
            maxWidth: "100%",
            maxHeight: "100%",
            objectFit: "contain",
            transform: `scale(${scale})`,
            transition: "transform 160ms ease",
            cursor: "pointer",
            userSelect: "none",
          }}
        />

        {pickVideoOpen && (
          <div
            className="deckrec-player-hud"
            onClick={() => {
              if (!busy) dismissPickVideo();
            }}
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(2, 6, 23, 0.78)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "24px",
              zIndex: 12,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                maxWidth: "480px",
                width: "100%",
                maxHeight: "76vh",
                padding: "16px 18px",
                borderRadius: "12px",
                background: "rgba(15, 23, 42, 0.97)",
                border: "1px solid rgba(56, 189, 248, 0.45)",
                boxShadow: "0 14px 36px rgba(0, 0, 0, 0.75)",
                display: "flex",
                flexDirection: "column",
                gap: "10px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "15px", fontWeight: 800, color: "#bae6fd" }}>
                <FaImage size={14} color="#38bdf8" />
                <span>{T.pickVideoForThumbTitle}</span>
              </div>
              <Focusable
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                  overflowY: "auto",
                  paddingRight: "2px",
                }}
              >
                {sortedRecordings.map((rec, rIdx) => {
                  const tUrl = thumbs?.[thumbCacheKey(rec)];
                  const recParsed = formatRecordingTitle(rec.filename);
                  const relDate = formatRelativeDate(rec.mtime, isEs);
                  const isSource = Boolean(current.source_stem && rec.filename.startsWith(`${current.source_stem}.`));

                  return (
                    <ViewerButton
                      key={rec.path}
                      ref={rIdx === 0 ? pickFirstRef : undefined}
                      label={recParsed.title}
                      action={() => void chooseVideoThumbnail(rec)}
                      style={{
                        width: "100%",
                        height: "auto",
                        minHeight: "52px",
                        padding: "6px 8px",
                        justifyContent: "flex-start",
                        gap: "10px",
                        borderColor: isSource ? "rgba(56, 189, 248, 0.65)" : undefined,
                      }}
                    >
                      <div
                        style={{
                          width: "70px",
                          height: "40px",
                          borderRadius: "5px",
                          overflow: "hidden",
                          background: "#020617",
                          flexShrink: 0,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        {tUrl ? (
                          <img src={tUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                        ) : (
                          <FaFilm size={14} color="#475569" />
                        )}
                      </div>
                      <div style={{ flex: 1, minWidth: 0, textAlign: "left", display: "flex", flexDirection: "column", gap: "2px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: "12.5px" }}>
                            {recParsed.title}
                          </span>
                          {isSource && (
                            <span
                              style={{
                                fontSize: "9px",
                                fontWeight: 800,
                                padding: "1px 5px",
                                borderRadius: "4px",
                                background: "rgba(56, 189, 248, 0.25)",
                                color: "#7dd3fc",
                                flexShrink: 0,
                              }}
                            >
                              {T.sourceVideoBadge}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: "10.5px", opacity: 0.78 }}>
                          {formatDuration(rec.duration_sec)} · {formatBytes(rec.size_bytes)} · {recParsed.badgeDate || relDate}
                        </div>
                      </div>
                    </ViewerButton>
                  );
                })}
              </Focusable>
            </div>
          </div>
        )}

        {confirmDelete && (
          <div
            className="deckrec-player-hud"
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(2, 6, 23, 0.74)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "24px",
              zIndex: 10,
            }}
          >
            <div
              style={{
                maxWidth: "400px",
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
                {T.confirmDelPhotoTitle}
              </div>
              <div style={{ fontSize: "13px", color: "#cbd5e1", lineHeight: 1.45, wordBreak: "break-word" }}>
                {T.confirmDelPhotoDesc}
                <br />
                <strong style={{ color: "#f8fafc" }}>{current.filename}</strong>
              </div>
              <Focusable
                flow-children="row"
                style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginTop: "4px" }}
              >
                <ViewerButton ref={cancelDelRef} label={T.renameCancel} action={dismissConfirmDelete}>
                  <span>{T.renameCancel}</span>
                </ViewerButton>
                <ViewerButton
                  className="deckrec-player-danger"
                  label={T.deleteBtn}
                  action={() => void performDelete()}
                >
                  <FaTrash size={12} />
                  <span>{T.deleteBtn}</span>
                </ViewerButton>
              </Focusable>
            </div>
          </div>
        )}

        {showOverlay && (
          <>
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
                  fontSize: "15px",
                  fontWeight: 700,
                  color: "#f8fafc",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  textShadow: "0 1px 4px rgba(0,0,0,0.85)",
                }}
              >
                {parsed.title}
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
                  {current.width && current.height ? `${current.width}×${current.height} · ` : ""}
                  {extTag} · {formatBytes(current.size_bytes)}
                </span>
                <span
                  style={{
                    fontSize: "11px",
                    fontWeight: 800,
                    padding: "3px 9px",
                    borderRadius: "6px",
                    background: "rgba(56, 189, 248, 0.25)",
                    color: "#bae6fd",
                  }}
                >
                  {idx + 1} / {localItems.length}
                </span>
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
                padding: "40px 28px 16px",
                background: "linear-gradient(0deg, rgba(8, 12, 18, 0.94) 0%, rgba(8, 12, 18, 0.62) 58%, rgba(8, 12, 18, 0) 100%)",
                display: "flex",
                flexDirection: "column",
                gap: "10px",
              }}
            >
              <Focusable
                flow-children="row"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "10px",
                }}
              >
                {localItems.length > 1 && (
                  <ViewerButton label="Prev" action={() => stepPhoto(-1)}>
                    <FaChevronLeft size={14} />
                  </ViewerButton>
                )}

                <ViewerButton ref={zoomBtnRef} label={T.photoZoomHint} action={cycleZoom}>
                  <FaSearchPlus size={14} />
                  <span>{scale}×</span>
                </ViewerButton>

                {onSetVideoThumbnail && sortedRecordings.length > 0 && (
                  <ViewerButton label={T.setAsThumbBtn} action={openPickVideo}>
                    <FaImage size={13} />
                    <span>{T.playerSetCover}</span>
                  </ViewerButton>
                )}

                {onDelete && (
                  <ViewerButton className="deckrec-player-danger" label={T.deleteBtn} action={openConfirmDelete}>
                    <FaTrash size={13} />
                    <span>{T.deleteBtn}</span>
                  </ViewerButton>
                )}

                <ViewerButton label={T.playerClose} action={handleClose}>
                  <FaTimes size={14} />
                  <span>{T.playerClose}</span>
                </ViewerButton>

                {localItems.length > 1 && (
                  <ViewerButton label="Next" action={() => stepPhoto(1)}>
                    <FaChevronRight size={14} />
                  </ViewerButton>
                )}
              </Focusable>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexWrap: "nowrap",
                  gap: "min(1.1vw, 14px)",
                }}
              >
                {localItems.length > 1 && <HudKey k="L1 / R1" label={T.photoNavHint} />}
                <HudKey k="Y" label={T.photoZoomHint} />
                {onDelete && <HudKey k="X" label={T.photoDeleteHint} />}
                <HudKey k="↑ / ↓" label={T.photoHideHudHint} />
                <HudKey k="B" label={T.photoCloseHint} />
              </div>
            </div>
          </>
        )}
      </Focusable>
    </ModalRoot>
  );
};
