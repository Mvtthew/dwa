import { contextText } from "../shared/context.ts";
import type { AgentActivity, Telemetry } from "../shared/protocol.ts";
import { approvesOwnTool } from "../shared/tools.ts";

export interface ActivityChange {
  activity: AgentActivity;
  /** Short text for the agent tile: the tool in use, what is being asked, the last reply. */
  detail: string | null;
}

type Input = Record<string, unknown>;

const DETAIL_LENGTH = 120;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** First non-empty line, shortened, for a one-line summary. */
export function snippet(value: unknown, length = DETAIL_LENGTH): string | null {
  const line = text(value)
    ?.split("\n")
    .map((part) => part.trim())
    .find((part) => part !== "");
  if (!line) return null;
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

/**
 * Maps a Claude Code hook event to the agent's new activity, or null when the event does not
 * change it. The sequence was recorded from real sessions; see docs/spikes.md (S2).
 */
export function reduceHook(event: string, input: Input): ActivityChange | null {
  switch (event) {
    case "SessionStart":
      return { activity: "idle", detail: null };
    case "UserPromptSubmit":
      return { activity: "working", detail: null };
    case "PreToolUse":
      return { activity: "working", detail: text(input.tool_name) };
    case "PostToolUse":
    case "PostToolUseFailure":
    case "PermissionDenied":
    case "PostCompact":
      return { activity: "working", detail: null };
    case "PreCompact":
      return { activity: "working", detail: "compacting" };
    case "PermissionRequest":
      // The hook answers this one itself, so nobody is asked.
      if (approvesOwnTool(input)) return null;
      return { activity: "needs_user", detail: permissionDetail(input) };
    case "Notification":
      return reduceNotification(input);
    case "Stop":
      return { activity: "idle", detail: snippet(input.last_assistant_message) };
    case "StopFailure":
      return {
        activity: "error",
        detail: snippet(input.error) ?? snippet(input.message) ?? "the turn failed",
      };
    default:
      return null;
  }
}

function permissionDetail(input: Input): string {
  const tool = text(input.tool_name);
  return tool ? `permission: ${tool}` : "permission needed";
}

function reduceNotification(input: Input): ActivityChange | null {
  switch (input.notification_type) {
    case "permission_prompt":
      // PermissionRequest already set the state a few seconds earlier; keep its detail.
      return null;
    case "idle_prompt":
      return null;
    case "agent_needs_input":
    case "elicitation_dialog":
      return { activity: "needs_user", detail: snippet(input.message) ?? "input needed" };
    default:
      return null;
  }
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function limit(value: unknown): Telemetry["fiveHour"] {
  if (typeof value !== "object" || value === null) return null;
  const { used_percentage, resets_at } = value as Input;
  const usedPercent = number(used_percentage);
  if (usedPercent === null) return null;
  return { usedPercent, resetsAt: number(resets_at) };
}

/** Reset times this close together (seconds) are the same window, told a little differently. */
const SAME_WINDOW = 60;

/**
 * The limit to believe of two reports about one account. A session tells what it learnt with
 * its own last answer from the model, so one that waits keeps repeating an old figure while
 * the others spend. The window that ends later is the newer one, and within one window the
 * use only grows, so the higher figure is the later one. Without both reset times nothing can
 * be compared and the new report is taken.
 */
export function fresherLimit(
  known: Telemetry["fiveHour"],
  reported: Telemetry["fiveHour"],
): Telemetry["fiveHour"] {
  if (!reported) return known;
  if (!known || known.resetsAt === null || reported.resetsAt === null) return reported;
  if (reported.resetsAt > known.resetsAt + SAME_WINDOW) return reported;
  if (reported.resetsAt < known.resetsAt - SAME_WINDOW) return known;
  return reported.usedPercent >= known.usedPercent ? reported : known;
}

/**
 * What a session's own status line says: its role, the model, how full the context is and the
 * cost so far, each only when known. Claude Code keeps a row for the status line whether or not
 * the command prints (docs/spikes.md, S5), so the row says something.
 */
export function sessionLine(role: string | null, telemetry: Telemetry | null): string {
  const context = contextText(telemetry?.contextPercent ?? null, telemetry?.contextSize ?? null);
  const parts = [
    role,
    telemetry?.model ?? null,
    context === null ? null : `context ${context}`,
    telemetry?.costUsd == null ? null : `$${telemetry.costUsd.toFixed(2)}`,
  ];
  return parts.filter((part) => part !== null && part !== "").join(" · ");
}

/** What a session has spent, as it is stored: see `costAfter`. */
export interface Spend {
  /** What it had spent before each time its own count started again. */
  base: number;
  /** Its own count as last reported; null before the first report. */
  last: number | null;
}

/**
 * The stored spend after the session reported `reported` as its total. The Claude command's
 * count is taken as it comes, and one that is lower than the last one has started again (a
 * restart, a cleared conversation): what was counted before is kept in `base`, so nothing
 * spent is lost and nothing is counted twice.
 */
export function costAfter(prev: Spend, reported: number): Spend {
  const restarted = prev.last !== null && reported < prev.last;
  return { base: restarted ? prev.base + (prev.last ?? 0) : prev.base, last: reported };
}

export function spent(spend: Spend): number {
  return spend.base + (spend.last ?? 0);
}

/** The highest of `limits` that `total` has reached; null when it is below all of them. */
export function crossedLimit(total: number, limits: readonly number[]): number | null {
  let crossed: number | null = null;
  for (const limit of limits) {
    if (total >= limit && (crossed === null || limit > crossed)) crossed = limit;
  }
  return crossed;
}

/** `[main] cost_limits` as they are used: without repeats, lowest first. */
export function sortedLimits(limits: readonly number[] | undefined): number[] {
  return [...new Set(limits ?? [])].sort((a, b) => a - b);
}

/** Picks the fields dwa shows out of the statusline JSON Claude Code sends every few seconds. */
export function parseStatusline(data: unknown, now: number): Telemetry | null {
  if (typeof data !== "object" || data === null) return null;
  const input = data as Record<string, Input | undefined>;
  const model = input.model;
  return {
    contextPercent: number(input.context_window?.used_percentage),
    contextSize: number(input.context_window?.context_window_size),
    costUsd: number(input.cost?.total_cost_usd),
    model: typeof model === "object" ? (text(model.display_name) ?? text(model.id)) : text(model),
    fiveHour: limit(input.rate_limits?.five_hour),
    sevenDay: limit(input.rate_limits?.seven_day),
    updatedAt: now,
  };
}
