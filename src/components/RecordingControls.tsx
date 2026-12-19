import React from "react";
import { Focusable, PanelSection, PanelSectionRow } from "@decky/ui";
import {
  FaCircle,
  FaExclamationTriangle,
  FaGamepad,
  FaHdd,
  FaHistory,
  FaStar,
  FaStop,
  FaUndo,
} from "react-icons/fa";
import {
  BackButton,
  BackButtonSetting,
  DisplayProbe,
  PluginSettings,
  RecorderStatus,
  RecoverableItem,
  StorageTarget,
} from "../api";
import { formatActualRes, formatStorageLabel, useI18n } from "../i18n";
import { StatusBanner, StorageBar, formatClockMMSS } from "./ui";

export interface RunningGameInfo {
  appid: number;
  name: string;
}

interface Props {
  recorder: RecorderStatus;
  settings: PluginSettings;
  displayInfo: DisplayProbe;
  targets: StorageTarget[];
  recoverable: RecoverableItem[];
  runningApp: RunningGameInfo | null;
  assignedBackButton: BackButtonSetting;
  defaultBackButton: BackButton | "";
  busy: boolean;
  onStart: () => void;
  onStop: () => void;
  onSaveReplay: () => void;
  onAddBookmark?: () => void;
  onRecover: (path: string) => void;
  onDiscardRecoverable: (path: string) => void;
  onAssignBackButton: (btn: BackButtonSetting | null) => Promise<void>;
}

const BACK_BUTTONS: BackButton[] = ["L4", "L5", "R4", "R5"];

export const RecordingControls: React.FC<Props> = ({
  recorder,
  settings,
  displayInfo,
  targets,
  recoverable,
  runningApp,
  assignedBackButton,
  defaultBackButton,
  busy,
  onStart,
  onStop,
  onSaveReplay,
  onAddBookmark,
  onRecover,
  onDiscardRecoverable,
  onAssignBackButton,
}) => {
  const { T } = useI18n();
  const active = recorder.recording;
  const replayActive = Boolean(recorder.replay_active);
  const isReplayMode = (settings.replay_sec ?? 0) > 0;
  const disabled = busy || recorder.finalizing;

  const idleResLabel =
    settings.res_mode === "native"
      ? formatActualRes(displayInfo?.width, displayInfo?.height)
      : T.resOptions[settings.res_mode];

  const activeTarget = targets.find((t) => t.path === settings.output_dir) ?? targets[0];
  const lowDiskIdle = Boolean(activeTarget && activeTarget.free_gb < 1.5);

  const isDisabledForGame = Boolean(runningApp && assignedBackButton === "NONE");
  const isGameOverride = Boolean(runningApp && assignedBackButton && assignedBackButton !== "NONE");
  const effectiveBackButton: BackButton | "" = runningApp
    ? isDisabledForGame
      ? ""
      : isGameOverride
        ? (assignedBackButton as BackButton)
        : defaultBackButton
    : defaultBackButton;

  const heroStyle: React.CSSProperties = active || recorder.finalizing
    ? replayActive
      ? {
          background: "linear-gradient(135deg, rgba(14, 165, 233, 0.2) 0%, rgba(15, 23, 42, 0.72) 100%)",
          borderColor: "rgba(56, 189, 248, 0.55)",
        }
      : {
          background: "linear-gradient(135deg, rgba(239, 68, 68, 0.22) 0%, rgba(15, 23, 42, 0.72) 100%)",
          borderColor: "rgba(248, 113, 113, 0.58)",
        }
    : {
        background: "linear-gradient(135deg, rgba(255, 255, 255, 0.065) 0%, rgba(15, 23, 42, 0.55) 100%)",
      };

  const mainAction = () => {
    if (disabled) return;
    if (active) onStop();
    else onStart();
  };

  const handleBackGripPress = (btn: BackButton) => {
    if (!runningApp) return;
    if (isGameOverride && assignedBackButton === btn) {
      // Unset game-specific override -> reverts to default (or none)
      void onAssignBackButton(null);
      return;
    }
    if (!isGameOverride && !isDisabledForGame && defaultBackButton === btn) {
      // Explicitly disable the default back grip for this game only
      void onAssignBackButton("NONE");
      return;
    }
    void onAssignBackButton(btn);
  };

  return (
    <PanelSection title={T.sectionControl}>
      <PanelSectionRow>
        <div className="dr-card" style={heroStyle}>
          {active || recorder.finalizing ? (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "7px",
                    fontSize: "12px",
                    fontWeight: 800,
                    letterSpacing: "0.3px",
                    color: replayActive ? "#7dd3fc" : "#fca5a5",
                  }}
                >
                  <span
                    className="dr-live-dot"
                    style={{ background: replayActive ? "#38bdf8" : "#ef4444" }}
                  />
                  {recorder.finalizing
                    ? T.finalizing
                    : replayActive
                      ? `${T.replayBadge} · ${recorder.replay_sec}s`
                      : T.recordingBadge}
                </span>
                {active && (
                  <span
                    style={{
                      fontSize: "15px",
                      fontWeight: 800,
                      color: "#ffffff",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {formatClockMMSS(recorder.elapsed_sec)}
                  </span>
                )}
              </div>

              {active && (
                <div
                  style={{
                    fontSize: "11px",
                    color: "#e2e8f0",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "6px",
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {recorder.display ? `${recorder.display} · ` : ""}
                    {recorder.width || "?"}×{recorder.height || "?"} · {recorder.fps} fps
                  </span>
                  <span style={{ flexShrink: 0, color: "#cbd5e1", fontVariantNumeric: "tabular-nums" }}>
                    {recorder.size_mb.toFixed(1)} MB · {recorder.active_planes}p
                  </span>
                </div>
              )}

              {active && recorder.dropped_frames > 0 && (
                <div
                  style={{
                    fontSize: "10.5px",
                    color: "#fde68a",
                    background: "rgba(245, 158, 11, 0.16)",
                    border: "1px solid rgba(251, 191, 36, 0.35)",
                    borderRadius: "6px",
                    padding: "4px 7px",
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                  }}
                >
                  <FaExclamationTriangle size={10} color="#fbbf24" />
                  <span>
                    {recorder.dropped_frames} {T.droppedWarn}
                  </span>
                </div>
              )}
            </>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                <span
                  style={{
                    fontSize: "10px",
                    fontWeight: 800,
                    letterSpacing: "0.4px",
                    padding: "2px 7px",
                    borderRadius: "999px",
                    background: isReplayMode ? "rgba(56, 189, 248, 0.2)" : "rgba(34, 197, 94, 0.18)",
                    color: isReplayMode ? "#7dd3fc" : "#86efac",
                    border: isReplayMode
                      ? "1px solid rgba(56, 189, 248, 0.35)"
                      : "1px solid rgba(74, 222, 128, 0.3)",
                  }}
                >
                  {isReplayMode ? `REPLAY ${settings.replay_sec}s` : T.readyBadge}
                </span>
                <span style={{ fontSize: "11px", fontWeight: 700, color: "#cbd5e1" }}>
                  {settings.fps} FPS · {T.profileShort[settings.profile]}
                </span>
              </div>

              <div
                style={{
                  fontSize: "12px",
                  fontWeight: 700,
                  color: "#f8fafc",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {idleResLabel}
              </div>

              {activeTarget && (
                <div style={{ display: "flex", flexDirection: "column", gap: "4px", marginTop: "2px" }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "6px",
                      fontSize: "10.5px",
                      color: lowDiskIdle ? "#fca5a5" : "#94a3b8",
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      <FaHdd size={10} />
                      {formatStorageLabel(activeTarget.label, activeTarget.kind)}
                    </span>
                    <span style={{ flexShrink: 0, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
                      {activeTarget.free_gb.toFixed(1)} GB {T.freeSpaceLabel}
                    </span>
                  </div>
                  <StorageBar freeGb={activeTarget.free_gb} />
                </div>
              )}
            </>
          )}
        </div>
      </PanelSectionRow>

      {recorder.last_error ? (
        <PanelSectionRow>
          <StatusBanner tone="error" title="Error" body={T.captureNotice(recorder.last_error)} />
        </PanelSectionRow>
      ) : null}

      {replayActive && (
        <PanelSectionRow>
          <Focusable
            role="button"
            tabIndex={0}
            noFocusRing
            className="dr-cta-btn dr-cta-replay"
            focusClassName="dr-focus"
            aria-disabled={disabled}
            onClick={() => {
              if (!disabled) onSaveReplay();
            }}
            onOKButton={(e) => {
              e.stopPropagation();
              if (!disabled) onSaveReplay();
            }}
          >
            <FaHistory size={13} />
            <span>
              {T.saveReplayNow} {recorder.replay_sec}s
            </span>
          </Focusable>
        </PanelSectionRow>
      )}

      {active && onAddBookmark && (
        <PanelSectionRow>
          <Focusable
            role="button"
            tabIndex={0}
            noFocusRing
            className="dr-cta-btn dr-cta-subtle"
            focusClassName="dr-focus"
            aria-disabled={disabled}
            style={{
              minHeight: "34px",
              borderColor: "rgba(250, 204, 21, 0.42)",
              background: "rgba(234, 179, 8, 0.14)",
              color: "#fef08a",
            }}
            onClick={() => {
              if (!disabled) onAddBookmark();
            }}
            onOKButton={(e) => {
              e.stopPropagation();
              if (!disabled) onAddBookmark();
            }}
          >
            <FaStar size={11} color="#facc15" />
            <span>
              {T.bookmarkNowBtn}
              {(recorder.live_bookmarks_count ?? 0) > 0 ? ` (${recorder.live_bookmarks_count})` : ""}
            </span>
          </Focusable>
        </PanelSectionRow>
      )}

      <PanelSectionRow>
        <Focusable
          role="button"
          tabIndex={0}
          noFocusRing
          className={`dr-cta-btn ${active ? "dr-cta-rec" : isReplayMode ? "dr-cta-replay" : "dr-cta-rec"}`}
          focusClassName="dr-focus"
          aria-disabled={disabled}
          onClick={mainAction}
          onOKButton={(e) => {
            e.stopPropagation();
            mainAction();
          }}
          style={!active && !isReplayMode ? { minHeight: "42px" } : undefined}
        >
          {active ? (
            <FaStop size={12} />
          ) : (
            <FaCircle size={11} color={isReplayMode ? "#7dd3fc" : "#fca5a5"} />
          )}
          <span>
            {active
              ? replayActive
                ? T.stopReplay
                : T.stopRec
              : isReplayMode
                ? `${T.startReplay} (${settings.replay_sec}s)`
                : T.startRec}
          </span>
        </Focusable>
      </PanelSectionRow>

      {!active && recoverable.length > 0 && (
        <PanelSectionRow>
          <StatusBanner
            tone="warning"
            title={`${T.recoverableBanner} (${recoverable[0].size_mb.toFixed(1)} MB)`}
          >
            <Focusable
              flow-children="row"
              style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px", width: "100%", marginTop: "2px" }}
            >
              <Focusable
                role="button"
                tabIndex={0}
                noFocusRing
                className="dr-cta-btn dr-cta-ok"
                focusClassName="dr-focus"
                aria-disabled={busy}
                style={{ minHeight: "32px", padding: "5px 6px", fontSize: "11px" }}
                onClick={() => {
                  if (!busy) onRecover(recoverable[0].path);
                }}
                onOKButton={(e) => {
                  e.stopPropagation();
                  if (!busy) onRecover(recoverable[0].path);
                }}
              >
                {T.recoverBtn}
              </Focusable>
              <Focusable
                role="button"
                tabIndex={0}
                noFocusRing
                className="dr-cta-btn dr-cta-danger"
                focusClassName="dr-focus"
                aria-disabled={busy}
                style={{ minHeight: "32px", padding: "5px 6px", fontSize: "11px" }}
                onClick={() => {
                  if (!busy) onDiscardRecoverable(recoverable[0].path);
                }}
                onOKButton={(e) => {
                  e.stopPropagation();
                  if (!busy) onDiscardRecoverable(recoverable[0].path);
                }}
              >
                {T.discardBtn}
              </Focusable>
            </Focusable>
          </StatusBanner>
        </PanelSectionRow>
      )}

      <PanelSectionRow>
        <div className="dr-card" style={{ gap: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                fontSize: "11.5px",
                fontWeight: 700,
                color: "#f1f5f9",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              <FaGamepad size={13} color="#7dd3fc" />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {runningApp ? runningApp.name : T.bindBackBtnTitle}
              </span>
            </span>

            {isGameOverride ? (
              <span
                style={{
                  fontSize: "9.5px",
                  fontWeight: 800,
                  padding: "1px 6px",
                  borderRadius: "999px",
                  background: "rgba(56, 189, 248, 0.24)",
                  color: "#7dd3fc",
                  flexShrink: 0,
                }}
              >
                {assignedBackButton} · {T.bindBackBtnGameTag}
              </span>
            ) : isDisabledForGame ? (
              <span
                style={{
                  fontSize: "9.5px",
                  fontWeight: 700,
                  padding: "1px 6px",
                  borderRadius: "999px",
                  background: "rgba(245, 158, 11, 0.18)",
                  color: "#fde68a",
                  flexShrink: 0,
                }}
              >
                {T.bindBackBtnDisabledTag}
              </span>
            ) : defaultBackButton ? (
              <span
                style={{
                  fontSize: "9.5px",
                  fontWeight: 700,
                  padding: "1px 6px",
                  borderRadius: "999px",
                  background: "rgba(34, 197, 94, 0.18)",
                  color: "#86efac",
                  flexShrink: 0,
                }}
              >
                {defaultBackButton} · {T.bindBackBtnDefaultTag}
              </span>
            ) : null}
          </div>

          {(runningApp || defaultBackButton) ? (
            <Focusable
              flow-children="row"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                gap: "5px",
                width: "100%",
                opacity: runningApp ? 1 : 0.72,
              }}
            >
              {BACK_BUTTONS.map((btn) => {
                const selected = effectiveBackButton === btn;
                const isDefaultShown = selected && !isGameOverride;
                return (
                  <Focusable
                    key={btn}
                    role="button"
                    tabIndex={runningApp ? 0 : -1}
                    noFocusRing
                    className="dr-seg-btn"
                    focusClassName="dr-focus"
                    aria-pressed={selected}
                    aria-disabled={!runningApp}
                    style={
                      isDefaultShown
                        ? {
                            borderColor: "rgba(74, 222, 128, 0.75)",
                            background: "rgba(34, 197, 94, 0.2)",
                          }
                        : undefined
                    }
                    onClick={() => handleBackGripPress(btn)}
                    onOKButton={(e) => {
                      e.stopPropagation();
                      handleBackGripPress(btn);
                    }}
                  >
                    {selected ? `✓ ${btn}` : btn}
                  </Focusable>
                );
              })}
            </Focusable>
          ) : null}

          {runningApp ? (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
              <div style={{ fontSize: "10px", color: "#94a3b8", lineHeight: 1.3 }}>
                {isGameOverride
                  ? T.bindBackBtnClear
                  : isDisabledForGame
                    ? T.bindBackBtnDisabledHint
                    : defaultBackButton
                      ? T.bindBackBtnUsingDefault
                      : T.bindBackBtnSub}
              </div>
              {isDisabledForGame && defaultBackButton ? (
                <Focusable
                  role="button"
                  tabIndex={0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  style={{ padding: "3px 7px", fontSize: "9.5px", flexShrink: 0 }}
                  onClick={() => void onAssignBackButton(null)}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    void onAssignBackButton(null);
                  }}
                >
                  <FaUndo size={8} />
                  <span>{defaultBackButton}</span>
                </Focusable>
              ) : null}
            </div>
          ) : (
            <div style={{ fontSize: "10.5px", color: "#94a3b8", lineHeight: 1.35 }}>
              {defaultBackButton ? T.bindBackBtnDefaultNoGame : T.bindBackBtnNoGame}
            </div>
          )}
        </div>
      </PanelSectionRow>
    </PanelSection>
  );
};
