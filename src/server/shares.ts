// §40: share links. The desk asks Rushes Cloud for a link to a cut; Rushes Cloud keeps the cut and the guests' notes and
// sends those notes back here (§39). The desk keeps nothing about a share itself: it asks the cloud each time. With no
// cloud configured (`cloud` unset) every route says so and the dashboard hides Share.
import type { Hono } from "hono";
import { z } from "zod";
import { chooseFilm } from "../core/films.js";
import { RushesError, InvalidError } from "../core/errors.js";
import { fromManifestPath } from "../core/paths.js";
import type { Store } from "../core/store.js";

export interface ShareInfo {
  id: string;
  url: string;
  film: string;
  filmName: string;
  version: string;
  versionLabel: string;
  expiresAt: string | null;
  revokedAt: string | null;
  closed: "expired" | "revoked" | null;
}

const NewShareBody = z.object({ video: z.string().min(1).max(200), version: z.string().min(1).max(40).optional() });
const SHARE_ID = /^[a-f0-9]{32}$/;
const CLOUD_TIMEOUT_MS = 8000;

class CloudError extends RushesError {
  constructor(message: string, status = 502) {
    super(message, status, "cloud");
  }
}

/** The cloud's base URL, or null when sharing is off. Only http(s); anything else is treated as off. */
export function cloudBase(given: string | undefined): string | null {
  if (!given) return null;
  try {
    const u = new URL(given);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

export function registerShareRoutes(app: Hono, store: Store, cloud: string | null): void {
  const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    if (!cloud) throw new CloudError("Sharing isn't set up on this desk.", 503);
    let res: Response;
    try {
      res = await fetch(new URL(path, cloud), { ...init, headers: { "content-type": "application/json", ...init.headers }, signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS) });
    } catch {
      throw new CloudError("Rushes Cloud isn't answering. Check it's running, then try again.");
    }
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new CloudError(json.error || `Rushes Cloud said ${res.status}.`, [400, 402, 409, 410, 413, 429].includes(res.status) ? res.status : 502);
    return json as T;
  };
  // The address the browser reached this desk on: Rushes Cloud sends guests' notes back to it.
  const deskOrigin = (url: string) => new URL(url).origin;

  app.get("/api/shares", async (c) => {
    if (!cloud) return c.json({ available: false, shares: [] });
    const video = c.req.query("video");
    // A desk is its address and its project: another project later served on the same port doesn't see these links.
    const q = new URLSearchParams({ desk: deskOrigin(c.req.url), project: (await store.read("project")).id ?? "" });
    if (video) q.set("film", video);
    const { shares, plan } = await call<{ shares: ShareInfo[]; plan?: unknown }>(`/api/shares?${q}`);
    return c.json({ available: true, shares, plan: plan ?? null });
  });

  app.post("/api/shares", async (c) => {
    let b: z.infer<typeof NewShareBody>;
    try {
      b = NewShareBody.parse(await c.req.json());
    } catch (e) {
      throw new InvalidError("Request body is invalid", e instanceof z.ZodError ? e.issues : []);
    }
    const project = await store.read("project");
    const film = chooseFilm(project, b.video, "the share");
    if (!film) throw new InvalidError("There's no film to share yet.");
    const version = b.version ? film.versions.find((v) => v.id === b.version) : film.versions.at(-1);
    if (!version) throw new InvalidError(b.version ? `${film.name} has no cut ${b.version}.` : `${film.name} has no cut to share yet.`);
    const share = await call<ShareInfo>("/api/shares", {
      method: "POST",
      body: JSON.stringify({
        deskUrl: deskOrigin(c.req.url), project: project.id ?? null, film: film.id, filmName: film.name, version: version.id, versionLabel: `Cut ${version.id}`,
        file: fromManifestPath(store.root, version.file), duration: version.duration, fps: version.fps,
      }),
    });
    return c.json({ share }, 201);
  });

  // §40.4: the film's newest cut onto a link a guest already has, so they see the fixes on the same link.
  app.post("/api/shares/:id/cuts", async (c) => {
    const id = c.req.param("id");
    if (!SHARE_ID.test(id)) throw new InvalidError("That isn't a share id.");
    let b: z.infer<typeof NewShareBody>;
    try {
      b = NewShareBody.parse(await c.req.json());
    } catch (e) {
      throw new InvalidError("Request body is invalid", e instanceof z.ZodError ? e.issues : []);
    }
    const film = chooseFilm(await store.read("project"), b.video, "the share");
    const version = film && (b.version ? film.versions.find((v) => v.id === b.version) : film.versions.at(-1));
    if (!film || !version) throw new InvalidError("There's no cut to send.");
    const share = await call<ShareInfo>(`/api/shares/${id}/cuts`, {
      method: "POST",
      body: JSON.stringify({ version: version.id, versionLabel: `Cut ${version.id}`, file: fromManifestPath(store.root, version.file), duration: version.duration, fps: version.fps }),
    });
    return c.json({ share }, 201);
  });

  app.post("/api/shares/:id/revoke", async (c) => {
    const id = c.req.param("id");
    if (!SHARE_ID.test(id)) throw new InvalidError("That isn't a share id.");
    const { share } = await call<{ share: ShareInfo }>(`/api/shares/${id}/revoke`, { method: "POST", body: "{}" });
    return c.json({ share });
  });
}
