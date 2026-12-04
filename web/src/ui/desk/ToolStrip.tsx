import type { Tool } from "../../desk.js";
import { Icon } from "../Icon.js";
import { UndoButton } from "./UndoButton.js";

export interface ToolStripProps {
  /** The tool in use: Select, unless a note is being typed, a range marked or a box drawn. */
  active: Tool;
  /** §26: a shelved film is looked at, not marked: only Select works. */
  readOnly: boolean;
  /** A grab is being made from the original (ffmpeg): Grab shows it's busy. */
  grabbing: boolean;
  onSelect(): void;
  onNote(): void;
  onRange(): void;
  onBox(): void;
  /** Red, 4 Dec 2026: Point and Draw, where the view has them (the Timeline's picture). */
  onPin?(): void;
  onPen?(): void;
  onGrab(): void;
  /** The tools this view offers (a sound's tab has no Box or Grab). Defaults to all seven. */
  tools?: Tool[];
  /** §36.7: the Proxies on/off, below the tools. Left out where proxies don't apply (no ffmpeg, a sound's tab). */
  proxies?: { on: boolean; tip: string; onToggle(): void };
}

const TOOLS: { tool: Tool; icon: string; tip: string; marks: boolean }[] = [
  { tool: "select", icon: "pointer", tip: "Select · V", marks: false },
  // Red, 4 Dec 2026 (round 3, the mockup's keys): M for a marker, as in Premiere; R box, T point (a thumbtack), D draw.
  { tool: "note", icon: "note", tip: "Note at the playhead · M", marks: true },
  { tool: "range", icon: "range", tip: "Mark a range · I and O", marks: true },
  { tool: "box", icon: "box", tip: "Box on the picture · R", marks: true },
  { tool: "pin", icon: "pin", tip: "Point on the picture · T", marks: true },
  { tool: "pen", icon: "pen", tip: "Draw on the picture · D", marks: true },
  { tool: "grab", icon: "camera", tip: "Grab this frame · G", marks: true },
];

/** §27, 5.4: the monitor's tools, down its left edge. Each runs the player's own handler for its key. */
export function ToolStrip({ active, readOnly, grabbing, onSelect, onNote, onRange, onBox, onPin, onPen, onGrab, tools, proxies }: ToolStripProps) {
  const none = () => undefined;
  const run: Record<Tool, () => void> = { select: onSelect, note: onNote, range: onRange, box: onBox, pin: onPin ?? none, pen: onPen ?? none, grab: onGrab };
  return (
    <div class="tools" role="toolbar" aria-label="Tools" aria-orientation="vertical">
      {TOOLS.filter(({ tool }) => (tools ? tools.includes(tool) : (tool !== "pin" || !!onPin) && (tool !== "pen" || !!onPen))).map(({ tool, icon, tip, marks }) => (
        <button
          key={tool}
          type="button"
          class="tool"
          data-tip={tip}
          aria-label={tip}
          aria-pressed={active === tool}
          aria-busy={tool === "grab" ? grabbing : undefined}
          disabled={readOnly && marks}
          // A mouse click hands the keys back to the player (a key press keeps focus here); Note moves focus itself.
          onClick={(e) => {
            if (tool !== "note" && e.detail > 0) (e.currentTarget as HTMLElement).blur();
            run[tool]();
          }}
        >
          <Icon name={icon} />
        </button>
      ))}
      {/* Desk views, round 3, task N (Red, 4 Dec 2026): Undo at the foot of the strip, above Proxies. */}
      <span class="toolgap" aria-hidden="true" />
      <UndoButton disabled={readOnly} />
      {proxies && (
        <>
          {/* §36.7: two looks: active (filled, accent) and inactive (outlined). Not a tool: it changes which file plays. */}
          <button
            type="button"
            class={`tool proxytoggle${proxies.on ? " on" : ""}`}
            data-tip={`${proxies.tip} · Shift P`}
            aria-label="Proxies"
            aria-pressed={proxies.on}
            onClick={(e) => {
              if (e.detail > 0) (e.currentTarget as HTMLElement).blur();
              proxies.onToggle();
            }}
          >
            <Icon name="zap" />
          </button>
        </>
      )}
    </div>
  );
}
