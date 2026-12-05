import { useEffect, useState } from "preact/hooks";
import { isPenColor, PEN_COLORS, PEN_DEFAULT, PEN_NAME, type Tool } from "../../desk.js";
import type { PenColor } from "../../types.js";
import { Icon } from "../Icon.js";
import { UndoButton } from "./UndoButton.js";

const penKey = (project: string) => `rushes.penColor.${project}`;

/** Red, 4 Dec 2026 (pen colours): the pen's colour, remembered per project in this browser; red on a first visit. */
export function usePenColor(project: string): [PenColor, (c: PenColor) => void] {
  const read = (): PenColor => {
    try {
      const v = localStorage.getItem(penKey(project));
      return isPenColor(v) ? v : PEN_DEFAULT;
    } catch {
      return PEN_DEFAULT;
    }
  };
  const [color, setColor] = useState<PenColor>(read);
  useEffect(() => setColor(read()), [project]);
  const set = (c: PenColor) => {
    setColor(c);
    try {
      localStorage.setItem(penKey(project), c);
    } catch {
      // A private window may refuse storage: the colour still changes, it just isn't remembered.
    }
  };
  return [color, set];
}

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
  /** Red, 4 Dec 2026: the pen's colour, picked from a flyout beside Draw; picking one turns Draw on. */
  pen?: { color: PenColor; onPick(c: PenColor): void };
}

const TOOLS: { tool: Tool; icon: string; tip: string; marks: boolean }[] = [
  { tool: "select", icon: "pointer", tip: "Select · V", marks: false },
  // Red, 4 Dec 2026 (round 3, the mockup's keys): M for a marker, as in Premiere; R box, T point (a thumbtack), D draw.
  { tool: "note", icon: "note", tip: "Note at the playhead · M", marks: true },
  // Red, 5 Dec 2026 (details pass): the mockup's order, Box, Point, then Range.
  { tool: "box", icon: "box", tip: "Box on the picture · R", marks: true },
  { tool: "pin", icon: "pin", tip: "Point on the picture · T", marks: true },
  { tool: "range", icon: "range", tip: "Mark a range · I and O", marks: true },
  { tool: "pen", icon: "pen", tip: "Draw on the picture · D", marks: true },
  { tool: "grab", icon: "camera", tip: "Grab this frame · G", marks: true },
];

/** §27, 5.4: the monitor's tools, down its left edge. Each runs the player's own handler for its key. */
export function ToolStrip({ active, readOnly, grabbing, onSelect, onNote, onRange, onBox, onPin, onPen, onGrab, tools, proxies, pen }: ToolStripProps) {
  const none = () => undefined;
  const run: Record<Tool, () => void> = { select: onSelect, note: onNote, range: onRange, box: onBox, pin: onPin ?? none, pen: onPen ?? none, grab: onGrab };
  return (
    <div class="tools" role="toolbar" aria-label="Tools" aria-orientation="vertical">
      {TOOLS.filter(({ tool }) => (tools ? tools.includes(tool) : (tool !== "pin" || !!onPin) && (tool !== "pen" || !!onPen))).map(({ tool, icon, tip, marks }) => {
        const button = (
          <button
            key={tool}
            type="button"
            class={`tool${tool === "pen" && pen ? ` penc pen-${pen.color}` : ""}`}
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
        );
        if (tool !== "pen" || !pen || readOnly) return button;
        // Red, 4 Dec 2026: hovering (or focusing) Draw opens three colours beside it, the one in use ringed. A colour
        // picked turns Draw on in it, so a note can say "in the green circle do this, in the blue one do that".
        return (
          <span key={tool} class="penwrap">
            {button}
            <span class="penfly" role="group" aria-label="Pen colour">
              {PEN_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  class={`pensw pen-${c}`}
                  data-tip={PEN_NAME[c]}
                  aria-label={PEN_NAME[c]}
                  aria-pressed={pen.color === c}
                  onClick={(e) => {
                    if (e.detail > 0) (e.currentTarget as HTMLElement).blur();
                    pen.onPick(c);
                  }}
                />
              ))}
            </span>
          </span>
        );
      })}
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
