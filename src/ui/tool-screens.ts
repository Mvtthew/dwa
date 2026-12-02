import { DEFAULT_MAX_SUBLEADERS, DEFAULT_MAX_WORKERS } from "../shared/constants.ts";
// The "Agent tools" dialog: what one session can use, switches to block or allow each thing,
// and the three ways to save a change. Rows and requests only, like the other screens.

import { DEFAULT_LOGO } from "../shared/constants.ts";
import type {
  Applied,
  CapsInfo,
  CostLimitsInfo,
  LeaderInfo,
  LeaderResult,
  LogoInfo,
  RefreshResult,
  RestartWhen,
  SessionRef,
  ToolsInfo,
  ToolsSaveRequest,
  ToolsSaveResult,
  WorkspaceState,
} from "../shared/protocol.ts";
import {
  addFigures,
  ago,
  type Figures,
  figures,
  hasRecord,
  serverFigures,
  sinceLine,
  usageHint,
} from "../shared/tool-usage.ts";
import type { ToolChange, ToolRow } from "../shared/tools.ts";
import { OFF, ON, type Outcome, type Row, type Screen, type Values } from "./wizard.ts";
import type { WizardApi } from "./wizards.ts";

/** What the dialog itself remembers between redraws. */
interface Local {
  /** Rules typed in, not saved yet. */
  rules: { list: "allow" | "deny"; rule: string }[];
  /** Servers whose single tools are shown. */
  expanded: string[];
  /** Groups whose switched-off rows are shown: "tools", or a server's name after "server:". */
  opened: string[];
}

const close: Row = { kind: "button", label: "Close", run: () => ({ close: true }) };
const back: Row = { kind: "button", label: "Back", run: () => ({ back: true }) };

const toolKey = (name: string) => `tool:${name}`;
const serverKey = (name: string) => `server:${name}`;
const serverToolKey = (server: string, name: string) => `st:${server}:${name}`;
const ruleKey = (list: string, rule: string) => `rule:${list}:${rule}`;

const onOff = (on: boolean) => (on ? ON : OFF);

type CheckRow = Extract<Row, { kind: "check" }>;

/** How far the rows under a header stand in. */
const INDENT = "   ";

/** The tone of "never" on a thing that is switched on: it is what the figures are looked at for. */
const NEVER = "attention" as const;

/**
 * What a header over switched-off rows says of them: nothing when no session asked for any,
 * otherwise how often they ran while they were on and how often a call was refused.
 */
export function asked(fig: Figures, now: number | null): string {
  if (now === null) return "";
  const parts: string[] = [];
  if (fig.runs > 0 && fig.lastRun !== null)
    parts.push(`used ${fig.runs}x, ${ago(fig.lastRun, now)}`);
  if (fig.refused > 0 && fig.lastRefused !== null) {
    parts.push(`refused ${fig.refused}x, ${ago(fig.lastRefused, now)}`);
  }
  return parts.join(" · ");
}

/** The switches as they are before the user touches them, by row key. */
function initialValues(info: ToolsInfo, local: Local): Values {
  const values: Values = {};
  for (const tool of info.view.tools) values[toolKey(tool.name)] = onOff(tool.on);
  for (const server of info.view.servers) {
    values[serverKey(server.name)] = onOff(server.on);
    for (const tool of server.tools ?? []) {
      values[serverToolKey(server.name, tool.name)] = onOff(tool.on);
    }
  }
  for (const rule of info.view.rules) values[ruleKey(rule.list, rule.rule)] = ON;
  // A rule just typed in is not in the session yet: its switch is on, its saved state off.
  for (const rule of local.rules) values[ruleKey(rule.list, rule.rule)] = OFF;
  return values;
}

/** What the user switched, as changes for the daemon. */
export function changesFrom(info: ToolsInfo, local: Local, values: Values): ToolChange[] {
  const initial = initialValues(info, local);
  const changed = (key: string) => values[key] !== undefined && values[key] !== initial[key];
  const changes: ToolChange[] = [];
  for (const tool of info.view.tools) {
    const key = toolKey(tool.name);
    if (changed(key)) changes.push({ kind: "tool", name: tool.name, on: values[key] === ON });
  }
  for (const server of info.view.servers) {
    const key = serverKey(server.name);
    if (changed(key)) changes.push({ kind: "server", name: server.name, on: values[key] === ON });
    for (const tool of server.tools ?? []) {
      const toolAt = serverToolKey(server.name, tool.name);
      if (changed(toolAt)) {
        changes.push({
          kind: "server-tool",
          server: server.name,
          name: tool.name,
          on: values[toolAt] === ON,
        });
      }
    }
  }
  for (const rule of [...info.view.rules, ...local.rules]) {
    const key = ruleKey(rule.list, rule.rule);
    if (changed(key)) changes.push({ kind: "rule", ...rule, on: values[key] === ON });
  }
  return changes;
}

/** Where a section's value comes from, in words. */
function from(origin: string | undefined): string {
  if (!origin) return "";
  if (origin === "defaults") return "from [defaults]";
  if (origin === "personal defaults") return "from your personal [defaults]";
  if (origin === "run") return "saved for this role until the workspace stops";
  if (origin === "session") return "set when this session was started";
  if (origin === "lead") return "taken away with the session that leads its part";
  if (origin === "agent") return "changed for this session";
  if (origin === "code mode") return "from its profile's Code Mode";
  return `from ${origin}`;
}

const APPLIED: Record<Applied, (name: string) => string> = {
  live: (name) => `${name} has the change now; no restart was needed.`,
  restarted: (name) => `${name} was restarted with its conversation and has the change.`,
  pending: (name) => `${name} restarts with the change when its turn ends.`,
  unchanged: (name) => `Nothing changed for ${name}.`,
  ask: (name) => `${name} was not changed.`,
};

function doneScreen(title: string, lines: string[]): Screen {
  return { title, rows: [{ kind: "note", text: lines.join("\n") }, close] };
}

/** Asks how to restart when the daemon cannot decide alone, then sends the request again. */
function restartScreen(
  agent: SessionRef,
  reason: "working" | "main" | undefined,
  send: (when: RestartWhen) => Promise<Outcome>,
): Screen {
  const main = agent.kind === "main";
  const note = main
    ? "This restarts the main session, the one you talk to. Its conversation is kept and it\ncomes back in the same pane, but whatever it is doing right now is interrupted."
    : `${agent.name} has to be restarted for this. Its conversation is kept.`;
  const rows: Row[] = [{ kind: "note", text: note, tone: main ? "attention" : undefined }];
  if (reason === "working" || agent.activity === "working") {
    rows.push({
      kind: "button",
      label: "Restart when its turn ends",
      tone: "good",
      run: () => send("turn-end"),
    });
  }
  rows.push({ kind: "button", label: "Restart now", run: () => send("now") }, back);
  return { title: `Restart ${agent.name}?`, rows };
}

/** After a save into a file: which of the running sessions should get it now. */
function behindScreen(api: WizardApi, edited: SessionRef, result: ToolsSaveResult): Screen {
  const lines = [result.version ? `Saved (v${result.version}).` : "Saved.", result.note ?? ""];
  if (result.behind.length === 0) {
    return doneScreen("Saved", [...lines, "No running session is affected."].filter(Boolean));
  }
  const rows: Row[] = [
    { kind: "note", text: lines.filter(Boolean).join("\n") },
    { kind: "heading", text: "RUNNING SESSIONS THAT STILL HAVE THE OLD SETUP" },
    ...result.behind.map(
      (session): Row => ({
        kind: "check",
        key: session.id,
        label: session.name,
        hint: [session.role, session.activity.replace("_", " ")].filter(Boolean).join(" · "),
      }),
    ),
    {
      kind: "choice",
      key: "when",
      label: "A session that is working",
      options: [
        { value: "turn-end", label: "restarts when its turn ends" },
        { value: "now", label: "is interrupted" },
      ],
    },
    {
      kind: "button",
      label: "Apply to the ticked sessions",
      tone: "good",
      run: async (values) => {
        const targets = result.behind.filter((session) => values[session.id] === ON);
        if (targets.length === 0) return { close: true };
        const { results } = await api.call<RefreshResult>("POST", "/agents/refresh", {
          targets: targets.map((session) => session.id),
          when: values.when as RestartWhen,
        });
        return {
          to: doneScreen(
            "Applied",
            results.map((entry) => entry.error ?? APPLIED[entry.applied](entry.name)),
          ),
        };
      },
    },
    { kind: "button", label: "Leave them as they are", run: () => ({ close: true }) },
  ];
  return {
    title: "Apply to running sessions?",
    rows,
    values: Object.fromEntries(
      result.behind.map((session) => [session.id, onOff(session.id === edited.id)]),
    ),
  };
}

function build(api: WizardApi, info: ToolsInfo, local: Local): Screen {
  const { agent, view } = info;
  // A redraw keeps the switches as they are: only what it names in `values` changes.
  const redraw = (values: Values = {}): Outcome => ({
    replace: { ...build(api, info, local), values },
  });
  const rows: Row[] = [];
  const state = [agent.role ? `role ${agent.role}` : "no role", agent.activity.replace("_", " ")];
  rows.push({ kind: "note", text: state.join(" · ") });
  if (info.outOfDate) {
    rows.push({
      kind: "note",
      tone: "attention",
      text: "Its role changed since it was started; a restart brings that along too.",
    });
  }

  const { usage } = info;
  const now = api.now?.() ?? Date.now();
  // "never" only says something once the role's calls have been counted at all.
  const marks = hasRecord(usage);
  /** A switch with what the role's sessions did with the thing it switches. */
  const counted = (fig: Figures, on: boolean): Pick<CheckRow, "hint" | "hintTone"> =>
    // What is off and was never asked for says nothing: "never" is for what is on.
    usage && (on || fig.runs > 0 || fig.refused > 0)
      ? { hint: usageHint(fig, now), hintTone: marks && on && fig.runs === 0 ? NEVER : undefined }
      : {};
  /**
   * The header over a group's switched-off rows. They are placed by what is saved, not by the
   * switches, so that a row does not leave from under the cursor when it is switched.
   */
  const disabled = (group: string, indent: string, inside: Figures[], count: number): Row => {
    const open = local.opened.includes(group);
    return {
      kind: "button",
      label: `${indent}Disabled (${count}) ${open ? "⌄" : "›"}`,
      hint: asked(addFigures(inside), usage ? now : null),
      run: () => {
        local.opened = open
          ? local.opened.filter((name) => name !== group)
          : [...local.opened, group];
        return redraw();
      },
    };
  };

  const toolsOrigin = view.mode === "only" ? view.origins.tools : view.origins.deny_tools;
  const toolsOn = view.tools.filter((tool) => tool.on);
  const toolsOff = view.tools.filter((tool) => !tool.on);
  const unused = marks
    ? toolsOn.filter((tool) => figures(usage, "tool", tool.name).runs === 0).length
    : 0;
  const summary = marks ? `${toolsOn.length} on, ${unused} never used` : "";
  rows.push(
    {
      kind: "heading",
      text: ["BUILT-IN TOOLS", from(toolsOrigin), summary].filter(Boolean).join("  "),
    },
    {
      kind: "note",
      text: [
        view.mode === "only"
          ? "This session has only the ticked tools."
          : "This session has every tool that is not unticked, new ones included.",
        sinceLine(usage),
      ]
        .filter(Boolean)
        .join("\n"),
    },
  );
  const toolRow = (tool: ToolRow, indent: string): Row => ({
    kind: "check",
    key: toolKey(tool.name),
    label: `${indent}${tool.name}`,
    fixed: tool.fixed,
    ...counted(figures(usage, "tool", tool.name), tool.on),
  });
  for (const tool of toolsOn) rows.push(toolRow(tool, ""));
  if (toolsOff.length > 0) {
    rows.push(
      disabled(
        "tools",
        "",
        toolsOff.map((tool) => figures(usage, "tool", tool.name)),
        toolsOff.length,
      ),
    );
    if (local.opened.includes("tools"))
      for (const tool of toolsOff) rows.push(toolRow(tool, INDENT));
  }

  rows.push({ kind: "note", text: "" }, { kind: "heading", text: "MCP SERVERS" });
  for (const server of view.servers) {
    const open = local.expanded.includes(server.name);
    const count = server.tools
      ? `${server.tools.length} tool${server.tools.length === 1 ? "" : "s"}`
      : "";
    const place = server.from === "project" ? "from the project" : "";
    const whole = counted(serverFigures(usage, server.name), server.on);
    // The figures before the ›: a hint that does not fit is cut at its end.
    const hint = [place, count, whole.hint].filter(Boolean).join(" · ");
    rows.push({
      kind: "check",
      key: serverKey(server.name),
      label: server.name,
      fixed: server.fixed,
      hint: server.tools && !open ? `${hint} ›` : hint,
      hintTone: whole.hintTone,
      more:
        server.tools && !open
          ? () => {
              local.expanded.push(server.name);
              return redraw();
            }
          : undefined,
    });
    if (!open) continue;
    const of = (tool: ToolRow) => figures(usage, "tool", `mcp__${server.name}__${tool.name}`);
    const serverTool = (tool: ToolRow, indent: string): Row => ({
      kind: "check",
      key: serverToolKey(server.name, tool.name),
      label: `${indent}${tool.name}`,
      ...counted(of(tool), server.on && tool.on),
    });
    const on = (server.tools ?? []).filter((tool) => tool.on);
    const off = (server.tools ?? []).filter((tool) => !tool.on);
    for (const tool of on) rows.push(serverTool(tool, INDENT));
    if (off.length > 0) {
      const group = `server:${server.name}`;
      rows.push(disabled(group, INDENT, off.map(of), off.length));
      if (local.opened.includes(group)) {
        for (const tool of off) rows.push(serverTool(tool, INDENT + INDENT));
      }
    }
  }

  const rulesOrigin = [view.origins.allow, view.origins.deny].filter(Boolean)[0];
  rows.push(
    { kind: "note", text: "" },
    { kind: "heading", text: `RULES  ${from(rulesOrigin)}`.trimEnd() },
  );
  for (const rule of [...view.rules, ...local.rules]) {
    rows.push({
      kind: "check",
      key: ruleKey(rule.list, rule.rule),
      label: `${rule.list.padEnd(5)} ${rule.rule}`,
      hint: local.rules.includes(rule as Local["rules"][number]) ? "new" : "",
    });
  }
  rows.push(
    { kind: "input", key: "newRule", label: "Add a rule", placeholder: "Bash(git push *)" },
    {
      kind: "choice",
      key: "newRuleList",
      label: "It is",
      options: [
        { value: "deny", label: "refused" },
        { value: "allow", label: "allowed without asking" },
      ],
    },
    {
      kind: "button",
      label: "Add the rule",
      run: (values) => {
        const rule = values.newRule?.trim() ?? "";
        const list = values.newRuleList === "allow" ? "allow" : "deny";
        if (!rule) throw new Error("Type the rule first, for example Bash(git push *).");
        const known = [...view.rules, ...local.rules];
        if (known.some((entry) => entry.list === list && entry.rule === rule)) {
          throw new Error("That rule is already in the list.");
        }
        local.rules.push({ list, rule });
        return redraw({ newRule: "", [ruleKey(list, rule)]: ON });
      },
    },
  );

  const save =
    (scope: ToolsSaveRequest["scope"], file?: ToolsSaveRequest["file"]) =>
    async (values: Values): Promise<Outcome> => {
      const changes = changesFrom(info, local, values);
      if (changes.length === 0) throw new Error("Nothing was changed.");
      const send = async (when?: RestartWhen): Promise<Outcome> => {
        const request: ToolsSaveRequest = { target: agent.id, changes, scope, file, when };
        const result = await api.call<ToolsSaveResult>("POST", "/tools", request);
        if (scope === "file") return { to: behindScreen(api, agent, result) };
        if (result.applied === "ask") {
          return { to: restartScreen(agent, result.reason, send) };
        }
        return {
          to: doneScreen("Saved", [APPLIED[result.applied](agent.name), result.note ?? ""]),
        };
      };
      return send();
    };

  rows.push(
    { kind: "note", text: "" },
    {
      kind: "note",
      text: "",
      live: (values) => {
        const count = changesFrom(info, local, values).length;
        return count === 0 ? "No changes" : `${count} change${count === 1 ? "" : "s"}`;
      },
    },
    { kind: "button", label: `Save for ${agent.name} only`, tone: "good", run: save("agent") },
  );
  if (agent.role && agent.kind !== "main") {
    rows.push({
      kind: "button",
      label: `Save for ${agent.name} and next ${agent.role} agents`,
      hint: "until the workspace stops",
      tone: "good",
      run: save("run"),
    });
  }
  rows.push(
    {
      kind: "button",
      label: "Save globally…",
      hint: "into a role file or [defaults]",
      tone: "good",
      run: (values) => {
        if (changesFrom(info, local, values).length === 0) throw new Error("Nothing was changed.");
        return {
          to: {
            title: "Save where?",
            rows: [
              {
                kind: "note",
                text: "The change is written into the file; comments and everything else in it stay.\nThe previous version is kept in the history.",
              },
              ...info.files.map(
                (entry): Row => ({
                  kind: "button",
                  label: entry.label,
                  run: () => save("file", entry.file)(values),
                }),
              ),
              back,
            ],
          },
        };
      },
    },
    { kind: "button", label: "Cancel", run: () => ({ close: true }) },
  );
  return { title: `Tools: ${agent.name}`, rows, values: initialValues(info, local) };
}

/** The dialog for one session, by name or id. */
export async function toolsScreen(api: WizardApi, target: string): Promise<Screen> {
  const info = await api.call<ToolsInfo>("GET", `/tools?target=${encodeURIComponent(target)}`);
  return build(api, info, { rules: [], expanded: [], opened: [] });
}

/** Opened without a session: pick one first. */
export async function toolsPickScreen(api: WizardApi): Promise<Screen> {
  const state = await api.call<WorkspaceState>("GET", "/state");
  const sessions = [...(state.main ? [state.main] : []), ...state.agents];
  return {
    title: "Agent tools",
    rows: [
      { kind: "note", text: "Whose tools?" },
      ...sessions.map(
        (agent): Row => ({
          kind: "button",
          label: agent.name,
          hint: [agent.role, agent.outOfDate ? "role changed since start" : null]
            .filter(Boolean)
            .join(" · "),
          run: async () => ({ to: await toolsScreen(api, agent.id) }),
        }),
      ),
      close,
    ],
  };
}

/**
 * The leader mode switch: what it means, and the restart of the main session that makes it
 * take effect. The setting goes into the personal config.
 */
/**
 * The rows of the leader mode screen for how many sessions run at a time, and the values they
 * start with. Each number is a field for the personal config; one the project's config sets has
 * a second field for that file, and a line that says which of the two holds.
 */
function capsRows(api: WizardApi, caps: CapsInfo): { rows: Row[]; values: Values } {
  const defaults = { subleaders: DEFAULT_MAX_SUBLEADERS, workers: DEFAULT_MAX_WORKERS };
  const values: Values = {};
  const field = (key: "subleaders" | "workers", name: string, label: string): Row[] => {
    values[key] = String(caps.personal[key] ?? defaults[key]);
    const project = caps.project[key];
    if (project === undefined) return [{ kind: "input", key, label }];
    values[`project.${key}`] = String(project);
    return [
      { kind: "input", key: `project.${key}`, label: `${label}: this project` },
      { kind: "input", key, label: `${label}: yours, for every project` },
      {
        kind: "note",
        text: `The project's .dwa/config.toml sets [main] ${name}, and its number wins here over yours.`,
      },
    ];
  };
  const number = (text: string | undefined, now: string | undefined): number => {
    const value = Number((text ?? "").trim() || now);
    if (!Number.isInteger(value) || value < 1 || value > 20) {
      throw new Error("Give a whole number from 1 to 20.");
    }
    return value;
  };
  const save = async (given: Values): Promise<Outcome> => {
    const read = (key: string) => number(given[key], values[key]);
    const inProject = caps.project.subleaders !== undefined || caps.project.workers !== undefined;
    const result = await api.call<CapsInfo>("POST", "/main/caps", {
      subleaders: read("subleaders"),
      workers: read("workers"),
      ...(inProject
        ? {
            project: {
              subleaders:
                caps.project.subleaders === undefined ? undefined : read("project.subleaders"),
              workers: caps.project.workers === undefined ? undefined : read("project.workers"),
            },
          }
        : {}),
    });
    return {
      to: doneScreen("Limits saved", [
        `In this project, at most ${result.subleaders} ${result.subleaders === 1 ? "session that leads" : "sessions that lead"} a part, and ${result.workers} ${result.workers === 1 ? "agent" : "agents"} for each leading session.`,
        `${inProject ? "Your numbers are saved in your personal config, the project's in its .dwa/config.toml." : "Saved in your personal config."} They hold from the next agent that is started; nothing was restarted.`,
      ]),
    };
  };
  const rows: Row[] = [
    { kind: "heading", text: "How many run at a time" },
    {
      kind: "note",
      text: "A start beyond these is refused, and the session that asked is told what is running.\nThe steps of a workflow and the agents you start yourself are not counted.",
    },
    ...field("subleaders", "max_subleaders", "Sessions that lead a part"),
    ...field("workers", "max_workers", "Agents of each leading session"),
    { kind: "button", label: "Save the limits", run: save },
  ];
  return { rows, values };
}

export async function leaderScreen(api: WizardApi): Promise<Screen> {
  const [info, state, caps] = await Promise.all([
    api.call<LeaderInfo>("GET", "/main/leader"),
    api.call<WorkspaceState>("GET", "/state"),
    api.call<CapsInfo>("GET", "/main/caps"),
  ]);
  const limits = capsRows(api, caps);
  const title = `Leader mode: ${info.on ? "on" : "off"}`;
  const what = info.on
    ? "The main session leads: it hands work to agents and keeps the conversation with you,\nthe plan and the results. Off, it does the work itself, as an ordinary session."
    : "The main session does the work itself. On, it leads: it hands work to agents and keeps\nthe conversation with you, the plan and the results.";
  if (info.project) {
    return {
      title,
      rows: [
        { kind: "note", text: what },
        {
          kind: "note",
          tone: "attention",
          text: "The project's .dwa/config.toml sets this ([main] leader), which wins over your\npersonal setting. Change it there.",
        },
        ...limits.rows,
        close,
      ],
      values: limits.values,
    };
  }
  const main = state.main;
  if (!main) {
    return { title, rows: [{ kind: "note", text: "The workspace is not running." }, close] };
  }
  const send = async (when?: RestartWhen): Promise<Outcome> => {
    const result = await api.call<LeaderResult>("POST", "/main/leader", { on: !info.on, when });
    if (result.applied === "ask") return { to: restartScreen(main, result.reason, send) };
    return {
      to: doneScreen(`Leader mode: ${result.on ? "on" : "off"}`, [
        result.applied === "pending"
          ? "Saved in your personal config. The main session restarts when its turn ends."
          : "Saved in your personal config. The main session was restarted with its conversation.",
      ]),
    };
  };
  return {
    title,
    rows: [
      { kind: "note", text: what },
      {
        kind: "note",
        text: "The setting is yours, for every project ([main] leader in your personal config.toml).",
      },
      {
        kind: "button",
        label: info.on ? "Turn leader mode off…" : "Turn leader mode on…",
        tone: "good",
        run: () => send(),
      },
      ...limits.rows,
      close,
    ],
    values: limits.values,
  };
}

/** The amounts a text names: numbers apart by commas or spaces, a "$" before one allowed. */
export function parseLimits(text: string): number[] {
  const words = text.split(/[\s,;]+/).filter((word) => word !== "");
  return words.map((word) => {
    const value = Number(word.replace(/^\$/, ""));
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`"${word}" is not an amount. Give dollars above 0, such as 5, 10, 25.`);
    }
    return value;
  });
}

/** A rate as it is typed and shown: dollars a minute with two decimals. */
const rateText = (rate: number) => rate.toFixed(2);

/**
 * When the logo moves: whether at all, and the rates of spending at which each stronger effect
 * begins. Kept in the personal config; they hold within a few seconds.
 */
export async function logoScreen(api: WizardApi): Promise<Screen> {
  const [info, state] = await Promise.all([
    api.call<LogoInfo>("GET", "/logo"),
    api.call<WorkspaceState>("GET", "/state"),
  ]);
  const now =
    state.costs?.perMinute === undefined
      ? "Nothing is known yet of what is being spent."
      : `Spending now: $${rateText(state.costs.perMinute)} a minute, over the last minute.`;
  const what =
    "While a session works the logo moves, and the faster the workspace spends the more it does:\na slow fade below the first rate, then a band that crosses it, a faster band in colour, and\ntwo bands with sparks. It is still while nothing works.";
  const title = "Logo effects";
  if (info.project) {
    return {
      title,
      rows: [
        { kind: "note", text: what },
        { kind: "note", text: now },
        {
          kind: "note",
          tone: "attention",
          text: `${info.animate ? info.rates.map((rate) => `$${rateText(rate)}`).join(", ") : "Off"}, set in the project's .dwa/config.toml ([layout] logo_animation,\nlogo_rates), which wins over your personal setting. Change them there.`,
        },
        close,
      ],
    };
  }
  const save = async (values: Values): Promise<Outcome> => {
    const rates = ["sweep", "hot", "blaze"].map((key) => {
      const text = (values[key] ?? "").trim().replace(/^\$/, "");
      const rate = Number(text);
      if (text === "" || !Number.isFinite(rate) || rate <= 0) {
        throw new Error(
          `"${values[key] ?? ""}" is not a rate. Give dollars a minute, such as 0.50.`,
        );
      }
      return rate;
    });
    const result = await api.call<LogoInfo>("POST", "/logo", {
      animate: values.animate !== "off",
      rates,
    });
    return {
      to: doneScreen("Logo effects saved", [
        result.animate
          ? `The band from $${rateText(result.rates[0])} a minute, in colour from $${rateText(result.rates[1])}, with sparks from $${rateText(result.rates[2])}.`
          : "Off: the logo stays still.",
        "Saved in your personal config, for every project. It holds within a few seconds; nothing was restarted.",
      ]),
    };
  };
  const reset = async (): Promise<Outcome> => {
    await api.call<LogoInfo>("POST", "/logo", DEFAULT_LOGO);
    return { to: await logoScreen(api) };
  };
  return {
    title,
    rows: [
      { kind: "note", text: what },
      { kind: "note", text: now },
      {
        kind: "choice",
        key: "animate",
        label: "The logo",
        options: [
          { value: "on", label: "moves while sessions work" },
          { value: "off", label: "stays still" },
        ],
      },
      { kind: "heading", text: "Dollars a minute at which each effect begins" },
      { kind: "input", key: "sweep", label: "Sweep", placeholder: rateText(DEFAULT_LOGO.rates[0]) },
      {
        kind: "input",
        key: "hot",
        label: "Hot sweep",
        placeholder: rateText(DEFAULT_LOGO.rates[1]),
      },
      { kind: "input", key: "blaze", label: "Blaze", placeholder: rateText(DEFAULT_LOGO.rates[2]) },
      { kind: "button", label: "Save", tone: "good", run: save },
      { kind: "button", label: "Back to the built-in rates", run: reset },
      close,
    ],
    values: {
      animate: info.animate ? "on" : "off",
      sweep: rateText(info.rates[0]),
      hot: rateText(info.rates[1]),
      blaze: rateText(info.rates[2]),
    },
  };
}

/**
 * The limits on what is spent: amounts at which the workspace warns, kept in the personal
 * config. They stop nothing.
 */
export async function limitsScreen(api: WizardApi): Promise<Screen> {
  const [info, state] = await Promise.all([
    api.call<CostLimitsInfo>("GET", "/costs/limits"),
    api.call<WorkspaceState>("GET", "/state"),
  ]);
  const list = (limits: number[]) => limits.map((limit) => `$${limit}`).join(", ");
  const spent = state.costs
    ? `Spent since the main session began: $${state.costs.totalUsd.toFixed(2)}.`
    : "Nothing is known yet of what has been spent.";
  const what =
    "When the main session and its agents together have spent one of these amounts, the feed\nsays so, the cost in the top bar and the status pane changes colour, and a monitor you set\nup is told. Nothing is stopped.";
  const title = "Cost limits";
  if (info.project) {
    return {
      title,
      rows: [
        { kind: "note", text: what },
        { kind: "note", text: spent },
        {
          kind: "note",
          tone: "attention",
          text: `${list(info.limits) || "None"}, set in the project's .dwa/config.toml ([main] cost_limits),\nwhich wins over your personal setting. Change them there.`,
        },
        close,
      ],
    };
  }
  const save = async (values: Values): Promise<Outcome> => {
    const result = await api.call<CostLimitsInfo>("POST", "/costs/limits", {
      limits: parseLimits(values.limits ?? ""),
    });
    return {
      to: doneScreen("Cost limits saved", [
        result.limits.length > 0
          ? `A warning at ${list(result.limits)}.`
          : "No limits: nothing warns about what is spent.",
        "Saved in your personal config, for every project. They hold at once; nothing was restarted.",
      ]),
    };
  };
  return {
    title,
    rows: [
      { kind: "note", text: what },
      { kind: "note", text: spent },
      {
        kind: "input",
        key: "limits",
        label: "Amounts in dollars",
        placeholder: "5, 10, 25 (empty for none)",
      },
      { kind: "button", label: "Save the limits", tone: "good", run: save },
      close,
    ],
    values: { limits: info.limits.join(", ") },
  };
}
