// Pure functions that turn workspace state into what the panes show. No terminal code here,
// so everything is unit-tested without a renderer.
import { DEFAULT_KEY_PREFIX } from "../shared/constants.ts";
import { contextText } from "../shared/context.ts";
import type {
  AgentActivity,
  AgentInfo,
  UsageLimit,
  WorkflowRunInfo,
  WorkflowRunState,
  WorkflowStepInfo,
  WorkspaceState,
} from "../shared/protocol.ts";
import { capabilityLines, type SessionSummary } from "../shared/roles.ts";
import { SHORTCUT_CATEGORIES, type ShortcutCategory } from "../shared/shortcuts.ts";
import { BUILTIN_TOOLS } from "../shared/tools.ts";
import { buildTree, type TreeNode } from "../shared/tree.ts";

export type Tone = "good" | "muted" | "attention" | "bad";

export interface ActivityStyle {
  glyph: string;
  label: string;
  tone: Tone;
}

const ACTIVITY: Record<AgentActivity, ActivityStyle> = {
  starting: { glyph: "…", label: "starting", tone: "muted" },
  working: { glyph: "●", label: "working", tone: "good" },
  idle: { glyph: "○", label: "idle", tone: "muted" },
  needs_user: { glyph: "◆", label: "needs you", tone: "attention" },
  error: { glyph: "✖", label: "error", tone: "bad" },
};

export function activityStyle(activity: AgentActivity): ActivityStyle {
  return ACTIVITY[activity];
}

/** What the user should know about a session that is not as its role says any more. */
export function agentNotices(agent: AgentInfo): string[] {
  if (agent.pendingRestart) return ["restarts at turn end"];
  if (agent.outOfDate) return ["role changed since start"];
  return [];
}

/**
 * Breaks a line into at most `lines` rows of `width` characters, at a space or comma where
 * there is one; what does not fit after that ends in an ellipsis.
 */
export function wrap(text: string, width: number, lines = 2): string[] {
  if (width <= 0) return [];
  const rows: string[] = [];
  let rest = text;
  while (rest.length > width && rows.length < lines - 1) {
    const at = rest.lastIndexOf(" ", width);
    const cut = at > width / 2 ? at : width;
    rows.push(rest.slice(0, cut).trimEnd());
    // Later rows are indented, so a continued line reads as one.
    rest = `  ${rest.slice(cut).trimStart()}`;
  }
  rows.push(fit(rest, width));
  return rows;
}

/**
 * Breaks every line of a text into rows of at most `width` characters, at a space where there is
 * one. Nothing is left out, and a continued line keeps the indent it started with.
 */
export function wrapAll(text: string, width: number): string[] {
  const rows: string[] = [];
  for (const line of text.split("\n")) {
    const indent = /^ */.exec(line)?.[0] ?? "";
    // An indent that leaves no room for words is dropped rather than kept.
    const lead = indent.length < width / 2 ? indent : "";
    const room = Math.max(1, width - lead.length);
    let rest = line.slice(indent.length);
    while (rest.length > room) {
      const at = rest.lastIndexOf(" ", room);
      const cut = at > room / 2 ? at : room;
      rows.push(lead + rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).trimStart();
    }
    rows.push(lead + rest);
  }
  return rows;
}

/**
 * What a session was started with besides its tools, in a few short lines: the MCP servers,
 * plugins and skills, each only when there is something to say. The tools are a count
 * (`toolCount`) that opens their dialog.
 */
export function capabilityNote(summary: SessionSummary | null): string[] {
  if (!summary) return [];
  const lines = new Map(capabilityLines(summary));
  const note: string[] = [];
  if (summary.mcp.length > 0) note.push(`mcp ${lines.get("mcp")}`);
  if (summary.plugins.length > 0) note.push(`plugins ${lines.get("plugins")}`);
  if (summary.skills) note.push(`skills ${lines.get("skills")}`);
  return note;
}

/**
 * How many of its built-in tools a session has called, and how many it has. Null when what
 * it was started with was not recorded.
 */
export function toolCount(
  summary: SessionSummary | null,
  called: string[] = [],
): { used: number; total: number } | null {
  if (!summary) return null;
  const has = (summary.tools ?? [...BUILTIN_TOOLS]).filter(
    (name) => !summary.denyTools.includes(name),
  );
  return { used: has.filter((name) => called.includes(name)).length, total: has.length };
}

/** A spend as the panes show it: "$0.42". */
export function spent(costUsd: number | null | undefined): string | null {
  return costUsd == null ? null : `$${costUsd.toFixed(2)}`;
}

/**
 * How an agent is shown. An agent blocked on a question it asked is "waiting", which matters
 * more than the tool call that carries the question; when it waits on the user it needs them.
 */
export function agentStyle(agent: AgentInfo): ActivityStyle {
  if (agent.waitingOn === "user") return { glyph: "◆", label: "asks you", tone: "attention" };
  if (agent.waitingOn) {
    return { glyph: "◷", label: `waiting on ${agent.waitingOn}`, tone: "muted" };
  }
  return activityStyle(agent.activity);
}

/** The one-line note under an agent: its own progress report while it works, else the detail. */
export function agentNote(agent: AgentInfo): string | null {
  if (agent.waitingOn) return null;
  if (agent.activity === "working" && agent.progress) return agent.progress;
  return agent.detail;
}

/** What a row of the agents pane stands for. */
export type TreeRowKind =
  | "main"
  | "lead"
  | "agent"
  | "finished"
  | "workflow"
  /** The title of the history, which clears it, and an agent that has ended. */
  | "history-head"
  | "history";

/**
 * One row of the agents pane, which shows who works for whom as a tree: the main session, a
 * session that leads a part, any other agent, an agent that has finished for a part, or a
 * workflow run. A part and a run take two lines, the rest one. Under the tree comes the history:
 * a title after an empty line, then the agents that have ended, the newest first, each with what
 * it cost.
 */
export interface TreeRow {
  /** Stays the same while the thing it stands for is there: the cursor follows it. */
  key: string;
  kind: TreeRowKind;
  height: 1 | 2;
  /** 0 for the main session and what nobody running started. */
  depth: number;
  /** For each level above this row's own, whether its line goes on below this row. */
  rails: boolean[];
  /** The last one under its parent: its own line ends here. */
  last: boolean;
  /** Something is under it, so a line starts beneath its name. */
  parent: boolean;
  /** 1-based position among the running agents, the number used with the prefix key. */
  position?: number;
  /** The running session it stands for. */
  agentId?: string;
  /** The workflow run it stands for. */
  runId?: number;
  name: string;
  /** Role, when it differs from the name. */
  role: string | null;
  open: boolean;
  style: ActivityStyle;
  detail: string | null;
  /** How full the session's context is, for the main session and one that leads a part. */
  contextPercent?: number | null;
  /** Of a part: how many of its agents have reported, and what it has cost. */
  part?: { done: number; total: number; cost: string | null };
  /** Of an agent in the history: what it spent in all; null when it never said. */
  cost?: string | null;
  /** How many of its built-in tools the session has called, and how many it has. */
  tools?: { used: number; total: number };
  /** The question it waits for the user to answer. */
  questionId?: number;
  /** The running agents that end with it when it is stopped, by name. */
  workers: string[];
  /** What the session may use, as short lines; shown for the selected row. */
  capabilities: string[];
  /** What is about to change for the session, or could: shown for the selected row. */
  notices: string[];
}

const STOPPED: ActivityStyle = { glyph: "–", label: "stopped", tone: "muted" };
const REPORTED: ActivityStyle = { glyph: "✓", label: "done", tone: "muted" };

/** The rows of the agents pane, top to bottom. */
export function tree(state: WorkspaceState): TreeRow[] {
  const rows: TreeRow[] = [];
  const built = buildTree(state);
  const positions = new Map(state.agents.map((agent, index) => [agent.id, index + 1]));
  const question = (agentId: string) =>
    state.questions.find((item) => item.fromId === agentId && item.to === "user")?.id;
  const running = (nodes: TreeNode[]): string[] =>
    nodes.flatMap((item) =>
      item.kind === "agent"
        ? [item.agent.name, ...running(item.children)]
        : item.kind === "workflow"
          ? running(item.children)
          : [],
    );
  const agentRow = (agent: AgentInfo, children: TreeNode[]) => {
    const tools = toolCount(agent.capabilities, agent.toolsUsed);
    return { ...agentPart(agent, children), ...(tools ? { tools } : {}) };
  };
  const agentPart = (agent: AgentInfo, children: TreeNode[]) => ({
    agentId: agent.id,
    name: agent.name,
    role: agent.role && agent.role !== agent.name ? agent.role : null,
    open: agent.open,
    style: agentStyle(agent),
    detail: agentNote(agent),
    questionId: question(agent.id),
    workers: running(children),
    capabilities: capabilityNote(agent.capabilities),
    notices: agentNotices(agent),
  });

  const walk = (nodes: TreeNode[], depth: number, rails: boolean[]) => {
    nodes.forEach((item, index) => {
      const last = index === nodes.length - 1;
      const place = { depth, rails, last };
      const below = depth === 0 ? rails : [...rails, !last];
      if (item.kind === "finished") {
        rows.push({
          ...place,
          key: `done:${item.agent.id}`,
          kind: "finished",
          height: 1,
          parent: false,
          name: item.agent.name,
          role: null,
          open: false,
          style: item.agent.result === null ? STOPPED : REPORTED,
          detail: item.agent.result,
          workers: [],
          capabilities: [],
          notices: [],
        });
        return;
      }
      if (item.kind === "workflow") {
        const line = workflowLine(item.run);
        const done = item.run.steps.filter((step) => step.state === "done").length;
        const stuck = item.run.steps.some((step) => step.needsAttention);
        rows.push({
          ...place,
          key: `run:${item.run.id}`,
          kind: "workflow",
          height: 2,
          parent: item.children.length > 0,
          runId: item.run.id,
          name: line.heading,
          role: null,
          open: false,
          style: stuck
            ? { glyph: "◆", label: "needs you", tone: "attention" }
            : { glyph: "●", label: "running", tone: "good" },
          detail: `${done} of ${item.run.steps.length} steps`,
          workers: running(item.children),
          capabilities: [],
          notices: [],
        });
        walk(item.children, depth + 1, below);
        return;
      }
      const { agent } = item;
      const part = agent.part;
      rows.push({
        ...place,
        ...agentRow(agent, item.children),
        key: agent.id,
        kind: agent.lead ? "lead" : "agent",
        height: agent.lead ? 2 : 1,
        parent: item.children.length > 0,
        position: positions.get(agent.id),
        ...(agent.lead ? { contextPercent: agent.telemetry?.contextPercent ?? null } : {}),
        ...(part
          ? {
              part: {
                done: part.done,
                total: part.total,
                cost: part.costUsd === null ? null : `$${part.costUsd.toFixed(2)}`,
              },
            }
          : {}),
      });
      walk(item.children, depth + 1, below);
    });
  };

  if (state.main) {
    rows.push({
      ...agentRow(state.main, built.under),
      key: MAIN_ROW,
      kind: "main",
      height: 1,
      depth: 0,
      rails: [],
      last: true,
      parent: built.under.length > 0,
      role: null,
      open: true,
      contextPercent: state.main.telemetry?.contextPercent ?? null,
    });
    walk(built.under, 1, []);
  }
  walk(built.top, 0, []);

  const history = state.history ?? [];
  if (history.length > 0) {
    const plain = {
      depth: 0,
      rails: [],
      last: true,
      parent: false,
      role: null,
      open: false,
      workers: [],
      capabilities: [],
      notices: [],
    };
    rows.push({
      ...plain,
      key: HISTORY_ROW,
      kind: "history-head",
      // After the tree comes an empty line; with no tree above it the title stands alone.
      height: rows.length > 0 ? 2 : 1,
      name: `HISTORY ${history.length}`,
      style: STOPPED,
      detail: null,
    });
    for (const agent of history) {
      rows.push({
        ...plain,
        key: `gone:${agent.id}`,
        kind: "history",
        height: 1,
        name: agent.name,
        role: agent.role && agent.role !== agent.name ? agent.role : null,
        style: agent.result === null ? STOPPED : REPORTED,
        detail: agent.result,
        cost: spent(agent.costUsd),
      });
    }
  }
  return rows;
}

/** The key of the row that is the history's title. */
export const HISTORY_ROW = "history";

/** The key of the main session's row. */
export const MAIN_ROW = "main";

/** A piece of a line of the agents pane with how it is to be shown. */
export interface Seg {
  text: string;
  tone?: Tone;
  bold?: boolean;
  dim?: boolean;
}

/** What is said of a row at the right of its one line: the tool in use, else the state. */
function shortStatus(row: TreeRow): string {
  const waiting = /^waiting on (.+)$/.exec(row.style.label);
  // Whom it waits on says more in a few columns than that it waits.
  if (waiting) return `${row.style.glyph} ${waiting[1]}`;
  const text = row.style.label === "working" && row.detail ? row.detail : row.style.label;
  return `${row.style.glyph} ${text}`;
}

/**
 * The lines of a row at `width` columns, without the two columns of marks before them. A wide
 * pane (24 columns and more) gives each level two columns and a line down to what is under
 * it; a narrower one a single column and the state as its glyph alone; below 16 columns there
 * are no lines at all, only an indent of at most two.
 */
export function treeLines(row: TreeRow, width: number): Seg[][] {
  const wide = width >= 24;
  const rails = width >= 16;
  const cell = (on: boolean, glyph = "│") => (rails ? (on ? glyph : " ") + (wide ? " " : "") : "");
  const before = rails
    ? row.rails.map((on) => cell(on)).join("")
    : " ".repeat(Math.min(row.depth, 2));
  const first = before + (row.depth > 0 ? cell(true, row.last ? "└" : "├") : "");
  const second =
    before +
    (row.depth > 0 ? cell(!row.last) : "") +
    (rails ? (row.parent ? "│" : " ") + (wide ? "  " : " ") : " ");
  const room = Math.max(0, width - first.length);
  const number = row.position === undefined ? "" : `${row.position} `;

  if (row.kind === "main") {
    const status = `${row.style.glyph} ${row.style.label}`;
    const context = row.contextPercent == null ? null : `ctx ${Math.round(row.contextPercent)}%`;
    const line: Seg[] = [{ text: fit(row.name, room), bold: true }];
    let used = Math.min(row.name.length, room);
    if (used + 2 + (wide ? status.length : 1) <= room) {
      line.push({ text: `  ${wide ? status : row.style.glyph}`, tone: row.style.tone });
      used += 2 + (wide ? status.length : 1);
    }
    if (context && used + 2 + context.length <= room) {
      line.push({ text: `  ${context}`, tone: contextTone(row.contextPercent ?? 0) });
    }
    return [line];
  }

  if (row.kind === "history-head") {
    const clear = "clear";
    const title: Seg[] = [
      { text: fit(row.name, Math.max(0, width - clear.length - 1)), bold: true },
      ...(width >= row.name.length + clear.length + 2
        ? [{ text: " ".repeat(width - row.name.length - clear.length) }, { text: clear, dim: true }]
        : []),
    ];
    return row.height === 2 ? [[], title] : [title];
  }

  if (row.kind === "history") {
    // The name at the left, what it cost at the right; its report is under the list when chosen.
    const cost = row.cost ?? "";
    const left = Math.max(0, width - (cost ? cost.length + 1 : 0));
    const head = fit(`${row.style.glyph} ${row.name}`, left);
    const role =
      row.role && left - head.length >= 2 + Math.min(row.role.length, 3)
        ? `  ${fit(row.role, left - head.length - 2)}`
        : "";
    return [
      [
        { text: head + role, dim: true },
        ...(cost
          ? [
              { text: " ".repeat(Math.max(1, width - head.length - role.length - cost.length)) },
              { text: cost, dim: true },
            ]
          : []),
      ],
    ];
  }

  if (row.kind === "finished") {
    const head = `${row.style.glyph} ${row.name}`;
    const rest = room - head.length - 2;
    return [
      [
        { text: first, dim: true },
        { text: fit(head, room), dim: true },
        ...(row.detail && rest >= 4 ? [{ text: `  ${fit(row.detail, rest)}`, dim: true }] : []),
      ],
    ];
  }

  if (row.height === 2) {
    // What the part has used, at the right of its name: the context, then the cost.
    const figures: Seg[] = [];
    if (row.contextPercent != null) {
      figures.push({
        text: `${Math.round(row.contextPercent)}%`,
        tone: contextTone(row.contextPercent),
      });
    }
    if (row.part?.cost && wide) figures.push({ text: row.part.cost, dim: true });
    const right = figures.map((seg) => seg.text).join(" ");
    const mark = row.notices.length > 0 ? " ↻" : "";
    const left = Math.max(0, room - (right ? right.length + 1 : 0) - mark.length);
    const name = fit(`${number}${row.name}`, left);
    const role =
      row.role && left - name.length >= 2 + Math.min(row.role.length, 3) ? row.role : null;
    const shownRole = role ? `  ${fit(role, left - name.length - 2)}` : "";
    const pad = right
      ? Math.max(1, room - name.length - shownRole.length - mark.length - right.length)
      : 0;
    const top: Seg[] = [
      { text: first, dim: true },
      { text: name, bold: true },
      ...(shownRole ? [{ text: shownRole, dim: true }] : []),
      ...(mark ? [{ text: mark, tone: "attention" as Tone }] : []),
      ...(right ? [{ text: " ".repeat(pad) }] : []),
      ...figures.flatMap((seg, index) => (index === 0 ? [seg] : [{ text: " " }, seg])),
    ];
    const status = wide ? `${row.style.glyph} ${row.style.label}` : row.style.glyph;
    const under = Math.max(0, width - second.length);
    const restOf = under - status.length - 3;
    // How far it is, in words where they fit and as "2/3" where they do not.
    const counts =
      row.kind === "lead"
        ? row.part && row.part.total > 0
          ? [`${row.part.done} of ${row.part.total} done`, `${row.part.done}/${row.part.total}`]
          : []
        : row.detail
          ? [row.detail, row.detail.replace(/^(\d+) of (\d+) .*$/, "$1/$2")]
          : [];
    const note =
      counts.find((text) => wide && text.length <= restOf) ??
      counts.at(-1) ??
      (row.kind === "lead" ? row.detail : null);
    return [
      top,
      [
        { text: second, dim: true },
        { text: fit(status, under), tone: row.style.tone },
        ...(note && restOf >= 3 ? [{ text: ` · ${fit(note, restOf)}`, dim: true }] : []),
      ],
    ];
  }

  // One line: the number and name at the left, what it is doing at the right.
  const status = rails && wide ? shortStatus(row) : row.style.glyph;
  const shown = fit(status, Math.max(1, Math.floor(room / 2)));
  const mark = row.notices.length > 0 ? " ↻" : "";
  const left = Math.max(0, room - shown.length - 1 - mark.length);
  const name = fit(`${number}${row.name}`, left);
  const role =
    row.role && left - name.length >= 2 + Math.min(row.role.length, 3)
      ? `  ${fit(row.role, left - name.length - 2)}`
      : "";
  const pad = Math.max(1, room - name.length - role.length - mark.length - shown.length);
  return [
    [
      { text: first, dim: true },
      { text: name, bold: true },
      ...(role ? [{ text: role, dim: true }] : []),
      ...(mark ? [{ text: mark, tone: "attention" as Tone }] : []),
      { text: " ".repeat(pad) },
      { text: shown, tone: row.style.tone },
    ],
  ];
}

/** How full a context is, as a tone: nothing to remark on until it is getting full. */
function contextTone(percent: number): Tone {
  return percent >= 90 ? "bad" : percent >= 70 ? "attention" : "muted";
}

/** How many lines the rows before `index` take. */
export function linesBefore(rows: TreeRow[], index: number): number {
  return rows.slice(0, index).reduce((sum, row) => sum + row.height, 0);
}

/**
 * The title of the agents pane: "AGENTS 3", or "AGENTS 4–15 of 20" when the list is longer
 * than its `height` lines and scrolled to `top`. Counts running agents, by their numbers.
 */
export function agentsRange(rows: TreeRow[], top: number, height: number): string {
  const total = rows.filter((row) => row.position !== undefined).length;
  const lines = linesBefore(rows, rows.length);
  if (lines <= height) return `AGENTS ${total}`;
  const seen = rows.filter((row, index) => {
    const at = linesBefore(rows, index);
    return row.position !== undefined && at >= top && at + row.height <= top + height;
  });
  const first = seen[0]?.position;
  const last = seen.at(-1)?.position;
  if (first === undefined || last === undefined) return `AGENTS ${total}`;
  return `AGENTS ${first}–${last} of ${total}`;
}

/**
 * The agents by what they are doing, what needs the user first: "1 needs you · 2 working · 3 idle".
 * Only the states some agent is in, so it is empty without agents.
 */
export function agentsSummary(state: WorkspaceState): string {
  const order: AgentActivity[] = ["needs_user", "error", "working", "starting", "idle"];
  const labels = order.map((activity) => activityStyle(activity).label);
  // An agent blocked on another agent's answer is neither working nor idle.
  labels.splice(3, 0, "waiting");
  const counts = new Map<string, number>();
  for (const agent of state.agents) {
    const label =
      agent.waitingOn === "user"
        ? activityStyle("needs_user").label
        : agent.waitingOn
          ? "waiting"
          : activityStyle(agent.activity).label;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return labels
    .filter((label) => counts.has(label))
    .map((label) => `${counts.get(label)} ${label}`)
    .join(" · ");
}

/** Shortens text to `max` characters, ending in an ellipsis when something was cut. */
export function fit(text: string, max: number): string {
  if (max <= 0) return "";
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Moves a list cursor by `delta`, staying inside the list. */
export function moveCursor(current: number, delta: number, count: number): number {
  if (count === 0) return 0;
  return Math.max(0, Math.min(count - 1, current + delta));
}

/**
 * A thin meter in two parts, "━━━" and "─────", so the part in use can be coloured and the rest
 * dimmed. Anything above zero shows at least one cell.
 */
export function bar(percent: number, width: number): [used: string, rest: string] {
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = clamped > 0 ? Math.max(1, Math.round((clamped / 100) * width)) : 0;
  return ["━".repeat(filled), "─".repeat(width - filled)];
}

/** Tone for a usage or context percentage. */
export function percentTone(percent: number): Tone {
  if (percent >= 90) return "bad";
  if (percent >= 70) return "attention";
  return "good";
}

/** "in 2h 5m", "in 3d 4h", "in 12m"; null when the time is unknown or already past. */
export function untilReset(resetsAt: number | null, nowMs: number): string | null {
  if (resetsAt === null) return null;
  const minutes = Math.round((resetsAt * 1000 - nowMs) / 60000);
  if (minutes <= 0) return null;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return `in ${days}d ${hours}h`;
  if (hours > 0) return `in ${hours}h ${minutes % 60}m`;
  return `in ${minutes}m`;
}

/** "just now", "5 min ago", "2 h ago", "3 d ago". */
export function ago(thenMs: number, nowMs: number): string {
  const minutes = Math.floor((nowMs - thenMs) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
}

/** "C-q" becomes "Ctrl+Q", "M-a" becomes "Alt+A"; anything else is shown as written. */
export function formatKey(tmuxKey: string): string {
  const match = tmuxKey.match(/^([CMS])-(.+)$/);
  if (!match) return tmuxKey;
  const modifier = { C: "Ctrl", M: "Alt", S: "Shift" }[match[1] as "C" | "M" | "S"];
  const key = match[2] ?? "";
  return `${modifier}+${key.length === 1 ? key.toUpperCase() : key}`;
}

const STEP: Record<WorkflowStepInfo["state"], ActivityStyle> = {
  pending: { glyph: "○", label: "pending", tone: "muted" },
  running: { glyph: "●", label: "running", tone: "good" },
  done: { glyph: "✓", label: "done", tone: "good" },
  failed: { glyph: "✖", label: "failed", tone: "bad" },
  skipped: { glyph: "–", label: "skipped", tone: "muted" },
  rejected: { glyph: "◆", label: "needs you", tone: "attention" },
};

/** How a workflow step's state shows: a sign, a word and a colour. */
export function stepStyle(state: WorkflowStepInfo["state"]): ActivityStyle {
  return STEP[state];
}

const RUN_TONE: Record<WorkflowRunState, Tone> = {
  running: "good",
  done: "muted",
  failed: "bad",
  cancelled: "muted",
};

export interface WorkflowLine {
  id: number;
  /** "#3 feature". */
  heading: string;
  state: WorkflowRunState;
  tone: Tone;
  /** What its agents have spent together; null while none has said. */
  cost: string | null;
  /**
   * The steps, each with what its agents spent, of a run in progress and of one shown
   * `expanded`; any other finished run is its heading only.
   */
  steps: { name: string; style: ActivityStyle; cost: string | null }[];
  /** Of a run that has ended only: whether its steps are shown. Such a run opens and closes. */
  expanded?: boolean;
}

export function workflowLine(run: WorkflowRunInfo, expanded = false): WorkflowLine {
  return {
    id: run.id,
    heading: `#${run.id} ${run.name}`,
    state: run.state,
    tone: RUN_TONE[run.state],
    cost: spent(run.costUsd),
    steps:
      run.state === "running" || expanded
        ? run.steps.map((step) => ({
            name: step.id,
            style: step.needsAttention
              ? { glyph: "◆", label: "needs you", tone: "attention" }
              : STEP[step.state],
            cost: spent(step.costUsd),
          }))
        : [],
    ...(run.state === "running" ? {} : { expanded }),
  };
}

export interface Meter {
  label: string;
  /** Null when the value is not reported; shown as N/A, never guessed. */
  percent: number | null;
  /** The value in words, at the right of the title: "34%", "5%/1M". Null when not reported. */
  value: string | null;
  /** Shown dimmed after the label: when a limit resets. */
  note: string | null;
}

export interface StatusModel {
  /** The session the status, model and cost belong to: the shown agent in focus, otherwise main. */
  subject: AgentInfo | null;
  subjectStyle: ActivityStyle | null;
  model: string | null;
  cost: string | null;
  /**
   * What the main session and every agent started since it began have spent together, the ones
   * that are gone included. Null while nothing is known.
   */
  total: string | null;
  context: Meter;
  /** What was spent against the next limit on it; null without limits (`[main] cost_limits`). */
  spend: Meter | null;
  limits: Meter[];
  /** Agents (and main) waiting for the user, by name. */
  waiting: { name: string; detail: string | null }[];
  /** Open questions, oldest first. */
  questions: { id: number; forUser: boolean; heading: string; text: string }[];
  /** Latest messages to the user, newest first. */
  inbox: { from: string; age: string }[];
  /** The workflow runs in progress, newest first, with their steps. */
  workflows: WorkflowLine[];
  /** The runs that have ended, newest first; the last one with its steps. */
  history: WorkflowLine[];
}

function limitMeter(label: string, limit: UsageLimit | null | undefined, nowMs: number): Meter {
  return {
    label,
    percent: limit?.usedPercent ?? null,
    value: limit ? `${Math.round(limit.usedPercent)}%` : null,
    note: limit ? untilReset(limit.resetsAt, nowMs) : null,
  };
}

/** A dollar amount as short as it reads: "$5", "$2.50". */
export function dollars(amount: number): string {
  return `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
}

/**
 * What was spent and the limit it is held against: the next one, or the highest once every
 * one has been passed. Null while nothing is known of the cost.
 */
export function costLine(
  costs: WorkspaceState["costs"],
): { text: string; passed: boolean; percent: number | null } | null {
  if (!costs) return null;
  const total = `$${costs.totalUsd.toFixed(2)}`;
  const limits = costs.limits ?? [];
  const next = limits.find((limit) => limit > costs.totalUsd);
  const passed = costs.crossed != null;
  if (next !== undefined) {
    return { text: `${total} / ${dollars(next)}`, passed, percent: (costs.totalUsd / next) * 100 };
  }
  const top = limits.at(-1);
  if (top === undefined) return { text: total, passed: false, percent: null };
  return { text: `${total} > ${dollars(top)}`, passed: true, percent: 100 };
}

/** `expanded` holds the ids of the ended runs whose steps are shown; the others are a line each. */
export function statusModel(
  state: WorkspaceState,
  nowMs: number,
  expanded: ReadonlySet<number> = new Set(),
): StatusModel {
  const everyone = [...(state.main ? [state.main] : []), ...state.agents];
  const subject =
    state.agents.find((agent) => agent.id === state.focused) ??
    state.agents.find((agent) => agent.open) ??
    state.main;
  const telemetry = subject?.telemetry ?? null;
  const main = state.main?.telemetry ?? null;
  const spend = costLine(state.costs);
  return {
    subject,
    subjectStyle: subject ? agentStyle(subject) : null,
    model: telemetry?.model ?? null,
    cost: telemetry?.costUsd == null ? null : `$${telemetry.costUsd.toFixed(2)}`,
    total: state.costs ? `$${state.costs.totalUsd.toFixed(2)}` : null,
    // Always the main session's: an agent's own is on the status line of its pane.
    context: {
      label: subject && subject !== state.main ? "main context" : "context",
      percent: main?.contextPercent ?? null,
      value: contextText(main?.contextPercent ?? null, main?.contextSize ?? null),
      note: null,
    },
    spend:
      spend && spend.percent !== null
        ? {
            label: "cost",
            percent: spend.percent,
            value: spend.text,
            note: state.costs?.crossed != null ? `passed ${dollars(state.costs.crossed)}` : null,
          }
        : null,
    // The account's, as the daemon keeps them for the main session's profile: the main
    // session alone repeats an old figure while it waits and its agents spend.
    limits: [
      limitMeter("5 hours", state.usage ? state.usage.fiveHour : main?.fiveHour, nowMs),
      limitMeter("7 days", state.usage ? state.usage.sevenDay : main?.sevenDay, nowMs),
    ],
    waiting: everyone
      .filter((agent) => agent.activity === "needs_user")
      .map((agent) => ({ name: agent.name, detail: agent.detail })),
    questions: state.questions.map((question) => ({
      id: question.id,
      forUser: question.to === "user",
      heading: `#${question.id} ${question.from} → ${question.to === "user" ? "you" : question.to}`,
      text: question.question,
    })),
    inbox: state.inbox.map((message) => ({
      from: message.from,
      age: ago(message.createdAt, nowMs),
    })),
    workflows: state.workflows
      .filter((run) => run.state === "running")
      .map((run) => workflowLine(run)),
    history: state.workflows
      .filter((run) => run.state !== "running")
      .map((run) => workflowLine(run, expanded.has(run.id))),
  };
}

/** The subject that opens the popup of fixes on its form for reporting a problem. */
export const REPORT_SUBJECT = "report";

/** What a click on a part of the top bar does. */
export type TopbarAction =
  | { menu: ShortcutCategory }
  | { toggle: "shell" | "feed" }
  | { workspace: "detach" | "stop" }
  | { popup: "questions" | "messages" | "fixes" | "limits"; subject?: string };

export interface TopbarSegment {
  text: string;
  /** Columns from the bar's left edge. */
  x: number;
  tone?: Tone;
  /** Drawn in inverse video: a toggle that is on. */
  on?: boolean;
  /** Kept dim: separators and the key hint. */
  quiet?: boolean;
  action?: TopbarAction;
}

/**
 * The top bar, left to right: the shortcut categories (each opens its dropdown), the pane
 * toggles, the button for reporting a problem, what was spent (it opens the limits on that),
 * what waits for the user (proposed fixes, open
 * questions, unread messages). At the right edge are the buttons that leave the workspace
 * (detach, and stop, which asks first), and before them the keys, each when there is room.
 * Segments that do not fit are left out from the right.
 */
export function topbarModel(state: WorkspaceState | null, width: number): TopbarSegment[] {
  const parts: Omit<TopbarSegment, "x">[] = [];
  const separator = () => parts.push({ text: " │ ", quiet: true });
  // Each button has a space at both ends, which is the gap between two of them.
  SHORTCUT_CATEGORIES.forEach((category) => {
    parts.push({ text: ` ${category} `, action: { menu: category } });
  });
  separator();
  const shell = state?.shell?.open ?? false;
  parts.push({ text: " Shell ", on: shell, action: { toggle: "shell" } });
  parts.push({ text: " Feed ", on: state?.feed?.open ?? false, action: { toggle: "feed" } });
  separator();
  // Always there: a session or a role that lacks something is reported from here.
  parts.push({ text: " Report ", action: { popup: "fixes", subject: REPORT_SUBJECT } });
  const spend = costLine(state?.costs);
  parts.push({
    text: ` ${spend?.text ?? "Cost"} `,
    tone: spend?.passed ? "attention" : undefined,
    action: { popup: "limits" },
  });
  const questions = state?.questions.filter((question) => question.to === "user").length ?? 0;
  const waiting = state?.questions.length ?? 0;
  const messages = state?.inbox.length ?? 0;
  const fixes = state?.fixes ?? 0;
  if (waiting > 0 || messages > 0 || fixes > 0) separator();
  // A fix an agent's report led to waits for the user's decision.
  if (fixes > 0) {
    parts.push({ text: ` ✚ ${fixes} `, tone: "attention", action: { popup: "fixes" } });
  }
  if (waiting > 0) {
    parts.push({
      text: ` ? ${waiting} `,
      tone: questions > 0 ? "attention" : undefined,
      action: { popup: "questions" },
    });
  }
  if (messages > 0) parts.push({ text: ` ✉ ${messages} `, action: { popup: "messages" } });

  const segments: TopbarSegment[] = [];
  let x = 0;
  for (const part of parts) {
    if (x + part.text.length > width) break;
    segments.push({ ...part, x });
    x += part.text.length;
  }
  const leave: Omit<TopbarSegment, "x">[] = [
    { text: " Detach ", action: { workspace: "detach" } },
    { text: " Stop ", action: { workspace: "stop" } },
  ];
  const leaveWidth = leave.reduce((sum, part) => sum + part.text.length, 0);
  // Both or neither, with a column between them and what is on the left.
  let right = width;
  if (x + 1 + leaveWidth <= width) right = width - leaveWidth;
  const prefix = formatKey(state?.keyPrefix ?? DEFAULT_KEY_PREFIX);
  const keys = `${prefix} then key · Alt+key `;
  const divider = right < width ? "│" : "";
  if (x + 2 + keys.length + divider.length <= right) {
    segments.push({ text: keys, x: right - divider.length - keys.length, quiet: true });
    if (divider) segments.push({ text: divider, x: right - divider.length, quiet: true });
  }
  let at = right;
  for (const part of right < width ? leave : []) {
    segments.push({ ...part, x: at });
    at += part.text.length;
  }
  return segments;
}

/** The segment with an action under column `x`, if any. */
export function topbarHit(segments: TopbarSegment[], x: number): TopbarSegment | undefined {
  return segments.find(
    (segment) => segment.action && x >= segment.x && x < segment.x + segment.text.length,
  );
}
