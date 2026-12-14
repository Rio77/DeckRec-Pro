import React, { useEffect, useMemo, useRef, useState } from "react";
import { DialogBody, DialogHeader, Focusable, ModalRoot } from "@decky/ui";
import { FaFilm, FaImage } from "react-icons/fa";
import { RecordingItem } from "../api";
import { useI18n } from "../i18n";
import { thumbCacheKey } from "../thumbCache";
import { DeckRecStyles, formatBytes, formatDuration, formatRecordingTitle, formatRelativeDate } from "./ui";

interface Props {
  recordings: RecordingItem[];
  thumbs: Record<string, string>;
  sourceStem?: string;
  onPick: (video: RecordingItem) => Promise<void> | void;
  closeModal?: () => void;
}

function fileStem(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(0, dot) : filename;
}

export const VideoPickerModal: React.FC<Props> = ({
  recordings,
  thumbs,
  sourceStem,
  onPick,
  closeModal,
}) => {
  const { isEs, T } = useI18n();
  const [busy, setBusy] = useState(false);
  const firstRef = useRef<HTMLDivElement | null>(null);

  const sorted = useMemo(() => {
    const cleanStem = (sourceStem || "").trim();
    if (!cleanStem) return recordings;
    return [...recordings].sort((a, b) => {
      const aMatch = fileStem(a.filename) === cleanStem ? 1 : 0;
      const bMatch = fileStem(b.filename) === cleanStem ? 1 : 0;
      return bMatch - aMatch;
    });
  }, [recordings, sourceStem]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      firstRef.current?.focus();
    }, 35);
    return () => window.clearTimeout(t);
  }, []);

  const choose = async (rec: RecordingItem) => {
    if (busy) return;
    setBusy(true);
    try {
      await onPick(rec);
      closeModal?.();
    } catch {
      setBusy(false);
    }
  };

  return (
    <ModalRoot bHideCloseIcon closeModal={closeModal} onCancel={() => { if (!busy) closeModal?.(); }}>
      <DeckRecStyles />
      <DialogHeader>
        <span style={{ display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "15px" }}>
          <FaImage size={14} color="#38bdf8" />
          <span>{T.pickVideoForThumbTitle}</span>
        </span>
      </DialogHeader>
      <DialogBody>
        {sorted.length === 0 ? (
          <div style={{ padding: "14px 4px", fontSize: "12.5px", color: "#94a3b8", textAlign: "center" }}>
            {T.pickVideoForThumbEmpty}
          </div>
        ) : (
          <Focusable
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              maxHeight: "56vh",
              overflowY: "auto",
              paddingRight: "2px",
            }}
          >
            {sorted.map((rec, idx) => {
              const tUrl = thumbs[thumbCacheKey(rec)];
              const parsed = formatRecordingTitle(rec.filename);
              const relDate = formatRelativeDate(rec.mtime, isEs);
              const isSource = Boolean(sourceStem && fileStem(rec.filename) === sourceStem);

              return (
                <Focusable
                  key={rec.path}
                  ref={idx === 0 ? firstRef : undefined}
                  role="button"
                  tabIndex={busy ? -1 : 0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  aria-disabled={busy}
                  onGamepadFocus={(evt) => {
                    const el = evt.currentTarget as HTMLElement | null;
                    el?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
                  }}
                  onClick={() => void choose(rec)}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    void choose(rec);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!e.repeat) void choose(rec);
                    }
                  }}
                  style={{
                    width: "100%",
                    padding: "6px 8px",
                    justifyContent: "flex-start",
                    textAlign: "left",
                    gap: "10px",
                    borderColor: isSource ? "rgba(56, 189, 248, 0.55)" : undefined,
                  }}
                >
                  <div
                    style={{
                      width: "72px",
                      height: "40px",
                      borderRadius: "5px",
                      overflow: "hidden",
                      background: "#0b1220",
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
                  <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                      <span
                        style={{
                          fontSize: "12px",
                          fontWeight: 700,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {parsed.title}
                      </span>
                      {isSource ? (
                        <span
                          style={{
                            fontSize: "9px",
                            fontWeight: 800,
                            padding: "1px 5px",
                            borderRadius: "4px",
                            background: "rgba(56, 189, 248, 0.24)",
                            color: "#7dd3fc",
                            flexShrink: 0,
                          }}
                        >
                          {T.sourceVideoBadge}
                        </span>
                      ) : null}
                    </div>
                    <div style={{ fontSize: "10.5px", opacity: 0.78 }}>
                      {formatDuration(rec.duration_sec)} · {formatBytes(rec.size_bytes)} · {parsed.badgeDate || relDate}
                    </div>
                  </div>
                </Focusable>
              );
            })}
          </Focusable>
        )}
      </DialogBody>
    </ModalRoot>
  );
};
