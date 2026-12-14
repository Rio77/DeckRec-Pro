import React, { useMemo } from "react";
import { DropdownItem, Focusable, PanelSection, PanelSectionRow, SingleDropdownOption, SliderField, ToggleField } from "@decky/ui";
import { FaSlidersH, FaVolumeUp } from "react-icons/fa";
import {
  BackButton,
  DisplayProbe,
  EngineCapabilities,
  FpsOption,
  ManualRotationMode,
  PluginSettings,
  ProfileMode,
  ResMode,
  StorageTarget,
} from "../api";
import { formatActualRes, formatStorageLabel, useI18n } from "../i18n";
import { CollapsibleSection } from "./ui";

interface Props {
  settings: PluginSettings;
  targets: StorageTarget[];
  displayInfo: DisplayProbe;
  capabilities?: EngineCapabilities;
  disabled: boolean;
  onChange: (patch: Partial<PluginSettings>) => void;
}

export const SettingsSection: React.FC<Props> = ({
  settings,
  targets,
  displayInfo,
  capabilities,
  disabled,
  onChange,
}) => {
  const { isEs, T } = useI18n();

  const resOpts: SingleDropdownOption[] = useMemo(
    () =>
      (Object.keys(T.resOptions) as ResMode[]).map((k) => ({
        data: k,
        label: k === "native" ? formatActualRes(displayInfo?.width, displayInfo?.height) : T.resOptions[k],
      })),
    [T.resOptions, displayInfo?.width, displayInfo?.height, isEs]
  );

  const availableFps = useMemo(
    () =>
      (capabilities?.fps_options && capabilities.fps_options.length > 0
        ? capabilities.fps_options
        : [30, 60]
      )
        .slice()
        .sort((a, b) => b - a),
    [capabilities?.fps_options]
  );

  const fpsOpts: SingleDropdownOption[] = useMemo(
    () =>
      availableFps.map((f) => ({
        data: f,
        label: `${f} FPS${f === 45 || f === 90 ? " (OLED)" : ""}`,
      })),
    [availableFps]
  );

  const profOpts: SingleDropdownOption[] = useMemo(
    () =>
      (Object.keys(T.profileOptions) as ProfileMode[]).map((k) => ({
        data: k,
        label: T.profileOptions[k],
      })),
    [T.profileOptions]
  );

  const replayOpts: SingleDropdownOption[] = useMemo(
    () => [
      { data: 0, label: T.replayOff },
      { data: 30, label: "30 s" },
      { data: 60, label: "60 s" },
      { data: 120, label: "120 s" },
    ],
    [T.replayOff]
  );

  const storageOpts: SingleDropdownOption[] = useMemo(
    () =>
      targets.map((t) => ({
        data: t.path,
        label: `${formatStorageLabel(t.label, t.kind)} (${t.free_gb.toFixed(1)} GB)`,
      })),
    [targets, isEs]
  );

  const delayChoices: { val: number; label: string }[] = [
    { val: 0.0, label: "0 s" },
    { val: 1.6, label: "1.6 s" },
    { val: 3.0, label: "3.0 s" },
  ];

  const maxDurChoices: { val: number; label: string }[] = [
    { val: 0, label: T.maxDurationNone },
    { val: 15, label: "15m" },
    { val: 30, label: "30m" },
    { val: 60, label: "60m" },
  ];

  const defaultBackChoices: { val: BackButton | ""; label: string }[] = [
    { val: "", label: T.noneShort },
    { val: "L4", label: "L4" },
    { val: "L5", label: "L5" },
    { val: "R4", label: "R4" },
    { val: "R5", label: "R5" },
  ];

  const manualRotChoices: ManualRotationMode[] = ["0", "90", "180", "270"];

  const micPct = Math.round((settings.mic_gain ?? 0.9) * 100);
  const audioSummary = (() => {
    if (settings.audio_system && settings.audio_mic) {
      return `${T.summarySystemMic} ${micPct}%${settings.separate_audio_tracks ? " · 2p" : ""}`;
    }
    if (settings.audio_system) return T.summarySystemOnly;
    if (settings.audio_mic) return `${T.summaryMicOnly} ${micPct}%`;
    return T.summaryAudioOff;
  })();

  const rotLabel = settings.auto_rotation
    ? T.summaryAutoRot
    : `${T.summaryManualRot} ${settings.manual_rotation}°`;
  const delayLabel = (settings.start_delay_sec ?? 1.6) === 0 ? "0s" : `${settings.start_delay_sec}s`;
  const advParts = [rotLabel, delayLabel];
  if ((settings.max_duration_min ?? 0) > 0) advParts.push(`${settings.max_duration_min}m`);
  if (settings.default_back_button) advParts.push(settings.default_back_button);
  const advSummary = advParts.join(" · ");

  return (
    <PanelSection title={T.sectionSettings}>
      <PanelSectionRow>
        <DropdownItem
          label={T.resolution}
          rgOptions={resOpts}
          selectedOption={settings.res_mode}
          disabled={disabled}
          onChange={(opt) => onChange({ res_mode: opt.data as ResMode })}
        />
      </PanelSectionRow>

      <PanelSectionRow>
        <DropdownItem
          label={T.fps}
          rgOptions={fpsOpts}
          selectedOption={availableFps.includes(settings.fps) ? settings.fps : 60}
          disabled={disabled}
          onChange={(opt) => onChange({ fps: Number(opt.data) as FpsOption })}
        />
      </PanelSectionRow>

      <PanelSectionRow>
        <DropdownItem
          label={T.profile}
          rgOptions={profOpts}
          selectedOption={settings.profile}
          disabled={disabled}
          onChange={(opt) => onChange({ profile: opt.data as ProfileMode })}
        />
      </PanelSectionRow>

      {capabilities?.replay_buffer && (
        <PanelSectionRow>
          <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: "3px" }}>
            <DropdownItem
              label={T.replayMode}
              rgOptions={replayOpts}
              selectedOption={settings.replay_sec ?? 0}
              disabled={disabled}
              onChange={(opt) => onChange({ replay_sec: Number(opt.data) })}
            />
            <div style={{ fontSize: "10px", color: "#94a3b8", paddingLeft: "2px", marginTop: "-6px" }}>
              {T.replayPowerNote}
            </div>
          </div>
        </PanelSectionRow>
      )}

      {storageOpts.length > 0 && (
        <PanelSectionRow>
          <DropdownItem
            label={T.storage}
            rgOptions={storageOpts}
            selectedOption={settings.output_dir}
            disabled={disabled}
            onChange={(opt) => onChange({ output_dir: String(opt.data) })}
          />
        </PanelSectionRow>
      )}

      <CollapsibleSection
        icon={<FaVolumeUp size={12} />}
        title={T.settingsAudioTitle}
        summary={audioSummary}
        storageKey="audio"
      >
        <PanelSectionRow>
          <ToggleField
            label={T.audioSystem}
            checked={settings.audio_system}
            disabled={disabled}
            onChange={(val) => onChange({ audio_system: val })}
          />
        </PanelSectionRow>

        <PanelSectionRow>
          <ToggleField
            label={T.audioMic}
            checked={settings.audio_mic}
            disabled={disabled}
            onChange={(val) => onChange({ audio_mic: val })}
          />
        </PanelSectionRow>

        {settings.audio_mic && capabilities?.mic_gain && (
          <PanelSectionRow>
            <SliderField
              label={`${T.micGain} (${micPct}%)`}
              value={micPct}
              min={20}
              max={200}
              step={10}
              disabled={disabled}
              onChange={(val) => onChange({ mic_gain: Number((val / 100).toFixed(2)) })}
            />
          </PanelSectionRow>
        )}

        {settings.audio_system && settings.audio_mic && capabilities?.separate_audio_tracks && (
          <PanelSectionRow>
            <ToggleField
              label={T.separateTracks}
              description={T.separateTracksDesc}
              checked={Boolean(settings.separate_audio_tracks)}
              disabled={disabled}
              onChange={(val) => onChange({ separate_audio_tracks: val })}
            />
          </PanelSectionRow>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        icon={<FaSlidersH size={12} />}
        title={T.settingsAdvancedTitle}
        summary={advSummary}
        storageKey="advanced"
      >
        <PanelSectionRow>
          <ToggleField
            label={T.overlays}
            description={T.overlaysDesc}
            checked={settings.include_overlays}
            disabled={disabled}
            onChange={(val) => onChange({ include_overlays: val })}
          />
        </PanelSectionRow>

        <PanelSectionRow>
          <ToggleField
            label={T.cursor}
            checked={settings.include_cursor}
            disabled={disabled}
            onChange={(val) => onChange({ include_cursor: val })}
          />
        </PanelSectionRow>

        <PanelSectionRow>
          <ToggleField
            label={T.includeGameName}
            checked={settings.include_game_name !== false}
            disabled={disabled}
            onChange={(val) => onChange({ include_game_name: val })}
          />
        </PanelSectionRow>

        <PanelSectionRow>
          <ToggleField
            label={T.sidebarShortcut}
            description={T.sidebarShortcutDesc}
            checked={Boolean(settings.sidebar_shortcut)}
            onChange={(val) => onChange({ sidebar_shortcut: val })}
          />
        </PanelSectionRow>

        <PanelSectionRow>
          <div className="dr-card" style={{ gap: "6px" }}>
            <div style={{ fontSize: "11px", fontWeight: 700, color: "#e2e8f0" }}>{T.startDelay}</div>
            <Focusable
              flow-children="row"
              style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "4px", width: "100%" }}
            >
              {delayChoices.map((c) => (
                <Focusable
                  key={c.val}
                  role="button"
                  tabIndex={disabled ? -1 : 0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  aria-pressed={(settings.start_delay_sec ?? 1.6) === c.val}
                  aria-disabled={disabled}
                  style={{ fontSize: "10.5px", padding: "5px 4px" }}
                  onClick={() => {
                    if (!disabled) onChange({ start_delay_sec: c.val });
                  }}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    if (!disabled) onChange({ start_delay_sec: c.val });
                  }}
                >
                  {c.label}
                </Focusable>
              ))}
            </Focusable>
          </div>
        </PanelSectionRow>

        <PanelSectionRow>
          <div className="dr-card" style={{ gap: "6px" }}>
            <div style={{ fontSize: "11px", fontWeight: 700, color: "#e2e8f0" }}>{T.maxDuration}</div>
            <Focusable
              flow-children="row"
              style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: "4px", width: "100%" }}
            >
              {maxDurChoices.map((c) => (
                <Focusable
                  key={c.val}
                  role="button"
                  tabIndex={disabled ? -1 : 0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  aria-pressed={(settings.max_duration_min ?? 0) === c.val}
                  aria-disabled={disabled}
                  style={{ fontSize: "10px", padding: "5px 2px" }}
                  onClick={() => {
                    if (!disabled) onChange({ max_duration_min: c.val });
                  }}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    if (!disabled) onChange({ max_duration_min: c.val });
                  }}
                >
                  {c.label}
                </Focusable>
              ))}
            </Focusable>
          </div>
        </PanelSectionRow>

        <PanelSectionRow>
          <div className="dr-card" style={{ gap: "6px" }}>
            <div style={{ fontSize: "11px", fontWeight: 700, color: "#e2e8f0" }}>{T.defaultBackBtn}</div>
            <Focusable
              flow-children="row"
              style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: "4px", width: "100%" }}
            >
              {defaultBackChoices.map((c) => (
                <Focusable
                  key={c.val || "none"}
                  role="button"
                  tabIndex={disabled ? -1 : 0}
                  noFocusRing
                  className="dr-seg-btn"
                  focusClassName="dr-focus"
                  aria-pressed={(settings.default_back_button ?? "") === c.val}
                  aria-disabled={disabled}
                  style={{ fontSize: "10px", padding: "5px 2px" }}
                  onClick={() => {
                    if (!disabled) onChange({ default_back_button: c.val });
                  }}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    if (!disabled) onChange({ default_back_button: c.val });
                  }}
                >
                  {c.label}
                </Focusable>
              ))}
            </Focusable>
          </div>
        </PanelSectionRow>

        <PanelSectionRow>
          <ToggleField
            label={T.autoRotation}
            description={T.autoRotationDesc}
            checked={settings.auto_rotation}
            disabled={disabled}
            onChange={(val) => onChange({ auto_rotation: val })}
          />
        </PanelSectionRow>

        {!settings.auto_rotation && (
          <PanelSectionRow>
            <div className="dr-card" style={{ gap: "6px" }}>
              <div style={{ fontSize: "11px", fontWeight: 700, color: "#e2e8f0" }}>{T.manualRotation}</div>
              <Focusable
                flow-children="row"
                style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: "4px", width: "100%" }}
              >
                {manualRotChoices.map((rot) => (
                  <Focusable
                    key={rot}
                    role="button"
                    tabIndex={disabled ? -1 : 0}
                    noFocusRing
                    className="dr-seg-btn"
                    focusClassName="dr-focus"
                    aria-pressed={settings.manual_rotation === rot}
                    aria-disabled={disabled}
                    style={{ fontSize: "10.5px", padding: "5px 2px" }}
                    onClick={() => {
                      if (!disabled) onChange({ manual_rotation: rot });
                    }}
                    onOKButton={(e) => {
                      e.stopPropagation();
                      if (!disabled) onChange({ manual_rotation: rot });
                    }}
                  >
                    {rot}°
                  </Focusable>
                ))}
              </Focusable>
            </div>
          </PanelSectionRow>
        )}
      </CollapsibleSection>
    </PanelSection>
  );
};
