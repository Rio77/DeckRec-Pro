import React, { useState } from "react";
import { Focusable, PanelSectionRow } from "@decky/ui";
import { isSpanish } from "../i18n";
import {
  FaCheckCircle,
  FaChevronDown,
  FaChevronUp,
  FaExclamationTriangle,
  FaInfoCircle,
  FaTimesCircle,
} from "react-icons/fa";

export const DeckRecStyles: React.FC = () => (
  <style>{`
    :root {
      --dr-surface: rgba(255, 255, 255, 0.055);
      --dr-surface-hover: rgba(255, 255, 255, 0.105);
      --dr-surface-strong: rgba(15, 23, 42, 0.72);
      --dr-border: rgba(255, 255, 255, 0.11);
      --dr-accent: #1a9fff;
      --dr-accent-bright: #38bdf8;
      --dr-rec: #ef4444;
      --dr-ok: #22c55e;
      --dr-warn: #f59e0b;
      --dr-text: #f1f5f9;
      --dr-muted: #94a3b8;
    }

    @keyframes dr-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.42; transform: scale(0.84); }
    }

    .dr-live-dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      display: inline-block;
      flex-shrink: 0;
      animation: dr-pulse 1.35s ease-in-out infinite;
    }

    .dr-card {
      width: 100%;
      box-sizing: border-box;
      padding: 10px 11px;
      border-radius: 10px;
      background: var(--dr-surface);
      border: 1px solid var(--dr-border);
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .dr-seg-btn {
      box-sizing: border-box;
      min-width: 0;
      padding: 7px 6px;
      border-radius: 7px;
      background: var(--dr-surface) !important;
      border: 1.5px solid rgba(255, 255, 255, 0.09);
      color: #cbd5e1 !important;
      font-size: 11px;
      font-weight: 600;
      text-align: center;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      outline: none !important;
      transition: background 120ms ease, border-color 120ms ease, color 120ms ease, transform 100ms ease;
    }

    .dr-seg-btn[aria-pressed="true"] {
      background: rgba(26, 159, 255, 0.24) !important;
      border-color: var(--dr-accent-bright);
      color: #ffffff !important;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14);
    }

    .dr-seg-btn:is(:hover, :focus, :active, .dr-focus) {
      background: #e0f2fe !important;
      border-color: #7dd3fc !important;
      color: #0c192c !important;
      box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.35);
      outline: none !important;
    }

    .dr-seg-btn.dr-tab[aria-pressed="true"]:not(:hover):not(:focus):not(.dr-focus) {
      background: linear-gradient(180deg, rgba(26, 159, 255, 0.32) 0%, rgba(21, 92, 145, 0.36) 100%) !important;
      border-color: var(--dr-accent-bright);
      color: #ffffff !important;
    }

    .dr-seg-btn.dr-tab:is(:hover, :focus, .dr-focus) {
      background: #e0f2fe !important;
      border-color: #ffffff !important;
      color: #0b1626 !important;
      box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.55) !important;
    }

    .dr-cta-btn {
      width: 100%;
      min-width: 0;
      box-sizing: border-box;
      min-height: 40px;
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      cursor: pointer;
      border: 1.5px solid transparent;
      outline: none !important;
      transition: background 120ms ease, border-color 120ms ease, transform 90ms ease, box-shadow 120ms ease;
    }

    .dr-cta-btn:disabled,
    .dr-cta-btn[aria-disabled="true"] {
      opacity: 0.45;
      cursor: default;
    }

    .dr-cta-subtle {
      background: var(--dr-surface) !important;
      border-color: var(--dr-border) !important;
      color: var(--dr-text) !important;
    }
    .dr-cta-subtle:not(:disabled):not([aria-disabled="true"]):is(:hover, :focus, .dr-focus) {
      background: #e0f2fe !important;
      border-color: #7dd3fc !important;
      color: #0b1626 !important;
    }

    .dr-cta-rec {
      background: linear-gradient(180deg, rgba(239, 68, 68, 0.36) 0%, rgba(185, 28, 28, 0.42) 100%) !important;
      border-color: rgba(248, 113, 113, 0.65) !important;
      color: #fff1f2 !important;
    }
    .dr-cta-rec:not(:disabled):not([aria-disabled="true"]):is(:hover, :focus, .dr-focus) {
      background: #ef4444 !important;
      border-color: #fecaca !important;
      color: #ffffff !important;
      box-shadow: 0 0 0 2px rgba(248, 113, 113, 0.45);
    }

    .dr-cta-replay {
      background: linear-gradient(180deg, rgba(14, 165, 233, 0.34) 0%, rgba(3, 105, 161, 0.44) 100%) !important;
      border-color: rgba(56, 189, 248, 0.68) !important;
      color: #e0f2fe !important;
    }
    .dr-cta-replay:not(:disabled):not([aria-disabled="true"]):is(:hover, :focus, .dr-focus) {
      background: #38bdf8 !important;
      border-color: #e0f2fe !important;
      color: #082f49 !important;
      box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.45);
    }

    .dr-cta-ok {
      background: linear-gradient(180deg, rgba(34, 197, 94, 0.28) 0%, rgba(21, 128, 61, 0.38) 100%) !important;
      border-color: rgba(74, 222, 128, 0.58) !important;
      color: #ecfdf5 !important;
    }
    .dr-cta-ok:not(:disabled):not([aria-disabled="true"]):is(:hover, :focus, .dr-focus) {
      background: #22c55e !important;
      border-color: #dcfce7 !important;
      color: #052e16 !important;
      box-shadow: 0 0 0 2px rgba(74, 222, 128, 0.42);
    }

    .dr-cta-danger {
      background: rgba(220, 38, 38, 0.26) !important;
      border-color: rgba(248, 113, 113, 0.48) !important;
      color: #fecaca !important;
    }
    .dr-cta-danger:not(:disabled):not([aria-disabled="true"]):is(:hover, :focus, .dr-focus) {
      background: #dc2626 !important;
      border-color: #fecaca !important;
      color: #ffffff !important;
    }

    .dr-cta-accent {
      background: rgba(26, 159, 255, 0.26) !important;
      border-color: rgba(56, 189, 248, 0.55) !important;
      color: #e0f2fe !important;
    }
    .dr-cta-accent:not(:disabled):not([aria-disabled="true"]):is(:hover, :focus, .dr-focus) {
      background: #38bdf8 !important;
      border-color: #ffffff !important;
      color: #082f49 !important;
    }

    .dr-accordion-btn {
      width: 100%;
      box-sizing: border-box;
      padding: 9px 11px;
      border-radius: 9px;
      background: var(--dr-surface);
      border: 1px solid var(--dr-border);
      color: var(--dr-text);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      cursor: pointer;
      outline: none !important;
      transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
    }
    .dr-accordion-btn:is(:hover, :focus, .dr-focus) {
      background: var(--dr-surface-hover);
      border-color: var(--dr-accent-bright);
      box-shadow: 0 0 0 1.5px rgba(56, 189, 248, 0.35);
    }

    .dr-progress-track {
      width: 100%;
      height: 7px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.12);
      overflow: hidden;
    }
    .dr-progress-fill {
      height: 100%;
      border-radius: 999px;
      transition: width 180ms ease;
    }

    .dr-video-card {
      width: 100%;
      box-sizing: border-box;
      border-radius: 10px;
      padding: 7px;
      background: var(--dr-surface);
      border: 1.5px solid var(--dr-border);
      display: flex;
      flex-direction: column;
      gap: 6px;
      transition: border-color 120ms ease, box-shadow 120ms ease, background 120ms ease;
    }
    .dr-video-card[data-selected="true"] {
      background: rgba(26, 159, 255, 0.18);
      border-color: #60a5fa;
    }
    .dr-video-card[data-focused="true"] {
      background: rgba(56, 189, 248, 0.14);
      border-color: var(--dr-accent-bright);
      box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.32), 0 6px 16px rgba(2, 6, 23, 0.55);
    }
    .dr-video-card[data-focused="true"][data-selected="true"] {
      background: rgba(26, 159, 255, 0.28);
      border-color: #7dd3fc;
      box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.45), 0 6px 16px rgba(2, 6, 23, 0.6);
    }
  `}</style>
);

export const KeyBadge: React.FC<{ label: string; size?: "xs" | "sm" }> = ({ label, size = "sm" }) => (
  <span
    style={{
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      padding: size === "xs" ? "1px 4px" : "2px 6px",
      borderRadius: "4px",
      background: "rgba(15, 23, 42, 0.85)",
      border: "1px solid rgba(148, 163, 184, 0.45)",
      color: "#f8fafc",
      fontSize: size === "xs" ? "9px" : "10px",
      fontWeight: 700,
      lineHeight: 1.15,
      whiteSpace: "nowrap",
      flexShrink: 0,
    }}
  >
    {label}
  </span>
);

export type BannerTone = "info" | "success" | "warning" | "error" | "rec" | "replay";

const TONE_MAP: Record<BannerTone, { bg: string; border: string; fg: string; icon: React.ReactNode }> = {
  info: {
    bg: "rgba(56, 189, 248, 0.12)",
    border: "rgba(56, 189, 248, 0.42)",
    fg: "#bae6fd",
    icon: <FaInfoCircle size={12} color="#38bdf8" />,
  },
  success: {
    bg: "rgba(34, 197, 94, 0.13)",
    border: "rgba(74, 222, 128, 0.45)",
    fg: "#bbf7d0",
    icon: <FaCheckCircle size={12} color="#4ade80" />,
  },
  warning: {
    bg: "rgba(245, 158, 11, 0.14)",
    border: "rgba(251, 191, 36, 0.48)",
    fg: "#fde68a",
    icon: <FaExclamationTriangle size={12} color="#fbbf24" />,
  },
  error: {
    bg: "rgba(239, 68, 68, 0.15)",
    border: "rgba(248, 113, 113, 0.5)",
    fg: "#fecaca",
    icon: <FaTimesCircle size={12} color="#f87171" />,
  },
  rec: {
    bg: "rgba(239, 68, 68, 0.16)",
    border: "rgba(248, 113, 113, 0.52)",
    fg: "#fecaca",
    icon: <span className="dr-live-dot" style={{ background: "#ef4444" }} />,
  },
  replay: {
    bg: "rgba(14, 165, 233, 0.16)",
    border: "rgba(56, 189, 248, 0.52)",
    fg: "#bae6fd",
    icon: <span className="dr-live-dot" style={{ background: "#38bdf8" }} />,
  },
};

export const StatusBanner: React.FC<{
  tone: BannerTone;
  title: string;
  body?: string;
  children?: React.ReactNode;
}> = ({ tone, title, body, children }) => {
  const s = TONE_MAP[tone];
  return (
    <div
      style={{
        width: "100%",
        boxSizing: "border-box",
        padding: "9px 10px",
        borderRadius: "9px",
        background: s.bg,
        border: `1px solid ${s.border}`,
        display: "flex",
        flexDirection: "column",
        gap: "5px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "7px", fontSize: "11.5px", fontWeight: 700, color: s.fg }}>
        {s.icon}
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</span>
      </div>
      {body ? (
        <div style={{ fontSize: "10.5px", color: "#e2e8f0", lineHeight: 1.35, wordBreak: "break-word" }}>
          {body}
        </div>
      ) : null}
      {children}
    </div>
  );
};

export const ProgressCard: React.FC<{
  title: string;
  subtitle?: string;
  percent: number;
  badge?: string;
  metaLeft?: string;
  metaRight?: string;
  tone?: "accent" | "success";
  actionLabel?: string;
  actionDisabled?: boolean;
  onAction?: () => void;
}> = ({
  title,
  subtitle,
  percent,
  badge,
  metaLeft,
  metaRight,
  tone = "accent",
  actionLabel,
  actionDisabled,
  onAction,
}) => {
  const clamped = Math.max(0, Math.min(100, percent));
  const fillBg =
    tone === "success"
      ? "linear-gradient(90deg, #16a34a 0%, #4ade80 100%)"
      : "linear-gradient(90deg, #0284c7 0%, #38bdf8 100%)";

  return (
    <div className="dr-card" style={{ borderColor: "rgba(56, 189, 248, 0.38)", background: "rgba(14, 165, 233, 0.09)" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
        <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#f8fafc", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {title}
        </span>
        <div style={{ display: "inline-flex", alignItems: "center", gap: "5px", flexShrink: 0 }}>
          {badge ? (
            <span
              style={{
                fontSize: "9.5px",
                fontWeight: 700,
                padding: "1px 6px",
                borderRadius: "999px",
                background: "rgba(56, 189, 248, 0.22)",
                color: "#7dd3fc",
              }}
            >
              {badge}
            </span>
          ) : null}
          <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#7dd3fc", fontVariantNumeric: "tabular-nums" }}>
            {clamped.toFixed(0)}%
          </span>
        </div>
      </div>

      {subtitle ? (
        <div style={{ fontSize: "10.5px", color: "#cbd5e1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {subtitle}
        </div>
      ) : null}

      <div className="dr-progress-track">
        <div className="dr-progress-fill" style={{ width: `${clamped}%`, background: fillBg }} />
      </div>

      {(metaLeft || metaRight) && (
        <div style={{ display: "flex", justifyContent: "space-between", gap: "6px", fontSize: "10px", color: "#94a3b8" }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{metaLeft}</span>
          <span style={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>{metaRight}</span>
        </div>
      )}

      {actionLabel && onAction ? (
        <Focusable
          role="button"
          tabIndex={0}
          noFocusRing
          className="dr-cta-btn dr-cta-danger"
          focusClassName="dr-focus"
          aria-disabled={actionDisabled}
          style={{ minHeight: "32px", padding: "5px 8px", fontSize: "11px" }}
          onClick={() => {
            if (!actionDisabled) onAction();
          }}
          onOKButton={(e) => {
            e.stopPropagation();
            if (!actionDisabled) onAction();
          }}
        >
          {actionLabel}
        </Focusable>
      ) : null}
    </div>
  );
};

const accordionState = new Map<string, boolean>();

export const CollapsibleSection: React.FC<{
  icon?: React.ReactNode;
  title: string;
  summary?: string;
  badge?: string;
  defaultOpen?: boolean;
  storageKey?: string;
  children: React.ReactNode;
}> = ({ icon, title, summary, badge, defaultOpen = false, storageKey, children }) => {
  const [open, setOpen] = useState<boolean>(() => {
    if (storageKey && accordionState.has(storageKey)) {
      return Boolean(accordionState.get(storageKey));
    }
    return defaultOpen;
  });
  const toggle = () => {
    setOpen((prev) => {
      const next = !prev;
      if (storageKey) {
        accordionState.set(storageKey, next);
      }
      return next;
    });
  };

  return (
    <>
      <PanelSectionRow>
        <Focusable
          role="button"
          tabIndex={0}
          noFocusRing
          className="dr-accordion-btn"
          focusClassName="dr-focus"
          aria-expanded={open}
          onClick={toggle}
          onOKButton={(e) => {
            e.stopPropagation();
            toggle();
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flex: 1 }}>
            {icon ? <span style={{ display: "inline-flex", color: "#7dd3fc", flexShrink: 0 }}>{icon}</span> : null}
            <div style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <span style={{ fontSize: "12px", fontWeight: 700, color: "#f1f5f9" }}>{title}</span>
                {badge ? (
                  <span
                    style={{
                      fontSize: "9.5px",
                      fontWeight: 700,
                      padding: "1px 5px",
                      borderRadius: "999px",
                      background: "rgba(56, 189, 248, 0.2)",
                      color: "#7dd3fc",
                    }}
                  >
                    {badge}
                  </span>
                ) : null}
              </div>
              {!open && summary ? (
                <span
                  style={{
                    fontSize: "10.5px",
                    color: "#94a3b8",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {summary}
                </span>
              ) : null}
            </div>
          </div>
          <span style={{ color: "#94a3b8", flexShrink: 0, display: "inline-flex" }}>
            {open ? <FaChevronUp size={11} /> : <FaChevronDown size={11} />}
          </span>
        </Focusable>
      </PanelSectionRow>

      {open ? children : null}
    </>
  );
};

export const StorageBar: React.FC<{ freeGb: number }> = ({ freeGb }) => {
  // Estimate fullness visually on a 0..64 GB comfort curve when total capacity isn't provided.
  const critical = freeGb < 1.5;
  const warn = freeGb >= 1.5 && freeGb < 5;
  const pct = Math.max(8, Math.min(100, (freeGb / 32) * 100));
  const color = critical ? "#ef4444" : warn ? "#f59e0b" : "#38bdf8";

  return (
    <div style={{ width: "100%", height: "4px", borderRadius: "999px", background: "rgba(255,255,255,0.1)", overflow: "hidden" }}>
      <div style={{ width: `${pct}%`, height: "100%", borderRadius: "999px", background: color, transition: "width 200ms ease" }} />
    </div>
  );
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  return `${m}:${String(r).padStart(2, "0")}`;
}

export function formatClockMMSS(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function formatRelativeDate(mtimeSec: number, isEs?: boolean): string {
  const es = isEs ?? isSpanish();
  if (!mtimeSec) return "";
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - mtimeSec));
  if (diff < 60) return es ? "ahora" : "just now";
  const mins = Math.floor(diff / 60);
  if (mins < 60) return es ? `hace ${mins}m` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return es ? `hace ${hrs}h` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return es ? `hace ${days}d` : `${days}d ago`;
  const d = new Date(mtimeSec * 1000);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function formatRecordingTitle(filename: string): { title: string; badgeDate: string } {
  const stem = filename.replace(/\.(mp4|mkv|mov|webm)$/i, "");
  // Match common pattern: Name_YYYY-MM-DD_HH-MM-SS or DeckRec_YYYY-MM-DD_HH-MM-SS
  const match = stem.match(/^(.+?)_(\d{4}-\d{2}-\d{2})_(\d{2}-\d{2}-\d{2})(.*)$/);
  if (match) {
    const rawName = match[1].replace(/_/g, " ").trim();
    const datePart = match[2].slice(5).replace("-", "/");
    const timePart = match[3].slice(0, 5).replace("-", ":");
    const suffix = match[4] ? match[4].replace(/_/g, " ") : "";
    return {
      title: `${rawName}${suffix}`.trim(),
      badgeDate: `${datePart} ${timePart}`,
    };
  }
  return {
    title: stem.replace(/_/g, " ").trim() || filename,
    badgeDate: "",
  };
}

export function extractGameGroup(filename: string, generalLabel: string): string {
  let stem = filename.replace(/\.(mp4|mkv|mov|webm|png|jpg|jpeg|webp)$/i, "");
  stem = stem.replace(/_snap_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:_\d+)?$/i, "");
  stem = stem.replace(/_(?:10mb|25mb|50mb|compressed)(?:_\d+)?$/i, "");
  stem = stem.replace(/_clip(?:_\d+)?$/i, "");
  stem = stem.replace(/_Replay_\d+s_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:_\d+)?$/i, "");
  stem = stem.replace(/_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:_.*)?$/i, "");
  const clean = stem.replace(/_/g, " ").trim();
  if (!clean || /^deckrec\b/i.test(clean)) {
    return generalLabel;
  }
  return clean;
}
