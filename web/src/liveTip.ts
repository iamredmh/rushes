/** §42.3: the Live toggle's tip: says on or off, what is on screen, and what a click does. */
export function liveTip(on: boolean, ahead: boolean, newest: string, problem: string | null): string {
  if (problem) return problem;
  if (on) return ahead ? `Live is on: showing the page, newer than ${newest} (its render is coming). Click to turn off` : "Live is on: showing the page, not the render. Click to turn off";
  return ahead ? `Live is off: showing the render. The page is newer than ${newest}. Click to turn on` : "Live is off: showing the render. Click to show the page";
}
