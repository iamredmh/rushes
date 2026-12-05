// §40: Share, in the top bar. Makes a link to the film's newest cut through Rushes Cloud, copies it, and lists the
// film's live links with Add (the newest cut), Copy link and Turn off. Shown only when this desk has Rushes Cloud (GET /api/shares says available).
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../../api.js";
import type { Video } from "../../types.js";
import { Icon } from "../Icon.js";
import { useDismiss } from "../useDismiss.js";
import { approvedLabel, planLine, untilLabel, type SharePlan } from "./shareLabels.js";

export interface Share {
  id: string;
  url: string;
  film: string;
  version: string;
  versionLabel: string;
  createdAt?: string;
  approvals?: { name: string; version: string; at: string }[];
  expiresAt: string | null;
  closed: "expired" | "revoked" | null;
}

export interface ShareMenuProps {
  video: Video | undefined;
  toast(message: string): void;
  /** Task T (design package): show Share even before sharing is set up (Theatre's chip); it then says how. */
  always?: boolean;
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Live links shown before "Show N more": the newest first. */
const SHOWN = 3;

export function ShareMenu({ video, toast, always = false }: ShareMenuProps) {
  const [available, setAvailable] = useState(false);
  const [shares, setShares] = useState<Share[]>([]);
  const [plan, setPlan] = useState<SharePlan | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [allLinks, setAllLinks] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = (focusButton: boolean) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  };
  useDismiss(open, wrap, close);

  const load = async () => {
    if (!video) return;
    try {
      const r = await api.get<{ available: boolean; shares: Share[]; plan?: SharePlan | null }>(`/api/shares?video=${encodeURIComponent(video.id)}`);
      setAvailable(r.available);
      setShares(r.shares);
      setPlan(r.plan ?? null);
      setError(null);
    } catch (e) {
      // Sharing is set up but the cloud didn't answer: keep the button, say why inside.
      setAvailable(true);
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void load();
  }, [video?.id]);

  // Task T (design package): Theatre keeps its Share chip, as the mockup does, even before sharing is set up; it then
  // says how to set it up instead of making a link.
  if (!video || (!available && !always)) return null;
  const newest = video.versions.at(-1);
  const live = shares.filter((s) => !s.closed);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { share } = await api.post<{ share: Share }>("/api/shares", { video: video.id });
      await load();
      toast((await copy(share.url)) ? `Link to ${share.versionLabel} copied` : "Link made. Copy it from the list.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const sendNewest = async (s: Share) => {
    try {
      await api.post(`/api/shares/${s.id}/cuts`, { video: video.id });
      toast(`Cut ${newest!.id} is on the link. Guests see it first.`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const revoke = async (s: Share) => {
    try {
      await api.post(`/api/shares/${s.id}/revoke`, {});
      toast(`Link to ${s.versionLabel} turned off`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <span class="mwrap sharemenu" ref={wrap}>
      <button ref={button} type="button" class="sharebtn" aria-haspopup="dialog" aria-expanded={open} aria-label="Share" data-tip="Share" onClick={() => (open ? close(false) : (setOpen(true), void load()))}>
        <Icon name="share" />
        {/* Red, 5 Dec 2026: under 1200 px the word goes and the icon stays, with its hover name, so the bar stays one line. */}
        <span class="sharelbl">Share</span>
      </button>
      {open && (
        <div class="dmenu sharepop" role="dialog" aria-label={`Share ${video.name}`} onKeyDown={(e) => e.key === "Escape" && close(true)}>
          <div class="sp-head">
            <b dir="auto">Share {video.name}</b>
            <p>Anyone with the link can watch the cut and leave notes. Their notes come here.</p>
          </div>
          {plan && <p class="sp-plan">{planLine(plan)}</p>}
          {!available ? (
            <p class="sp-none">Sharing isn't set up on this desk yet. It needs Rushes Cloud: start Rushes with RUSHES_CLOUD set to its address.</p>
          ) : newest ? (
            <button type="button" class="btn primary sp-make" disabled={busy} onClick={() => void create()}>
              <Icon name="copy" />
              {busy ? "Making the link…" : `Copy a link to Cut ${newest.id}`}
            </button>
          ) : (
            <p class="sp-none">This film has no cut to share yet.</p>
          )}
          {error && <p class="sp-err" role="alert">{error}</p>}
          {live.length > 0 && (
            <>
              <hr />
              <div class="hd">Live links</div>
              {(allLinks ? live : live.slice(0, SHOWN)).map((s) => (
                <div class="sp-row" key={s.id}>
                  <span class="sp-v">{s.versionLabel}</span>
                  {approvedLabel(s.version, s.approvals) ? (
                    // An earlier cut's approval is said plainly, without the approved colour: the cut showing now isn't approved.
                    <span class={`sp-until${approvedLabel(s.version, s.approvals)!.startsWith("Approved") ? " sp-approved" : ""}`} data-tip={untilLabel(s.createdAt, s.expiresAt)}>
                      {approvedLabel(s.version, s.approvals)}
                    </span>
                  ) : (
                    <span class="sp-until">{untilLabel(s.createdAt, s.expiresAt)}</span>
                  )}
                  <span class="sp-acts">
                    {/* Adds the film's newest cut to this link: the guest sees it on the same link. */}
                    {newest && s.version !== newest.id && (
                      <button type="button" class="sp-act sp-send" aria-label={`Add Cut ${newest.id} to this link`} data-tip="Your guest sees it on the same link" onClick={() => void sendNewest(s)}>
                        Add Cut {newest.id}
                      </button>
                    )}
                    <button type="button" class="sp-act" aria-label={`Copy link to ${s.versionLabel}`} data-tip="Copy the link again" onClick={() => void copy(s.url).then((ok) => toast(ok ? "Link copied" : s.url))}>
                      <Icon name="copy" />
                      Copy link
                    </button>
                    <button type="button" class="sp-act" aria-label={`Turn off the link to ${s.versionLabel}`} data-tip="The link stops working for everyone" onClick={() => void revoke(s)}>
                      Turn off
                    </button>
                  </span>
                </div>
              ))}
              {live.length > SHOWN && (
                <button type="button" class="sp-more" onClick={() => setAllLinks(!allLinks)}>
                  {allLinks ? "Show fewer" : `Show ${live.length - SHOWN} more`}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </span>
  );
}
