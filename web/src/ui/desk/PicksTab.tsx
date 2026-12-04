// Desk views, round 3, task N (Red, 4 Dec 2026): the notes panel's Picks tab, beside Notes and Activity (look C's Picks).
// What this film's cut uses: each sound's take in use, as the Assets takes rows show it, with Open in Voice / Music /
// Effects. From the picks the desk already loads (takeGroups over the film's lanes); nothing is asked of the server.
import { SOUND_TAB } from "../../assetStatus.js";
import type { JumpTarget } from "../../changelog.js";
import type { TakeRow } from "../../desk.js";
import { metaLine } from "../../lib.js";
import { Icon, STAGE_ICONS } from "../Icon.js";

export type PickSound = "voice" | "music" | "sfx";

export interface PickRow {
  sound: PickSound;
  /** The take in use, or null while takes wait and none is picked. */
  take: TakeRow | null;
  /** How many takes the sound has on this film (a sound with none isn't listed). */
  count: number;
}

export interface PicksTabProps {
  /** The film the picks are for. */
  film: string | null;
  rows: PickRow[];
  onOpen(to: JumpTarget): void;
}

export function PicksTab({ film, rows, onOpen }: PicksTabProps) {
  const listed = rows.filter((r) => r.count > 0);
  if (listed.length === 0) return <div class="pkempty">No takes on this film yet.</div>;
  return (
    <div class="pklist" role="list" aria-label="Takes this cut uses">
      {listed.map(({ sound, take, count }) => {
        const tab = SOUND_TAB[sound];
        const to: JumpTarget = { tab: sound, ...(film ? { video: film } : {}), ...(take ? { row: `${take.lane}/${take.variant.id}` } : {}) };
        const meta = [tab, take ? metaLine(take.round, take.variant.meta) : `${count} ${count === 1 ? "take" : "takes"}`].filter(Boolean).join(" · ");
        return (
          <div key={sound} class={`pkrow ${sound}${take ? " inuse" : ""}`} role="listitem">
            <span class="pkic" aria-hidden="true"><Icon name={STAGE_ICONS[sound]} /></span>
            <div class="pkinfo">
              <div class="pkname">{take ? take.variant.name : "Nothing in use"}</div>
              <div class="pkmeta">{meta}</div>
            </div>
            <button type="button" class="btn sm pkopen" aria-label={take ? `Open in ${tab}: ${take.variant.name}` : `Open in ${tab}`} onClick={() => onOpen(to)}>
              Open in {tab}
            </button>
          </div>
        );
      })}
    </div>
  );
}
