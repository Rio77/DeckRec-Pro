import React, { useEffect, useMemo, useRef, useState } from "react";
import { DialogButton, Focusable, GamepadEvent, PanelSection, PanelSectionRow } from "@decky/ui";
import qr from "qrcode-generator";
import {
  FaArrowLeft,
  FaCheckCircle,
  FaChevronDown,
  FaChevronUp,
  FaEthernet,
  FaFilm,
  FaHdd,
  FaImage,
  FaRegCircle,
  FaSync,
  FaTimes,
  FaUsb,
  FaWifi,
} from "react-icons/fa";
import {
  ExportDisk,
  ExportStatus,
  RecordingItem,
  SnapshotItem,
  cancelExport,
  changeExportMount,
  getExportStatus,
  getExportTargets,
  startExportCopy,
  startWifiTransfer,
  stopWifiTransfer,
} from "../api";
import { T, useI18n } from "../i18n";
import { requestThumbnail, snapshotThumbnailCache, thumbCacheKey } from "../thumbCache";
import {
  ProgressCard,
  StatusBanner,
  formatBytes,
  formatDuration,
  formatRecordingTitle,
  formatRelativeDate,
} from "./ui";

function explain(e: unknown): string {
  const msg = String(e);
  const key = Object.keys(T.exportErr).find((k) => msg.includes(k));
  return key ? T.exportErr[key] : msg;
}

type ExportItem =
  | { kind: "video"; item: RecordingItem }
  | { kind: "photo"; item: SnapshotItem };

interface Props {
  recordings: RecordingItem[];
  snapshots?: SnapshotItem[];
  refresh: () => void;
  initialSelectedPaths?: string[];
  onConsumeInitialSelection?: () => void;
  onActiveChange?: (active: boolean) => void;
}

export function ExportTab({
  recordings,
  snapshots = [],
  refresh,
  initialSelectedPaths,
  onConsumeInitialSelection,
  onActiveChange,
}: Props) {
  const { isEs, T: strings } = useI18n();
  const [s, set] = useState<ExportStatus>();
  const [selected, select] = useState<string[]>([]);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [mediaFilter, setMediaFilter] = useState<"videos" | "photos" | "all">("videos");
  const [images, show] = useState<Record<string, string>>(() => snapshotThumbnailCache(recordings));
  const [devices, list] = useState<ExportDisk[]>();
  const [destination, choose] = useState("");
  const [expanded, expand] = useState(true);
  const selector = useRef<HTMLDivElement>(null);
  const disk = devices?.find((d) => d.path === destination);
  const [notice, notify] = useState("");
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");

  const allItems = useMemo<ExportItem[]>(() => {
    const merged: ExportItem[] = [
      ...recordings.map((item) => ({ kind: "video" as const, item })),
      ...snapshots.map((item) => ({ kind: "photo" as const, item })),
    ];
    merged.sort((a, b) => b.item.mtime - a.item.mtime);
    return merged;
  }, [recordings, snapshots]);

  const visibleItems = useMemo(() => {
    if (mediaFilter === "videos") return allItems.filter((x) => x.kind === "video");
    if (mediaFilter === "photos") return allItems.filter((x) => x.kind === "photo");
    return allItems;
  }, [allItems, mediaFilter]);

  useEffect(() => {
    if (initialSelectedPaths && initialSelectedPaths.length > 0) {
      const matched = allItems.filter((e) => initialSelectedPaths.includes(e.item.path));
      const valid = matched.map((e) => e.item.path);
      if (valid.length > 0) {
        select(valid);
        const hasV = matched.some((e) => e.kind === "video");
        const hasP = matched.some((e) => e.kind === "photo");
        if (hasP && !hasV) setMediaFilter("photos");
        else if (hasP && hasV) setMediaFilter("all");
        else setMediaFilter("videos");
      }
      onConsumeInitialSelection?.();
    }
  }, [allItems, initialSelectedPaths, onConsumeInitialSelection]);

  const chosen = allItems.filter((e) => selected.includes(e.item.path));
  const paths = chosen.map((e) => e.item.path);
  const bytes = chosen.reduce((sum, e) => sum + e.item.size_bytes, 0);
  const wifi = s?.mode === "wifi";
  const isEthernet = s?.interface_kind === "ethernet";
  const active = wifi || s?.mode === "copy";

  useEffect(() => {
    onActiveChange?.(Boolean(active));
  }, [active, onActiveChange]);

  const code = useMemo(() => {
    if (!s?.qr) return "";
    const q = qr(0, "M");
    q.addData(s.qr);
    q.make();
    return q.createDataURL(5, 20);
  }, [s?.qr]);

  useEffect(() => {
    let live = true;
    let timer: number;
    async function poll() {
      try {
        const next = await getExportStatus();
        if (live) set(next);
      } catch (e) {
        if (live) warn(explain(e));
      }
      if (live) timer = window.setTimeout(poll, 900);
    }
    if (!busy) void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [busy]);

  useEffect(() => {
    let live = true;
    select((old) => old.filter((p) => allItems.some((e) => e.item.path === p)));
    const snap = snapshotThumbnailCache(recordings);
    show(snap);
    if (!active) {
      const missing = recordings.filter((r) => !snap[thumbCacheKey(r)]);
      let cursor = 0;
      const worker = async () => {
        while (live && cursor < missing.length) {
          const r = missing[cursor++];
          const url = await requestThumbnail(r);
          if (!live) return;
          if (url) show((old) => ({ ...old, [thumbCacheKey(r)]: url }));
        }
      };
      void Promise.all(Array.from({ length: Math.min(3, missing.length) }, worker));
    }
    return () => {
      live = false;
    };
  }, [allItems, recordings, active]);

  async function manage(d: ExportDisk) {
    if (!d.identity) return;
    const mount = !!d.unmounted;
    wait(true);
    warn("");
    notify("");
    try {
      const updated = await changeExportMount(d.identity, mount);
      const current = updated.find((x) => x.identity === d.identity);
      list(updated);
      choose(current?.path || "");
      notify(mount ? (current?.writable ? strings.exportMountedRW : strings.exportErr.READ_ONLY) : strings.exportUnmountedOk);
      if (mount) refresh();
    } catch (e) {
      warn(explain(e));
      try {
        const updated = await getExportTargets();
        list(updated);
        choose(updated.find((x) => x.identity === d.identity)?.path || "");
      } catch {
        list([]);
        choose("");
      }
    } finally {
      wait(false);
    }
  }

  async function run(fn: () => Promise<ExportStatus | ExportDisk[]>) {
    wait(true);
    warn("");
    notify("");
    try {
      const result = await fn();
      if (Array.isArray(result)) {
        list(result);
        const previous = result.find((d) => d.path === destination && d.identity === disk?.identity);
        choose(previous?.path || "");
        expand(!previous);
      } else {
        set(result);
        if (result.mode === "idle") select([]);
      }
    } catch (e) {
      warn(explain(e));
    } finally {
      wait(false);
    }
  }

  const togglePath = (path: string) => {
    select((old) => (old.includes(path) ? old.filter((p) => p !== path) : [...old, path]));
  };

  if (active && s) {
    const pct = s.total > 0 ? Math.floor((s.done * 100) / s.total) : 0;
    const eta = s.speed > 0 && !s.verifying ? `~${Math.ceil((s.total - s.done) / s.speed)}s` : undefined;
    const speedTxt = s.speed > 0 && !s.verifying ? `${formatBytes(s.speed)}/s` : undefined;

    return (
      <PanelSection title={wifi ? (isEthernet ? strings.exportSharingEth : strings.exportSharingWifi) : strings.exportCopyingTitle}>
        {notice && (
          <PanelSectionRow>
            <StatusBanner tone="info" title={notice} />
          </PanelSectionRow>
        )}
        {error && (
          <PanelSectionRow>
            <StatusBanner tone="error" title="Error" body={error} />
          </PanelSectionRow>
        )}

        {wifi ? (
          <>
            <PanelSectionRow>
              <div className="dr-card" style={{ alignItems: "center", gap: "10px", padding: "12px" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "11.5px", fontWeight: 700, color: "#7dd3fc" }}>
                    <span className="dr-live-dot" style={{ background: "#22c55e" }} />
                    {isEthernet ? <FaEthernet size={12} /> : <FaWifi size={12} />}
                    {isEthernet ? "LAN" : "Wi-Fi"} · {s.count}
                  </span>
                  <span
                    style={{
                      fontSize: "13px",
                      fontWeight: 800,
                      letterSpacing: "1px",
                      padding: "2px 9px",
                      borderRadius: "6px",
                      background: "rgba(56, 189, 248, 0.2)",
                      border: "1px solid rgba(56, 189, 248, 0.45)",
                      color: "#ffffff",
                      fontFamily: "monospace",
                    }}
                  >
                    PIN {s.pin}
                  </span>
                </div>

                {code ? (
                  <div
                    style={{
                      background: "#ffffff",
                      padding: "8px",
                      borderRadius: "10px",
                      display: "inline-flex",
                      boxShadow: "0 4px 14px rgba(0,0,0,0.45)",
                    }}
                  >
                    <img style={{ width: 168, height: 168, display: "block", imageRendering: "pixelated" }} src={code} />
                  </div>
                ) : null}

                <div
                  style={{
                    fontSize: "11px",
                    color: "#e2e8f0",
                    fontFamily: "monospace",
                    wordBreak: "break-all",
                    textAlign: "center",
                    background: "rgba(0,0,0,0.28)",
                    padding: "4px 8px",
                    borderRadius: "6px",
                    width: "100%",
                    boxSizing: "border-box",
                  }}
                >
                  {s.url}
                </div>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: "6px",
                    width: "100%",
                    fontSize: "10.5px",
                  }}
                >
                  <div style={{ background: "rgba(255,255,255,0.04)", padding: "6px 8px", borderRadius: "6px", textAlign: "center" }}>
                    <div style={{ color: "#94a3b8", fontSize: "9.5px" }}>{strings.exportDevicesLabel} / {strings.exportDownloadsLabel}</div>
                    <div style={{ fontWeight: 700, color: "#f8fafc" }}>{s.clients} · {s.transfers}</div>
                  </div>
                  <div style={{ background: "rgba(255,255,255,0.04)", padding: "6px 8px", borderRadius: "6px", textAlign: "center" }}>
                    <div style={{ color: "#94a3b8", fontSize: "9.5px" }}>{strings.exportSentLabel}</div>
                    <div style={{ fontWeight: 700, color: "#86efac" }}>{s.completed}/{s.count}</div>
                  </div>
                </div>

                <div style={{ fontSize: "10px", color: "#94a3b8", textAlign: "center", lineHeight: 1.3 }}>
                  {strings.exportAutoCloseHint}
                </div>
              </div>
            </PanelSectionRow>

            {s.total > 0 && (
              <PanelSectionRow>
                <ProgressCard
                  title={s.name || strings.exportSharingWifi}
                  percent={pct}
                  metaLeft={`${formatBytes(s.done)} / ${formatBytes(s.total)}`}
                  metaRight={[speedTxt, eta].filter(Boolean).join(" · ")}
                />
              </PanelSectionRow>
            )}

            <PanelSectionRow>
              <Focusable
                role="button"
                tabIndex={0}
                noFocusRing
                className="dr-cta-btn dr-cta-danger"
                focusClassName="dr-focus"
                aria-disabled={busy}
                onClick={() => {
                  if (!busy) void run(stopWifiTransfer);
                }}
                onOKButton={(e) => {
                  e.stopPropagation();
                  if (!busy) void run(stopWifiTransfer);
                }}
              >
                <FaTimes size={11} />
                <span>{strings.exportEndSharing}</span>
              </Focusable>
            </PanelSectionRow>
          </>
        ) : (
          <PanelSectionRow>
            <ProgressCard
              title={strings.exportCopyingTitle}
              subtitle={s.name}
              percent={pct}
              badge={s.verifying ? "SHA-256" : `${s.index}/${s.count}`}
              tone={s.verifying ? "success" : "accent"}
              metaLeft={`${formatBytes(s.done)} / ${formatBytes(s.total)}`}
              metaRight={[speedTxt, eta].filter(Boolean).join(" · ")}
              actionLabel={strings.exportCancelCopy}
              actionDisabled={busy}
              onAction={() => void run(cancelExport)}
            />
          </PanelSectionRow>
        )}
      </PanelSection>
    );
  }

  return (
    <PanelSection title={strings.exportSectionMethod}>
      {notice && (
        <PanelSectionRow>
          <StatusBanner tone="info" title={notice} />
        </PanelSectionRow>
      )}
      {error && (
        <PanelSectionRow>
          <StatusBanner tone="error" title="Error" body={error} />
        </PanelSectionRow>
      )}
      {s?.mode === "sent" && (
        <PanelSectionRow>
          <StatusBanner tone="success" title={strings.exportDoneWifi} />
        </PanelSectionRow>
      )}
      {s?.mode === "done" && (
        <PanelSectionRow>
          <StatusBanner tone="success" title={strings.exportDoneCopy} />
        </PanelSectionRow>
      )}
      {s?.mode === "error" && (
        <PanelSectionRow>
          <StatusBanner tone="error" title="Error" body={explain(s.error)} />
        </PanelSectionRow>
      )}
      {s?.mode === "cancelled" && (
        <PanelSectionRow>
          <StatusBanner tone="warning" title={strings.exportCancelled} />
        </PanelSectionRow>
      )}

      {devices ? (
        <>
          <PanelSectionRow>
            <div className="dr-card" style={{ gap: "8px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "11.5px", fontWeight: 700, color: "#f8fafc" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                  <FaUsb size={12} color="#38bdf8" />
                  {strings.exportDestHeading}
                </span>
                <span style={{ fontSize: "10.5px", color: "#94a3b8" }}>
                  {paths.length} · {formatBytes(bytes)}
                </span>
              </div>

              {devices.length === 0 ? (
                <div style={{ fontSize: "11px", color: "#94a3b8", padding: "6px 0" }}>
                  {strings.exportNoDrives}
                </div>
              ) : (
                <>
                  <Focusable
                    ref={selector}
                    role="button"
                    tabIndex={0}
                    noFocusRing
                    className="dr-accordion-btn"
                    focusClassName="dr-focus"
                    aria-disabled={busy}
                    onClick={() => {
                      if (!busy) expand(!expanded);
                    }}
                    onOKButton={(e) => {
                      e.stopPropagation();
                      if (!busy) expand(!expanded);
                    }}
                    style={{ fontSize: "11.5px", fontWeight: 700 }}
                  >
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {disk ? `${disk.label} · ${disk.fs}` : strings.exportChooseDrive}
                    </span>
                    {expanded ? <FaChevronUp size={10} /> : <FaChevronDown size={10} />}
                  </Focusable>

                  {expanded && (
                    <Focusable flow-children="column" style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
                      {devices.map((d) => {
                        const pick = () => {
                          if (!busy) {
                            selector.current?.focus();
                            choose(d.path);
                            warn("");
                            notify("");
                            expand(false);
                          }
                        };
                        return (
                          <Focusable
                            key={d.path}
                            role="button"
                            tabIndex={0}
                            noFocusRing
                            className="dr-seg-btn"
                            focusClassName="dr-focus"
                            aria-pressed={d.path === destination}
                            style={{
                              justifyContent: "space-between",
                              textAlign: "left",
                              padding: "8px 10px",
                              whiteSpace: "normal",
                            }}
                            onClick={pick}
                            onOKButton={(e) => {
                              e.stopPropagation();
                              pick();
                            }}
                          >
                            <div style={{ display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 }}>
                              <span style={{ fontSize: "11.5px", fontWeight: 700 }}>
                                {d.path === destination ? "✓ " : ""}
                                {d.label}
                              </span>
                              <span style={{ fontSize: "10px", opacity: 0.85 }}>
                                {d.fs} · {d.unmounted ? strings.exportUnmounted : `${formatBytes(d.free)} ${strings.freeSpaceLabel}`}
                              </span>
                            </div>
                          </Focusable>
                        );
                      })}
                    </Focusable>
                  )}

                  {disk && !expanded && (disk.unmounted || disk.identity) && (
                    <Focusable
                      role="button"
                      tabIndex={0}
                      noFocusRing
                      className="dr-cta-btn dr-cta-subtle"
                      focusClassName="dr-focus"
                      aria-disabled={busy || !disk.identity}
                      style={{ minHeight: "34px", fontSize: "11px" }}
                      onClick={() => {
                        if (!busy && disk.identity) void manage(disk);
                      }}
                      onOKButton={(e) => {
                        e.stopPropagation();
                        if (!busy && disk.identity) void manage(disk);
                      }}
                    >
                      {busy ? strings.exportWorking : disk.unmounted ? strings.exportMount : strings.exportUnmount}
                    </Focusable>
                  )}

                  {disk?.unmounted && !disk.identity && (
                    <div style={{ fontSize: "10.5px", color: "#fde68a" }}>{strings.exportDriveIdMissing}</div>
                  )}

                  {disk && !disk.unmounted && (
                    <div style={{ fontSize: "10px", color: "#94a3b8", wordBreak: "break-all" }}>
                      {disk.path} · {formatBytes(disk.free)} {strings.freeSpaceLabel}
                    </div>
                  )}

                  {disk && !disk.unmounted && !disk.writable && (
                    <div style={{ fontSize: "10.5px", color: "#fca5a5" }}>{strings.exportErr.READ_ONLY}</div>
                  )}

                  <Focusable
                    role="button"
                    tabIndex={0}
                    noFocusRing
                    className="dr-cta-btn dr-cta-ok"
                    focusClassName="dr-focus"
                    aria-disabled={busy || expanded || !paths.length || !!disk?.unmounted || !disk?.writable}
                    onClick={() => {
                      if (disk && !busy && !expanded && paths.length && !disk.unmounted && disk.writable) {
                        void run(() => startExportCopy(paths, disk.path));
                      }
                    }}
                    onOKButton={(e) => {
                      e.stopPropagation();
                      if (disk && !busy && !expanded && paths.length && !disk.unmounted && disk.writable) {
                        void run(() => startExportCopy(paths, disk.path));
                      }
                    }}
                  >
                    {strings.exportStartCopy}
                  </Focusable>
                </>
              )}

              <Focusable
                flow-children="row"
                style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "5px", width: "100%" }}
              >
                <Focusable
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  aria-disabled={busy}
                  onClick={() => {
                    if (!busy) void run(getExportTargets);
                  }}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    if (!busy) void run(getExportTargets);
                  }}
                >
                  <FaSync size={10} />
                  <span>{strings.exportRefreshDrives}</span>
                </Focusable>
                <Focusable
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  aria-disabled={busy}
                  onClick={() => {
                    if (!busy) {
                      list(undefined);
                      choose("");
                      expand(true);
                      warn("");
                      notify("");
                    }
                  }}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    if (!busy) {
                      list(undefined);
                      choose("");
                      expand(true);
                      warn("");
                      notify("");
                    }
                  }}
                >
                  <FaArrowLeft size={10} />
                  <span>{strings.exportBack}</span>
                </Focusable>
              </Focusable>
            </div>
          </PanelSectionRow>
        </>
      ) : (
        <>
          <PanelSectionRow>
            <div className="dr-card" style={{ gap: "8px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px" }}>
                <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#f8fafc" }}>
                  {paths.length > 0 ? strings.exportSelectionSummary : strings.exportSelectClipsFirst}
                </span>
                <span style={{ fontSize: "11px", fontWeight: 700, color: paths.length > 0 ? "#7dd3fc" : "#64748b" }}>
                  {paths.length}/{allItems.length} · {formatBytes(bytes)}
                </span>
              </div>

              <Focusable
                flow-children="row"
                style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px", width: "100%" }}
              >
                <Focusable
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-cta-btn dr-cta-accent"
                  focusClassName="dr-focus"
                  aria-disabled={!s || busy || !paths.length}
                  style={{ flexDirection: "column", minHeight: "56px", padding: "8px 6px", gap: "3px" }}
                  onClick={() => {
                    if (s && !busy && paths.length) void run(() => startWifiTransfer(paths));
                  }}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    if (s && !busy && paths.length) void run(() => startWifiTransfer(paths));
                  }}
                >
                  <FaWifi size={15} />
                  <span style={{ fontSize: "11px", fontWeight: 700 }}>{strings.exportWifiBtn}</span>
                  <span style={{ fontSize: "9.5px", opacity: 0.82, fontWeight: 500 }}>{strings.exportWifiSub}</span>
                </Focusable>

                <Focusable
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-cta-btn dr-cta-ok"
                  focusClassName="dr-focus"
                  aria-disabled={!s || busy || !paths.length}
                  style={{ flexDirection: "column", minHeight: "56px", padding: "8px 6px", gap: "3px" }}
                  onClick={() => {
                    if (s && !busy && paths.length) void run(getExportTargets);
                  }}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    if (s && !busy && paths.length) void run(getExportTargets);
                  }}
                >
                  <FaHdd size={15} />
                  <span style={{ fontSize: "11px", fontWeight: 700 }}>{strings.exportUsbBtn}</span>
                  <span style={{ fontSize: "9.5px", opacity: 0.82, fontWeight: 500 }}>{strings.exportUsbSub}</span>
                </Focusable>
              </Focusable>

              <div style={{ fontSize: "10px", color: "#94a3b8", lineHeight: 1.35 }}>
                {strings.exportWifiHint}
              </div>
            </div>
          </PanelSectionRow>

          {snapshots.length > 0 && (
            <PanelSectionRow>
              <Focusable
                flow-children="row"
                style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "4px", width: "100%" }}
              >
                {([
                  { id: "videos" as const, label: `${strings.viewVideos} (${recordings.length})` },
                  { id: "photos" as const, label: `${strings.viewImages} (${snapshots.length})` },
                  { id: "all" as const, label: `${strings.filterAll} (${allItems.length})` },
                ]).map((f) => (
                  <Focusable
                    key={f.id}
                    role="button"
                    tabIndex={0}
                    noFocusRing
                    className="dr-seg-btn"
                    focusClassName="dr-focus"
                    aria-pressed={mediaFilter === f.id}
                    style={{ fontSize: "10px", padding: "5px 3px" }}
                    onClick={() => setMediaFilter(f.id)}
                    onOKButton={(e) => {
                      e.stopPropagation();
                      setMediaFilter(f.id);
                    }}
                  >
                    {f.label}
                  </Focusable>
                ))}
              </Focusable>
            </PanelSectionRow>
          )}

          <PanelSectionRow>
            <Focusable
              flow-children="row"
              style={{ display: "grid", gridTemplateColumns: "1fr 38px", gap: "5px", width: "100%" }}
            >
              <Focusable
                role="button"
                tabIndex={0}
                noFocusRing
                className="dr-seg-btn"
                focusClassName="dr-focus"
                aria-disabled={visibleItems.length === 0}
                onClick={() => {
                  if (visibleItems.length > 0) {
                    const visiblePaths = visibleItems.map((x) => x.item.path);
                    const allVisibleSelected = visiblePaths.every((p) => selected.includes(p));
                    if (allVisibleSelected) {
                      select((old) => old.filter((p) => !visiblePaths.includes(p)));
                    } else {
                      select((old) => Array.from(new Set([...old, ...visiblePaths])));
                    }
                  }
                }}
                onOKButton={(e) => {
                  e.stopPropagation();
                  if (visibleItems.length > 0) {
                    const visiblePaths = visibleItems.map((x) => x.item.path);
                    const allVisibleSelected = visiblePaths.every((p) => selected.includes(p));
                    if (allVisibleSelected) {
                      select((old) => old.filter((p) => !visiblePaths.includes(p)));
                    } else {
                      select((old) => Array.from(new Set([...old, ...visiblePaths])));
                    }
                  }
                }}
              >
                {visibleItems.length > 0 && visibleItems.every((x) => selected.includes(x.item.path))
                  ? strings.exportClearAll
                  : strings.exportSelectAll}
              </Focusable>

              <Focusable
                role="button"
                tabIndex={0}
                noFocusRing
                className="dr-seg-btn"
                focusClassName="dr-focus"
                aria-label={strings.refreshBtn}
                onClick={refresh}
                onOKButton={(e) => {
                  e.stopPropagation();
                  refresh();
                }}
              >
                <FaSync size={10} />
              </Focusable>
            </Focusable>
          </PanelSectionRow>

          {visibleItems.length === 0 ? (
            <PanelSectionRow>
              <div className="dr-card" style={{ alignItems: "center", textAlign: "center", padding: "18px 12px", color: "#94a3b8" }}>
                <FaFilm size={20} color="#475569" />
                <div style={{ fontSize: "11.5px" }}>{strings.noRecordings}</div>
              </div>
            </PanelSectionRow>
          ) : (
            <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: "6px", padding: "2px 0" }}>
              {visibleItems.map((entry) => {
                const it = entry.item;
                const checked = paths.includes(it.path);
                const isFocused = focusedPath === it.path;
                const imgUrl =
                  entry.kind === "photo" ? entry.item.image_url : images[thumbCacheKey(entry.item)];
                const parsed = formatRecordingTitle(it.filename);
                const relDate = formatRelativeDate(it.mtime, isEs);

                return (
                  <div
                    key={it.path}
                    className="dr-video-card"
                    data-focused={isFocused ? "true" : "false"}
                    data-selected={checked ? "true" : "false"}
                    style={{ padding: "4px" }}
                    onMouseEnter={() => setFocusedPath(it.path)}
                    onMouseLeave={() => setFocusedPath((cur) => (cur === it.path ? null : cur))}
                  >
                    <DialogButton
                      noFocusRing
                      onGamepadFocus={() => setFocusedPath(it.path)}
                      onGamepadBlur={() => setFocusedPath((cur) => (cur === it.path ? null : cur))}
                      onOKActionDescription={checked ? strings.deselectBtn : strings.selectBtn}
                      onSecondaryActionDescription={checked ? strings.deselectBtn : strings.selectBtn}
                      onSecondaryButton={(evt: GamepadEvent) => {
                        evt.stopPropagation();
                        togglePath(it.path);
                      }}
                      onClick={() => togglePath(it.path)}
                      style={{
                        width: "100%",
                        minWidth: 0,
                        padding: "5px 6px",
                        background: "transparent",
                        borderRadius: "6px",
                        textAlign: "left",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", width: "100%" }}>
                        <span style={{ flexShrink: 0, display: "inline-flex" }}>
                          {checked ? (
                            <FaCheckCircle size={14} color="#38bdf8" />
                          ) : (
                            <FaRegCircle size={14} color="#64748b" />
                          )}
                        </span>

                        <div
                          style={{
                            position: "relative",
                            width: "72px",
                            height: "41px",
                            borderRadius: "5px",
                            overflow: "hidden",
                            background: "#0b1220",
                            flexShrink: 0,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          {imgUrl ? (
                            <img
                              src={imgUrl}
                              alt={it.filename}
                              style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                            />
                          ) : entry.kind === "photo" ? (
                            <FaImage size={14} color="#475569" />
                          ) : (
                            <FaFilm size={14} color="#475569" />
                          )}
                          {entry.kind === "photo" && (
                            <span
                              style={{
                                position: "absolute",
                                bottom: "2px",
                                right: "2px",
                                fontSize: "8px",
                                fontWeight: 800,
                                padding: "1px 3px",
                                borderRadius: "3px",
                                background: "rgba(14, 165, 233, 0.9)",
                                color: "#ffffff",
                              }}
                            >
                              PNG
                            </span>
                          )}
                        </div>

                        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" }}>
                          <div
                            title={it.filename}
                            style={{
                              fontSize: "11px",
                              fontWeight: 700,
                              color: isFocused ? "#e0f2fe" : "#f8fafc",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {parsed.title}
                          </div>
                          <div style={{ fontSize: "9.5px", color: "#94a3b8" }}>
                            {entry.kind === "photo"
                              ? `${it.width && it.height ? `${it.width}×${it.height} · ` : ""}${formatBytes(it.size_bytes)} · ${parsed.badgeDate || relDate}`
                              : `${formatDuration(entry.item.duration_sec)} · ${formatBytes(it.size_bytes)} · ${parsed.badgeDate || relDate}`}
                          </div>
                        </div>
                      </div>
                    </DialogButton>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </PanelSection>
  );
}
