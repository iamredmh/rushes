import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { RpcPeer } from "./rpc.js";
import { killTree, spawnEnv, spawnProgram } from "./spawn.js";
import { VERSION } from "../../version.js";

export interface AdapterSpec { command: string; args: string[]; env: Record<string, string>; cwd: string }
export interface McpServerSpec { name: string; command: string; args: string[]; env: { name: string; value: string }[] }

export type AcpPermissionParams = {
  sessionId: string;
  toolCall: { toolCallId: string; title?: string; kind?: string; rawInput?: unknown; locations?: { path: string }[] };
  options: { optionId: string; name: string; kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" }[];
};
export type AcpPermissionOutcome = { outcome: "selected"; optionId: string } | { outcome: "cancelled" };

const STDERR_TAIL = 4096;

/** A prompt response's AIR session failure (codex-acp), when it is an error with words: its title. */
export function sessionFailureOf(response: unknown): string | null {
  const f = (response as { _meta?: { jetbrains?: { air?: { sessionFailure?: { severity?: unknown; title?: unknown } } } } } | null)?._meta?.jetbrains?.air?.sessionFailure;
  if (!f || f.severity !== "error" || typeof f.title !== "string" || f.title.trim() === "") return null;
  return f.title;
}
const KILL_GRACE_MS = 2000;
const CANCELLED: AcpPermissionOutcome = { outcome: "cancelled" };

function modeIds(result: any): string[] {
  const list = result?.modes?.availableModes;
  return Array.isArray(list) ? list.map((m: any) => String(m.id)) : [];
}

/**
 * The models a setup response offers: the values of its "model" config option (codex-acp 2.7.0 answers session/new and
 * session/load with one, a select). Options may come flat or in groups (ACP session config options), so both are read.
 */
export function modelIds(result: any): string[] {
  const opt = Array.isArray(result?.configOptions) ? result.configOptions.find((o: any) => o?.id === "model") : undefined;
  const list: any[] = Array.isArray(opt?.options) ? opt.options : [];
  return list
    .flatMap((o) => (Array.isArray(o?.options) ? o.options : [o]))
    .map((o) => o?.value)
    .filter((v): v is string => typeof v === "string");
}

/** The session's current mode as the setup response reports it, or null. */
function currentMode(result: any): string | null {
  const id = result?.modes?.currentModeId;
  return typeof id === "string" ? id : null;
}

/** One running ACP adapter child process and the JSON-RPC conversation with it. */
export class AcpConnection extends EventEmitter {
  private rpc: RpcPeer;
  private stderr = "";
  private exited = false;
  get hasExited(): boolean { return this.exited; }
  private killTimer: NodeJS.Timeout | null = null;
  private permissionHandler: ((p: AcpPermissionParams) => Promise<AcpPermissionOutcome>) | null = null;
  private openAsks = new Map<string, Set<(o: AcpPermissionOutcome) => void>>();

  private constructor(private child: ChildProcess) {
    super();
    this.rpc = new RpcPeer(child.stdout!, child.stdin!);
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (d: string) => {
      this.stderr = (this.stderr + d).slice(-STDERR_TAIL);
    });
    this.rpc.onNotification("session/update", (p) => {
      if (!p?.update) return;
      // A throwing "update" listener must never reach the host process: log once and carry on.
      try {
        this.emit("update", p.update);
      } catch (err) {
        console.error(`[rushes] an "update" listener threw: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    this.rpc.onRequest("session/request_permission", (p) => this.askPermission(p));
    let done = false;
    const finish = (code: number | null, label: string) => {
      if (done) return;
      done = true;
      this.exited = true;
      if (this.killTimer) clearTimeout(this.killTimer);
      this.killTimer = null;
      this.rpc.close(new Error(`Agent adapter ${label}`));
      // Nobody is left to answer these; settle them and drop the bookkeeping.
      for (const set of [...this.openAsks.values()]) for (const settle of [...set]) settle(CANCELLED);
      this.openAsks.clear();
      this.emit("exit", { code, stderr: this.stderr });
    };
    // "close", not "exit": stderr is fully read by then, so the tail is complete.
    child.on("close", (code, signal) => finish(code, signal ? `was stopped by ${signal} (exit code ${code})` : `exited with code ${code}`));
    child.on("error", (err) => finish(null, `failed to start: ${err.message} (exit code null)`));
  }

  static start(spec: AdapterSpec): AcpConnection {
    // §34: on macOS and Linux the adapter gets its own process group, so Stop ends the agent it started too (killTree).
    // On Windows taskkill /T finds the tree without one, and a detached child would get its own console window.
    const child = spawnProgram(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spawnEnv(spec.env),
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    return new AcpConnection(child);
  }

  /** `meta` goes in as clientCapabilities._meta, for an adapter's own extensions (adapters.ts clientMeta). */
  async initialize(meta?: Record<string, unknown>): Promise<{ loadSession: boolean }> {
    const r = await this.rpc.request<any>("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, ...(meta ? { _meta: meta } : {}) },
      clientInfo: { name: "rushes", version: VERSION },
    });
    return { loadSession: r?.agentCapabilities?.loadSession === true };
  }

  /** `extra` is merged into the request's params (an adapter's own setup fields, such as Claude's configOptions). */
  async newSession(cwd: string, mcp: McpServerSpec[], extra: Record<string, unknown> = {}): Promise<{ sessionId: string; modes: string[]; current: string | null; models: string[] }> {
    const r = await this.rpc.request<any>("session/new", { cwd, mcpServers: mcp, ...extra });
    return { sessionId: String(r.sessionId), modes: modeIds(r), current: currentMode(r), models: modelIds(r) };
  }

  async loadSession(id: string, cwd: string, mcp: McpServerSpec[], extra: Record<string, unknown> = {}): Promise<{ modes: string[]; current: string | null; models: string[] }> {
    const r = await this.rpc.request<any>("session/load", { sessionId: id, cwd, mcpServers: mcp, ...extra });
    return { modes: modeIds(r), current: currentMode(r), models: modelIds(r) };
  }

  /** session/set_config_option: one of the session's config options (codex-acp: "model", among others) to `value`. */
  async setConfigOption(sessionId: string, configId: string, value: string): Promise<void> {
    await this.rpc.request("session/set_config_option", { sessionId, configId, value });
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.rpc.request("session/set_mode", { sessionId, modeId });
  }

  /**
   * `failure`: the turn failed although its stopReason says end_turn, as codex-acp 2.7.0 reports a model or service error
   * to a client that takes AIR session failures: `_meta.jetbrains.air.sessionFailure` with severity "error" and its
   * words as `title`. Null otherwise.
   */
  async prompt(sessionId: string, text: string): Promise<{ stopReason: string; failure: string | null }> {
    const r = await this.rpc.request<any>("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
    return { stopReason: String(r?.stopReason ?? "end_turn"), failure: sessionFailureOf(r) };
  }

  /** Sends session/cancel and answers every permission ask still open for that session as cancelled. */
  cancel(sessionId: string): void {
    this.rpc.notify("session/cancel", { sessionId });
    const asks = this.openAsks.get(sessionId);
    if (asks) for (const settle of [...asks]) settle(CANCELLED);
  }

  onPermission(fn: (p: AcpPermissionParams) => Promise<AcpPermissionOutcome>): void {
    this.permissionHandler = fn;
  }

  /** SIGTERM to the adapter's whole process tree now, SIGKILL after 2 s if it is still there (§34: taskkill /T /F on Windows). */
  kill(): void {
    if (this.exited || this.killTimer) return;
    killTree(this.child, "SIGTERM");
    this.killTimer = setTimeout(() => {
      this.killTimer = null;
      if (!this.exited) killTree(this.child, "SIGKILL");
    }, KILL_GRACE_MS);
    this.killTimer.unref();
  }

  private askPermission(params: AcpPermissionParams): Promise<unknown> {
    const sessionId = params.sessionId;
    return new Promise((resolve) => {
      let settled = false;
      const settle = (o: AcpPermissionOutcome) => {
        if (settled) return;
        settled = true;
        const open = this.openAsks.get(sessionId);
        open?.delete(settle);
        if (open && open.size === 0) this.openAsks.delete(sessionId);
        resolve({ outcome: o });
      };
      let set = this.openAsks.get(sessionId);
      if (!set) this.openAsks.set(sessionId, (set = new Set()));
      set.add(settle);
      const handler = this.permissionHandler;
      if (!handler) return settle(CANCELLED);
      // A handler that throws or rejects gives the agent "cancelled", never an RPC error.
      Promise.resolve().then(() => handler(params)).then(settle, () => settle(CANCELLED));
    });
  }
}
