// §42.3 Live preview over HTTP: the agent points a film at its HTML page; /live serves that page sandboxed, with the
// seek bridge added, and the files beside it, and nothing outside its folder. Notes made on Live move to the next cut.
import { execFileSync } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tmpProject } from "../helpers/tmp.js";
import { createApp } from "../../src/server/app.js";
import { withLiveBridge } from "../../src/server/live.js";

const hasBin = (bin: string) => {
  try {
    execFileSync(bin, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const HAS_FFMPEG = hasBin("ffmpeg") && hasBin("ffprobe");

async function setup() {
  const { root, store } = await tmpProject("lumen");
  await mkdir(join(root, "page", "img"), { recursive: true });
  await mkdir(join(root, "renders"), { recursive: true });
  await writeFile(join(root, "page", "index.html"), "<!doctype html><html><body><h1>Calling Sana</h1></body></html>");
  await writeFile(join(root, "page", "app.js"), "window.rushesSeek = (t) => t;");
  await writeFile(join(root, "secret.txt"), "not for the page");
  const app = createApp(store, {});
  const call = async (method: string, path: string, json?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, { method, headers: { ...(json === undefined ? {} : { "content-type": "application/json" }), ...headers }, body: json === undefined ? undefined : JSON.stringify(json) });
    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    return { status: res.status, headers: res.headers, text, json: parsed };
  };
  const film = async () => {
    await store.update("project", (p) => {
      p.videos.push({ id: "call", name: "Make a call", versions: [{ id: "v1", file: "renders/v1.mp4", duration: 2, fps: 30, addedAt: "2026-12-01T10:00:00.000Z", note: "", label: "", shots: [], proxies: {}, width: 1280, height: 720, formats: [] }], lockedVersion: null } as any);
    });
  };
  return { root, store, call, film };
}

describe("§42.3 Live preview", () => {
  it("the agent sets a film's page; the project and Activity say so", async () => {
    const { store, call, film } = await setup();
    await film();
    const r = await call("POST", "/api/videos/call/live", { page: "page/index.html", label: "Calling Sana on top" });
    expect(r.status).toBe(201);
    expect(r.json.live).toMatchObject({ page: "page/index.html", label: "Calling Sana on top" });
    expect((await store.read("project")).videos[0].live).toMatchObject({ page: "page/index.html" });
    const log = (await call("GET", "/api/log")).json.entries.map((e: { text: string }) => e.text);
    expect(log).toContain("Live preview of Make a call updated: Calling Sana on top");
  });

  it("refuses a page that isn't HTML, isn't there, or is outside the project", async () => {
    const { call, film } = await setup();
    await film();
    expect((await call("POST", "/api/videos/call/live", { page: "page/app.js" })).status).toBe(400);
    expect((await call("POST", "/api/videos/call/live", { page: "page/missing.html" })).status).toBe(404);
    expect((await call("POST", "/api/videos/call/live", { page: "../elsewhere/index.html" })).status).toBeGreaterThanOrEqual(400);
    expect((await call("POST", "/api/videos/nope/live", { page: "page/index.html" })).status).toBe(404);
  });

  it("serves the page sandboxed with the bridge, the files beside it, and nothing outside its folder", async () => {
    const { root, call, film } = await setup();
    await film();
    await call("POST", "/api/videos/call/live", { page: "page/index.html" });
    const page = await call("GET", "/live/call/?at=1");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toBe("sandbox allow-scripts");
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.text).toContain("<h1>Calling Sana</h1>");
    expect(page.text).toContain("data-rushes-live");
    expect(page.text.indexOf("data-rushes-live")).toBeLessThan(page.text.indexOf("</body>"));
    // 0.23.2: the page is moved through rushesSeek or the HyperFrames player, and nothing else is guessed at.
    expect(page.text).toContain("window.rushesSeek");
    expect(page.text).toContain("window.__player.seek");
    expect(page.text).not.toContain("__hf");
    expect(page.text).not.toContain("__timelines");
    const js = await call("GET", "/live/call/app.js");
    expect(js.status).toBe(200);
    expect(js.text).toContain("rushesSeek");
    expect(js.headers.get("content-security-policy")).toBe("sandbox allow-scripts");
    expect((await call("GET", "/live/call/../secret.txt")).status).toBe(404);
    expect((await call("GET", "/live/call/%2e%2e/secret.txt")).status).toBe(404);
    expect((await call("GET", "/live/call/..%2fsecret.txt")).status).toBe(404);
    // A link out of the folder is not followed.
    await symlink(join(root, "secret.txt"), join(root, "page", "img", "leak.txt"));
    expect((await call("GET", "/live/call/img/leak.txt")).status).toBe(404);
    // A sandboxed page's own loads arrive cross-site and are still served; nothing else of the desk is.
    expect((await call("GET", "/live/call/app.js", undefined, { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", origin: "null" })).status).toBe(200);
    expect((await call("GET", "/api/state", undefined, { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", origin: "null" })).status).toBe(403);
    expect((await call("POST", "/api/rules", { text: "x" }, { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors", origin: "null" })).status).toBe(403);
  });

  it("a film with no Live page has none to serve; clearing it removes it", async () => {
    const { store, call, film } = await setup();
    await film();
    expect((await call("GET", "/live/call/")).status).toBe(404);
    await call("POST", "/api/videos/call/live", { page: "page/index.html" });
    expect((await call("DELETE", "/api/videos/call/live", {})).status).toBe(200);
    expect((await store.read("project")).videos[0].live).toBeUndefined();
  });

  it("the bridge goes at the start of <head>, so a stylesheet's failure is heard", () => {
    expect(withLiveBridge("<html><head><link rel=stylesheet href=x.css></head><body></body></html>")).toMatch(/^<html><head><script data-rushes-live>/);
    expect(withLiveBridge('<!doctype html><HTML lang="en"><HEAD data-x="1"><title>t</title></HEAD>')).toMatch(/^<!doctype html><HTML lang="en"><HEAD data-x="1"><script data-rushes-live>/);
    expect(withLiveBridge('<html lang="en"><body><img src=x.png></body></html>')).toMatch(/^<html lang="en"><script data-rushes-live>[\s\S]*<\/script><body>/);
    expect(withLiveBridge("<p>no head</p>")).toMatch(/^<script data-rushes-live>/);
    expect(withLiveBridge("<p>no head</p>")).toMatch(/<\/script><p>no head<\/p>$/);
  });

  it("the bridge counts files that failed to load, and mutes the page", () => {
    const b = withLiveBridge("<p>x</p>");
    expect(b).toContain('"live-missing"');
    expect(b).toContain('addEventListener("error"');
    expect(b).toContain("loadingerror");
    expect(b).toContain("AudioContext");
    expect(b).toContain("webkitAudioContext");
    expect(b).toContain("muted");
  });

  it.skipIf(!HAS_FFMPEG)("notes made on Live move to the cut that renders it and get its marked frame; the rest stay", async () => {
    const { root, store, call } = await setup();
    const make = (name: string) => execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:size=320x180:rate=30:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(root, "renders", name)]);
    make("v1.mp4");
    make("v2.mp4");
    await call("POST", "/api/versions", { video: "Call", file: "renders/v1.mp4" });
    await call("POST", "/api/videos/call/live", { page: "page/index.html" });
    const onLive = (await call("POST", "/api/notes", { stage: "picture", video: "call", version: "v1", scope: "point", t: 1, frame: 30, text: "On live", box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, live: true })).json.note;
    const onCut = (await call("POST", "/api/notes", { stage: "picture", video: "call", version: "v1", scope: "point", t: 0.5, frame: 15, text: "On the cut" })).json.note;
    expect(onLive.live).toBe(true);
    await call("POST", "/api/versions", { video: "Call", file: "renders/v2.mp4" });
    for (let i = 0; i < 200; i++) {
      const n = (await store.read("notes")).notes.find((x) => x.id === onLive.id)!;
      if (n.markedFrame) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const notes = (await store.read("notes")).notes;
    const moved = notes.find((n) => n.id === onLive.id)!;
    expect(moved.version).toBe("v2");
    expect(moved.live).toBeUndefined();
    expect(moved.markedFrame).toBe(`.rushes/frames/${onLive.id}.png`);
    expect(notes.find((n) => n.id === onCut.id)!.version).toBe("v1");
  });
});

describe("§42.4 a final render's checks", () => {
  it.skipIf(!HAS_FFMPEG)("a cut registered with `final` keeps its checks and delivery; one without stays a preview", async () => {
    const { root, store, call } = await setup();
    execFileSync("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:size=320x180:rate=30:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(root, "renders", "v1.mp4")]);
    await writeFile(join(root, "exports.mp4"), "");
    const plain = await call("POST", "/api/versions", { video: "Call", file: "renders/v1.mp4" });
    expect(plain.json.version.final).toBeUndefined();
    const r = await call("POST", "/api/versions", {
      video: "Call", file: "renders/v1.mp4", label: "Final",
      final: { checks: [{ name: "Loudness", ok: true, detail: "-16.1 LUFS" }, { name: "End card", ok: false }], delivery: { url: "https://drive.google.com/file/d/x/view", file: join(root, "exports.mp4") } },
    });
    expect(r.status).toBe(201);
    expect(r.json.version.final).toMatchObject({
      checks: [{ name: "Loudness", ok: true, detail: "-16.1 LUFS" }, { name: "End card", ok: false, detail: "" }],
      delivery: { url: "https://drive.google.com/file/d/x/view", file: "exports.mp4" },
    });
    expect((await store.read("project")).videos[0].versions[1].final?.checks).toHaveLength(2);
    expect((await call("POST", "/api/versions", { video: "Call", file: "renders/v1.mp4", final: { checks: [] } })).status).toBe(400);
  });
});
