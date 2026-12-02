import { bareReason, ensureBrowser } from "./browser.js";
import { ensureFfmpeg, needsFfmpegFetch, resolveTool, type ToolInfo, type ToolName } from "./ffmpeg.js";

/** One line of what `rushes setup` prints about a tool it makes ready. */
export interface ToolLine {
  tool: "ffmpeg" | "ffprobe" | "browser";
  text: string;
  ok: boolean;
}

/** The one-time line printed before a fetch starts. */
const gettingReady = (mb: number, what = "ffmpeg") => `Getting ${what} ready, one time, about ${mb} MB`;
const gettingBrowserReady = (mb: number) => gettingReady(mb, "a headless Chromium");

const TOOLS: ToolName[] = ["ffmpeg", "ffprobe"];

/** What a failed fetch says, with the "Couldn't download" lead only when the error doesn't already carry words of its own. */
function whyFailed(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return /^(Couldn't|Rushes)/.test(m) ? m : `Couldn't download ffmpeg: ${m}`;
}

/** Whether a fetch is allowed here: never under the test runner unless asked to, never when switched off. */
export function fetchAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.RUSHES_FETCH_TOOLS === "0") return false;
  if (env.NODE_ENV === "test" && env.RUSHES_FETCH_TOOLS !== "1") return false;
  return true;
}

/**
 * `rushes setup`: gets ffmpeg and ffprobe ready, fetching Rushes' own pair when the search path has no good one, and
 * says where each came from. A tool that was fine already keeps its line even when the other one's fetch fails.
 */
export async function setupTools(
  o: { ffmpeg?: typeof ensureFfmpeg; browser?: typeof ensureBrowser; say?: (line: string) => void } = {},
): Promise<ToolLine[]> {
  const ensure = o.ffmpeg ?? ensureFfmpeg;
  const before = await Promise.all(TOOLS.map(resolveTool));
  let after: ToolInfo[] | null = null;
  let error = "";
  try {
    after = await ensure({ onStart: (mb) => o.say?.(gettingReady(mb)) });
  } catch (e) {
    error = (e as Error).message;
  }
  const lines = TOOLS.map((tool, i): ToolLine => {
    const was = before[i]!;
    if (was.source === "path") return { tool, ok: true, text: `${tool}: on the search path` };
    if (was.source === "rushes") return { tool, ok: true, text: `${tool}: Rushes' own copy, ready` };
    const now = after?.find((x) => x.tool === tool);
    if (now?.source === "path") return { tool, ok: true, text: `${tool}: on the search path` };
    if (now?.source === "rushes") return { tool, ok: true, text: `${tool}: fetched Rushes' own copy` };
    return { tool, ok: false, text: `${tool}: couldn't fetch Rushes' own copy: ${error || "it is still missing"}` };
  });
  lines.push(await setupBrowser(o.browser ?? ensureBrowser, o.say));
  return lines;
}

/** The browser's line: an installed Chrome or Edge, Rushes' own headless Chromium (fetched now when there is none), or why not. */
async function setupBrowser(ensure: typeof ensureBrowser, say?: (line: string) => void): Promise<ToolLine> {
  let fetched = false;
  try {
    const now = await ensure({ onStart: (mb) => { fetched = true; say?.(gettingBrowserReady(mb)); } });
    if (now.source === "chrome" || now.source === "msedge") return { tool: "browser", ok: true, text: `browser: ${now.name}` };
    if (now.source === "rushes") return { tool: "browser", ok: true, text: fetched ? "browser: fetched a headless Chromium" : "browser: Rushes' own headless Chromium, ready" };
    return { tool: "browser", ok: false, text: "browser: couldn't fetch a headless Chromium: it is still missing" };
  } catch (e) {
    return { tool: "browser", ok: false, text: `browser: couldn't fetch a headless Chromium: ${bareReason((e as Error).message)}` };
  }
}

/**
 * The desk's start: fetches Rushes' own ffmpeg and ffprobe in the background when the search path has no good pair.
 * Never throws; `onFetched` runs only when this call actually fetched, so open tabs can read the state again.
 */
export async function prepareTools(
  o: { env?: NodeJS.ProcessEnv; onFetched?: () => void; log?: (line: string) => void; ffmpeg?: typeof ensureFfmpeg; browser?: typeof ensureBrowser } = {},
): Promise<void> {
  if (!fetchAllowed(o.env ?? process.env)) return;
  const log = (line: string) => {
    try {
      (o.log ?? ((l) => console.error(l)))(line);
    } catch {
      /* a logger that throws is no reason to stop the desk */
    }
  };
  // ffmpeg first, then the browser; one failing never stops the other.
  try {
    let fetched = false;
    await (o.ffmpeg ?? ensureFfmpeg)({ onStart: () => { fetched = true; } });
    if (fetched) o.onFetched?.();
  } catch (e) {
    log(`Rushes: ${whyFailed(e)}`);
  }
  try {
    await (o.browser ?? ensureBrowser)();
  } catch (e) {
    log(`Rushes: ${/^(Couldn't|Rushes)/.test((e as Error).message) ? (e as Error).message : `Couldn't download a headless Chromium: ${(e as Error).message}`}`);
  }
}

/**
 * For a command that needs ffmpeg now (`demo`, `balance`): fetches Rushes' own copy first when there is no good one,
 * saying so on `say`. Resolves to the reason it couldn't, or null when it is ready (or a fetch isn't allowed here).
 */
export async function readyFfmpeg(say: (line: string) => void, o: { env?: NodeJS.ProcessEnv; ffmpeg?: typeof ensureFfmpeg } = {}): Promise<string | null> {
  if (!fetchAllowed(o.env ?? process.env)) return null;
  try {
    const { needed, mb } = await needsFfmpegFetch();
    if (!needed) return null;
    say(gettingReady(mb));
    await (o.ffmpeg ?? ensureFfmpeg)();
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}
