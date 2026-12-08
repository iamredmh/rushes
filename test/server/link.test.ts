// §45.2-45.3: Other computers. The helper for this platform is fetched once and checked against the release's SHA-256
// list (a tampered file is thrown away); the login service's files say what they should; and, with a stand-in helper
// (e2e/fixtures/fake-link.mjs), Settings' routes turn it on, sign in, list the other computers and their desks, open
// one through a forward, forget one, and turn it off. Agents can do none of it.
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { main, type Io } from "../../src/cli/main.js";
import { createApp } from "../../src/server/app.js";
import { recordDesk } from "../../src/server/desks.js";
import { fetchHelper, helperAsset, helperBin, hostDesks, linkDir, linkFile, nodeName, resetLinkForTests, SUMS_FILE } from "../../src/server/link.js";
import { installService, removeService, serviceSpec } from "../../src/server/linkService.js";
import { READY } from "../../src/tools/cache.js";
import { tmpProject } from "../helpers/tmp.js";

const FAKE = fileURLToPath(new URL("../../e2e/fixtures/fake-link.mjs", import.meta.url));

beforeEach(() => resetLinkForTests());

describe("the helper's names", () => {
  it("one file per platform, none where there's no helper", () => {
    expect(helperAsset("darwin", "arm64")).toBe("rushes-link-darwin-arm64");
    expect(helperAsset("darwin", "x64")).toBe("rushes-link-darwin-x64");
    expect(helperAsset("win32", "x64")).toBe("rushes-link-win-x64.exe");
    expect(helperAsset("linux", "arm64")).toBe("rushes-link-linux-arm64");
    expect(helperAsset("win32", "arm64")).toBeNull();
    expect(helperAsset("linux", "ia32")).toBeNull();
    expect(helperAsset("freebsd", "x64")).toBeNull();
  });

  it("joins the account as rushes- and the computer's name, plain", () => {
    expect(nodeName("Red's Mac mini")).toBe("rushes-reds-mac-mini");
    expect(nodeName("Red\u2019s Mac mini")).toBe("rushes-reds-mac-mini");
    expect(nodeName("Café   Büro")).toBe("rushes-cafe-buro");
    expect(nodeName("!!!")).toBe("rushes-computer");
    expect(nodeName("x".repeat(80)).length).toBeLessThanOrEqual(57);
  });
});

describe("fetching the helper", () => {
  let server: Server;
  let base: string;
  let body = Buffer.from("#!/bin/sh\necho helper\n");
  let sums = "";
  beforeEach(async () => {
    server = createServer((req, res) => {
      if (req.url?.endsWith(SUMS_FILE)) return res.end(sums);
      if (req.url?.endsWith(`/${helperAsset()}`)) {
        res.setHeader("content-length", String(body.length));
        return res.end(body);
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v0`;
  });
  afterEach(() => new Promise<void>((ok) => server.close(() => ok())));

  const envFor = async () => ({ XDG_CACHE_HOME: await mkdtemp(join(tmpdir(), "rushes-link-cache-")), XDG_CONFIG_HOME: await mkdtemp(join(tmpdir(), "rushes-link-cfg-")), RUSHES_LINK_URL: base });

  it.skipIf(!helperAsset())("fetches the file the release lists, checks its SHA-256, and marks it ready last", async () => {
    body = Buffer.from("#!/bin/sh\necho helper\n");
    sums = `${"0".repeat(64)}  rushes-link-other\n${createHash("sha256").update(body).digest("hex")}  ${helperAsset()}\n`;
    const env = await envFor();
    const bin = await fetchHelper(env);
    expect(bin).toBe(helperBin(env));
    expect(await readFile(bin)).toEqual(body);
    expect(existsSync(join(bin, "..", READY))).toBe(true);
    if (process.platform !== "win32") expect(statSync(bin).mode & 0o111).not.toBe(0);
    // A second ask uses it.
    expect(await fetchHelper(env)).toBe(bin);
  });

  it.skipIf(!helperAsset())("a file that doesn't match the list is thrown away, and so is a release with no line for this platform", async () => {
    body = Buffer.from("tampered");
    sums = `${createHash("sha256").update("the real one").digest("hex")}  ${helperAsset()}\n`;
    const env = await envFor();
    await expect(fetchHelper(env)).rejects.toThrow(/didn't match the release's SHA-256/);
    expect(existsSync(helperBin(env)!)).toBe(false);
    resetLinkForTests();
    sums = `${"0".repeat(64)}  rushes-link-other\n`;
    await expect(fetchHelper(env)).rejects.toThrow(/no SHA-256 for/);
    resetLinkForTests();
    await expect(fetchHelper({ ...env, RUSHES_LINK_URL: "http://127.0.0.1:1/nowhere" })).rejects.toThrow("Couldn't get the link helper. Check you're online, then try again.");
  });
});

describe("the login service", () => {
  const o = { bin: "/Apps/Cache/rushes-link", args: ["--dir", "/Users/a & b/link", "--rushes", '["node","cli.js"]'], log: "/Users/a/link/helper.log", home: "/Users/a", env: { XDG_CONFIG_HOME: "/tmp/cfg" } };

  it("macOS: a LaunchAgent that restarts the helper only when it fails", () => {
    const s = serviceSpec({ ...o, platform: "darwin", uid: 501 })!;
    expect(s.path).toBe("/Users/a/Library/LaunchAgents/com.rushes.link.plist");
    expect(s.text).toContain("<string>/Users/a &amp; b/link</string>");
    expect(s.text).toContain("<string>[&quot;node&quot;,&quot;cli.js&quot;]</string>");
    expect(s.text).toMatch(/<key>KeepAlive<\/key>\s*<dict><key>SuccessfulExit<\/key><false\/><\/dict>/);
    expect(s.text).toContain("<key>XDG_CONFIG_HOME</key><string>/tmp/cfg</string>");
    expect(s.start).toEqual([["launchctl", ["bootstrap", "gui/501", s.path]]]);
    expect(s.stop).toEqual([["launchctl", ["bootout", "gui/501/com.rushes.link"]]]);
  });

  it("Linux: a systemd user unit; Windows: a Startup entry", () => {
    const l = serviceSpec({ ...o, platform: "linux" })!;
    expect(l.path).toBe("/tmp/cfg/systemd/user/rushes-link.service");
    expect(l.text).toContain('ExecStart="/Apps/Cache/rushes-link" "--dir" "/Users/a & b/link" "--rushes" "[\\"node\\",\\"cli.js\\"]"');
    expect(l.text).toContain("Restart=on-failure");
    const w = serviceSpec({ ...o, platform: "win32", env: { APPDATA: "C:\\Users\\a\\AppData\\Roaming" } })!;
    expect(w.path).toContain("Startup");
    expect(w.text).toMatch(/^@start "" \/b "\/Apps\/Cache\/rushes-link" "--dir"/);
    expect(serviceSpec({ ...o, platform: "aix" })).toBeNull();
  });

  it("installs by writing the file then starting it, and removes by stopping it then deleting the file", async () => {
    const home = await mkdtemp(join(tmpdir(), "rushes-svc-"));
    const s = serviceSpec({ ...o, home, platform: "darwin", uid: 501 })!;
    const ran: string[] = [];
    const runner = async (cmd: string, args: string[]) => {
      ran.push(`${cmd} ${args.join(" ")}`);
    };
    await installService(s, runner);
    expect(await readFile(s.path, "utf8")).toBe(s.text);
    expect(ran).toEqual(["launchctl bootout gui/501/com.rushes.link", `launchctl bootstrap gui/501 ${s.path}`]);
    await removeService(s, runner);
    expect(existsSync(s.path)).toBe(false);
  });
});

// The stand-in helper is a Node script run by its #! line, which Windows can't do; the real helper has its own Go tests.
describe.skipIf(process.platform === "win32")("Other computers over HTTP, with a stand-in helper", () => {
  const saved = { bin: process.env.RUSHES_LINK_BIN };
  beforeEach(async () => {
    process.env.RUSHES_LINK_BIN = FAKE;
    await rm(linkDir(), { recursive: true, force: true });
    await rm(linkFile(), { force: true });
  });
  afterEach(async () => {
    // A test that failed before Turn off mustn't leave its stand-in running.
    const ctl = await readFile(join(linkDir(), "control.json"), "utf8").then((t) => JSON.parse(t) as { pid: number }, () => null);
    if (ctl) {
      try {
        process.kill(ctl.pid);
      } catch {
        // gone already
      }
    }
    process.env.RUSHES_LINK_BIN = saved.bin;
    if (saved.bin === undefined) delete process.env.RUSHES_LINK_BIN;
  });

  async function setup() {
    const { store } = await tmpProject("film");
    const ran: string[] = [];
    const app = createApp(store, { serviceRunner: async (cmd, args) => void ran.push(`${cmd} ${args[0]}`) });
    const id = ((await (await app.request("/api/health")).json()) as { id: string }).id;
    const send = async (who: "user" | "agent", method: string, path: string, json?: unknown) => {
      const headers: Record<string, string> = json === undefined ? {} : { "content-type": "application/json" };
      if (who === "user") headers["x-rushes-project"] = id;
      const res = await app.request(path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
      return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
    };
    return { ran, user: (m: string, p: string, j?: unknown) => send("user", m, p, j), agent: (m: string, p: string, j?: unknown) => send("agent", m, p, j) };
  }

  const until = async <T,>(get: () => Promise<T>, ok: (v: T) => boolean): Promise<T> => {
    for (let i = 0; i < 100; i++) {
      const v = await get();
      if (ok(v)) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("never");
  };

  it("turn on, sign in, see the other computers and their desks, open one, forget one, turn off", async () => {
    const { user, agent } = await setup();
    expect((await agent("GET", "/api/link")).status).toBe(403);
    expect((await agent("POST", "/api/link/on", {})).status).toBe(403);
    expect((await user("GET", "/api/link")).json).toMatchObject({ on: false, running: false, helper: "ready" });
    expect((await user("GET", "/api/desks")).json).toMatchObject({ computers: [], link: { on: false } });

    await user("POST", "/api/link/on", {});
    let st = await until(async () => (await user("GET", "/api/link")).json, (s) => s.running);
    expect(st).toMatchObject({ on: true, state: "NeedsLogin" });
    expect(st.authURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/signin$/);
    await fetch(st.authURL);
    st = (await user("GET", "/api/link")).json;
    expect(st).toMatchObject({ state: "Running", self: { host: expect.stringMatching(/^rushes-/) } });

    await writeFile(join(linkDir(), "fake.json"), JSON.stringify({
      peers: [
        { id: "n1", host: "rushes-reds-macbook-pro", online: true },
        { id: "n2", host: "rushes-old-imac", online: false, lastSeen: "2026-12-01T10:00:00Z" },
      ],
      desks: { n1: { computer: { name: "Red's MacBook Pro", kind: "laptop" }, desks: [{ id: "abcd2345", name: "Launch", films: 2, running: false, port: null, changedAt: "2026-12-06T09:00:00Z", root: "/Users/x/launch" }] } },
      startPort: 4598,
      forwardTo: 4581,
    }));
    const desks = (await user("GET", "/api/desks")).json;
    expect(desks.link).toEqual({ on: true });
    expect(desks.computers).toMatchObject([
      { id: "n1", name: "Red's MacBook Pro", kind: "laptop", online: true, desks: [{ id: "abcd2345", name: "Launch", films: 2 }] },
      { id: "n2", name: "old-imac", online: false, lastSeen: "2026-12-01T10:00:00Z", desks: [] },
    ]);
    // Where a project lives on the other computer isn't kept here.
    expect(desks.computers[0].desks[0].root).toBeUndefined();

    expect((await agent("POST", "/api/desks/abcd2345/start", { computer: "n1" })).status).toBe(403);
    const opened = await user("POST", "/api/desks/abcd2345/start", { computer: "n1" });
    expect(opened.json).toEqual({ id: "abcd2345", url: "http://127.0.0.1:4581/p/abcd2345/?on=Red's%20MacBook%20Pro", on: "Red's MacBook Pro" });
    expect((await user("POST", "/api/desks/abcd2345/stop", { computer: "n1" })).json).toEqual({ id: "abcd2345", stopped: true });
    const calls = await readFile(join(linkDir(), "fake-calls.log"), "utf8");
    expect(calls).toContain("POST /remote/n1/desks/abcd2345/start");
    expect(calls).toContain('POST /forward {"peer":"n1","port":4598}');

    // n1 goes offline: it keeps its projects, greyed (not running), with when it was last seen.
    await writeFile(join(linkDir(), "fake.json"), JSON.stringify({ peers: [{ id: "n1", host: "rushes-reds-macbook-pro", online: false, lastSeen: "2026-12-06T11:00:00Z" }] }));
    const later = (await user("GET", "/api/desks")).json.computers;
    expect(later.find((c: { id: string }) => c.id === "n1")).toMatchObject({ id: "n1", online: false, lastSeen: "2026-12-06T11:00:00Z", desks: [{ id: "abcd2345", running: false }] });

    await user("POST", "/api/link/forget/n2", {});
    expect((await user("GET", "/api/desks")).json.computers.map((c: { id: string }) => c.id)).toEqual(["n1"]);

    const off = (await user("POST", "/api/link/off", {})).json;
    expect(off).toMatchObject({ on: false, running: false });
    await until(async () => existsSync(join(linkDir(), "control.json")), (x) => !x);
    expect((await user("GET", "/api/desks")).json.computers).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("keeps the helper running at login: on writes the service and hands over, off removes it", async () => {
    const { user, ran } = await setup();
    expect((await user("POST", "/api/link/service", { on: true })).status).toBe(409);
    await user("POST", "/api/link/on", {});
    await until(async () => (await user("GET", "/api/link")).json, (s) => s.running);
    // Under test the "service" is the runner above: it records the commands, so nothing starts at login for real.
    const prev = process.env.HOME;
    const home = await mkdtemp(join(tmpdir(), "rushes-home-"));
    process.env.HOME = home;
    try {
      const st = (await user("POST", "/api/link/service", { on: true })).json;
      expect(st.service).toBe(true);
      expect(ran.join("\n")).toMatch(process.platform === "darwin" ? /launchctl bootstrap/ : /systemctl --user/);
      expect((await user("POST", "/api/link/off", {})).json).toMatchObject({ on: false, service: false });
      expect(ran.join("\n")).toMatch(process.platform === "darwin" ? /launchctl bootout/ : /systemctl --user/);
    } finally {
      process.env.HOME = prev;
    }
  });

  it("what the helper asks of this computer: its name and its desks, with no paths", async () => {
    const { root } = await tmpProject("film");
    await recordDesk({ id: "zz223344", name: "Teaser", root, films: 1, port: 4590 });
    const got = await hostDesks();
    expect(got.computer.name.length).toBeGreaterThan(0);
    const d = got.desks.find((x) => x.id === "zz223344");
    expect(d).toMatchObject({ name: "Teaser", films: 1, running: false, port: null });
    expect(d).not.toHaveProperty("root");

    // The helper reads exactly this, as one line of JSON, from `rushes link host-desks`; an unknown desk is an error.
    const out: string[] = [];
    const err: string[] = [];
    const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l), cwd: root, openBrowser: () => undefined };
    expect(await main(["link", "host-desks"], io)).toBe(0);
    expect(JSON.parse(out.join("")).desks.some((x: { id: string }) => x.id === "zz223344")).toBe(true);
    expect(await main(["link", "host-start", "../x"], io)).toBe(1);
    expect(err.join("\n")).toContain("That isn't a desk id.");
    expect(await main(["link", "host-start", "nnnn2222"], io)).toBe(1);
    expect(err.join("\n")).toContain("isn't on this computer's list");
  });
});
