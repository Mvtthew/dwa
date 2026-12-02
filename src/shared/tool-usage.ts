// What the sessions of a role have used: per tool or skill, how often a call ran and when it
// last did, and the same for calls that were refused. Pure: the daemon counts
// (`Workspace.noteCall`), the stores keep (`tool_usage`), the dialogs and the CLI show.

import { type Capabilities, listedTools } from "./capabilities.ts";
import type { RoleSource } from "./roles.ts";

/** A role as the figures are kept for it. */
export interface UsageRole {
  name: string;
  source: RoleSource;
}

/** What a call is counted under: a tool by its name, a `Skill` call by the skill's. */
export interface UsageKey {
  kind: "tool" | "skill";
  name: string;
}

export interface UsageRow extends UsageKey {
  runs: number;
  lastRun: number | null;
  refused: number;
  lastRefused: number | null;
}

/** The figures of one role. `since` is when counting began in its store; null with no record. */
export interface RoleUsage {
  role: string;
  source: RoleSource;
  since: number | null;
  rows: UsageRow[];
}

export interface Figures {
  runs: number;
  lastRun: number | null;
  refused: number;
  lastRefused: number | null;
}

const NONE: Figures = { runs: 0, lastRun: null, refused: 0, lastRefused: null };

/** The tool the subagent tool was called before; one row for both. */
const ALIASES: Record<string, string> = { Task: "Agent" };

/** What a call counts under, from a hook's `tool_name` and `tool_input`. */
export function usageKey(tool: string, input: unknown): UsageKey {
  if (tool === "Skill" && typeof input === "object" && input !== null) {
    const { skill } = input as Record<string, unknown>;
    if (typeof skill === "string" && skill.replace(/^\//, "").trim()) {
      return { kind: "skill", name: skill.replace(/^\//, "").trim() };
    }
  }
  return { kind: "tool", name: ALIASES[tool] ?? tool };
}

function later(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

function sum(rows: UsageRow[]): Figures {
  return rows.reduce<Figures>(
    (all, row) => ({
      runs: all.runs + row.runs,
      lastRun: later(all.lastRun, row.lastRun),
      refused: all.refused + row.refused,
      lastRefused: later(all.lastRefused, row.lastRefused),
    }),
    NONE,
  );
}

/** One tool's or one skill's figures; zeros when nothing was counted. */
export function figures(
  usage: RoleUsage | undefined,
  kind: UsageKey["kind"],
  name: string,
): Figures {
  if (!usage) return NONE;
  // The `Skill` tool has no row of its own: its calls are counted under the skills.
  if (kind === "tool" && name === "Skill") {
    return sum(usage.rows.filter((row) => row.kind === "skill" || row.name === "Skill"));
  }
  return sum(usage.rows.filter((row) => row.kind === kind && row.name === name));
}

/** A whole MCP server: the sum and the latest of its tools. */
export function serverFigures(usage: RoleUsage | undefined, server: string): Figures {
  if (!usage) return NONE;
  const prefix = `mcp__${server}__`;
  return sum(usage.rows.filter((row) => row.kind === "tool" && row.name.startsWith(prefix)));
}

/** Several rows as one, for a header over them. */
export function addFigures(all: Figures[]): Figures {
  return all.reduce<Figures>(
    (total, one) => ({
      runs: total.runs + one.runs,
      lastRun: later(total.lastRun, one.lastRun),
      refused: total.refused + one.refused,
      lastRefused: later(total.lastRefused, one.lastRefused),
    }),
    NONE,
  );
}

/** "just now", "5 min ago", "2 h ago", "3 d ago". */
export function ago(thenMs: number, nowMs: number): string {
  const minutes = Math.floor((nowMs - thenMs) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
}

/** "412x · 3 h ago", "never", and "· refused 3x, 2 d ago" after either when there is one. */
export function usageHint(fig: Figures, now: number): string {
  const ran =
    fig.runs > 0 && fig.lastRun !== null ? `${fig.runs}x · ${ago(fig.lastRun, now)}` : "never";
  if (fig.refused === 0 || fig.lastRefused === null) return ran;
  return `${ran} · refused ${fig.refused}x, ${ago(fig.lastRefused, now)}`;
}

/** Whether anything was ever counted for the role, so that "never" says something. */
export function hasRecord(usage: RoleUsage | undefined): usage is RoleUsage {
  return usage !== undefined && usage.since !== null;
}

/** "2026-12-02", for "recorded since". */
export function sinceDate(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** The line under a tool list that says how far the figures go back. */
export function sinceLine(usage: RoleUsage | undefined): string | null {
  if (!usage) return null;
  const whose = usage.source === "user" ? ", in every project" : "";
  return usage.since === null
    ? `No use recorded yet for the role ${usage.role}.`
    : `Use by ${usage.role} agents${whose}, recorded since ${sinceDate(usage.since)}.`;
}

/** Of the names that are switched on, those no session of the role has run. */
export function neverUsed(
  usage: RoleUsage | undefined,
  kind: UsageKey["kind"],
  names: string[],
): string[] {
  if (!hasRecord(usage)) return [];
  return names.filter((name) => figures(usage, kind, name).runs === 0);
}

/** How many of the most used things a report names. */
const TOP = 8;

/**
 * A role's figures in a few lines, for a text that is read rather than a list of switches:
 * what is on and was never run, what is used most, and what was refused. `enabled` is the
 * built-in tools the role's sessions have, null when they have every tool.
 */
export function usageReport(usage: RoleUsage, enabled: string[] | null, now: number): string[] {
  if (usage.since === null) return [`- no use recorded yet for the role ${usage.role}`];
  const whose = usage.source === "user" ? ", in every project" : "";
  const lines = [`- recorded since ${sinceDate(usage.since)}${whose}`];
  const named = (row: UsageRow) => (row.kind === "skill" ? `skill ${row.name}` : row.name);
  if (enabled) {
    const unused = neverUsed(usage, "tool", enabled);
    lines.push(`- switched on and never run: ${unused.length > 0 ? unused.join(", ") : "none"}`);
  }
  const ran = usage.rows.filter((row) => row.runs > 0).sort((a, b) => b.runs - a.runs);
  lines.push(
    `- most used: ${
      ran.length > 0
        ? ran
            .slice(0, TOP)
            .map((row) => `${named(row)} ${row.runs}x (${ago(row.lastRun ?? now, now)})`)
            .join(", ")
        : "nothing ran"
    }`,
  );
  const refused = usage.rows.filter((row) => row.refused > 0).sort((a, b) => b.refused - a.refused);
  if (refused.length > 0) {
    lines.push(
      `- refused: ${refused
        .map((row) => `${named(row)} ${row.refused}x (${ago(row.lastRefused ?? now, now)})`)
        .join(", ")}`,
    );
  }
  return lines;
}

/** The built-in tools a session of these capabilities has; null when it has every tool. */
export function enabledTools(caps: Capabilities): string[] | null {
  const listed = listedTools(caps);
  return listed ? listed.filter((tool) => !(caps.deny_tools ?? []).includes(tool)) : null;
}
