import React, { useRef, useState } from "react";
import {
  DialogBody,
  DialogButton,
  DialogFooter,
  DialogHeader,
  Focusable,
  GamepadButton,
  GamepadEvent,
  ModalRoot,
} from "@decky/ui";
import { FaBookOpen, FaCompressArrowsAlt, FaFilm, FaGamepad } from "react-icons/fa";
import { useI18n } from "../i18n";
import { DeckRecStyles, KeyBadge } from "./ui";

type ManualTab = "shortcuts" | "player" | "compression";
const TABS: ManualTab[] = ["shortcuts", "player", "compression"];

const ShortcutRow: React.FC<{ keys: string; desc: string }> = ({ keys, desc }) => (
  <div style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "12px", lineHeight: 1.35 }}>
    <div style={{ minWidth: "96px", display: "flex", justifyContent: "flex-start" }}>
      <KeyBadge label={keys} />
    </div>
    <span style={{ color: "#e2e8f0" }}>{desc}</span>
  </div>
);

const FocusableManualCard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [focused, setFocused] = useState(false);

  return (
    <Focusable
      onActivate={() => undefined}
      onGamepadFocus={(evt) => {
        setFocused(true);
        const target = evt.currentTarget as HTMLElement | null;
        if (target?.scrollIntoView) {
          target.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      }}
      onGamepadBlur={() => setFocused(false)}
      className="dr-card"
      style={{
        background: focused ? "rgba(56, 189, 248, 0.14)" : "rgba(255, 255, 255, 0.05)",
        borderColor: focused ? "#38bdf8" : "rgba(255, 255, 255, 0.11)",
        padding: "12px 14px",
        gap: "9px",
        transition: "border-color 120ms ease, background 120ms ease",
      }}
    >
      {children}
    </Focusable>
  );
};

export const ManualModal: React.FC<{ closeModal?: () => void }> = ({ closeModal }) => {
  const { T } = useI18n();
  const [tab, setTab] = useState<ManualTab>("shortcuts");
  const tabRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const onModalButtonDown = (evt: GamepadEvent) => {
    const btn = evt.detail?.button;
    if (btn === GamepadButton.BUMPER_LEFT || btn === GamepadButton.BUMPER_RIGHT) {
      evt.stopPropagation();
      const idx = TABS.indexOf(tab);
      const next = TABS[(idx + (btn === GamepadButton.BUMPER_LEFT ? TABS.length - 1 : 1)) % TABS.length];
      setTab(next);
      tabRefs.current[next]?.focus();
    }
  };

  return (
    <ModalRoot closeModal={closeModal} onCancel={() => closeModal?.()}>
      <DeckRecStyles />
      <Focusable onButtonDown={onModalButtonDown}>
        <DialogHeader>
          <span style={{ display: "inline-flex", alignItems: "center", gap: "9px" }}>
            <FaBookOpen size={16} color="#38bdf8" />
            {T.manualTitle}
          </span>
        </DialogHeader>

        <DialogBody>
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <KeyBadge label="L1" size="xs" />
              <Focusable
                flow-children="row"
                style={{
                  flex: 1,
                  display: "grid",
                  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                  gap: "6px",
                }}
              >
                {([
                  { id: "shortcuts" as const, label: T.manualTabShortcuts, icon: <FaGamepad size={11} /> },
                  { id: "player" as const, label: T.manualTabPlayer, icon: <FaFilm size={11} /> },
                  { id: "compression" as const, label: T.manualTabCompression, icon: <FaCompressArrowsAlt size={11} /> },
                ]).map((item) => (
                  <Focusable
                    key={item.id}
                    ref={(el) => {
                      tabRefs.current[item.id] = el;
                    }}
                    role="button"
                    tabIndex={0}
                    noFocusRing
                    className="dr-seg-btn dr-tab"
                    focusClassName="dr-focus"
                    aria-pressed={tab === item.id}
                    onClick={() => setTab(item.id)}
                    onOKButton={(e) => {
                      e.stopPropagation();
                      setTab(item.id);
                    }}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </Focusable>
                ))}
              </Focusable>
              <KeyBadge label="R1" size="xs" />
            </div>

            {tab === "shortcuts" && (
              <FocusableManualCard>
                <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#7dd3fc" }}>
                  {T.manualShortcutsHeading}
                </div>
                <ShortcutRow keys="L1 / R1" desc={T.manualTabsDesc} />
                <ShortcutRow keys="A / Tap" desc={T.manualPlayDesc} />
                <ShortcutRow keys="Menu (≡)" desc={T.manualMenuDesc} />
                <ShortcutRow keys="X" desc={T.manualSelectDesc} />
                <ShortcutRow keys="Y" desc={T.manualRenameDesc} />
                <ShortcutRow keys="B" desc={T.manualBackVideoDesc} />
                <ShortcutRow keys="L4–R5" desc={T.manualBackGripsDesc} />
                <ShortcutRow keys="Ctrl+Shift+F9" desc={T.manualKeyboardDesc} />
              </FocusableManualCard>
            )}

            {tab === "player" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <FocusableManualCard>
                  <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#7dd3fc" }}>
                    {T.manualPlayerHeading}
                  </div>
                  <div style={{ fontSize: "12px", color: "#e2e8f0", lineHeight: 1.45 }}>
                    {T.manualPlayerTimelineDesc}
                  </div>
                  <div style={{ fontSize: "12px", color: "#cbd5e1", lineHeight: 1.45 }}>
                    {T.manualPlayerShortcutsDesc}
                  </div>
                </FocusableManualCard>
                <FocusableManualCard>
                  <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#7dd3fc" }}>
                    {T.playerTrimMode} & PNG
                  </div>
                  <div style={{ fontSize: "12px", color: "#e2e8f0", lineHeight: 1.45 }}>
                    {T.manualPlayerTrimDesc}
                  </div>
                </FocusableManualCard>
              </div>
            )}

            {tab === "compression" && (
              <FocusableManualCard>
                <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#7dd3fc" }}>
                  {T.manualCompressHeading}
                </div>
                <div style={{ fontSize: "12px", color: "#e2e8f0", lineHeight: 1.5 }}>
                  {T.manualCompressBody}
                </div>
              </FocusableManualCard>
            )}
          </div>
        </DialogBody>

        <DialogFooter>
          <DialogButton onClick={() => closeModal?.()}>{T.manualClose}</DialogButton>
        </DialogFooter>
      </Focusable>
    </ModalRoot>
  );
};

export const ManualSection = ManualModal;
