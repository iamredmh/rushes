// §45.1: the Desks menu. The project's name in the top bar opens a list of every project this computer has opened, running
// or stopped, with the last change. A running desk opens in this tab (Cmd or Ctrl: a new one); a stopped one starts first.
// Each row's second button stops a running desk or forgets a stopped one. This desk's own row is ticked and has neither.
// §45.3: with Other computers on, each linked computer follows as a group: online ones open their desks here through
// the link (started there first if need be), offline ones keep their last projects, greyed, with when they were seen.
// A desk opened from another computer names it beside the project ("on Mac mini"); its menu then lists that computer's
// projects to read only, since their ports are that computer's, not this one's.
import { useState } from "preact/hooks";
import { api, ApiError } from "../../api.js";
import { Icon } from "../Icon.js";
import { useMenu } from "./useMenu.js";

export interface DeskRow {
  id: string;
  name: string;
  root: string;
  films: number;
  port: number | null;
  running: boolean;
  missing: boolean;
  changedAt: string;
}

/** "2 h ago", "yesterday", "5 days ago", or the date. */
export function agoText(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86_400) return "yesterday";
  if (s < 30 * 86_400) return `${Math.floor(s / 86_400)} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export interface RemoteDeskRow {
  id: string;
  name: string;
  films: number;
  running: boolean;
  missing: boolean;
  changedAt: string | null;
}

export interface ComputerRow {
  id: string;
  name: string;
  kind: "laptop" | "desktop" | "unknown";
  online: boolean;
  lastSeen: string | null;
  desks: RemoteDeskRow[];
}

const deskUrl = (port: number) => `http://127.0.0.1:${port}/`;

/** The computer this desk is on, when it was opened from another one (?on=, kept for the tab's life). */
export function onComputer(): string | null {
  try {
    const url = new URL(location.href);
    const given = url.searchParams.get("on");
    if (given) {
      sessionStorage.setItem("rushes-on", given.slice(0, 200));
      url.searchParams.delete("on");
      history.replaceState(history.state, "", url.pathname + url.search + url.hash);
    }
    return sessionStorage.getItem("rushes-on");
  } catch {
    return null;
  }
}
const ON = typeof window === "undefined" ? null : onComputer();

type Item = { kind: "here"; d: DeskRow; second: boolean } | { kind: "remote"; c: ComputerRow; d: RemoteDeskRow; second: boolean };

export function DesksMenu({ project, projectId }: { project: string; projectId: string | null }) {
  const [desks, setDesks] = useState<DeskRow[] | null>(null);
  const [computers, setComputers] = useState<ComputerRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = desks ?? [];
  // Every focusable button in order: each desk's open button, then its second button where it has one.
  const shown = ON ? [] : computers;
  const items: Item[] = [
    ...rows.map((d): Item => ({ kind: "here", d, second: !ON && d.id !== projectId })),
    ...shown.flatMap((c) => c.desks.map((d): Item => ({ kind: "remote", c, d, second: c.online && d.running }))),
  ];
  const slots: number[] = [];
  let n = 0;
  for (const it of items) {
    slots.push(n);
    n += it.second ? 2 : 1;
  }
  const menu = useMenu(Math.max(1, n), (text) => {
    const i = items.findIndex((it) => it.d.name.toLowerCase().startsWith(text));
    return i >= 0 ? slots[i] : null;
  });
  const load = async () => {
    try {
      setError(null);
      const r = await api.get<{ desks: DeskRow[]; computers?: ComputerRow[] }>("/api/desks");
      setDesks(r.desks);
      setComputers(r.computers ?? []);
    } catch (e) {
      setError((e as Error).message);
      setDesks([]);
    }
  };
  const go = (url: string, newTab: boolean) => {
    if (newTab) window.open(url, "_blank", "noopener");
    else location.assign(url);
  };
  const open = async (d: DeskRow, newTab: boolean) => {
    if (d.id === projectId || d.missing || ON) return;
    if (d.running && d.port) return go(deskUrl(d.port), newTab);
    setBusy(d.id);
    try {
      const r = await api.post<{ url: string }>(`/api/desks/${encodeURIComponent(d.id)}/start`);
      go(r.url.endsWith("/") ? r.url : `${r.url}/`, newTab);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't start that desk.");
    } finally {
      setBusy(null);
    }
  };
  const openRemote = async (c: ComputerRow, d: RemoteDeskRow, newTab: boolean) => {
    if (!c.online || d.missing) return;
    setBusy(`${c.id}/${d.id}`);
    try {
      const r = await api.post<{ url: string }>(`/api/desks/${encodeURIComponent(d.id)}/start`, { computer: c.id });
      go(r.url, newTab);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : `Couldn't open that desk on ${c.name}.`);
    } finally {
      setBusy(null);
    }
  };
  const stopRemote = async (c: ComputerRow, d: RemoteDeskRow) => {
    setBusy(`${c.id}/${d.id}`);
    try {
      await api.post(`/api/desks/${encodeURIComponent(d.id)}/stop`, { computer: c.id });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const second = async (d: DeskRow) => {
    setBusy(d.id);
    try {
      await api.post(`/api/desks/${encodeURIComponent(d.id)}/${d.running ? "stop" : "forget"}`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const showMenu = () => {
    void load();
    menu.show(0);
  };
  return (
    <span class="proj desks mwrap" ref={menu.wrap}>
      <button
        ref={menu.button}
        type="button"
        class="pick pbtn"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        aria-label={`Project: ${project}${ON ? `, on ${ON}` : ""}. Desks on this computer`}
        data-tip={menu.open ? undefined : projectId ? `${project} · ${projectId}` : project}
        onClick={() => (menu.open ? menu.close(true) : showMenu())}
      >
        <span class="pname">{project}</span>
        {ON && <span class="pon">on {ON}</span>}
        {projectId && <span class="pid vh"> {projectId}</span>}
        <Icon name="chev" />
      </button>
      {menu.open && (
        <div class="dmenu desksmenu" role="menu" aria-label="Desks on this computer" onKeyDown={menu.onKeyDown}>
          <div class="hd">{ON ?? "This computer"}</div>
          {desks === null && <div class="dnote">Looking…</div>}
          {error && <div class="dnote err" role="alert">{error}</div>}
          {desks !== null && rows.length === 0 && !error && <div class="dnote">Only this project so far.</div>}
          {ON && desks !== null && rows.length > 1 && <div class="dnote">To open another of these, use the Desks menu in a desk on your own computer.</div>}
          {rows.map((d, i) => {
            const at = slots[i];
            const here = d.id === projectId;
            const state = d.missing ? "Folder gone" : busy === d.id ? "Starting…" : d.running ? "Running" : "Stopped";
            return (
              <div class="mrow drow" key={d.id}>
                <button
                  ref={menu.row(at)}
                  type="button"
                  role="menuitem"
                  class="mi"
                  tabIndex={-1}
                  aria-current={here ? "true" : undefined}
                  disabled={d.missing || (!!ON && !here)}
                  title={d.root}
                  onClick={(e) => void open(d, e.metaKey || e.ctrlKey)}
                >
                  <span class="k">{here ? <Icon name="check" /> : null}</span>
                  <span class="nm" dir="auto">
                    {d.name}
                    <small>{d.films} {d.films === 1 ? "film" : "films"} · {agoText(d.changedAt)}</small>
                  </span>
                  <span class={`c fn${d.running && !here ? " run" : ""}`}>{here ? "This desk" : state}</span>
                </button>
                {!here && !ON && (
                  <button
                    ref={menu.row(at + 1)}
                    type="button"
                    role="menuitem"
                    class="ibtn"
                    tabIndex={-1}
                    disabled={busy === d.id}
                    aria-label={d.running ? `Stop ${d.name}` : `Forget ${d.name}`}
                    data-tip={d.running ? "Stop" : "Forget"}
                    onClick={() => void second(d)}
                  >
                    <Icon name={d.running ? "stop" : "x"} />
                  </button>
                )}
              </div>
            );
          })}
          {shown.map((c) => (
            <div class={`dcomputer${c.online ? "" : " off"}`} key={c.id} role="group" aria-label={c.name}>
              <div class="hd dchd">
                <Icon name={c.kind === "laptop" ? "laptop" : "desktop"} />
                <span class="dcname" dir="auto">{c.name}</span>
                <span class="dcstate">{c.online ? "Online" : c.lastSeen ? `Last seen ${agoText(c.lastSeen)}` : "Offline"}</span>
              </div>
              {c.desks.length === 0 && <div class="dnote">{c.online ? "No projects there yet." : "Nothing known yet."}</div>}
              {c.desks.map((d) => {
                const i = items.findIndex((it) => it.kind === "remote" && it.c.id === c.id && it.d.id === d.id);
                const at = slots[i];
                const key = `${c.id}/${d.id}`;
                const state = d.missing ? "Folder gone" : busy === key ? "Starting…" : !c.online ? "Offline" : d.running ? "Running" : "Stopped";
                return (
                  <div class="mrow drow" key={d.id}>
                    <button
                      ref={menu.row(at)}
                      type="button"
                      role="menuitem"
                      class="mi"
                      tabIndex={-1}
                      disabled={!c.online || d.missing}
                      onClick={(e) => void openRemote(c, d, e.metaKey || e.ctrlKey)}
                    >
                      <span class="k" />
                      <span class="nm" dir="auto">
                        {d.name}
                        <small>{d.films} {d.films === 1 ? "film" : "films"}{d.changedAt ? ` · ${agoText(d.changedAt)}` : ""}</small>
                      </span>
                      <span class={`c fn${d.running && c.online ? " run" : ""}`}>{state}</span>
                    </button>
                    {c.online && d.running && (
                      <button
                        ref={menu.row(at + 1)}
                        type="button"
                        role="menuitem"
                        class="ibtn"
                        tabIndex={-1}
                        disabled={busy === key}
                        aria-label={`Stop ${d.name} on ${c.name}`}
                        data-tip="Stop"
                        onClick={() => void stopRemote(c, d)}
                      >
                        <Icon name="stop" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </span>
  );
}
