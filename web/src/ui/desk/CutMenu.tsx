// §27, 5.2: the Cut menu. The version list (§22.8) with the lock at its foot, in place of the version button, the lock button
// and the "vN ready" chip: a cut newer than the one on screen shows as a dot on the button.
import type { Note, Video, Version } from "../../types.js";
import { VersionMenu } from "../VersionMenu.js";
import { finalTag } from "../../final.js";

export interface CutMenuProps {
  video: Video;
  /** The cut on screen. */
  shown: Version;
  /** A cut newer than the one on screen, when there is one. */
  newer: string | null;
  onPick(id: string): void;
  onToggleLock(): void;
  /** §42.4: the notes on this film, for "notes since" on a final. */
  notes?: Note[];
  /** §42.4: Final render: lock this cut and ask the agent for the final. Left out where nothing can be sent. */
  onFinal?(): void;
}

export function CutMenu({ video, shown, newer, onPick, onToggleLock, notes = [], onFinal }: CutMenuProps) {
  const locked = !!video.lockedVersion;
  return (
    <VersionMenu
      name="Cut"
      versions={video.versions}
      shown={shown}
      lockedVersion={video.lockedVersion}
      newer={newer}
      onPick={onPick}
      tag={(v) => finalTag(v, notes.filter((n) => n.version === v.id))}
      footer={(close) => (
        <>
        <button
          type="button"
          class="mi"
          disabled={!!video.shelved}
          onClick={() => {
            close(true);
            onToggleLock();
          }}
        >
          <span class="nm">{locked ? "Unlock picture" : `Lock picture at ${shown.id}`}</span>
          {locked && <span class="c">locked at {video.lockedVersion}</span>}
        </button>
        {onFinal && (
          <button
            type="button"
            class="mi"
            disabled={!!video.shelved}
            onClick={() => {
              close(true);
              onFinal();
            }}
          >
            <span class="nm">Final render</span>
            <span class="c">of {video.lockedVersion ?? shown.id}</span>
          </button>
        )}
        </>
      )}
    />
  );
}
