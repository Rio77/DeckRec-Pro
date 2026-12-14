import React, { useEffect, useRef } from "react";
import { DialogBody, DialogHeader, Focusable, ModalRoot } from "@decky/ui";
import { DeckRecStyles } from "./ui";

export interface ActionMenuItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  tone?: "default" | "destructive";
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

interface Props {
  title: string;
  subtitle?: string;
  items: ActionMenuItem[];
  closeModal?: () => void;
}

export const ActionMenuModal: React.FC<Props> = ({ title, subtitle, items, closeModal }) => {
  const firstRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      firstRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(t);
  }, []);

  let firstAssigned = false;

  const triggerItem = (item: ActionMenuItem) => {
    if (item.disabled) return;
    closeModal?.();
    window.setTimeout(() => {
      item.onSelect();
    }, 0);
  };

  return (
    <ModalRoot bHideCloseIcon closeModal={closeModal} onCancel={() => closeModal?.()}>
      <DeckRecStyles />
      <DialogHeader>
        <div style={{ display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, width: "100%" }}>
          <span
            style={{
              fontSize: "15px",
              fontWeight: 700,
              color: "#f8fafc",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {title}
          </span>
          {subtitle ? (
            <span
              style={{
                fontSize: "11px",
                fontWeight: 500,
                color: "#94a3b8",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {subtitle}
            </span>
          ) : null}
        </div>
      </DialogHeader>
      <DialogBody>
        <Focusable style={{ display: "flex", flexDirection: "column", gap: "5px", paddingBottom: "4px" }}>
          {items.map((item) => {
            const assignFirst = !item.disabled && !firstAssigned;
            if (assignFirst) firstAssigned = true;
            const isDestructive = item.tone === "destructive";
            return (
              <React.Fragment key={item.id}>
                {item.separatorBefore ? (
                  <div
                    style={{
                      height: "1px",
                      background: "rgba(255, 255, 255, 0.1)",
                      margin: "3px 2px",
                    }}
                  />
                ) : null}
                <Focusable
                  ref={assignFirst ? firstRef : undefined}
                  role="button"
                  tabIndex={item.disabled ? -1 : 0}
                  noFocusRing
                  className={isDestructive ? "dr-cta-btn dr-cta-danger" : "dr-cta-btn dr-cta-subtle"}
                  focusClassName="dr-focus"
                  aria-disabled={Boolean(item.disabled)}
                  style={{
                    minHeight: "36px",
                    padding: "7px 12px",
                    justifyContent: "flex-start",
                    gap: "10px",
                    fontSize: "12.5px",
                  }}
                  onClick={() => triggerItem(item)}
                  onOKButton={(e) => {
                    e.stopPropagation();
                    triggerItem(item);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!e.repeat) triggerItem(item);
                    }
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", flexShrink: 0 }}>
                    {item.icon}
                  </span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {item.label}
                  </span>
                </Focusable>
              </React.Fragment>
            );
          })}
        </Focusable>
      </DialogBody>
    </ModalRoot>
  );
};
