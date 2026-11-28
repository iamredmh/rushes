import { afterEach, describe, expect, it } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { join } from "node:path";
import { tmpProject } from "../helpers/tmp.js";
import { createApp } from "../../src/server/app.js";
import { addVersion } from "../../src/core/project.js";
import { cloudBase } from "../../src/server/shares.js";

// §40: the desk asks Rushes Cloud for share links. A stand-in cloud records what it was asked.
interface Seen { method: string; path: string; body: any; origin?: string }
let cloud: Server | null = null;
afterEach(() => new Promise<void>((r) => (cloud ? cloud.close(() => r()) : r())));

async function fakeCloud(reply: (req: Seen) => [number, unknown]): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  cloud = createServer(async (req: IncomingMessage, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const s: Seen = { method: req.method!, path: req.url!, body: raw ? JSON.parse(raw) : null, origin: req.headers.origin as string | undefined };
    seen.push(s);
    const [status, body] = reply(s);
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((r) => cloud!.listen(0, "127.0.0.1", () => r()));
  const { port } = cloud.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, seen };
}

async function setup(cloudUrl?: string, withCut = true) {
  const { root, store } = await tmpProject("share-links");
  if (withCut) await store.update("project", (p) => {
    addVersion(p, { video: "Hero", file: "renders/hero_v1.mp4", duration: 12, fps: 25 });
    addVersion(p, { video: "Hero", file: "renders/hero_v2.mp4", duration: 12, fps: 25 });
  });
  else await store.update("project", (p) => { p.videos = []; });
  const app = createApp(store, { cloud: cloudUrl });
  const call = (method: string, path: string, json?: unknown) =>
    app.request(`http://127.0.0.1:4731${path}`, { method, headers: { host: "127.0.0.1:4731", ...(json !== undefined ? { "content-type": "application/json" } : {}) }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { root, store, call };
}

const SHARE = { id: "a".repeat(32), url: "http://127.0.0.1:4730/s/" + "a".repeat(32), film: "hero", version: "v2", versionLabel: "Cut v2", expiresAt: "2026-12-28T00:00:00.000Z", revokedAt: null, closed: null };

describe("share links (§40)", () => {
  it("says sharing is off when no cloud is set, and refuses to make a link", async () => {
    const { call } = await setup(undefined);
    expect(await (await call("GET", "/api/shares?video=hero")).json()).toEqual({ available: false, shares: [] });
    const res = await call("POST", "/api/shares", { video: "hero" });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("cloud");
  });

  it("asks the cloud for a link to the film's newest cut, with its file inside the project and this desk's address", async () => {
    const c = await fakeCloud(() => [201, SHARE]);
    const { root, call } = await setup(c.url);
    const res = await call("POST", "/api/shares", { video: "Hero" });
    expect(res.status).toBe(201);
    expect((await res.json()).share.url).toBe(SHARE.url);
    expect(c.seen[0]).toMatchObject({ method: "POST", path: "/api/shares" });
    expect(c.seen[0].body).toMatchObject({ deskUrl: "http://127.0.0.1:4731", film: "hero", filmName: "Hero", version: "v2", versionLabel: "Cut v2", file: join(root, "renders/hero_v2.mp4"), duration: 12, fps: 25 });
    expect(c.seen[0].origin).toBeUndefined();
  });

  it("shares a named cut, and refuses a cut or film that isn't there", async () => {
    const c = await fakeCloud(() => [201, SHARE]);
    const { call } = await setup(c.url);
    expect((await call("POST", "/api/shares", { video: "hero", version: "v1" })).status).toBe(201);
    expect(c.seen[0].body.version).toBe("v1");
    expect((await call("POST", "/api/shares", { video: "hero", version: "v9" })).status).toBe(400);
    expect((await call("POST", "/api/shares", { video: "nope" })).status).toBe(404);
    expect((await call("POST", "/api/shares", {})).status).toBe(400);
    expect(c.seen).toHaveLength(1);
  });

  it("lists this desk's links for a film", async () => {
    const c = await fakeCloud(() => [200, { shares: [SHARE] }]);
    const { call } = await setup(c.url);
    const body = await (await call("GET", "/api/shares?video=hero")).json();
    expect(body).toMatchObject({ available: true, shares: [SHARE] });
    const q = new URL(c.seen[0].path, "http://x").searchParams;
    expect(q.get("desk")).toBe("http://127.0.0.1:4731");
    expect(q.get("film")).toBe("hero");
    expect(q.has("project")).toBe(true);
  });

  it("turns a link off through the cloud, and refuses something that isn't a share id", async () => {
    const c = await fakeCloud(() => [200, { share: { ...SHARE, revokedAt: "now", closed: "revoked" } }]);
    const { call } = await setup(c.url);
    expect((await call("POST", `/api/shares/${"a".repeat(32)}/revoke`, {})).status).toBe(200);
    expect(c.seen[0].path).toBe(`/api/shares/${"a".repeat(32)}/revoke`);
    expect((await call("POST", "/api/shares/..%2F..%2Fetc/revoke", {})).status).toBe(400);
    expect(c.seen).toHaveLength(1);
  });

  it("passes on the cloud's reason when it refuses, and says plainly when it isn't answering", async () => {
    const c = await fakeCloud(() => [400, { error: "Only cuts inside a Rushes project can be shared." }]);
    const { call } = await setup(c.url);
    const refused = await call("POST", "/api/shares", { video: "hero" });
    expect(refused.status).toBe(400);
    expect((await refused.json()).message).toBe("Only cuts inside a Rushes project can be shared.");
    const down = await setup("http://127.0.0.1:9");
    const res = await down.call("POST", "/api/shares", { video: "hero" });
    expect(res.status).toBe(502);
    expect((await res.json()).message).toMatch(/isn't answering/);
  });

  it("refuses a link made from another website, before asking the cloud", async () => {
    const c = await fakeCloud(() => [201, SHARE]);
    const { store } = await setup(c.url);
    const app = createApp(store, { cloud: c.url });
    const res = await app.request("http://127.0.0.1:4731/api/shares", { method: "POST", headers: { host: "127.0.0.1:4731", origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify({ video: "hero" }) });
    expect(res.status).toBe(403);
    const plain = await app.request("http://127.0.0.1:4731/api/shares", { method: "POST", headers: { host: "127.0.0.1:4731", "content-type": "text/plain" }, body: JSON.stringify({ video: "hero" }) });
    expect(plain.status).toBe(415);
    expect(c.seen).toHaveLength(0);
  });

  it("takes only an http(s) cloud address", () => {
    expect(cloudBase("http://127.0.0.1:4730/some/path")).toBe("http://127.0.0.1:4730");
    expect(cloudBase("file:///etc")).toBeNull();
    expect(cloudBase("not a url")).toBeNull();
    expect(cloudBase(undefined)).toBeNull();
  });
});


describe("the next cut on the same link (§40.4)", () => {
  it("sends the film's newest cut to an existing link", async () => {
    const c = await fakeCloud(() => [201, { ...SHARE, version: "v2" }]);
    const { root, call } = await setup(c.url);
    const res = await call("POST", `/api/shares/${"a".repeat(32)}/cuts`, { video: "hero" });
    expect(res.status).toBe(201);
    expect(c.seen[0].path).toBe(`/api/shares/${"a".repeat(32)}/cuts`);
    expect(c.seen[0].body).toMatchObject({ version: "v2", versionLabel: "Cut v2", file: join(root, "renders/hero_v2.mp4") });
  });

  it("passes on the cloud's 'already on this link' and refuses a bad id", async () => {
    const c = await fakeCloud(() => [409, { error: "Cut v2 is already on this link." }]);
    const { call } = await setup(c.url);
    const dup = await call("POST", `/api/shares/${"a".repeat(32)}/cuts`, { video: "hero" });
    expect(dup.status).toBe(409);
    expect((await dup.json()).message).toBe("Cut v2 is already on this link.");
    expect((await call("POST", "/api/shares/nope/cuts", { video: "hero" })).status).toBe(400);
  });
});
