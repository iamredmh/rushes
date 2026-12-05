import { statusAfterEdit } from "../core/approval.js";
import { BRIEF_FILE, hashText, parseBrief, setSectionBody, setStatus, type BriefStatus } from "../core/brief.js";
import { InvalidError, RushesError } from "../core/errors.js";
import { filmPlace, type FilmPlace } from "../core/films.js";
import type { Store } from "../core/store.js";
import { RecordFile, type RecordState } from "./record.js";

// §24 step 2: brief.md is the file of record. See RecordFile for how it is kept.

export class BriefChangedError extends RushesError {
  constructor(file = BRIEF_FILE) {
    super(`${file} changed since you loaded it. Showing the file as it is now.`, 409, "brief_changed");
  }
}

export interface BriefSectionView {
  /** Position in the file: the address a save uses, with `heading` as a check. */
  index: number;
  heading: string;
  /** The agent's last version of this section. */
  current: string;
  /** The section as the file has it now. */
  yours: string;
  changed: boolean;
}

export interface BriefView {
  exists: boolean;
  title: string;
  status: BriefStatus | null;
  /** The file's fingerprint: send it back with a save to prove you saw the current file. */
  hash: string;
  sections: BriefSectionView[];
  /** How many sections differ from the agent's version. */
  changed: number;
  /**
   * Red, 4 Dec 2026 (desk views round 3): an approved brief's version and day. `approvedAt` is when the desk approved it,
   * `version` which approval that was (2: approved, reopened, approved again). Null while it is a draft, and on a brief
   * approved some other way (its file edited by hand or by the agent), which the desk never saw approved.
   */
  approvedAt: string | null;
  version: number | null;
}

export const NO_BRIEF: BriefView = { exists: false, title: "", status: null, hash: "", sections: [], changed: 0, approvedAt: null, version: null };

export class BriefService extends RecordFile {
  /** §31.3: `place` is the film's (filmPlace); left out, the root brief.md, the first film's. */
  constructor(store: Store, place: Pick<FilmPlace, "brief" | "slot"> = filmPlace({ videos: [] }, null)) {
    super(store, place.brief, "brief", () => new BriefChangedError(place.brief), place.slot);
  }

  private build(text: string | null, state: RecordState): BriefView {
    if (text === null) return NO_BRIEF;
    const hash = hashText(text);
    const yours = parseBrief(text);
    // Until Rushes has looked at the file, or when it changed before the poll noticed, the file itself is the agent's version.
    const base = state.seen !== "" && state.seen === hash ? parseBrief(state.baseline) : yours;
    const seen = new Map<string, number>();
    const sections = yours.sections.map((s, index) => {
      const n = seen.get(s.heading) ?? 0;
      seen.set(s.heading, n + 1);
      const match = base.sections.filter((b) => b.heading === s.heading)[n];
      const current = match ? match.body : s.body;
      return { index, heading: s.heading, current, yours: s.body, changed: current !== s.body };
    });
    const approvedAt = yours.status === "approved" ? (state.approvedAt ?? null) : null;
    return {
      exists: true, title: yours.title, status: yours.status, hash, sections, changed: sections.filter((s) => s.changed).length,
      approvedAt, version: approvedAt ? (state.approvals ?? null) : null,
    };
  }

  view(): Promise<BriefView> {
    return this.run(async () => this.build(await this.readText(), await this.state()));
  }

  /** Saves one section. A change to an approved brief's words reopens it: the status line goes back to draft. */
  setSection(index: number, heading: string, text: string, expectHash: string): Promise<BriefView> {
    return this.run(async () => {
      const prev = await this.current(expectHash);
      let next: string;
      try {
        next = setSectionBody(prev, index, heading, text);
      } catch (e) {
        throw new InvalidError((e as Error).message);
      }
      // approval.ts: an approved brief reopens when a section's words change, not on a save of the same words.
      const was = parseBrief(next).status;
      const reopened = was === "approved" && statusAfterEdit(was, { wordsChanged: next !== prev }) === "draft";
      if (reopened) next = setStatus(next, "draft");
      if (next !== prev) await this.write(prev, next);
      if (reopened) await this.stamp(false);
      return this.build(next, await this.state());
    });
  }

  /** Approves or reopens the brief by setting its status line. Only the dashboard calls this. */
  setStatus(status: BriefStatus, expectHash: string): Promise<BriefView> {
    return this.run(async () => {
      const prev = await this.current(expectHash);
      const next = setStatus(prev, status);
      if (next !== prev) await this.write(prev, next);
      // An approval is dated and counted when the desk makes it; an approved file with no date (approved by hand) gets one.
      if (status === "approved" && (parseBrief(prev).status !== "approved" || !(await this.state()).approvedAt)) await this.stamp(true);
      else if (status === "draft") await this.stamp(false);
      return this.build(next, await this.state());
    });
  }

  /** Notices outside changes, as every record does; a brief that is no longer approved there loses its approval's day. */
  override sync(): Promise<void> {
    return super.sync().then(() =>
      this.run(async () => {
        if (!(await this.state()).approvedAt) return;
        const text = await this.readText();
        if (text === null || parseBrief(text).status !== "approved") await this.stamp(false);
      }),
    );
  }

  /** Records an approval (its day, and one more in the count), or clears the day when the brief reopens. */
  private async stamp(approved: boolean, now = new Date()): Promise<void> {
    if (!approved && !(await this.state()).approvedAt) return;
    await this.store.update(this.key, (d) => {
      const o = this.own(d);
      if (approved) {
        o.approvals = (o.approvals ?? 0) + 1;
        o.approvedAt = now.toISOString();
      } else o.approvedAt = null;
    });
  }
}
