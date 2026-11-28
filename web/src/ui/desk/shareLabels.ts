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
