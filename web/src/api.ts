// Talks to the Rushes server this page was served from. Every write sends JSON, as the server requires.
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** This tab's project id, parsed from the URL (`/p/<id>/`). Null on an old tab at `/` (the server redirects those). */
export function projectId(): string | null {
  const m = location.pathname.match(/\/p\/([a-z2-9]{8})\//);
  return m ? m[1] : null;
}

/** `keepalive`: the request outlives the page (a save sent as the tab is hidden or closed). */
export interface CallOptions {
  keepalive?: boolean;
  /** Extra request headers (§35.5's x-rushes-here). */
  headers?: Record<string, string>;
}

// Desk views, round 3, task N: told of every write that succeeded, so Undo (undo.ts) knows when notes changed under it.
// Red, 4 Dec 2026: with what the server answered, so a note just added can be taken back.
let afterWrite: ((method: string, path: string, answer: unknown) => void) | null = null;
export const watchWrites = (fn: (method: string, path: string, answer: unknown) => void): void => {
  afterWrite = fn;
};

async function call<T>(method: string, path: string, body?: unknown, opts: CallOptions = {}): Promise<T> {
  const id = projectId();
  const headers: Record<string, string> = { ...opts.headers };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (id) headers["x-rushes-project"] = id;
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    ...(opts.keepalive ? { keepalive: true } : {}),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(res.status, json.error ?? "error", json.message ?? `Request failed (${res.status})`);
  if (method !== "GET") afterWrite?.(method, path, json);
  return json as T;
}

export const api = {
  get: <T>(path: string) => call<T>("GET", path),
  post: <T>(path: string, body: unknown = {}, opts?: CallOptions) => call<T>("POST", path, body, opts),
  patch: <T>(path: string, body: unknown) => call<T>("PATCH", path, body),
  put: <T>(path: string, body: unknown, opts?: CallOptions) => call<T>("PUT", path, body, opts),
  del: <T>(path: string, body: unknown = {}) => call<T>("DELETE", path, body),
};

/** §27.6: makes a take the one in use for its sound on `video` (its lane's pick), or, with `variant` null, unpicks its lane. */
export function setPick(video: string | undefined, lane: string, variant: string | null): Promise<unknown> {
  return api.put("/api/picks", { video, lanes: { [lane]: variant } });
}

/** §27.6: puts a take away (hidden, never deleted) or brings it back. The server refuses to put away a take in use. */
export function putAway(lane: string, variant: string, away: boolean): Promise<unknown> {
  return api.put(`/api/variants/${encodeURIComponent(lane)}/${encodeURIComponent(variant)}/put-away`, { away });
}

/**
 * §19.5: the exact frame at `t` from a cut's original file, extracted by ffmpeg on the server, as a
 * PNG data URL ready for POST /api/grabs, with the frame number the server actually took. With
 * `format` (R12), the frame comes from that format's own file; without, from the primary.
 */
export async function originalFrame(video: string, version: string, t: number, format: string | null = null): Promise<{ frame: number | null; png: string }> {
  const id = projectId();
  const res = await fetch(`/api/videos/${encodeURIComponent(video)}/versions/${encodeURIComponent(version)}/frame?t=${t}${format ? `&format=${encodeURIComponent(format)}` : ""}`, {
    headers: id ? { "x-rushes-project": id } : {},
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw new ApiError(res.status, json.error ?? "error", json.message ?? `Request failed (${res.status})`);
  }
  const header = Number(res.headers.get("x-rushes-frame"));
  const blob = await res.blob();
  const png = await new Promise<string>((ok, fail) => {
    const reader = new FileReader();
    reader.onload = () => ok(reader.result as string);
    reader.onerror = () => fail(reader.error ?? new Error("Couldn't read the frame"));
    reader.readAsDataURL(blob);
  });
  return { frame: Number.isInteger(header) && header >= 0 ? header : null, png };
}

/** URL the browser can load a registered media file (or grab) from. */
export function mediaUrl(path: string): string {
  const id = projectId();
  return `/media?path=${encodeURIComponent(path)}${id ? `&project=${id}` : ""}`;
}

/** URL for this tab's change-event stream, carrying the project id where headers can't be set. */
export function eventsUrl(): string {
  const id = projectId();
  return `/api/events${id ? `?project=${id}` : ""}`;
}

/** §44: saves a Booth take (the WAV itself as the body) as a voice read in the Booth round, made for `version`. */
/** §44: saves a Booth take. `free`: read with the script only, so it isn't lined up with the picture. */
export async function boothTake(video: string, version: string, from: number, line: number | null, wav: Uint8Array, free = false): Promise<{ lane: { id: string }; variant: { id: string; name: string } }> {
  const id = projectId();
  const qs = new URLSearchParams({ video, version, from: from.toFixed(3), ...(line === null ? {} : { line: String(line) }), ...(free ? { free: "1" } : {}) });
  const res = await fetch(`/api/booth/takes?${qs}`, {
    method: "POST",
    headers: { "content-type": "audio/wav", ...(id ? { "x-rushes-project": id } : {}) },
    body: wav as BodyInit,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(res.status, json.error ?? "error", json.message ?? `Request failed (${res.status})`);
  return json;
}
