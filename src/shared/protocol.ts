/** Types shared by the daemon, the CLI and the UI panes. */

import type { Capabilities } from "./capabilities.ts";
import type { NotificationSettings, NotifyChannel, NotifyKind } from "./notify.ts";
import type { FileTarget } from "./role-edit.ts";
import type { SessionSummary } from "./roles.ts";
import type { RoleUsage } from "./tool-usage.ts";
import type { ToolChange, ToolView } from "./tools.ts";

export type AgentKind = "main" | "agent";

/**
 * M1 knows only whether a session's pane is alive. Hook-driven states
 * (working, idle, needs user, waiting on someone) are added in M2.
 */
export type AgentState = "running" | "stopped";

/**
 * What a running session is doing, taken from its hook events:
 * starting (no event yet), working, idle (turn finished, ready for input),
 * needs_user (a permission prompt or dialog is waiting), error (the turn failed).
 */
export type AgentActivity = "starting" | "working" | "idle" | "needs_user" | "error";

export interface UsageLimit {
  usedPercent: number;
  /** Unix seconds, when known. */
  resetsAt: number | null;
}

/** Figures Claude Code reports through the statusline; null when not reported. */
export interface Telemetry {
  contextPercent: number | null;
  /** The size of the context window in tokens. */
  contextSize: number | null;
  costUsd: number | null;
  model: string | null;
  fiveHour: UsageLimit | null;
  sevenDay: UsageLimit | null;
  updatedAt: number;
}

export interface AgentInfo {
  id: string;
  kind: AgentKind;
  name: string;
  role: string | null;
  profile: string;
  sessionId: string;
  paneId: string;
  state: AgentState;
  task: string | null;
  createdAt: number;
  activity: AgentActivity;
  /** One line about the activity: tool in use, permission asked for, last reply. */
  detail: string | null;
  /** When the activity last changed (ms). */
  activitySince: number;
  telemetry: Telemetry | null;
  /** Latest progress note the agent reported itself. */
  progress: string | null;
  /** Who this agent is blocked on through a question it asked ("user" or an agent name). */
  waitingOn: string | null;
  /**
   * The session owes a result to the one that started it and is still being reminded to
   * report it, so an idle moment is not yet its last word.
   */
  reportDue?: boolean;
  /** The name of the session that started this one with `spawn_agent`, when one did. */
  startedBy?: string;
  /** That session's id. */
  startedById?: string;
  /** The session leads a part of the work for the main session. */
  lead?: true;
  /**
   * For a session that leads a part: how many agents it has started and how many of them have
   * reported, and what the part has cost so far (its own spend and its agents', the ones that
   * are gone included; null while nothing is known).
   */
  part?: { done: number; total: number; costUsd: number | null };
  /**
   * True when this agent's session is shown in the workspace window: under the main session, or
   * right of it in a wide window, where several agents are shown at once.
   */
  open: boolean;
  /** What the session was started with; null for one started before this was recorded. */
  capabilities: SessionSummary | null;
  /** Names of the tools the session has called so far; absent when it has called none. */
  toolsUsed?: string[];
  /** The role files or the config changed since the session was started. */
  outOfDate?: boolean;
  /** The session restarts with new settings when its turn ends. */
  pendingRestart?: boolean;
}

/** An agent that has ended, kept in view under the session that leads its part until that ends. */
export interface FinishedAgent {
  id: string;
  name: string;
  role: string | null;
  /** The session it worked for. */
  parentId: string;
  /** The first line of the result it reported; null when it ended without one. */
  result: string | null;
}

/** A running session as the tools dialog names it. */
export interface SessionRef {
  id: string;
  name: string;
  role: string | null;
  kind: AgentKind;
  activity: AgentActivity;
}

/** What the tools dialog shows for one session. */
export interface ToolsInfo {
  agent: SessionRef;
  view: ToolView;
  /** Files a change can be saved in for good: the role, its parents, `[defaults]`. */
  files: { label: string; file: FileTarget }[];
  /** The role files or the config changed since this session was started. */
  outOfDate: boolean;
  /** What the sessions of this session's role have used; absent for a session without a role. */
  usage?: RoleUsage;
}

/** `now` interrupts a working session; `turn-end` waits until it has finished its turn. */
export type RestartWhen = "now" | "turn-end";

export interface ToolsSaveRequest {
  /** Session name or id. */
  target: string;
  changes: ToolChange[];
  /**
   * `agent`: this session only. `run`: also every session of its role started later, until the
   * workspace stops. `file`: written into `file`; running sessions are then refreshed separately.
   */
  scope: "agent" | "run" | "file";
  file?: FileTarget;
  /** Needed when the change takes a restart and the session is working, or is the main one. */
  when?: RestartWhen;
}

/**
 * How a change reached a session: `live` without a restart, `restarted`, `pending` (it restarts
 * when its turn ends), `unchanged` (nothing differed), or `ask` when nothing was done because
 * the caller has to say `when` first.
 */
export type Applied = "live" | "restarted" | "pending" | "unchanged" | "ask";

export interface ToolsSaveResult {
  applied: Applied;
  /** For `ask`: why a restart needs a decision. */
  reason?: "working" | "main";
  /** For a save into a file: the version it is at now. */
  version?: number;
  /** Something the user should know, such as a role that sets the value itself. */
  note?: string;
  /** Running sessions that are now behind the files, the changed one included. */
  behind: SessionRef[];
}

export interface RefreshRequest {
  targets: string[];
  when?: RestartWhen;
}

/** Whether the main session leads, and where that is decided. */
export interface LeaderInfo {
  on: boolean;
  /** The project's config sets it, so the switch (which writes the personal config) cannot. */
  project: boolean;
}

/** Code Mode of the workspace's sessions, as the config files are now (`[main] code_mode`). */
export interface CodeModeInfo {
  /** Whether a session started now with the workspace's profile runs in Code Mode. */
  on: boolean;
  /** Whether an agent in Code Mode then runs in the `auto` permission mode. */
  auto: boolean;
  /** The project's config sets `[main] code_mode`, so the switch (which writes the personal config) cannot. */
  project: boolean;
  /** The workspace's profile sets `code_mode` itself, which wins over `[main]`: its name. */
  profile?: string;
  /** Whether the main session's conversation is in Code Mode; absent while none runs. */
  main?: boolean;
}

/** A change of the switch; a key that is left out stays as it is. */
export interface CodeModeRequest {
  on?: boolean;
  auto?: boolean;
}

/** How many sessions may run at a time when work is handed over, as the config files are now. */
export interface CapsInfo {
  /** Sessions that lead a part, under the main session: the number that holds. */
  subleaders: number;
  /** Agents of its own that any leading session has, the main one included: the number that holds. */
  workers: number;
  /** What the personal config sets, if anything. */
  personal: CapsRequestNumbers;
  /** What the project's config sets, if anything: that file wins over the personal one. */
  project: CapsRequestNumbers;
}

export interface CapsRequestNumbers {
  subleaders?: number;
  workers?: number;
}

/** New numbers for the personal config, and for the project's where that file sets one. */
export interface CapsRequest extends CapsRequestNumbers {
  project?: CapsRequestNumbers;
}

/** The amounts at which the workspace warns about what has been spent, as the config files are now. */
export interface CostLimitsInfo {
  /** Dollars, lowest first; empty for none. */
  limits: number[];
  /** The project's config sets them: that file wins, so they are changed there. */
  project: boolean;
}

/** When the logo moves: whether at all, and the rates at which its effects begin. */
export interface LogoSettings {
  /** False: the logo is always still. */
  animate: boolean;
  /** Dollars a minute, lowest first: where the sweep, the hot sweep and the blaze begin. */
  rates: [number, number, number];
}

/** Those settings as the config files are now. */
export interface LogoInfo extends LogoSettings {
  /** The project's config sets one of them: that file wins, so they are changed there. */
  project: boolean;
}

export type LogoRequest = Partial<LogoSettings>;

/** Which notifications are sent and how, with the channels this machine cannot use. */
export interface NotificationsInfo extends NotificationSettings {
  /** Why, for each channel that cannot be used here. */
  unavailable: Partial<Record<NotifyChannel, string>>;
}

/** What to change; anything not named stays. `reset` puts everything back to the built-in. */
export interface NotificationsRequest {
  channels?: Partial<Record<NotifyChannel, boolean>>;
  events?: Partial<Record<NotifyKind, boolean>>;
  hideText?: boolean;
  turnSeconds?: number;
  usagePercent?: number;
  /** A system sound's name or a sound file's path; an empty text is the built-in sound. */
  soundName?: string;
  reset?: true;
}

/** How a notification went, channel by channel. */
export interface NotificationsTestResult {
  sent: NotifyChannel[];
  failed: { channel: NotifyChannel; error: string }[];
}

export interface CostLimitsRequest {
  /** Dollars; an empty list takes the limits away. */
  limits: number[];
}

/** What a session's work came to since the main session began, for a monitor outside dwa. */
export interface Tally {
  /** Agents started since the main session began, the ones that are gone included. */
  started: number;
  /** Those of them that have reported their result or have ended. */
  done: number;
  /** The latest of those, newest first. */
  recent: { name: string; role: string | null; result: string | null }[];
}

export interface LeaderRequest {
  on: boolean;
  /** How to restart the main session; without it the answer is `ask`. */
  when?: RestartWhen;
}

export interface LeaderResult extends LeaderInfo {
  applied: Applied;
  /** For `ask`: why a restart needs a decision. */
  reason?: "working" | "main";
}

export interface RefreshResult {
  results: { name: string; applied: Applied; error?: string }[];
}

/** An open question. `from` and `to` are names ("user" or an agent name). */
export interface QuestionInfo {
  id: number;
  from: string;
  to: string;
  fromId: string;
  toId: string;
  question: string;
  options: string[];
  createdAt: number;
}

export interface MessageInfo {
  id: number;
  from: string;
  body: string;
  createdAt: number;
}

export type WorkflowRunState = "running" | "done" | "failed" | "cancelled";

/**
 * pending (waiting for its dependencies), running (an agent is working on it), done, failed,
 * skipped (never started because the run failed or was cancelled), rejected (a review step that
 * asked for changes once too often and waits for the user's decision).
 */
export type WorkflowStepState = "pending" | "running" | "done" | "failed" | "skipped" | "rejected";

export interface WorkflowStepInfo {
  id: string;
  state: WorkflowStepState;
  /** 1 on the first pass; higher when a review sent the work back. */
  attempt: number;
  dependsOn: string[];
  /** Name of the agent that runs or ran the step. */
  agent: string | null;
  /** That agent's id. */
  agentId?: string | null;
  result: string | null;
  error: string | null;
  /** True when the agent keeps ending its turn without completing the step, or a review waits for the user's decision. */
  needsAttention: boolean;
  /** What the agents of the step have spent, every attempt counted; null while none has said. */
  costUsd?: number | null;
}

export interface WorkflowRunInfo {
  id: number;
  name: string;
  input: string;
  state: WorkflowRunState;
  /** "user" or an agent name. */
  startedBy: string;
  /** The id of the session that started it; absent when the user did. */
  startedById?: string;
  createdAt: number;
  finishedAt: number | null;
  /** What the agents of its steps have spent, each agent once; null while none has said. */
  costUsd?: number | null;
  /** In the order of the definition. */
  steps: WorkflowStepInfo[];
}

/** A run with the text of its own copy of the definition, for the designer. */
export interface WorkflowRunView {
  run: WorkflowRunInfo;
  /** The run's definition as TOML, without comments. */
  text: string;
  /** Names `text`; an edit that gives it as its base is refused when the run changed since. */
  revision: string;
  /** False when the run is over or ending: it can be looked at only. */
  editable: boolean;
}

/** What an edit of a running workflow does (or, as a preview, would do). */
export interface WorkflowEdit {
  run: WorkflowRunInfo;
  /** One line per change, empty when the definition is the same. */
  changes: string[];
  /** True when work already started is thrown away: a step runs again or a started step is removed. */
  restarts: boolean;
  applied: boolean;
}

/** An agent that has ended, as the history of the agents pane shows it. */
export interface HistoryAgent {
  id: string;
  name: string;
  role: string | null;
  /** The first line of what it reported; null when it ended without a report. */
  result: string | null;
  /** What it spent in all, as stored; null when it never said. */
  costUsd: number | null;
  endedAt: number;
}

/** An agent that has ended, with everything the history's report shows of it. */
export interface EndedAgent extends HistoryAgent {
  /** What it was started to do; null when it was started without a task. */
  task: string | null;
  /** The whole of what it reported, where `HistoryAgent.result` is its first line. */
  result: string | null;
}

export interface WorkspaceState {
  projectRoot: string;
  /** The key pressed before a dwa shortcut, in tmux notation (e.g. "C-q"). */
  keyPrefix: string;
  up: boolean;
  main: AgentInfo | null;
  /**
   * Running agents only, in the order of the tree (`treeOrder`): each one is followed by the
   * agents it started, the oldest first among those of one starter. A list position (`1`-`9`)
   * means this order.
   */
  agents: AgentInfo[];
  /** The agents that have ended under a session that still leads its part. */
  finished?: FinishedAgent[];
  /**
   * The agents that have ended since the history was last cleared, newest first, those of
   * `finished` left out. Absent when there are none.
   */
  history?: HistoryAgent[];
  /**
   * What the main session and every agent started since it began have spent, the ones that
   * are gone included. Absent while nothing is known.
   */
  costs?: {
    totalUsd: number;
    /** `[main] cost_limits`, lowest first; absent when there are none. */
    limits?: number[];
    /** The highest of those limits that has been passed; null when none has. */
    crossed?: number | null;
    /** How fast that total grows: dollars a minute over the last minute (`perMinute`). */
    perMinute?: number;
  };
  /** When the logo moves, as the config files say now; absent while the workspace is down. */
  logo?: LogoSettings;
  /**
   * The usage limits of the account the main session runs under (its profile), from the
   * freshest report of any session of that profile, the ones that are gone included: a session
   * only knows what its own last answer told it. Absent while no session has reported.
   */
  usage?: { fiveHour: UsageLimit | null; sevenDay: UsageLimit | null };
  /** How many agents were started since the main session began and how many are done. */
  tally?: Tally;
  /** Questions waiting for an answer, oldest first. */
  questions: QuestionInfo[];
  /** Latest messages sent to the user, newest first. */
  inbox: MessageInfo[];
  /**
   * Workflow runs in progress and the latest ones that have ended since the history of runs
   * was last cleared, newest first.
   */
  workflows: WorkflowRunInfo[];
  /** The plain shell pane: null until it is first shown, then whether its row is shown now. */
  shell: { open: boolean } | null;
  /** The event feed: null when its pane is gone, else whether it is shown. */
  feed: { open: boolean } | null;
  /** How many proposed fixes wait for the user's decision; absent when none does. */
  fixes?: number;
  /**
   * The id of the shown agent the status pane and the feed's "selected" filter are about: the
   * one with the focus, else the one that last had it, else the one opened last. Absent when no
   * agent is shown.
   */
  focused?: string;
}

/**
 * What an item of the event feed is about. A `session` item is the separator written where a main
 * session starts or starts over.
 */
export type FeedKind =
  | "recap"
  | "spawn"
  | "finish"
  | "message"
  | "question"
  | "answer"
  | "step"
  | "lifecycle"
  | "selfheal"
  | "session";

export const FEED_KINDS: readonly FeedKind[] = [
  "recap",
  "spawn",
  "finish",
  "message",
  "question",
  "answer",
  "step",
  "lifecycle",
  "selfheal",
  "session",
];

/** What a clear of the feed takes out of sight: everything, or what is above the latest separator. */
export type FeedClearScope = "all" | "earlier";

export const FEED_CLEAR_SCOPES: readonly FeedClearScope[] = ["all", "earlier"];

/** The answer of `GET /feed`. */
export interface FeedList {
  items: FeedItem[];
  /** Items up to this id are no longer listed: the pane drops the ones it still shows. */
  cleared: number;
}

/** One thing that happened, as the feed pane lists it. */
export interface FeedItem {
  id: number;
  at: number;
  kind: FeedKind;
  /** The session it is about or that did it; null for the user or a workflow. */
  agentId: string | null;
  /** That session's name at the time, or "user" or "workflow". */
  agent: string | null;
  /** True when it is about the main session. */
  main: boolean;
  /** The other side: who a message went to, who was started, who answered. */
  refId: string | null;
  ref: string | null;
  /** One line. */
  title: string;
  /** The text, cut short in a list (`GET /feed`) and whole for one item (`GET /feed/item`). */
  body: string;
  /** Details by kind: for a spawn its role, profile, effort, skill, who started it. */
  data: Record<string, unknown> | null;
}

/** One feed item with everything the reader popup shows. */
export interface FeedDetail extends FeedItem {
  /** For a spawn: what the session was started with, as label and text. */
  launch: [label: string, text: string][] | null;
}

/** The wizards that open in a popup over the workspace. */
export type WizardKind =
  | "workflows"
  | "agent"
  | "tools"
  | "roles"
  | "design"
  | "messages"
  | "feed"
  | "leader"
  | "limits"
  | "fixes"
  | "questions"
  /** The report of an agent that has ended, from the history pane. */
  | "ended"
  /** When the logo moves. */
  | "logo"
  /** The settings of the workspace itself: notifications, and the way to the others. */
  | "settings";

/** Everything the daemon can show in a popup: the wizards and the command menu. */
export type PopupKind = WizardKind | "palette";

export const POPUP_KINDS: readonly PopupKind[] = [
  "workflows",
  "agent",
  "tools",
  "roles",
  "design",
  "messages",
  "feed",
  "leader",
  "limits",
  "fixes",
  "questions",
  "ended",
  "logo",
  "settings",
  "palette",
];

/**
 * The capability fields (tools, MCP servers, plugins, skills, ...) replace what the role says
 * for this one session.
 */
export interface SpawnRequest extends Omit<Capabilities, "effort"> {
  name?: string;
  /** A role file in `.dwa/roles/`. Without one the session gets the configured defaults. */
  role?: string;
  profile?: string;
  /** Passed as `--effort`: low, medium, high, xhigh or max. */
  effort?: string;
  task?: string;
  /**
   * A skill to run as this session's task, by name (`skillTask`): what a skill that asks for a
   * subagent of its own becomes in the workspace. `task` is then what the skill is given.
   */
  skill?: string;
  /**
   * Set for a spawn an agent asks for: the capability fields may then only take away from the
   * role, never add to it.
   */
  narrowOnly?: boolean;
  /**
   * The id of the session that asks (`spawn_agent`). The new session then owes it a result
   * and ends once it has reported one with `finish_task`. Absent for the user's own spawns,
   * the agents of the config and workflow steps.
   */
  from?: string;
  /** With `from`: the session stays open after it has reported its result. */
  keep?: boolean;
}

/** One change of a proposed fix, as the approval shows it. */
export interface FixLine {
  id: string;
  /** The file it changes, in words. */
  file: string;
  text: string;
  why?: string;
  /** It gives a session something it did not have. */
  widens: boolean;
  /** Set for a change that reaches far, with what it means. */
  warning?: string;
  /** For one part of a changed text: the lines that go (`-`) and come (`+`). */
  detail?: string[];
  /** False when the user switched it off: it is then left out of what is applied. */
  on: boolean;
}

/** A file a proposed fix changes, as it is and as it would be. */
export interface FixFile {
  label: string;
  path: string;
  /** The role is built into dwa and is copied into the project first. */
  adopt: boolean;
  before: string;
  after: string;
  /** The lines that differ, `-` and `+` with a little context. */
  diff: string[];
}

/** A proposed fix waiting for the user, in one row. */
export interface FixSummary {
  id: number;
  /** The role under repair; empty for sessions without a role. */
  role: string;
  summary: string;
  reporters: string[];
  createdAt: number;
}

/** Everything the approval of a proposed fix shows. */
export interface FixView extends FixSummary {
  reason: string;
  reports: { id: number; reporter: string; what: string; tried?: string; gone: boolean }[];
  lines: FixLine[];
  files: FixFile[];
  /** What the files were when this was worked out; sent back with the decision. */
  base: string;
  /** Running sessions the fix is for, by name. */
  sessions: string[];
  /** Why the fix cannot be given to those sessions alone; absent when it can. */
  noSessionOnly?: string;
  /** One of the sessions is the main one, which the user may want to restart later. */
  main: boolean;
  /** Set when the changes no longer fit the files; nothing can be applied then. */
  error?: string;
  /** Every change is switched off, so there is nothing to apply. */
  empty?: boolean;
}

/** The user's decision on a proposed fix. */
export interface FixDecision {
  id: number;
  action: "role" | "session" | "refuse";
  /** `FixView.base`, so that a fix is never applied to files the user did not see. */
  base?: string;
  /** Why not, for a refusal. */
  reason?: string;
  /** For the main session: restart it when its turn ends, or leave that to the user. */
  restart?: "turn-end" | "later";
  /** The ids of the changes (`FixLine.id`) the user switched off. */
  dropped?: string[];
}

/** What deciding a proposed fix did. */
export interface FixResult {
  /** In words, for the screen. */
  message: string;
  /** Sessions that still run with the old setup. */
  behind: string[];
}

/** A proposed fix the user turned down, which is not proposed again while it is kept. */
export interface FixMemory {
  id: number;
  role: string;
  summary: string;
  reason: string;
  createdAt: number;
}

export interface HookRequest {
  agentId: string;
  event: string;
  input: unknown;
  /**
   * On `PreToolUse`: the reason the session's hook refused the call by itself (a tool that was
   * switched off, a skill the session was not given), so the daemon can keep a record of it.
   */
  refused?: string;
}

export interface StatuslineRequest {
  agentId: string;
  data: unknown;
}

export interface UpRequest {
  profile?: string;
}

export interface ErrorResponse {
  error: string;
}
