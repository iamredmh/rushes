import { describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpProject } from "../helpers/tmp.js";
import { createApp } from "../../src/server/app.js";
import { addVersion } from "../../src/core/project.js";
import { encodeWav } from "../../web/src/booth.js";

async function setup() {
  const { root, store } = await tmpProject("booth");
  await store.update("project", (p) => {
    addVersion(p, { video: "Hero", file: "renders/hero_v1.mp4", duration: 8 });
    addVersion(p, { video: "Hero", file: "renders/hero_v2.mp4", duration: 8 });
  });
  const app = createApp(store, {});
  const take = (qs: string, body: Uint8Array, type = "audio/wav") => app.request(`/api/booth/takes?${qs}`, { method: "POST", headers: { "content-type": type }, body: body as BodyInit });
  return { root, store, take };
}

const wav = () => encodeWav(new Float32Array(4800).fill(0.1), 48000);

describe("POST /api/booth/takes", () => {
  it("keeps a script-only take as a free read from 0:00, whatever start it was sent", async () => {
    const { take } = await setup();
    const res = await take("video=hero&version=v2&from=9&line=1&free=1", wav());
    expect(res.status).toBe(201);
    const { variant } = (await res.json()) as { variant: { madeFor: Record<string, string>; meta: Record<string, unknown> } };
    expect(variant.meta).toMatchObject({ from: 0, free: 1, line: 2 });
    expect(String(variant.meta.description)).toContain("script only");
    expect(variant.madeFor.hero).toBe("v2");
    expect((await take("video=hero&version=v2&free=yes", wav())).status).toBe(400);
  });
  it("saves the take under audio/voiceover/booth and registers it as a read in the Booth round", async () => {
    const { root, store, take } = await setup();
    const res = await take("video=hero&version=v1&from=4.5&line=2", wav());
    expect(res.status).toBe(201);
    const { lane, variant } = (await res.json()) as { lane: { id: string; stage: string; name: string }; variant: { name: string; file: string; videos: string[]; madeFor: Record<string, string>; meta: Record<string, unknown> } };
    expect(lane).toMatchObject({ id: "booth", stage: "voice", name: "Booth" });
    expect(variant.name).toBe("Take 1");
    expect(variant.file).toBe("audio/voiceover/booth/hero-take-1.wav");
    expect(variant.videos).toEqual(["hero"]);
    expect(variant.madeFor).toEqual({ hero: "v1" });
    expect(variant.meta.from).toBe(4.5);
    expect(variant.meta.length).toBe(0.1);
    expect(variant.meta.line).toBe(3);
    expect(String(variant.meta.description)).toContain("section 3");
    const saved = await readFile(join(root, variant.file));
    expect(saved.length).toBe(wav().length);
    const p = await store.read("project");
    expect(p.lanes.find((l) => l.id === "booth")?.variants).toHaveLength(1);
  });

  it("numbers the next take on", async () => {
    const { take } = await setup();
    await take("video=hero&version=v2&from=0", wav());
    const res = await take("video=hero&version=v2&from=0", wav());
    const { variant } = (await res.json()) as { variant: { name: string; file: string; meta: Record<string, unknown> } };
    expect(variant.name).toBe("Take 2");
    expect(variant.file).toBe("audio/voiceover/booth/hero-take-2.wav");
    expect(String(variant.meta.description)).toBe("Recorded in the Booth from the start, against v2");
  });

  it("refuses a body that isn't a WAV and writes nothing", async () => {
    const { root, take } = await setup();
    const res = await take("video=hero&version=v1&from=0", new TextEncoder().encode("not a wave file at all, sorry"));
    expect(res.status).toBe(400);
    expect(await readdir(join(root, "audio", "voiceover")).catch(() => [])).not.toContain("booth");
  });

  it("refuses a cut the film doesn't have", async () => {
    const { take } = await setup();
    expect((await take("video=hero&version=v9&from=0", wav())).status).toBe(404);
  });

  it("only takes audio/wav as a body type besides JSON", async () => {
    const { take } = await setup();
    expect((await take("video=hero&version=v1&from=0", wav(), "text/plain")).status).toBe(415);
  });
});
