// §43.8: the browser HTML renders use: an installed Chrome or Edge, else a headless Chromium fetched once into the cache.
// Nothing here downloads or launches a real browser: the installer and the launch are injected fakes.
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BROWSER_MB, PLAYWRIGHT_VERSION, browserInfo, browsersDir, ensureBrowser, installedBrowser, launchBrowser, launchError, ownBrowserPath, resetBrowser, type BrowserInstaller } from "../../src/tools/browser.js";
import { isReady } from "../../src/tools/cache.js";

let base: string;
beforeEach(async () => { base = await mkdtemp(join(tmpdir(), "rushes-browser-")); });
afterEach(async () => { resetBrowser(); await rm(base, { recursive: true, force: true }); });

/** What `playwright install --only-shell chromium` leaves in PLAYWRIGHT_BROWSERS_PATH. */
const layout = async (dir: string) => {
  const d = join(dir, "chromium_headless_shell-1234", "chrome-headless-shell-linux64");
  await mkdir(d, { recursive: true });
  await writeFile(join(d, "chrome-headless-shell"), "#!/bin/sh\n");
};
/** What playwright-core 1.63's `install` prints on failure (coreBundle.js: "Failed to install browsers\n${e}", e = "Failed to download X, caused by\n${stack}"). */
const REAL_FAILURE = [
  "Failed to install browsers",
  "Error: Failed to download Chromium Headless Shell 148.0.7778.96 (playwright chromium-headless-shell v1234), caused by",
  "Error: getaddrinfo ENOTFOUND cdn.playwright.dev",
  "    at GetAddrInfoReqWrap.onlookupall [as oncomplete] (node:dns:122:26)",
  "    at ChildProcess.<anonymous> (/x/node_modules/playwright-core/lib/coreBundle.js:33695:17)",
].join("\n");

describe("installedBrowser", () => {
  it("Chrome first, then Edge, at Playwright's own paths", () => {
    expect(installedBrowser({ platform: "darwin", exists: (p) => p.includes("Microsoft Edge") })).toMatchObject({ channel: "msedge", name: "Microsoft Edge", path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" });
    expect(installedBrowser({ platform: "darwin", exists: () => true })).toMatchObject({ channel: "chrome", name: "Google Chrome", path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
    expect(installedBrowser({ platform: "linux", exists: (p) => p === "/opt/microsoft/msedge/msedge" })).toMatchObject({ channel: "msedge" });
    expect(installedBrowser({ platform: "linux", exists: () => false })).toBeNull();
  });

  it("Windows looks in LOCALAPPDATA, PROGRAMFILES and PROGRAMFILES(X86), Chrome before Edge", () => {
    const env = { LOCALAPPDATA: "C:\\Users\\Jane Doe\\AppData\\Local", PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)" };
    const seen: string[] = [];
    installedBrowser({ platform: "win32", env, exists: (p) => { seen.push(p); return false; } });
    expect(seen[0]).toBe("C:\\Users\\Jane Doe\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe");
    expect(seen.indexOf("C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe")).toBeLessThan(seen.indexOf("C:\\Users\\Jane Doe\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe"));
    expect(installedBrowser({ platform: "win32", env, exists: (p) => p === "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe" })).toMatchObject({ channel: "msedge" });
  });
});

describe("ensureBrowser", () => {
  it("Chrome installed: nothing is fetched", async () => {
    const install = vi.fn<BrowserInstaller>();
    const info = await ensureBrowser({ base, install, installed: () => ({ channel: "chrome", name: "Google Chrome", path: "/c" }) });
    expect(install).not.toHaveBeenCalled();
    expect(info).toMatchObject({ source: "chrome", name: "Google Chrome", path: "/c" });
  });

  it("no browser: an installer that fails leaves no ready copy, and says why", async () => {
    const onStart = vi.fn();
    const failing: BrowserInstaller = async (dir) => { await layout(dir); return { code: 1, out: REAL_FAILURE }; };
    await expect(ensureBrowser({ base, install: failing, onStart, installed: () => null })).rejects.toThrow("Couldn't download a headless Chromium: getaddrinfo ENOTFOUND cdn.playwright.dev");
    expect(onStart).toHaveBeenCalledWith(BROWSER_MB[process.platform as "darwin"] ?? 120);
    expect(isReady(browsersDir(base))).toBe(false);
    expect(ownBrowserPath(base, "linux")).toBeNull();
    expect(readdirSync(join(base, "tools")).filter((n) => n.startsWith("browsers.tmp-"))).toEqual([]);
    expect(browserInfo({ base, installed: () => null }).own).toEqual({ state: "failed", error: "getaddrinfo ENOTFOUND cdn.playwright.dev" });
  });

  it("no browser: the headless shell is fetched once into the cache, then used without another fetch", async () => {
    const install = vi.fn<BrowserInstaller>(async (dir) => { await layout(dir); return { code: 0, out: "" }; });
    const info = await ensureBrowser({ base, install, installed: () => null, platform: "linux" });
    expect(install).toHaveBeenCalledOnce();
    expect(install.mock.calls[0]![0]).not.toBe(browsersDir(base));
    expect(install.mock.calls[0]![1]).toBeInstanceOf(AbortSignal);
    expect(info.source).toBe("rushes");
    expect(info.path).toMatch(/chrome-headless-shell$/);
    expect(ownBrowserPath(base, "linux")).toBe(info.path);
    await ensureBrowser({ base, install, installed: () => null, platform: "linux" });
    expect(install).toHaveBeenCalledOnce();
  });

  it("an install that leaves no browser behind is not kept", async () => {
    await expect(ensureBrowser({ base, install: async () => ({ code: 0, out: "" }), installed: () => null, platform: "linux" })).rejects.toThrow(/Couldn't download a headless Chromium/);
    expect(isReady(browsersDir(base))).toBe(false);
  });

  it("a Rushes that moves to another Playwright fetches again", async () => {
    await layout(browsersDir(base));
    await writeFile(join(browsersDir(base), ".rushes-ready"), "playwright-core@1.0.0\n");
    expect(ownBrowserPath(base, "linux")).toBeNull();
    const install = vi.fn<BrowserInstaller>(async (dir) => { await layout(dir); return { code: 0, out: "" }; });
    await ensureBrowser({ base, install, installed: () => null, platform: "linux" });
    expect(install).toHaveBeenCalledOnce();
    expect(ownBrowserPath(base, "linux")).not.toBeNull();
  });

  it("two callers at once fetch once", async () => {
    const install = vi.fn<BrowserInstaller>(async (dir) => { await new Promise((r) => setTimeout(r, 30)); await layout(dir); return { code: 0, out: "" }; });
    await Promise.all([1, 2].map(() => ensureBrowser({ base, install, installed: () => null, platform: "linux" })));
    expect(install).toHaveBeenCalledOnce();
  });
});

describe("browserInfo", () => {
  it("Chrome wins over Rushes' own; none says missing", () => {
    expect(browserInfo({ base, installed: () => ({ channel: "msedge", name: "Microsoft Edge", path: "/e" }) })).toMatchObject({ source: "msedge", name: "Microsoft Edge", path: "/e" });
    expect(browserInfo({ base, installed: () => null })).toEqual({ source: null, name: null, path: null, own: { state: "missing" } });
  });
});

describe("launchBrowser", () => {
  it("an installed Chrome that won't launch falls back to Rushes' own", async () => {
    await layout(browsersDir(base));
    await writeFile(join(browsersDir(base), ".rushes-ready"), `playwright-core@${PLAYWRIGHT_VERSION}\n`);
    const fake = { fake: true };
    const launch = vi.fn(async (o: { channel?: string; executablePath?: string }) => {
      if (o.channel) throw new Error("Chrome forbids remote debugging");
      return fake as never;
    });
    const b = await launchBrowser({ base, launch, installed: () => ({ channel: "chrome", name: "Google Chrome", path: "/c" }), platform: "linux" });
    expect(b).toBe(fake);
    expect(launch.mock.calls[0]![0]).toEqual({ channel: "chrome" });
    expect(launch.mock.calls[1]![0].executablePath).toMatch(/chrome-headless-shell$/);
  });

  it("an installed Chrome that launches is the one used", async () => {
    const launch = vi.fn(async () => ({ ok: 1 }) as never);
    await launchBrowser({ base, launch, installed: () => ({ channel: "chrome", name: "Google Chrome", path: "/c" }) });
    expect(launch).toHaveBeenCalledOnce();
  });

  it("a launch that fails says it in plain words", async () => {
    await layout(browsersDir(base));
    await writeFile(join(browsersDir(base), ".rushes-ready"), `playwright-core@${PLAYWRIGHT_VERSION}\n`);
    const launch = async () => { throw new Error("browserType.launch: Host system is missing dependencies to run browsers.\nlots"); };
    await expect(launchBrowser({ base, launch, installed: () => null, platform: "linux" })).rejects.toThrow(/^This Linux is missing libraries/);
  });
});

describe("launchBrowser on Linux without the browser's libraries", () => {
  const PLAIN = "This Linux is missing libraries the browser needs. Ask an administrator to run: sudo npx playwright-core@1.63.0 install-deps chromium-headless-shell";
  const ready = async () => {
    await layout(browsersDir(base));
    await writeFile(join(browsersDir(base), ".rushes-ready"), `playwright-core@${PLAYWRIGHT_VERSION}\n`);
  };
  // What a slim container's Playwright says: not "Host system is missing dependencies".
  const launch = async () => { throw new Error("browserType.launch: Target page, context or browser has been closed\nBrowser logs: …"); };

  it("Rushes' own shell that won't launch, with libraries missing: the plain words, within a render error's 200", async () => {
    await ready();
    const asked: string[] = [];
    const missingLibs = async (path: string) => { asked.push(path); return ["libnss3.so", "libatk-1.0.so.0"]; };
    const err = await launchBrowser({ base, launch, installed: () => null, platform: "linux", missingLibs }).catch((e: Error) => e);
    expect((err as Error).message).toBe(PLAIN);
    expect((err as Error).message.length).toBeLessThanOrEqual(200);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/chrome-headless-shell$/);
  });

  it("with no library missing, the launch's own first line", async () => {
    await ready();
    await expect(launchBrowser({ base, launch, installed: () => null, platform: "linux", missingLibs: async () => [] }))
      .rejects.toThrow(/^browserType\.launch: Target page, context or browser has been closed$/);
  });

  it("only Linux is checked", async () => {
    await ready();
    let asked = 0;
    await expect(launchBrowser({ base, launch, installed: () => null, platform: "darwin", missingLibs: async () => { asked++; return ["x"]; } }))
      .rejects.toThrow(/^browserType\.launch: Target page/);
    expect(asked).toBe(0);
  });
});

describe("launchError", () => {
  it("a Linux without the browser's libraries says what to run", () => {
    expect(launchError("browserType.launch: Host system is missing dependencies to run browsers.\n…")).toBe(
      "This Linux is missing libraries the browser needs. Ask an administrator to run: sudo npx playwright-core@1.63.0 install-deps chromium-headless-shell",
    );
  });
  it("anything else is its first line", () => {
    expect(launchError("Executable doesn't exist\nmore lines")).toBe("Executable doesn't exist");
  });
});
