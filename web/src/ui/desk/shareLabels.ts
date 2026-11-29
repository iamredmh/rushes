// §40: words for a share link's row. Kept apart from ShareMenu.tsx so it can be tested without a renderer.

/** "28 Dec", or "28 Dec 2027" when it isn't this year. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

/** "Made 28 Nov, until 28 Dec": which link is which, when several point at one cut. */
export function untilLabel(made: string | undefined, until: string | null, now = new Date()): string {
  const end = until ? `until ${dayLabel(until, now)}` : "no end date";
  return made ? `Made ${dayLabel(made, now)}, ${end}` : end[0].toUpperCase() + end.slice(1);
}

/** What Rushes Cloud says about the plan in force (GET /api/shares → plan). */
export interface SharePlan {
  /** The plan's key: "free", "pro". */
  plan?: string;
  name: string;
  trial: boolean;
  trialEndsAt: string | null;
  limits: { liveLinks: number | null; days: number; cutMinutes: number; storageBytes: number };
  usage: { liveLinks: number; bytes: number };
}

/** "15 MB" under a gigabyte, "1.3 GB" under ten, "20 GB" above. */
export const gb = (b: number) => (b < 1024 ** 3 ? `${Math.max(b > 0 ? 1 : 0, Math.round(b / 1024 ** 2))} MB` : `${(b / 1024 ** 3).toFixed(b < 10 * 1024 ** 3 ? 1 : 0)} GB`);

/** Days of Pro that the first link on a free account starts (Rushes Cloud's TRIAL_DAYS). */
export const TRIAL_DAYS = 14;

/**
 * "Pro trial, 12 days left · 1.2 of 20 GB used" or "Free · 1 live link, each lasts 7 days". On a free account whose
 * trial never started, the first link starts it, so the line says that rather than the free limits.
 */
export function planLine(p: SharePlan, now = Date.now()): string {
  if ((p.plan ?? p.name.toLowerCase()) === "free" && !p.trial && !p.trialEndsAt) return `Your first link starts a ${TRIAL_DAYS}-day Pro trial`;
  if (p.trial && p.trialEndsAt) {
    const days = Math.max(1, Math.ceil((Date.parse(p.trialEndsAt) - now) / 864e5));
    return `${p.name} trial, ${days} day${days === 1 ? "" : "s"} left · ${gb(p.usage.bytes)} of ${gb(p.limits.storageBytes)} used`;
  }
  if (p.limits.liveLinks !== null) return `${p.name} · ${p.limits.liveLinks} live link${p.limits.liveLinks === 1 ? "" : "s"}, each lasts ${p.limits.days} days`;
  return `${p.name} · ${gb(p.usage.bytes)} of ${gb(p.limits.storageBytes)} used`;
}

/** "Sam", "Sam and Jo", "Sam, Jo and Ana". */
const nameList = (names: string[]) => (names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/**
 * Who signed off a link's cuts, from the guests' approvals. The cut the link shows now: "Approved by Sam" or "Approved by
 * Sam and Jo". When no one has approved that cut yet but an earlier cut on the link was approved, that is said with its
 * cut, so it's never read as approving the new one: "Cut v1 approved by Sam".
 */
export function approvedLabel(version: string, approvals: { name: string; version: string }[] | undefined): string | null {
  const all = approvals ?? [];
  const names = (v: string) => [...new Set(all.filter((a) => a.version === v).map((a) => a.name))];
  const now = names(version);
  if (now.length) return `Approved by ${nameList(now)}`;
  // The newest earlier cut someone approved: approvals are kept in the order they came.
  const earlier = all.filter((a) => a.version !== version).at(-1)?.version;
  return earlier ? `Cut ${earlier} approved by ${nameList(names(earlier))}` : null;
}
