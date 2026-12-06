// §45.1: the Desks menu. The project's name in the top bar opens a list of every project this computer has opened, running
// or stopped, with the last change. A running desk opens in this tab (Cmd or Ctrl: a new one); a stopped one starts first.
// Each row's second button stops a running desk or forgets a stopped one. This desk's own row is ticked and has neither.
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

const deskUrl = (port: number) => `http://127.0.0.1:${port}/`;

export function DesksMenu({ project, projectId }: { project: string; projectId: string | null }) {
  const [desks, setDesks] = useState<DeskRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = desks ?? [];
  const menu = useMenu(Math.max(1, rows.length * 2), (text) => {
    const i = rows.findIndex((d) => d.name.toLowerCase().startsWith(text));
    return i >= 0 ? i * 2 : null;
  });
  const load = async () => {
    try {
      setError(null);
      setDesks((await api.get<{ desks: DeskRow[] }>("/api/desks")).desks);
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
    if (d.id === projectId || d.missing) return;
    if (d.running && d.port) return go(deskUrl(d.port), newTab);
    setBusy(d.id);
    try {
      const r = await api.post<{ url: string }>(`/api/desks/${d.id}/start`);
      go(r.url.endsWith("/") ? r.url : `${r.url}/`, newTab);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't start that desk.");
    } finally {
      setBusy(null);
    }
  };
  const second = async (d: DeskRow) => {
    setBusy(d.id);
    try {
      await api.post(`/api/desks/${d.id}/${d.running ? "stop" : "forget"}`);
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
        aria-label={`Project: ${project}. Desks on this computer`}
        data-tip={menu.open ? undefined : projectId ? `${project} · ${projectId}` : project}
        onClick={() => (menu.open ? menu.close(true) : showMenu())}
      >
        <span class="pname">{project}</span>
        {projectId && <span class="pid vh"> {projectId}</span>}
        <Icon name="chev" />
      </button>
      {menu.open && (
        <div class="dmenu desksmenu" role="menu" aria-label="Desks on this computer" onKeyDown={menu.onKeyDown}>
          <div class="hd">This computer</div>
          {desks === null && <div class="dnote">Looking…</div>}
          {error && <div class="dnote err" role="alert">{error}</div>}
          {desks !== null && rows.length === 0 && !error && <div class="dnote">Only this project so far.</div>}
          {rows.map((d, i) => {
            const here = d.id === projectId;
            const state = d.missing ? "Folder gone" : busy === d.id ? "Starting…" : d.running ? "Running" : "Stopped";
            return (
              <div class="mrow drow" key={d.id}>
                <button
                  ref={menu.row(i * 2)}
                  type="button"
                  role="menuitem"
                  class="mi"
                  tabIndex={-1}
                  aria-current={here ? "true" : undefined}
                  disabled={d.missing}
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
                {!here && (
                  <button
                    ref={menu.row(i * 2 + 1)}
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
        </div>
      )}
    </span>
  );
}
