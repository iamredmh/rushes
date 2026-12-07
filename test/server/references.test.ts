// §47: references. The user adds a file in pieces or a link and pins moments; the agent adds one by path, reads them
// with each file's path and figures, and writes its study. Rushes measures them with ffmpeg; the prompt names them.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STUDY_STALE_MS, parseSceneTimes, referencesLine, refsFor, shotFigures, measuredLine, cleanLink, studyPrompt, studyingNow, type Reference } from "../../src/core/references.js";
import { createApp } from "../../src/server/app.js";
import { measureReference } from "../../src/server/references.js";
import type { FfmpegRunner } from "../../src/server/proxy.js";
import { tmpProject } from "../helpers/tmp.js";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

// A fake ffmpeg: scene detection reports changes at 1.5 s and 3 s; loudness says −16.2 LUFS.
const fakeFfmpeg: FfmpegRunner = async (args, opts) => {
  if (args.some((a) => a.includes("select="))) opts?.onStdout?.(Buffer.from("frame:0 pts:45 pts_time:1.5\nlavfi.scene_score=0.6\nframe:1 pts:90 pts_time:3\n"));
  if (args.some((a) => a.includes("ebur128"))) return { code: 0, stderr: "Summary:\n  Integrated loudness:\n    I:         -16.2 LUFS\n" };
  return { code: 0, stderr: "" };
};

const ref = (over: Partial<Reference>): Reference => ({ id: "ref_aaaaaaaa", title: "A", kind: "link", file: null, link: null, films: [], addedBy: "user", addedAt: "", bytes: 0, upload: null, measuring: "none", measured: null, pins: [], study: null, studying: null, history: [], ...over });

describe("references, the pure parts", () => {
  it("reads shot starts from scene detection, dropping changes closer than a fifth of a second", () => {
    expect(parseSceneTimes("pts_time:1.5\npts_time:1.6\npts_time:3.25\n")).toEqual([0, 1.5, 3.25]);
    expect(parseSceneTimes("")).toEqual([0]);
  });

  it("figures: cuts a minute, average and shortest shot; the measured line", () => {
    expect(shotFigures([0, 1.5, 3], 6)).toEqual({ cutsPerMin: 20, avgShot: 2, shortestShot: 1.5 });
    expect(shotFigures([0], null)).toEqual({ cutsPerMin: null, avgShot: null, shortestShot: null });
    expect(measuredLine({ duration: 62.4, width: 1920, height: 1080, shots: [], cutsPerMin: 31, avgShot: 1.9, shortestShot: 0.4, lufs: -14.2 })).toBe("62.4 s · 16:9 · 31 cuts a minute · 1.9 s average shot · −14.2 LUFS");
  });

  it("a film sees its own references and the project-wide ones; the prompt line names pins and studies", () => {
    const refs = [ref({ id: "ref_a0000000", title: "Launch film", pins: [{ id: "p", t: 1, text: "whip", by: "user", at: "" }] }), ref({ id: "ref_b0000000", title: "Short", films: ["f2"], study: { by: "agent", at: "", sections: [{ head: "Pace", body: "Fast" }] } })];
    expect(refsFor(refs, "f1").map((r) => r.title)).toEqual(["Launch film"]);
    expect(refsFor(refs, "f2").length).toBe(2);
    expect(referencesLine(refsFor(refs, "f2"))).toBe("References for this film: Launch film (1 pin), Short (studied). Read them with rushes_get_references before changing pace, type or motion.");
    expect(referencesLine([])).toBe("");
  });

  it("keeps only http and https links", () => {
    expect(cleanLink("https://x.com/a")).toBe("https://x.com/a");
    expect(cleanLink("javascript:alert(1)")).toBeNull();
    expect(cleanLink("file:///etc/passwd")).toBeNull();
  });
});

async function setup(opts: { batches?: string[] } = {}) {
  const { store, root } = await tmpProject("film");
  // The desk's agent, as far as references care: the requests it is on (§47.2's study mark notes the first).
  const agentRun = opts.batches ? { status: () => ({ on: true, batches: opts.batches! }) } : undefined;
  const app = createApp(store, { refsFfmpeg: fakeFfmpeg, ...(agentRun ? { agent: agentRun as never } : {}) });
  const id = ((await (await app.request("/api/health")).json()) as { id: string }).id;
  const send = async (who: "user" | "agent", method: string, path: string, json?: unknown) => {
    const headers: Record<string, string> = json === undefined ? {} : { "content-type": "application/json" };
    if (who === "user") headers["x-rushes-project"] = id;
    const res = await app.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  };
  return { store, root, user: (m: string, p: string, j?: unknown) => send("user", m, p, j), agent: (m: string, p: string, j?: unknown) => send("agent", m, p, j) };
}

const waitMeasured = async (agent: (m: string, p: string) => Promise<{ json: any }>, id: string) => {
  for (let i = 0; i < 100; i++) {
    const r = (await agent("GET", "/api/references")).json.refs.find((x: Reference) => x.id === id);
    if (r?.measuring === "done" || r?.measuring === "failed") return r as Reference;
    await new Promise((ok) => setTimeout(ok, 20));
  }
  throw new Error("never measured");
};

describe("references over HTTP", () => {
  it("the desk sends a file in pieces; Rushes measures it; the agent reads it with its path", async () => {
    const { user, agent, root } = await setup();
    const bytes = Buffer.from("not really a video, but bytes all the same");
    const made = await user("POST", "/api/references", { name: "launch.mp4", size: bytes.length });
    expect(made.status).toBe(201);
    const id = made.json.ref.id;
    expect((await agent("POST", `/api/references/${id}/bytes`, { offset: 0, data: "" })).status).toBe(403);
    expect((await user("POST", `/api/references/${id}/bytes`, { offset: 5, data: bytes.toString("base64") })).status).toBe(409);
    expect((await user("POST", `/api/references/${id}/bytes`, { offset: 0, data: bytes.subarray(0, 10).toString("base64") })).json).toEqual({ done: false, received: 10 });
    expect((await user("POST", `/api/references/${id}/bytes`, { offset: 10, data: bytes.subarray(10).toString("base64") })).json.done).toBe(true);
    const r = await waitMeasured(agent, id);
    expect(r).toMatchObject({ title: "launch", kind: "video", file: `.rushes/references/${id}.mp4`, bytes: bytes.length, upload: null, measuring: "done" });
    expect(r.measured).toMatchObject({ shots: [0, 1.5, 3], lufs: -16.2 });
    const forAgent = (await agent("GET", "/api/references/agent")).json.refs[0];
    expect(forAgent.file).toBe(join(root, ".rushes", "references", `${id}.mp4`));
    expect(existsSync(forAgent.file)).toBe(true);
  });

  it("the agent adds a file by path and a link alone; pins, study and its history; only the user removes", async () => {
    const { user, agent, root } = await setup();
    const src = join(await mkdtemp(join(tmpdir(), "rushes-ref-")), "still.png");
    await writeFile(src, "png");
    const added = await agent("POST", "/api/references/add-file", { path: src, title: "Poster" });
    expect(added.status).toBe(201);
    expect(added.json.ref).toMatchObject({ kind: "image", addedBy: "agent" });
    expect((await agent("POST", "/api/references/add-file", { path: join(root, "nope.txt") })).status).toBe(400);
    const link = await user("POST", "/api/references", { link: "https://www.example.com/film" });
    expect(link.json.ref).toMatchObject({ kind: "link", title: "example.com" });
    expect((await user("POST", "/api/references", { link: "javascript:alert(1)" })).status).toBe(400);

    const id = link.json.ref.id;
    await user("POST", `/api/references/${id}/pins`, { t: 12.4, text: "the whip" });
    const pin = (await user("POST", `/api/references/${id}/pins`, { t: 3, text: "end card holds" })).json.pin;
    let refs = (await agent("GET", "/api/references")).json.refs;
    expect(refs.find((r: Reference) => r.id === id).pins.map((p: { t: number }) => p.t)).toEqual([3, 12.4]);
    expect((await user("DELETE", `/api/references/${id}/pins/${pin.id}`, {})).json.ref.pins.length).toBe(1);

    await agent("PUT", `/api/references/${id}/study`, { sections: [{ head: "Pace", body: "Fast." }] });
    await agent("PUT", `/api/references/${id}/study`, { sections: [{ head: "Pace", body: "Faster." }] });
    refs = (await agent("GET", "/api/references")).json.refs;
    const r = refs.find((x: Reference) => x.id === id);
    expect(r.study.sections[0].body).toBe("Faster.");
    expect(r.history[0].sections[0].body).toBe("Fast.");
    expect((await user("GET", `/api/references/${id}/study-prompt`)).json.prompt).toMatch(/rushes_study_reference.*What not to copy/s);

    expect((await agent("DELETE", `/api/references/${id}`, {})).status).toBe(403);
    expect((await user("DELETE", `/api/references/${id}`, {})).status).toBe(200);
    expect((await agent("GET", "/api/references")).json.refs.length).toBe(1);
  });

  it("Send's prompt names the film's references after the brand line", async () => {
    const { user } = await setup();
    await user("POST", "/api/references", { link: "https://example.com/a", title: "Launch film" });
    await user("POST", "/api/notes", { stage: "script", scope: "whole", text: "Tighten" });
    const prompt: string = (await user("POST", "/api/batches", {})).json.batch.prompt;
    expect(prompt.startsWith("References for this film: Launch film. Read them with rushes_get_references before changing pace, type or motion.\n\n")).toBe(true);
  });

  it("a note left with a reference beside the cut records it, titled by the server; Send's prompt says to compare (§47.6)", async () => {
    const { user } = await setup();
    const ref = (await user("POST", "/api/references", { link: "https://example.com/a", title: "Launch film" })).json.ref;
    expect((await user("POST", "/api/notes", { stage: "script", scope: "whole", text: "Too slow", beside: { ref: "rf_nope", t: 2 } })).status).toBe(400);
    const made = await user("POST", "/api/notes", { stage: "script", scope: "whole", text: "Too slow", beside: { ref: ref.id, t: 4.25 } });
    expect(made.status).toBe(201);
    expect(made.json.note.beside).toEqual({ ref: ref.id, title: "Launch film", t: 4.25 });
    const prompt: string = (await user("POST", "/api/batches", {})).json.batch.prompt;
    expect(prompt).toMatch(/Notes with `beside` were left with a reference playing beside the cut/);
  });
});

describe.skipIf(!hasFfmpeg)("measuring with the real ffmpeg", () => {
  it("a three-shot clip measures three shots, its length and shape", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rushes-measure-"));
    const clip = join(dir, "three.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:d=1", "-f", "lavfi", "-i", "color=white:s=320x180:d=1", "-f", "lavfi", "-i", "color=black:s=320x180:d=1", "-filter_complex", "[0][1][2]concat=n=3:v=1:a=0", "-pix_fmt", "yuv420p", clip]);
    const m = await measureReference(clip, "video");
    expect(m.shots.length).toBe(3);
    expect(m.width).toBe(320);
    expect(m.duration).toBeCloseTo(3, 0);
    expect(m.lufs).toBeNull();
  }, 30_000);
});

describe("a study being written (§47.2)", () => {
  it("is marked when the agent reads a reference to study it, and cleared when the study is written", async () => {
    const { user, agent } = await setup();
    const id = (await user("POST", "/api/references", { link: "https://www.example.com/film" })).json.ref.id;
    const prompt = studyPrompt((await user("GET", "/api/references")).json.refs[0]);
    expect(prompt).toContain(`passing study "${id}"`);
    expect((await agent("GET", "/api/references/agent?study=ref_nothere")).status).toBe(404);
    // Reading without `study` marks nothing.
    await agent("GET", "/api/references/agent");
    expect((await user("GET", "/api/references")).json.refs[0].studying).toBeNull();
    expect((await agent("GET", `/api/references/agent?study=${id}`)).status).toBe(200);
    const marked = (await user("GET", "/api/references")).json.refs[0] as Reference;
    expect(marked.studying).toMatchObject({ batch: null });
    expect(studyingNow(marked)).toBe(true);
    await agent("PUT", `/api/references/${id}/study`, { sections: [{ head: "Pace", body: "Quick." }] });
    const done = (await user("GET", "/api/references")).json.refs[0] as Reference;
    expect(done.studying).toBeNull();
    expect(done.study?.sections[0].head).toBe("Pace");
  });

  it("clears when the desk's turn it came in ends without a study", async () => {
    const batches = ["b_4"];
    const { store, user, agent } = await setup({ batches });
    const id = (await user("POST", "/api/references", { link: "https://www.example.com/film" })).json.ref.id;
    await agent("GET", `/api/references/agent?study=${id}`);
    expect((await user("GET", "/api/references")).json.refs[0].studying).toMatchObject({ batch: "b_4" });
    // Another request still running keeps it; b_4 ending clears it.
    const status = (on: string[]) => ({ on: true, agent: null, phase: "working", batches: on, current: { note: null, doing: null }, asks: [], lines: [], error: null, session: null, conversation: null, asked: true, permissions: "ask", always: [] });
    store.emit("agent", status(["b_4", "b_5"]));
    await new Promise((ok) => setTimeout(ok, 30));
    expect((await user("GET", "/api/references")).json.refs[0].studying).not.toBeNull();
    store.emit("agent", status(["b_5"]));
    for (let i = 0; i < 50 && (await user("GET", "/api/references")).json.refs[0].studying; i++) await new Promise((ok) => setTimeout(ok, 10));
    expect((await user("GET", "/api/references")).json.refs[0].studying).toBeNull();
  });

  it("goes stale after a quarter of an hour, so an agent that stopped leaves no dot", () => {
    const since = "2026-12-07T10:00:00.000Z";
    const t = Date.parse(since);
    expect(studyingNow({ studying: { since, batch: null } }, t + 60_000)).toBe(true);
    expect(studyingNow({ studying: { since, batch: null } }, t + STUDY_STALE_MS)).toBe(false);
    expect(studyingNow({ studying: null }, t)).toBe(false);
  });
});
