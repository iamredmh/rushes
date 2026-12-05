// §28, 5.3: the agent in the notes panel's Send bar, left of Send. The agent's name opens the agent menu (AgentMenu). With
// no agent chosen it is the way in, "Set up Send to AI". Every change goes to the server, and the status it answers is
// folded in at once (the SSE event follows). Design package, task N (Red, 4 Dec 2026, the mockup's "✦ Claude Code ⌄"):
// the Send to AI switch and the line saying what Send does now moved into the menu; the bar still says Off while it is
// off, and the line is the name's tooltip.
import type { MutableRef } from "preact/hooks";
import { useEffect, useRef, useState } from "preact/hooks";
import { agentName, focusAfterRemove, footLine, menuAgents, menuRowCount, rowReady, rowText, setDeskPlatform } from "../../agent.js";
import { api, ApiError } from "../../api.js";
import type { AgentId, AgentInfo, AgentRules, AgentStatus, AlwaysRule } from "../../types.js";
import { Icon } from "../Icon.js";
import { useMenu } from "../desk/useMenu.js";
import { AgentMenu } from "./AgentMenu.js";

/** What the desk gives the notes panel for the row (PanelShared.agent). */
export interface AgentPanel {
  status: AgentStatus;
  /** "Set up Send to AI": the desk opens the first-Send sheet (FirstSend). */
  onSetUp(): void;
  /** The row puts its menu's opener here, so the desk can open the menu. */
  menu: MutableRef<(() => void) | null>;
  /** A status an agent route just answered with. */
  onStatus(status: AgentStatus): void;
  toast(message: string): void;
}

/** A refusal the menu shows under the agent's row: the agent isn't signed in (or installed) now. */
const isRefusal = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 409 && (e.code === "agent_not_signed_in" || e.code === "agent_not_installed" || e.code === "agent_outdated");

export function AgentRow({ status, onSetUp, menu: opener, onStatus, toast }: AgentPanel) {
  const [detected, setDetected] = useState<AgentInfo[] | null>(null);
  const [refused, setRefused] = useState<{ agent: AgentId; message: string } | null>(null);
  const agents = menuAgents(detected, status);
  const menu = useMenu(menuRowCount(status, agents));

  const detect = (fresh: boolean) =>
    void api
      .get<{ agents: AgentInfo[]; platform?: string }>(`/api/agent/detect${fresh ? "?fresh=1" : ""}`)
      .then((r) => {
        setDeskPlatform(r.platform);
        setDetected(r.agents);
      })
      .catch(() => undefined);
  // Known before the menu first opens, so its rows are there to take focus; checked again (fresh) each time it opens,
  // so an agent just signed in to says so.
  useEffect(() => detect(false), []);
  const show = () => {
    setRefused(null);
    detect(true);
    menu.show(0);
  };
  // The desk's opener reaches this row's menu while it is mounted (one notes panel is on screen at a time).
  const latest = useRef(show);
  latest.current = show;
  useEffect(() => {
    const open = () => latest.current();
    opener.current = open;
    return () => {
      if (opener.current === open) opener.current = null;
    };
  }, [opener]);

  /** A setup change; a refusal for an agent shows under its row, with the menu open. */
  const setup = async (body: { on: boolean; agent?: AgentId; permissions?: AgentRules["permissions"] }, agent: AgentId | null): Promise<boolean> => {
    try {
      onStatus((await api.post<{ status: AgentStatus }>("/api/agent/setup", body)).status);
      return true;
    } catch (e) {
      if (isRefusal(e) && agent) {
        if (!menu.open) show();
        setRefused({ agent, message: e.message });
      } else toast((e as Error).message);
      return false;
    }
  };
  const call = async (run: () => Promise<{ status: AgentStatus }>) => {
    try {
      onStatus((await run()).status);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const pick = async (agent: AgentId) => {
    setRefused(null);
    if (agent === status.agent && status.on) return menu.close(true);
    if (await setup({ on: true, agent }, agent)) menu.close(true);
  };
  // §34: where no terminal can be opened (Linux without one), the command is copied and the toast says to run it.
  const signIn = (agent: AgentId) =>
    void api.post("/api/agent/sign-in", { agent }).catch((e: Error) => {
      const command = detected?.find((a) => a.id === agent)?.signIn;
      if (e instanceof ApiError && e.code === "no_terminal" && command) {
        void navigator.clipboard.writeText(command).then(
          () => toast(`Copied \`${command}\`. Run it in a terminal, then try again.`),
          () => toast(`Run \`${command}\` in a terminal, then try again.`),
        );
      } else toast(e.message);
    });
  const fresh = async () => {
    menu.close(true);
    await call(() => api.post("/api/agent/fresh"));
  };
  // A setting: the menu stays open, ticked where it is.
  const permissions = (p: AgentRules["permissions"]) => void setup({ on: status.on, permissions: p }, status.agent);
  // The Remove pressed goes with its rule: focus moves to a row still there, so the menu's keys keep working.
  const remove = async (rule: AlwaysRule) => {
    const at = status.always.findIndex((r) => r.kind === rule.kind && r.command === rule.command);
    const to = focusAfterRemove(status, agents, Math.max(0, at));
    try {
      onStatus((await api.del<{ status: AgentStatus }>("/api/agent/always", rule)).status);
      menu.focus(to);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  const text = rowText(status);
  // Until the sheet is answered the row is only the way in: no menu, no switch.
  const ready = rowReady(status);
  return (
    <div class={`agentrow${ready && !status.on ? " off" : ""}`}>
      <span class="mwrap" ref={menu.wrap}>
        <button
          ref={menu.button}
          type="button"
          class="aname"
          aria-label={text}
          aria-haspopup={ready ? "menu" : undefined}
          aria-expanded={menu.open}
          data-tip={menu.open ? undefined : footLine(status)}
          onClick={() => (menu.open ? menu.close(false) : ready ? show() : onSetUp())}
        >
          <Icon name="spark" />
          <span class="alabel">{ready ? agentName(status.agent) : text}</span>
          {ready && !status.on && <span class="aoff">· Off</span>}
          {ready && <Icon name="chev" />}
        </button>
        {menu.open && (
          <AgentMenu
            menu={menu}
            status={status}
            agents={agents}
            refused={refused}
            onPick={(a) => void pick(a)}
            onSignIn={signIn}
            onFresh={() => void fresh()}
            onPermissions={permissions}
            onRemove={(r) => void remove(r)}
            onSwitch={() => void setup({ on: !status.on }, status.agent)}
          />
        )}
      </span>
    </div>
  );
}
