import React, { useState } from "react";
import {
  DialogBody,
  DialogButton,
  DialogButtonPrimary,
  DialogFooter,
  DialogHeader,
  Focusable,
  ModalRoot,
  TextField,
} from "@decky/ui";
import { T } from "../i18n";

export interface RenameTarget {
  path: string;
  filename: string;
}

interface Props {
  item: RenameTarget;
  onRename: (path: string, newName: string) => Promise<void>;
  closeModal?: () => void;
}

function splitName(filename: string): { stem: string; ext: string } {
  const dot = filename.lastIndexOf(".");
  if (dot > 0) {
    return { stem: filename.slice(0, dot), ext: filename.slice(dot) };
  }
  return { stem: filename, ext: "" };
}

export const RenameModal: React.FC<Props> = ({ item, onRename, closeModal }) => {
  const { stem: initialStem, ext } = splitName(item.filename);
  const [name, setName] = useState(initialStem);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async () => {
    const cleaned = name.trim();
    if (!cleaned || cleaned.startsWith(".") || cleaned.includes("..") || /[<>:"/\\|?*]/.test(cleaned)) {
      setError(T.renameEmptyErr);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onRename(item.path, cleaned);
      closeModal?.();
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  };

  return (
    <ModalRoot closeModal={closeModal} onCancel={() => { if (!saving) closeModal?.(); }}>
      <DialogHeader>{T.renameTitle}</DialogHeader>
      <DialogBody>
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <TextField
            label={`${T.renameLabel}${ext ? ` (${ext})` : ""}`}
            value={name}
            placeholder={T.renamePlaceholder}
            focusOnMount
            disabled={saving}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleSubmit();
              }
            }}
          />
          {error ? (
            <div style={{ fontSize: "12px", color: "#fca5a5", wordBreak: "break-word" }}>{error}</div>
          ) : null}
        </div>
      </DialogBody>
      <DialogFooter>
        <Focusable
          flow-children="row"
          style={{ display: "flex", gap: "10px", justifyContent: "flex-end", width: "100%" }}
        >
          <DialogButton disabled={saving} onClick={() => closeModal?.()}>
            {T.renameCancel}
          </DialogButton>
          <DialogButtonPrimary disabled={saving} onClick={() => void handleSubmit()}>
            {T.renameConfirm}
          </DialogButtonPrimary>
        </Focusable>
      </DialogFooter>
    </ModalRoot>
  );
};
