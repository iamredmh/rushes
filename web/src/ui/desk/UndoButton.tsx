// Desk views, round 3, task N (Red, 4 Dec 2026): Undo at the foot of the tool strip, and Cmd/Ctrl+Z, take back the last change
// you made to notes in this session (undo.ts says which changes the server can put back). In a field, Cmd/Ctrl+Z is the
// field's own undo.
import { useEffect, useState } from "preact/hooks";
import { copyShortcut, typing } from "../../lib.js";
import { nextUndo, onUndoChange, undoLast } from "../../undo.js";
import { Icon } from "../Icon.js";

/** ⌘Z on Apple platforms, Ctrl+Z everywhere else. */
export const undoKeys = (platform: string): string => copyShortcut(platform).replace(/C$/, "Z");

export function UndoButton({ disabled = false }: { disabled?: boolean }) {
  const [, setTick] = useState(0);
  useEffect(() => onUndoChange(() => setTick((t) => t + 1)), []);
  const step = nextUndo();
  const keys = undoKeys(typeof navigator === "undefined" ? "" : navigator.platform);
  const off = disabled || !step;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "z" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.defaultPrevented) return;
      if (typing(e.target) || disabled || !nextUndo()) return;
      e.preventDefault();
      void undoLast();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [disabled]);
  const tip = `${step && !disabled ? step.label : "Nothing to undo"} · ${keys}`;
  return (
    <button
      type="button"
      class="tool undotool"
      data-tip={tip}
      aria-label={step && !disabled ? step.label : "Undo"}
      aria-disabled={off}
      onClick={(e) => {
        if (e.detail > 0) (e.currentTarget as HTMLElement).blur();
        if (!off) void undoLast();
      }}
    >
      <Icon name="undo" />
    </button>
  );
}
