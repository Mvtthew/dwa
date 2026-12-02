/** One session as the cost report reads it from the store. */
export interface CostRow {
  id: string;
  name: string;
  role: string | null;
  kind: "main" | "agent";
  /** The profile it was started with: which Claude command, and how it is started. */
  profile: string;
  /** From the launch the session was started with; null when none was stored. */
  model: string | null;
  effort: string | null;
  /** What the session has spent; null when it never said (it ran before this was recorded). */
  spentUsd: number | null;
  createdAt: number;
  /** When it reported its result or was stopped; null while it runs. */
  endedAt: number | null;
  /** The id of the session that started it. */
  spawnedBy: string | null;
  /** The fullest its context has been, in tokens; null when it never said. */
  contextPeak?: number | null;
  /** The turns it has ended, and how long they took together, from the prompt to the end. */
  turns: number;
  turnMs: number;
}

export const COST_GROUPINGS = ["role", "model", "effort", "profile", "task"] as const;
export type CostGrouping = (typeof COST_GROUPINGS)[number];

export interface CostLine {
  key: string;
  /** With `role`: the models its sessions ran on. Empty otherwise. */
  detail: string;
  sessions: number;
  /** How many of them have no recorded cost; they count as nothing in the sums. */
  unknown: number;
  totalUsd: number;
  /** Over the sessions with a recorded cost; null without one. */
  medianUsd: number | null;
  totalMs: number;
  medianMs: number;
  /** The fullest context of its sessions, in tokens: the median and the largest; null without one. */
  medianContext: number | null;
  maxContext: number | null;
  /** The turns its sessions have ended and the time those took together. */
  turns: number;
  turnMs: number;
  /**
   * What a turn cost: the spend of the sessions with a recorded cost and a counted turn over
   * their turns; null without one. A session from before turns were counted is left out.
   */
  usdPerTurn: number | null;
}

export interface CostSummary {
  by: CostGrouping;
  lines: CostLine[];
  sessions: number;
  unknown: number;
  totalUsd: number;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? 0) + upper) / 2;
}

function stamp(at: number): string {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/**
 * The key of each row under `by`. A task is a session nobody started together with everything
 * started under it, however deep; it is named by that session and when it began.
 */
function keys(rows: CostRow[], by: CostGrouping): Map<string, string> {
  const result = new Map<string, string>();
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const row of rows) {
    if (by === "role") result.set(row.id, row.role ?? (row.kind === "main" ? "main" : "(no role)"));
    else if (by === "model") result.set(row.id, row.model ?? "(unknown)");
    else if (by === "effort") result.set(row.id, row.effort ?? "(unknown)");
    else if (by === "profile") result.set(row.id, row.profile);
    else {
      let root = row;
      const seen = new Set<string>([row.id]);
      for (;;) {
        const parent = root.spawnedBy ? byId.get(root.spawnedBy) : undefined;
        if (!parent || seen.has(parent.id)) break;
        seen.add(parent.id);
        root = parent;
      }
      result.set(row.id, `${root.name} ${stamp(root.createdAt)}`);
    }
  }
  return result;
}

/** The sessions' spend and time, grouped; the dearest group first. */
export function summarizeCosts(rows: CostRow[], by: CostGrouping, now: number): CostSummary {
  const key = keys(rows, by);
  const groups = new Map<string, CostRow[]>();
  for (const row of rows) {
    const name = key.get(row.id) ?? "";
    const group = groups.get(name);
    if (group) group.push(row);
    else groups.set(name, [row]);
  }
  const lines: CostLine[] = [];
  for (const [name, group] of groups) {
    const known = group.flatMap((row) => (row.spentUsd === null ? [] : [row.spentUsd]));
    const times = group.map((row) => Math.max(0, (row.endedAt ?? now) - row.createdAt));
    const contexts = group.flatMap((row) => (row.contextPeak ? [row.contextPeak] : []));
    const models = [...new Set(group.flatMap((row) => (row.model ? [row.model] : [])))];
    const turns = group.reduce((sum, row) => sum + row.turns, 0);
    const priced = group.filter((row) => row.spentUsd !== null && row.turns > 0);
    const pricedTurns = priced.reduce((sum, row) => sum + row.turns, 0);
    lines.push({
      key: name,
      detail: by === "role" ? models.join(", ") : "",
      sessions: group.length,
      unknown: group.length - known.length,
      totalUsd: known.reduce((sum, value) => sum + value, 0),
      medianUsd: median(known),
      totalMs: times.reduce((sum, value) => sum + value, 0),
      medianMs: median(times) ?? 0,
      medianContext: median(contexts),
      maxContext: contexts.length > 0 ? Math.max(...contexts) : null,
      turns,
      turnMs: group.reduce((sum, row) => sum + row.turnMs, 0),
      usdPerTurn:
        pricedTurns > 0
          ? priced.reduce((sum, row) => sum + (row.spentUsd ?? 0), 0) / pricedTurns
          : null,
    });
  }
  lines.sort((a, b) => b.totalUsd - a.totalUsd || b.sessions - a.sessions);
  return {
    by,
    lines,
    sessions: rows.length,
    unknown: lines.reduce((sum, line) => sum + line.unknown, 0),
    totalUsd: lines.reduce((sum, line) => sum + line.totalUsd, 0),
  };
}

function usd(value: number | null): string {
  return value === null ? "-" : `$${value.toFixed(2)}`;
}

function span(ms: number): string {
  const minutes = ms / 60_000;
  if (minutes < 60) return `${minutes.toFixed(1)}m`;
  return `${Math.floor(minutes / 60)}h${String(Math.round(minutes % 60)).padStart(2, "0")}m`;
}

/** The time of one turn, the mean of a group's: seconds while that says more than minutes. */
function perTurn(line: CostLine): string {
  if (line.turns === 0) return "-";
  const ms = line.turnMs / line.turns;
  return ms < 100_000 ? `${Math.round(ms / 1000)}s` : span(ms);
}

function tokens(value: number | null): string {
  return value === null ? "-" : `${Math.round(value / 1000)}k`;
}

/** The summary as a table for the terminal. */
export function formatCosts(summary: CostSummary): string {
  if (summary.sessions === 0) return "No sessions in that time.";
  const withDetail = summary.by === "role";
  const head = [
    summary.by,
    ...(withDetail ? ["model"] : []),
    "sessions",
    "cost",
    "median",
    "time",
    "median",
    "context",
    "max",
    "turns",
    "per turn",
    "$/turn",
  ];
  const table = [
    head,
    ...summary.lines.map((line) => [
      line.key,
      ...(withDetail ? [line.detail || "-"] : []),
      line.unknown > 0 ? `${line.sessions} (${line.unknown} no cost)` : String(line.sessions),
      usd(line.totalUsd),
      usd(line.medianUsd),
      span(line.totalMs),
      span(line.medianMs),
      tokens(line.medianContext),
      tokens(line.maxContext),
      String(line.turns),
      perTurn(line),
      line.usdPerTurn === null ? "-" : `$${line.usdPerTurn.toFixed(3)}`,
    ]),
    [
      "total",
      ...(withDetail ? [""] : []),
      String(summary.sessions),
      usd(summary.totalUsd),
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
    ],
  ];
  const widths = head.map((_, column) =>
    Math.max(...table.map((cells) => (cells[column] ?? "").length)),
  );
  const out = table.map((cells) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd(),
  );
  if (summary.unknown > 0) {
    out.push(
      "",
      `${summary.unknown} of ${summary.sessions} sessions have no recorded cost and count as nothing here.`,
    );
  }
  return out.join("\n");
}
