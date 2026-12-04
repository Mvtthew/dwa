import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { listServerTools } from "../mcp/list-tools.ts";
import type { Provider } from "../providers/provider.ts";
import {
  type Capabilities,
  layerCapabilities,
  parseCapabilities,
  pickCapabilities,
} from "../shared/capabilities.ts";
import {
  type Config,
  ConfigError,
  EffortSchema,
  MAX_COST_LIMITS,
  type ResolvedProfile,
  resolveProfile,
} from "../shared/config.ts";
import {
  APP_NAME,
  DEFAULT_KEY_PREFIX,
  DEFAULT_LOGO,
  DEFAULT_MAX_SUBLEADERS,
  DEFAULT_MAX_WORKERS,
  ROLE_AUTHOR_ROLE,
} from "../shared/constants.ts";
import type { CostRow } from "../shared/cost.ts";
import {
  DEFAULT_SOUND,
  NOTIFY_CHANNELS,
  NOTIFY_KINDS,
  type NotificationSettings,
  type NotifyEvent,
  notifyKeys,
  notifySettings,
  soundProblem,
  TURN_SECONDS_RANGE,
  type TurnStart,
  turnTold,
  USAGE_PERCENT_RANGE,
  usageCrossed,
} from "../shared/notify.ts";
import {
  afterCall,
  type NudgeState,
  newTurn,
  nudgeText,
  partsDue,
  partsText,
  startsAgent,
} from "../shared/nudge.ts";
import { expandPath, projectConfigPath, userConfigPath } from "../shared/paths.ts";
import type {
  AgentActivity,
  AgentInfo,
  AgentKind,
  Applied,
  CapsInfo,
  CapsRequest,
  CodeModeInfo,
  CodeModeRequest,
  CostLimitsInfo,
  CostLimitsRequest,
  EndedAgent,
  FinishedAgent,
  HookRequest,
  LeaderInfo,
  LeaderRequest,
  LeaderResult,
  LogoInfo,
  LogoRequest,
  LogoSettings,
  NotificationsRequest,
  PopupKind,
  RefreshRequest,
  RefreshResult,
  RestartWhen,
  SessionRef,
  SpawnRequest,
  StatuslineRequest,
  Telemetry,
  ToolsInfo,
  ToolsSaveRequest,
  ToolsSaveResult,
  UpRequest,
  WorkspaceState,
} from "../shared/protocol.ts";
import { addSample, perMinute, RATE_STEP_MS, type RateSample } from "../shared/rate.ts";
import {
  describeTarget,
  type MainChanges,
  noticeEdits,
  ownLayout,
  ownMain,
  saveLayout,
  saveMain,
  saveNotifications,
  saveValues,
} from "../shared/role-edit.ts";
import {
  guideEntries,
  roleGuideList,
  roleGuidePrompt,
  workflowGuidePrompt,
} from "../shared/role-guide.ts";
import {
  diskFiles,
  findRole,
  findSkill,
  isRoleFile,
  type Layers,
  listRoles,
  missingOnThisMachine,
  passedDown,
  type ResolvedSession,
  type ResolvedSkill,
  type RoleContext,
  type RoleFiles,
  type RoleSource,
  resolveLayers,
  resolveSession,
  roleLeads,
  roleProfile,
  type SessionSummary,
  type Spawner,
  summarizeSession,
  UnknownRoleError,
} from "../shared/roles.ts";
import { type Scope, scopeLabel } from "../shared/scope.ts";
import { NO_REPORT_ROLES, SELFHEAL_ROLE } from "../shared/selfheal.ts";
import type { ShortcutCategory } from "../shared/shortcuts.ts";
import { SKILL_FILE, skillHeader } from "../shared/skill-file.ts";
import { skillGuideEntries, skillGuidePrompt, skillTask } from "../shared/skill-guide.ts";
import { type RoleUsage, type UsageKey, type UsageRole, usageKey } from "../shared/tool-usage.ts";
import {
  applyToolChanges,
  BLOCKED_FILE,
  blockedReason,
  isBlocked,
  liveBlocks,
  SKILLS_FILE,
  type ToolSources,
  toolView,
} from "../shared/tools.ts";
import { treeOrder } from "../shared/tree.ts";
import { listWorkflows, type WorkflowSummary } from "../shared/workflow.ts";
import { menuArgs, popupArgs, selfCommand, stopMenuArgs, tmuxQuote } from "../tmux/conf.ts";
import type { TmuxRunner } from "../tmux/driver.ts";
import {
  applyLayout,
  createWorkspace,
  DEFAULT_LAYOUT,
  dimWhenInactive,
  focusPane,
  hasSession,
  installResizeHook,
  killPane,
  type LayoutSizes,
  listPanes,
  type PaneCommand,
  type PaneStatus,
  relayoutTaken,
  respawnPane,
  returnToPool,
  SESSION,
  showFeed,
  showPane,
  spawnPoolWindow,
  swapPanes,
  TOP_BAR_HEIGHT,
  toggleZoom,
  windowInfo,
} from "../tmux/layout.ts";
import { type LayoutPanes, layoutString, paneOrder, planLayout } from "../tmux/plan.ts";
import {
  costAfter,
  crossedLimit,
  fresherLimit,
  parseStatusline,
  reduceHook,
  sessionLine,
  snippet,
  sortedLimits,
  spent,
} from "./activity.ts";
import type { AgentRow, Store } from "./db.ts";
import { reportSuffix } from "./delegation.ts";
import { WorkspaceError } from "./errors.ts";
import { Feed } from "./feed.ts";
import { Messaging, USER, WORKSPACE } from "./messaging.ts";
import { feedEvent } from "./notify.ts";
import type { UsageDb, UsageWhat } from "./usage-db.ts";
import { MAX_REMINDERS, workflowRuns } from "./workflows.ts";

export { WorkspaceError };

const NAME_PATTERN = /^[A-Za-z0-9][\w.-]{0,39}$/;
const META_PROFILE = "workspace_profile";
const META_STARTED_AT = "started_at";
/** Meta key: where the count of what a main session and its agents spent begins, as JSON. */
const META_COST_EPOCH = "cost_epoch";
/** Meta key: the highest `[main] cost_limits` amount the feed has said was passed, since that point. */
const META_COST_TOLD = "cost_limit_told";
/** How long `[main] cost_limits` as read from the config are trusted. */
const LIMITS_TTL_MS = 2000;
/** The windows whose use was told about, by profile: `{ profile: { fiveHour, sevenDay } }`. */
const META_USAGE_TOLD = "usage_told";
/** A prompt that arrives this soon after the workspace typed one is the workspace's. */
const TYPED_WINDOW_MS = 15_000;
/** How a session says it ended when the user ended it, which is not a death. */
const USER_ENDINGS: readonly string[] = ["prompt_input_exit", "logout", "clear"];
const USAGE_WINDOWS = [
  ["fiveHour", "5-hour"],
  ["sevenDay", "7-day"],
] as const;
type UsageTold = Record<string, { fiveHour?: number; sevenDay?: number }>;
/** How many of the agents that are done a state's tally names. */
const TALLY_RECENT = 5;
const META_SHELL_PANE = "shell_pane";
/** The panes every layout has, and the sizes it is planned with (`Frame`). */
const META_FRAME = "frame";
/** Ids of the agents shown in the workspace window, the one opened longest ago first. */
const META_OPEN_ORDER = "open_order";
/** How long the window's size must stay the same before the layout follows it. */
const RESIZE_SETTLE_MS = 120;
/** The event feed's pane, shown or in the pool. */
const META_FEED_PANE = "feed_pane";
const FEED_NAME = "feed";

/** The panes of every layout besides main, as stored in `meta`, with the configured sizes. */
interface Frame {
  top: string;
  /** The left column: status, meters, workflow runs and the logo, drawn by one pane. */
  left: string;
  /** The right column: the agents and the history of ended ones, drawn by one pane. */
  right: string;
  sizes: LayoutSizes;
  /** `FRAME_VIEWS` once the side panes run the views of this version. */
  views?: number;
}

/** The views of the side panes as they are now: each column one pane that draws all of it. */
const FRAME_VIEWS = 2;
/** The views of the two side panes, with their titles. */
const SIDE_VIEWS = { left: ["left", "status"], right: ["right", "agents"] } as const;
/** The panes a frame has from when each part of a side column was a pane of its own. */
const STACKED = ["usage", "runs", "runsDone", "logo", "history"] as const;

/** What the workspace window holds now, read from tmux. */
interface Shown {
  /** Every pane of the window, in its pane order. */
  order: string[];
  /** The shown agents, in pane order. */
  agents: Array<{ id: string; name: string; paneId: string }>;
  shell: string | null;
  feed: string | null;
  /** The pane with the focus. */
  active: string | null;
}
/** The id of the newest message to the user when they last cleared them. */
const META_INBOX_CLEARED = "inbox_cleared";
/** When the user last cleared the history of ended agents, and that of ended workflow runs. */
const META_HISTORY_CLEARED = "history_cleared";
const META_RUNS_CLEARED = "runs_cleared";
/** The agents whose pane the user hid, as a JSON array of ids: none of them is shown unasked. */
const META_USER_HIDDEN = "user_hidden";
/** The ended agents and the ended workflow runs a state carries at most. */
const HISTORY_AGENTS = 30;
const HISTORY_RUNS = 10;
/** Messages to the user a state carries: what the status pane and its dialog show. */
const INBOX_SIZE = 20;
const SHELL_NAME = "shell";

/** What a session was asked to be started with; kept so it can be started again the same way. */
export interface StoredRequest {
  role?: string;
  main?: boolean;
  overrides?: Capabilities;
  narrowOnly?: boolean;
  /** Profile asked for with the agent, when one was. */
  profile?: string;
  /** Who started it, when a session did (`SessionRequest.spawner`); the daemon's own finding. */
  spawner?: Spawner;
  /** What the session that leads its part lacked when this one was started (`passedDown`). */
  inherited?: Capabilities;
  /** Whether it leads a part, as decided at its start (`SessionRequest.lead`). */
  lead?: boolean;
  /** The workflow engine started it as a step of a run; the daemon's own finding, like `spawner`. */
  step?: true;
  /**
   * Its conversation began in the Claude command's Code Mode (its profile's `code_mode` then).
   * The daemon's own finding, and what a restart that continues the conversation goes by.
   */
  codeMode?: true;
  /**
   * It is an agent that runs in `auto` because its profile is in Code Mode
   * (`SessionRequest.codeModeAuto`), as found when it was last started. The daemon's own
   * finding (`Workspace.codeModeAuto`); never taken from a request.
   */
  codeModeAuto?: true;
}

/**
 * The profile a conversation is continued with. The mode is the conversation's: one that began
 * in Code Mode is continued in it, or the Claude command refuses and exits, and one that did
 * not goes on with its ordinary tools whatever is asked for. So what the profile says by now
 * holds for a new conversation only. See docs/spikes.md (S24).
 */
function continuedWith(profile: ResolvedProfile, codeMode: boolean): ResolvedProfile {
  const rest = { ...profile };
  delete rest.codeMode;
  return codeMode ? { ...rest, codeMode: true } : rest;
}

/** Whether the agents of this profile run in `auto` because of its Code Mode. */
function autoByCodeMode(profile: ResolvedProfile): boolean {
  return profile.codeMode === true && !profile.keepModes;
}

/** The stored request with what the profile's Code Mode decides, each present only when on. */
function withCodeMode(stored: StoredRequest, codeMode: boolean, auto: boolean): StoredRequest {
  const rest = { ...stored };
  delete rest.codeMode;
  delete rest.codeModeAuto;
  return {
    ...rest,
    ...(codeMode ? { codeMode: true as const } : {}),
    ...(auto ? { codeModeAuto: true as const } : {}),
  };
}

/** What a session is in the handing over of work. */
export type Standing = "leader" | "lead" | "worker" | "other";

/** Meta key: capability values per role for this run of the workspace, as JSON. */
const META_ROLE_RUN = "role_run";
/** How long a server's tool list and the "behind its files" check are trusted. */
const TOOLS_TTL_MS = 5 * 60_000;
const BEHIND_TTL_MS = 2000;

/** What is known about a running session's setup, for a report about it. */
export interface SessionSetup {
  row: AgentRow;
  stored: StoredRequest;
  /** Values saved for this session alone. */
  own: Capabilities;
  /** What it would be started with now, and where each value comes from. */
  layers: Layers;
  /** What it was started with; undefined for a session from before that was kept. */
  launch: ResolvedSession | undefined;
  /** What its hook refuses since it was started. */
  blocked: string[];
}

/** A call that was announced and has no result yet. */
interface OpenCall {
  tool: string;
  detail: string | null;
  /** What it is counted under, kept because the end of a turn no longer has its input. */
  key: UsageKey;
}

/** A tool call's input in a few words, for the record of a refusal. */
function callDetail(input: unknown): string | null {
  if (typeof input !== "object" || input === null) return null;
  const { command, skill, file_path: file } = input as Record<string, unknown>;
  const text =
    typeof command === "string"
      ? command
      : typeof skill === "string"
        ? skill
        : typeof file === "string"
          ? file
          : JSON.stringify(input);
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

function parseJson<T>(text: string | null): T | undefined {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

export interface WorkspaceDeps {
  store: Store;
  run: TmuxRunner;
  provider: Provider;
  projectRoot: string;
  /** Path of the daemon socket, handed to every pane as DWA_SOCKET. */
  socketPath: string;
  /** Command that runs the dwa CLI, used for the status and agents panes and for hooks. */
  selfArgv: string[];
  /** Directory for generated per-session files (`<project>/.dwa/run`). */
  runDir: string;
  /** Writes a generated file; replaced in tests. */
  writeFile?: (path: string, content: string) => void;
  loadConfig: () => Promise<Config>;
  /** Makes a link to a skill's directory inside a session's generated plugin; replaced in tests. */
  linkDir?: (target: string, path: string) => void;
  /** Finds the Claude config directory a wrapper command sets; replaced in tests. */
  wrapperConfigDir?: (command: string, env: Record<string, string | undefined>) => string | null;
  /** How role files, skills and commands are looked up; replaced in tests. */
  roleFiles?: RoleFiles;
  /** The personal store of what personal roles have used; without it only the project's counts. */
  personalUsage?: UsageDb;
  /** Asks an MCP server for its tool names; replaced in tests. */
  listTools?: (server: unknown) => Promise<string[]>;
  /** Shortcut prefix in tmux notation, shown in the status pane. */
  keyPrefix?: string;
  env?: Record<string, string | undefined>;
  newId?: () => string;
  /** Timer used for the paste fallback of message delivery; replaced in tests. */
  schedule?: (callback: () => void, ms: number) => void;
  /** Timer used for giving a session its task; replaced in tests. */
  taskTimer?: (callback: () => void, ms: number) => void;
  /** Timer that waits for the window's size to settle; replaced in tests. */
  layoutTimer?: (callback: () => void, ms: number) => void;
  now?: () => number;
  /**
   * Told that something a monitor outside dwa would show has changed, with a word for what
   * (a feed item's kind, or "activity"). Called anywhere, also inside the tmux queue: it must
   * return at once and never wait for a call on this workspace.
   */
  changed?: (reason: string) => void;
  /**
   * Given what the user may be notified of (src/daemon/notify.ts). Called anywhere, also inside
   * the tmux queue: it must return at once.
   */
  notify?: (event: NotifyEvent) => void;
  /**
   * Called once the workspace has been stopped because the main session ended. The daemon
   * exits on it, as it does after `down`. It must return at once.
   */
  onMainExit?: () => void;
}

/** The file in a session's run folder its prompts are loaded into tmux from. */
const PASTE_FILE = "paste.txt";

/**
 * How long after a session's dwa tools connected its task is typed in. In the spike a prompt
 * pasted right at the connection had the tools in every run (docs/spikes.md, S8); this adds
 * a margin.
 */
const TASK_SETTLE_MS = 500;

/** When a session gets its task although its dwa tools never reported in. */
const TASK_FALLBACK_MS = 20_000;

/** In the middle of a turn, or not ready yet: a restart now would interrupt it. */
function isBusy(agent: { activity: string }): boolean {
  return ["working", "needs_user", "starting"].includes(agent.activity);
}

/** The servers of an MCP config file: under `mcpServers`, or the file itself. Empty when unreadable. */
function mcpServers(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return {};
    const servers = "mcpServers" in parsed ? parsed.mcpServers : parsed;
    return servers && typeof servers === "object" ? (servers as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * The Claude config directory a wrapper script sets, read from the script itself: profiles are
 * often small scripts that export `CLAUDE_CONFIG_DIR` and then run the real command, and that
 * value is not in dwa's own environment. Null for anything that is not such a script.
 */
export function wrapperConfigDir(
  command: string,
  env: Record<string, string | undefined>,
): string | null {
  try {
    // A wrapper is a few lines; the real executable is far larger and is not read.
    if (!existsSync(command) || statSync(command).size > 16_384) return null;
    const match = /^\s*(?:export\s+)?CLAUDE_CONFIG_DIR=(["']?)([^"'\s;]+)\1/m.exec(
      readFileSync(command, "utf8"),
    );
    return match?.[2] ? expandPath(match[2], { HOME: homedir(), ...env }) : null;
  } catch {
    return null;
  }
}

/** What other parts of the daemon can react to: a finished turn, or a session that is gone. */
export interface AgentEvent {
  type: "turn_ended" | "stopped";
  agentId: string;
}

/** The application service behind the CLI, the UI panes and (later) the MCP tools. */
export class Workspace {
  private queue: Promise<unknown> = Promise.resolve();
  /** Latest statusline figures per agent. Refreshed every few seconds, so not persisted. */
  private readonly telemetry = new Map<string, Telemetry>();
  /**
   * The usage limits per profile, the freshest of what its sessions reported (`fresherLimit`).
   * Kept when a session ends: what it used still counts against the account.
   */
  private readonly usage = new Map<string, NonNullable<WorkspaceState["usage"]>>();
  /** What each running session was started with, in short form; null when it was not recorded. */
  private readonly capabilities = new Map<string, SessionSummary | null>();
  /** What to tell a session once it is back after a restart or a change, by agent id. */
  private readonly notes = new Map<string, string>();
  /** Tool calls of the turn under way that have no result yet, by session and by call id. */
  private readonly calls = new Map<string, Map<string, OpenCall>>();
  /** Names of the tools a session has called, kept beside the stored events (`usedBy`). */
  private readonly used = new Map<string, Set<string>>();
  /** What a leading main session has done itself in its current turn, by session id. */
  private readonly nudges = new Map<string, NudgeState>();
  /** How many agents a main leader had started when it was last reminded of the parts. */
  private readonly partsTold = new Map<string, number>();
  /** `[main] max_subleaders` is 0: no session may lead a part. Read with `checkCommands`. */
  private noSubleaders = false;
  /** Which sessions lead (and so are reminded), found once per start of each; null for the rest. */
  private readonly leading = new Map<string, "leader" | "lead" | null>();
  /** `[main] check_commands`: undefined until read, null when the config has none. */
  private checkCommands: string[] | null | undefined;
  /** `[main] cost_limits`, lowest first, and when they were read. */
  private limits: {
    at: number;
    values: number[];
    logo: LogoSettings;
    notify: NotificationSettings;
  } | null = null;
  /** The turn each session is in, from its prompt on; none for a turn that began without one. */
  private readonly turns = new Map<string, TurnStart>();
  /** When the workspace last gave a session something to work on, by session id. */
  private readonly typedAt = new Map<string, number>();
  /** How a session said it ended (`SessionEnd`), kept until its row is closed. */
  private readonly endings = new Map<string, string>();
  /** `META_USAGE_TOLD` as read from the store; undefined until then. */
  private usageTold: UsageTold | undefined;
  /** The total spent, sampled over the last minute: how fast the workspace is spending. */
  private spending: RateSample[] = [];
  /** Tool names of MCP servers, by server definition; null when the server did not answer. */
  private readonly serverTools = new Map<string, { at: number; tools: string[] | null }>();
  /** Ids of the sessions whose files changed since their start, and when that was worked out. */
  private behind: { at: number; ids: Set<string> } = { at: 0, ids: new Set() };
  readonly messaging: Messaging;
  /** The fullest context each session has reported since this daemon started, in tokens. */
  private readonly contextPeaks = new Map<string, number>();
  /** What happened across the sessions, for the feed pane. */
  readonly feed: Feed;
  private readonly env: Record<string, string | undefined>;
  private readonly newId: () => string;
  private readonly now: () => number;
  private readonly listeners: Array<(event: AgentEvent) => void> = [];
  /** Ids of the sessions that were started for a task and have not been given it yet. */
  private readonly awaitingTask = new Set<string>();
  private readonly taskTimer: (callback: () => void, ms: number) => void;
  private readonly layoutTimer: (callback: () => void, ms: number) => void;
  /** Counts the size changes reported, so only the last of a burst is acted on. */
  private resizes = 0;
  /** A layout was due while a pane was zoomed; applying it then would have ended the zoom. */
  private layoutOwed = false;
  /** A shown pane went away by itself; the next state request puts the layout right. */
  private layoutStale = false;
  /** The main session's program has ended by itself; the workspace is stopped at the next `state`. */
  private mainExited = false;
  /** The shown agent that last had the focus. */
  private lastFocused: string | null = null;
  /**
   * Agents that are to be shown by themselves and have found no place yet, the one that has
   * waited longest first: the window was full of panes that work or have the focus, or zoomed.
   */
  private waiting: string[] = [];

  constructor(private readonly deps: WorkspaceDeps) {
    this.env = deps.env ?? process.env;
    this.newId = deps.newId ?? (() => crypto.randomUUID());
    this.now = deps.now ?? Date.now;
    // Not kept alive for: a daemon that is shutting down does not wait to hand out a task.
    this.taskTimer = deps.taskTimer ?? ((callback, ms) => void setTimeout(callback, ms).unref());
    this.layoutTimer =
      deps.layoutTimer ?? ((callback, ms) => void setTimeout(callback, ms).unref());
    this.feed = new Feed(deps.store, this.now, (entry) => {
      this.changed(entry.kind);
      const event = feedEvent(entry);
      if (event) this.tell(event);
    });
    this.messaging = new Messaging({
      store: deps.store,
      run: deps.run,
      writePaste: (agentId, text) => {
        const file = join(deps.runDir, "agents", agentId, PASTE_FILE);
        this.writeFile(file, text);
        return file;
      },
      now: this.now,
      feed: this.feed,
      keyPrefix: deps.keyPrefix ?? DEFAULT_KEY_PREFIX,
      schedule: deps.schedule,
      typed: (agentId) => void this.typedAt.set(agentId, this.now()),
    });
  }

  /**
   * Registers a listener for agent events. It is called while a tmux operation may be in
   * progress, so it must return at once and never wait for another call on this workspace.
   */
  onAgentEvent(listener: (event: AgentEvent) => void): void {
    this.listeners.push(listener);
  }

  /** Lets a monitor outside dwa know; what it does with that must never reach back in here. */
  private changed(reason: string): void {
    try {
      this.deps.changed?.(reason);
    } catch (error) {
      console.error(error);
    }
  }

  /** Hands an event to the notifications; what becomes of it must never reach back in here. */
  private tell(event: NotifyEvent): void {
    try {
      this.deps.notify?.(event);
    } catch (error) {
      console.error(error);
    }
  }

  private emit(event: AgentEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error(error);
      }
    }
  }

  /**
   * Records that a session is gone and lets everything that depended on it know. `gone` is a
   * session found to have ended that nobody here stopped: the user is told of it unless it was
   * theirs to end (they left it, or it had reported and was only kept open).
   */
  private markStopped(agentId: string, how: "stopped" | "gone" = "stopped"): void {
    const name = this.deps.store.getAgentName(agentId);
    if (how === "gone" && !USER_ENDINGS.includes(this.endings.get(agentId) ?? "")) {
      const handover = this.deps.store.handover(agentId);
      if (!handover || handover.finishedAt === null) {
        this.tell({ kind: "agent_died", session: name ?? undefined, key: agentId });
      }
    }
    this.turns.delete(agentId);
    this.typedAt.delete(agentId);
    this.endings.delete(agentId);
    this.deps.store.markStopped(agentId, this.now());
    this.feed.add({ kind: "lifecycle", agentId, agentName: name, title: "stopped" });
    this.telemetry.delete(agentId);
    this.capabilities.delete(agentId);
    this.calls.delete(agentId);
    this.used.delete(agentId);
    this.nudges.delete(agentId);
    this.partsTold.delete(agentId);
    this.leading.delete(agentId);
    this.awaitingTask.delete(agentId);
    this.unwait(agentId);
    this.setHidden(agentId, false);
    this.messaging.agentStopped(agentId);
    this.emit({ type: "stopped", agentId });
  }

  get projectRoot(): string {
    return this.deps.projectRoot;
  }

  /** tmux changes must not interleave, so every operation runs after the previous one ends. */
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.catch(() => undefined);
    return result;
  }

  state(): Promise<WorkspaceState> {
    return this.serial(async () => {
      const state = await this.snapshot();
      if (this.mainExited) {
        // The workspace is the main session's: when the user leaves that, everything ends,
        // as with `down`.
        this.mainExited = false;
        await this.killServer();
        this.deps.onMainExit?.();
        return this.snapshot();
      }
      if (!this.layoutStale || !state.up) return state;
      await this.relayout();
      // The room of a pane that went away is for an agent that waits for one.
      await this.fillNow();
      return this.snapshot();
    });
  }

  up(request: UpRequest = {}): Promise<WorkspaceState> {
    return this.serial(async () => {
      const before = await this.snapshot();
      if (before.up && before.main) return before;
      // A session without a live main pane cannot be repaired in place; start clean.
      if (await hasSession(this.deps.run)) await this.killServer();
      // What that snapshot found is dealt with here: the new workspace is not to be stopped for it.
      this.mainExited = false;

      const config = await this.deps.loadConfig();
      const profile = resolveProfile(config, { workspaceProfile: request.profile }, this.env);
      const session = this.resolve("main", { config, main: true });
      this.deps.store.setMeta(META_PROFILE, request.profile ?? null);
      this.deps.store.setMeta(META_STARTED_AT, String(this.now()));
      this.deps.store.setMeta(META_SHELL_PANE, null);
      this.deps.store.setMeta(META_FEED_PANE, null);
      this.deps.store.setMeta(META_OPEN_ORDER, null);
      this.deps.store.setMeta(META_USER_HIDDEN, null);
      this.waiting = [];
      this.layoutOwed = false;
      this.layoutStale = false;
      this.lastFocused = null;
      // Values saved "for the next agents of the role" belong to one run of the workspace.
      this.deps.store.setMeta(META_ROLE_RUN, null);

      const id = this.newId();
      const sessionId = this.newId();
      const launch = this.deps.provider.buildLaunch({
        profile,
        sessionId,
        name: "main",
        session,
        ...this.sessionFiles(
          id,
          "main",
          session,
          profile,
          Object.keys(config.profiles),
          config.defaults,
        ),
      });
      const sizes: LayoutSizes = {
        statusWidth: config.layout.status_width ?? DEFAULT_LAYOUT.statusWidth,
        agentsWidth: config.layout.agents_width ?? DEFAULT_LAYOUT.agentsWidth,
        feedWidth: config.layout.feed_width ?? DEFAULT_LAYOUT.feedWidth,
        agentHeight: config.layout.agent_height ?? DEFAULT_LAYOUT.agentHeight,
        mainMinWidth: config.layout.main_min_width ?? DEFAULT_LAYOUT.mainMinWidth,
        agentMinWidth: config.layout.agent_min_width ?? DEFAULT_LAYOUT.agentMinWidth,
        sideScaleMax: config.layout.side_scale_max ?? DEFAULT_LAYOUT.sideScaleMax,
      };
      const panes = await createWorkspace(this.deps.run, {
        cwd: this.deps.projectRoot,
        top: this.uiPane("topbar", APP_NAME),
        left: this.uiPane(...SIDE_VIEWS.left),
        main: {
          argv: launch.argv,
          env: { ...launch.env, ...this.paneEnv(id) },
          title: "main",
        },
        right: this.uiPane(...SIDE_VIEWS.right),
        feed: this.uiPane("feed", FEED_NAME),
      });
      const frame: Frame = {
        top: panes.top,
        left: panes.left,
        right: panes.right,
        sizes,
        views: FRAME_VIEWS,
      };
      this.deps.store.setMeta(META_FRAME, JSON.stringify(frame));
      this.deps.store.setMeta(META_FEED_PANE, panes.feed ?? null);
      this.insert(
        { id, kind: "main", name: "main", profile: profile.name, sessionId, role: session.role },
        panes.main,
        session,
        { main: true, ...(profile.codeMode ? { codeMode: true as const } : {}) },
      );
      await this.followResizes();
      await this.relayout();
      // The feed of a new workspace starts here: what earlier ones left is hidden, not deleted.
      this.feed.startSession({ agentId: id, agentName: "main", title: "new session" });
      this.startCostCount(id);

      // Agents listed in the config start with the workspace. One that cannot be started
      // (bad name, unknown profile) is reported and does not stop the others.
      for (const agent of config.agents) {
        try {
          await this.spawnNow(agent);
        } catch (error) {
          const message = `Could not start agent "${agent.name}": ${(error as Error).message}`;
          console.error(message);
          await this.deps.run(["display-message", "-d", "5000", message]).catch(() => undefined);
        }
      }
      return this.snapshot();
    });
  }

  /**
   * Starts an agent. `under` is for the workflow engine alone: the session that started the
   * run a step belongs to. The step of a run that a session leading a part started is that
   * part's work, so it starts no agents of its own and lacks what the leading session lacks.
   * `step` is the engine's too: the session is a step of a run and gets the tools that end one.
   */
  spawn(request: SpawnRequest = {}, under?: string, step = false): Promise<AgentInfo> {
    return this.serial(async () => {
      try {
        return await this.spawnNow(request, under, step);
      } catch (error) {
        // An agent that named a role that does not exist is told where the roles are listed.
        if (error instanceof UnknownRoleError && request.from) {
          throw new ConfigError(
            `${error.message} Call list_roles to see the roles and what each is for.`,
          );
        }
        throw error;
      }
    });
  }

  private async spawnNow(request: SpawnRequest, under?: string, step = false): Promise<AgentInfo> {
    {
      const state = await this.requireUp();
      // A skill to run as an agent: its file becomes the task, and the role it names (`agent`
      // in its front matter) is used when the request has none and the workspace has that role.
      const skill = request.skill === undefined ? null : this.skillToRun(request.skill);
      const role = request.role ?? (skill ? this.roleOfSkill(skill) : undefined);
      const name = this.uniqueName(request.name ?? skill?.name ?? role ?? "agent", state);
      const config = await this.deps.loadConfig();
      const profile = resolveProfile(
        config,
        {
          agentProfile: request.profile ?? roleProfile(role, this.roleContext()),
          workspaceProfile: this.deps.store.getMeta(META_PROFILE) ?? undefined,
        },
        this.env,
      );

      if (request.effort !== undefined && !EffortSchema.safeParse(request.effort).success) {
        throw new WorkspaceError(
          `Invalid effort "${request.effort}": use ${EffortSchema.options.join(", ")}.`,
        );
      }
      const { narrowOnly, ...values } = request;
      // An empty model (a form left blank) means "not set". The values are checked here because
      // a request can come from anywhere: the CLI, the menu, an agent's tool call.
      const overrides = parseCapabilities(
        pickCapabilities({ ...values, model: request.model || undefined } as Partial<Capabilities>),
        "Agent settings",
      );
      const from = request.from ? this.deps.store.getRunning(request.from) : null;
      // The step of a part's own workflow run is started for the session that leads the part.
      const part =
        !from && under && this.standing(under) === "lead"
          ? this.deps.store.getRunning(under)
          : null;
      const origin: Spawner | undefined = from
        ? this.spawnOrigin(from, role, config)
        : part
          ? "session"
          : undefined;
      const leading = from && this.standing(from.id) === "lead" ? from : part;
      const inherited = leading ? passedDown(this.storedRequest(leading).overrides) : undefined;
      const base: StoredRequest = {
        role,
        overrides,
        narrowOnly,
        profile: request.profile,
        ...(origin ? { spawner: origin } : {}),
        ...(inherited ? { inherited } : {}),
        ...(step ? { step: true as const } : {}),
      };
      const stored = withCodeMode(
        base,
        profile.codeMode === true,
        this.codeModeAuto(config, profile, base),
      );
      const session = this.resolve(name, this.sessionRequest(config, stored));
      // Kept as decided now: a later change of the role's file does not turn a session that
      // leads a part, with agents of its own, into one that does not, or the other way.
      if (origin) stored.lead = session.lead === true;
      // A session another one starts for a task owes it the result (`Delegation`). The task
      // says so, and is stored that way, so that a session started afresh reads it again.
      const asked = skill ? skillTask(skill, request.task) : request.task;
      const spawner = asked ? from : null;
      const keep = request.keep === true;
      const task =
        spawner && asked
          ? `${asked}${reportSuffix(spawner.name, keep, session.lead === true)}`
          : asked;

      const id = this.newId();
      const sessionId = this.newId();
      const launch = this.deps.provider.buildLaunch({
        profile,
        sessionId,
        name,
        session,
        ...this.sessionFiles(
          id,
          name,
          session,
          profile,
          Object.keys(config.profiles),
          config.defaults,
          step,
        ),
      });
      const paneId = await spawnPoolWindow(this.deps.run, {
        cwd: this.deps.projectRoot,
        name,
        command: { argv: launch.argv, env: { ...launch.env, ...this.paneEnv(id) }, title: name },
      });
      await dimWhenInactive(this.deps.run, paneId);
      const row = this.insert(
        {
          id,
          kind: "agent",
          name,
          profile: profile.name,
          sessionId,
          role,
          task,
        },
        paneId,
        session,
        stored,
      );
      if (spawner) this.deps.store.setSpawner(row.id, spawner.id, keep);
      else if (from && origin && this.standing(from.id) !== "other") {
        // Started without a task by a session that leads: it owes no result, and is still
        // that session's agent, counted with the others, ended with it and its to end.
        this.deps.store.setSpawner(row.id, from.id, true);
        this.deps.store.setFinished(row.id, this.now());
      }
      if (task) this.awaitTask(row.id);
      const by = request.from ? this.messaging.nameOf(request.from) : null;
      // The task as it was asked for: the suffix about reporting is dwa's, not the spawner's.
      this.feed.add({
        kind: "spawn",
        agentId: spawner?.id ?? request.from ?? null,
        agentName: by,
        refId: row.id,
        refName: name,
        title: by ? `${by} started ${name}` : `${name} started`,
        body: asked ?? "",
        data: {
          role: role ?? null,
          profile: profile.name,
          effort: request.effort ?? null,
          model: request.model || null,
          skill: skill?.name ?? null,
          startedBy: by,
          keep,
        },
      });
      // An agent another session started is shown at once, with the focus left where it is.
      const open = await this.autoShowNow(row.id);
      return {
        ...row,
        telemetry: null,
        waitingOn: null,
        open,
        capabilities: this.capabilitiesOf(row.id),
        ...(this.usedBy(row.id).size > 0 ? { toolsUsed: [...this.usedBy(row.id)] } : {}),
      };
    }
  }

  /**
   * Whether a running session may start one of this role, and as what it does so: the main
   * session while it leads, or any other session. Work is handed over on two levels only: the
   * main leader starts subleaders and workers, a subleader starts workers, and a session that
   * was started by another one and does not lead starts nothing. A leading session has no more
   * running at a time than `[main]` allows. Decided here, from the rows and the config as
   * they are now, whatever tools the session was offered.
   */
  private spawnOrigin(from: AgentRow, role: string | undefined, config: Config): Spawner {
    const standing = this.standing(from.id);
    const leader = standing === "leader";
    const lead = standing === "lead";
    if (this.isStep(from.id)) {
      throw new WorkspaceError(
        "A step of a workflow starts no agents. Do the step yourself; if it needs more than that, end it with fail_step and say what it needs.",
      );
    }
    if (standing === "worker") {
      const by = this.deps.store.handover(from.id)?.spawnedBy;
      const whom = by ? `"${this.messaging.nameOf(by)}"` : "the session that started you";
      throw new WorkspaceError(
        `Only the main session and a session that leads a part start agents. Do the task yourself, and ask ${whom} for what is outside it.`,
      );
    }
    if (!leader && roleLeads(role, this.roleContext())) {
      throw new WorkspaceError(
        lead
          ? `"${role}" is a role that leads a part of the work; only the main session starts one. Pick a role that does the job itself (list_roles).`
          : `"${role}" is a role that leads a part of the work; only the main session starts one, while it leads.`,
      );
    }
    if (leader || lead) this.requireRoom(from, roleLeads(role, this.roleContext()), config);
    return leader ? "leader" : "session";
  }

  /** Refuses a start that would give a leading session more than it may have at a time. */
  private requireRoom(from: AgentRow, part: boolean, config: Config): void {
    const running = this.deps.store
      .runningUnder(from.id)
      .filter((row) => (this.standing(row.id) === "lead") === part);
    const most = part
      ? (config.main.max_subleaders ?? DEFAULT_MAX_SUBLEADERS)
      : (config.main.max_workers ?? DEFAULT_MAX_WORKERS);
    if (running.length < most) return;
    const names = running.map((row) => row.name).join(", ");
    if (part) {
      throw new WorkspaceError(
        `${running.length === 1 ? "1 session that leads a part is" : `${running.length} sessions that lead a part are`} running (${names}), and ${most} is the most at a time. Wait for one to finish, or give this part to one of them when it is done.`,
      );
    }
    const way =
      from.kind === "main"
        ? "Wait for one to finish, or give the whole part to a session that leads it (a role that leads, see list_roles)."
        : "Wait for one to finish, or end one you need no more with stop_agent.";
    throw new WorkspaceError(
      `You have ${running.length === 1 ? "1 agent" : `${running.length} agents`} of your own running (${names}), and ${most} is the most at a time. ${way}`,
    );
  }

  /**
   * What a session is in the handing over of work, running or not: the main session while it
   * leads, one that leads a part, one that another session started and that leads nothing, or
   * any other (the user's own agents, those of the config, workflow steps).
   */
  /** Whether the workflow engine started the session as a step of a run. */
  isStep(agentId: string): boolean {
    return parseJson<StoredRequest>(this.deps.store.getRequest(agentId))?.step === true;
  }

  standing(agentId: string): Standing {
    const { store } = this.deps;
    const launch = parseJson<ResolvedSession>(store.getLaunch(agentId));
    if (launch?.leader) return "leader";
    if (launch?.lead) return "lead";
    const stored = parseJson<StoredRequest>(store.getRequest(agentId));
    // A step of a workflow run does its step and starts nothing, whoever started the run.
    return stored?.spawner !== undefined ||
      stored?.step === true ||
      store.handover(agentId) !== null
      ? "worker"
      : "other";
  }

  /**
   * Shows an agent's session: under main, or right of it in a wide window, where several fit.
   * When there is no room left, the agent opened longest ago goes back to the pool and this one
   * takes its place. `target` is a name, an id or a 1-based list position.
   */
  open(target: string): Promise<AgentInfo> {
    return this.serial(async () => {
      const state = await this.requireUp();
      const agent = this.find(state, target);
      await this.showAgent(state, agent);
      return { ...agent, open: true };
    });
  }

  /** Shows an agent's session, or hides it when it is shown. */
  toggle(target: string): Promise<AgentInfo> {
    return this.serial(async () => {
      const state = await this.requireUp();
      const agent = this.find(state, target);
      if (agent.open) {
        await this.hideAgent(agent);
        this.setHidden(agent.id, true);
        await this.relayout();
        await this.focus(state.main.paneId);
        await this.fillNow();
        return { ...agent, open: false };
      }
      await this.showAgent(state, agent);
      return { ...agent, open: true };
    });
  }

  /**
   * Shows a session that leads a part together with the agents that work for it now, as many
   * as the window has room for beside it: only the leading session itself takes another
   * agent's place. The focus goes to the leading session.
   */
  openGroup(target: string): Promise<AgentInfo> {
    return this.serial(async () => {
      const state = await this.requireUp();
      const lead = this.find(state, target);
      this.setHidden(lead.id, false);
      if (!lead.open) {
        await this.joinAgent(state, lead, "any");
        this.openedLast(lead.id);
        await this.relayout();
      }
      const workers = state.agents.filter(
        (agent) => agent.startedById === lead.id && agent.activity === "working" && !agent.open,
      );
      for (const worker of workers) {
        if (!(await this.joinAgent(state, worker, "never"))) break;
        this.setHidden(worker.id, false);
        this.openedLast(worker.id);
        // Each one gets its place before the next joins: a pane is split to let one in.
        await this.relayout();
      }
      // The one the user asked for is the last to give up its place.
      this.openedLast(lead.id);
      await this.focus(lead.paneId);
      return { ...lead, open: true };
    });
  }

  /**
   * Sends one shown pane back to the pool and focuses main. Without a target it is the agent or
   * the shell that has the focus; with the focus elsewhere, the agent opened last, and the shell
   * when no agent is shown.
   */
  close(target?: string): Promise<void> {
    return this.serial(async () => {
      const state = await this.requireUp();
      const shown = await this.shown();
      const open = state.agents.filter((agent) => agent.open);
      const focused = open.find((agent) => agent.paneId === shown.active);
      const shellFocused = shown.shell !== null && shown.active === shown.shell;
      const order = this.openOrder();
      const newest = [...open].sort((a, b) => order.indexOf(b.id) - order.indexOf(a.id))[0];
      const agent = target ? this.find(state, target) : (focused ?? (shellFocused ? null : newest));
      if (agent?.open) {
        await this.hideAgent(agent);
        this.setHidden(agent.id, true);
      } else if (!target && shown.shell) {
        await returnToPool(this.deps.run, { agent: shown.shell, name: SHELL_NAME });
      }
      await this.relayout();
      await this.focus(state.main.paneId);
      await this.fillNow();
    });
  }

  /**
   * Shows a plain shell in a row of its own under main and the shown agents, or hides it. The
   * shell is started the first time and keeps running in the background while hidden, like an
   * agent's session. It takes no agent's place.
   */
  toggleShell(): Promise<{ open: boolean }> {
    return this.serial(async () => {
      const { run, store } = this.deps;
      const state = await this.requireUp();
      if (state.shell?.open) {
        const shell = store.getMeta(META_SHELL_PANE) ?? "";
        await returnToPool(run, { agent: shell, name: SHELL_NAME });
        await this.relayout();
        await this.focus(state.main.paneId);
        return { open: false };
      }
      let pane = state.shell ? store.getMeta(META_SHELL_PANE) : null;
      if (!pane) {
        pane = await spawnPoolWindow(run, {
          cwd: this.deps.projectRoot,
          name: SHELL_NAME,
          command: { argv: [this.env.SHELL || "/bin/sh"], title: SHELL_NAME },
        });
        store.setMeta(META_SHELL_PANE, pane);
      }
      // After the last agent in the window's pane order, which is where a layout has its row.
      const shown = await this.shown();
      await showPane(run, { pane, after: shown.agents.at(-1)?.paneId ?? state.main.paneId });
      await this.relayout();
      await this.focus(pane);
      return { open: true };
    });
  }

  /**
   * Shows the event feed right of the agents pane, or sends it to the pool. The focus stays
   * where it is. A feed pane that is gone (its program ended) is started again.
   */
  toggleFeed(): Promise<{ open: boolean }> {
    return this.serial(async () => {
      const { run, store } = this.deps;
      const state = await this.requireUp();
      const frame = this.frame();
      if (!frame) throw new WorkspaceError("This workspace has no room for the feed; restart it.");
      if (state.feed?.open) {
        await returnToPool(run, { agent: store.getMeta(META_FEED_PANE) ?? "", name: FEED_NAME });
        await this.relayout();
        return { open: false };
      }
      let pane = state.feed ? store.getMeta(META_FEED_PANE) : null;
      if (!pane) {
        pane = await spawnPoolWindow(run, {
          cwd: this.deps.projectRoot,
          name: FEED_NAME,
          command: this.uiPane("feed", FEED_NAME),
        });
        store.setMeta(META_FEED_PANE, pane);
      }
      await showFeed(run, { feed: pane, right: frame.right });
      await this.relayout();
      return { open: true };
    });
  }

  /**
   * Called when tmux reports that the workspace window's size changed. The layout follows once
   * the size has stayed the same for a moment: a terminal's edge being dragged reports many.
   */
  resized(): void {
    const turn = ++this.resizes;
    const { run } = this.deps;
    // Taken up: tmux may ask again for the next change.
    void this.serial(() => relayoutTaken(run)).catch(() => undefined);
    this.layoutTimer(() => {
      if (turn !== this.resizes) return;
      void this.serial(async () => {
        if (!(await hasSession(run))) return;
        await this.relayout();
        // A window that grew may have room for an agent that waits for a pane.
        await this.fillNow();
      }).catch(() => undefined);
    }, RESIZE_SETTLE_MS);
  }

  /**
   * For a daemon that starts while the workspace runs: makes tmux report size changes to this
   * one, and puts the layout right for the size the window has now.
   */
  resumeLayout(): Promise<void> {
    return this.serial(async () => {
      if (!(await hasSession(this.deps.run))) return;
      await this.followResizes();
      await this.relayout();
    });
  }

  private async followResizes(): Promise<void> {
    const self = selfCommand(this.deps.selfArgv, this.deps.projectRoot);
    await installResizeHook(this.deps.run, self).catch((error) => {
      console.error(`Could not follow the window's size: ${(error as Error).message}`);
    });
  }

  /** Opens a wizard, the questions or the menu in a popup over the attached terminal. Returns at once. */
  popup(kind: PopupKind, subject?: string): void {
    const self = selfCommand(this.deps.selfArgv, this.deps.projectRoot);
    // Not queued and not awaited: the command only returns when the popup is closed.
    this.deps.run(popupArgs(self, kind, subject)).catch(() => undefined);
  }

  /**
   * Opens a category's dropdown under the top bar, at column `x` of the bar. Returns at once,
   * like a popup: tmux shows the menu on the attached terminal and runs the chosen item.
   */
  menu(category: ShortcutCategory, x: number): void {
    const self = selfCommand(this.deps.selfArgv, this.deps.projectRoot);
    // The bar is the window's first pane: its border line is row 0 and its text row 1.
    this.deps.run(menuArgs(self, category, x, TOP_BAR_HEIGHT + 1)).catch(() => undefined);
  }

  /**
   * Asks on the attached terminal whether to stop the workspace: a small menu under the top
   * bar at column `x`, or in the middle of the window without one. Returns at once, like `menu`.
   */
  confirmStop(x?: number): void {
    const self = selfCommand(this.deps.selfArgv, this.deps.projectRoot);
    const at = x === undefined ? undefined : { x, top: TOP_BAR_HEIGHT + 1 };
    this.deps.run(stopMenuArgs(self, at)).catch(() => undefined);
  }

  /** Gives the main session the whole window, or the layout back when it already has it. */
  zoomMain(): Promise<void> {
    return this.serial(async () => {
      const state = await this.requireUp();
      await focusPane(this.deps.run, state.main.paneId);
      await this.deps.run(["resize-pane", "-Z", "-t", state.main.paneId]);
      if (this.layoutOwed) await this.settle();
    });
  }

  /** Gives the pane with the focus the whole window, or the layout back. */
  zoom(): Promise<void> {
    return this.serial(async () => {
      await this.requireUp();
      await toggleZoom(this.deps.run);
      // A layout that was due during the zoom is applied now that it has ended.
      if (this.layoutOwed) await this.settle();
    });
  }

  /** Detaches the attached terminal. Everything keeps running. */
  detach(): Promise<void> {
    return this.serial(async () => {
      await this.requireUp();
      await this.deps.run(["detach-client", "-s", SESSION]).catch(() => undefined);
    });
  }

  private frame(): Frame | undefined {
    const frame = parseJson<Frame>(this.deps.store.getMeta(META_FRAME));
    // A frame stored by an earlier version has fewer sizes.
    return frame ? { ...frame, sizes: { ...DEFAULT_LAYOUT, ...frame.sizes } } : undefined;
  }

  private openOrder(): string[] {
    return parseJson<string[]>(this.deps.store.getMeta(META_OPEN_ORDER)) ?? [];
  }

  private async shown(): Promise<Shown> {
    const { run, store } = this.deps;
    const panes = (await listPanes(run)).filter((pane) => pane.inWorkspace);
    const order = panes.map((pane) => pane.paneId);
    const rows = new Map(
      store
        .running()
        .filter((row) => row.kind === "agent")
        .map((row) => [row.paneId, row]),
    );
    const one = (pane: string | null) => (pane && order.includes(pane) ? pane : null);
    return {
      order,
      agents: order.flatMap((paneId) => {
        const row = rows.get(paneId);
        return row ? [{ id: row.id, name: row.name, paneId }] : [];
      }),
      shell: one(store.getMeta(META_SHELL_PANE)),
      feed: one(store.getMeta(META_FEED_PANE)),
      active: panes.find((pane) => pane.active)?.paneId ?? null,
    };
  }

  /** The shown agents, the one opened longest ago first. One the order does not know is oldest. */
  private oldestFirst(agents: Shown["agents"]): Shown["agents"] {
    const order = this.openOrder();
    return [...agents].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  }

  /**
   * Gives every pane of the workspace window its place and size for the size the window has now
   * (`planLayout`). Agents the window has no room for go back to the pool, the one opened longest
   * ago first. A failure is reported and leaves the panes as tmux has them.
   */
  private async relayout(): Promise<void> {
    try {
      await this.relayoutNow();
    } catch (error) {
      console.error(`Could not lay out the workspace: ${(error as Error).message}`);
    }
  }

  private async relayoutNow(): Promise<void> {
    const { run, store } = this.deps;
    this.layoutStale = false;
    const frame = this.frame();
    const main = store.running().find((row) => row.kind === "main");
    if (!frame || !main) return;
    const window = await windowInfo(run);
    if (window.zoomed) {
      // select-layout ends a zoom (docs/spikes.md, S13); the layout waits until the user does.
      this.layoutOwed = true;
      return;
    }
    this.layoutOwed = false;
    if (frame.views !== FRAME_VIEWS) await this.mergeFrame(frame);
    let shown = await this.shown();
    const planFor = (now: Shown) =>
      planLayout({
        ...window,
        sizes: frame.sizes,
        feed: now.feed !== null,
        shell: now.shell !== null,
        agents: now.agents.map((agent) => agent.paneId),
      });
    let plan = planFor(shown);
    if (!plan) return;
    const extra = shown.agents.length - plan.capacity;
    if (extra > 0) {
      for (const agent of this.oldestFirst(shown.agents).slice(0, extra)) {
        await returnToPool(run, { agent: agent.paneId, name: agent.name });
        this.displaced(agent.id);
      }
      shown = await this.shown();
      plan = planFor(shown);
      if (!plan) return;
    }
    const panes: LayoutPanes = {
      top: frame.top,
      left: frame.left,
      main: main.paneId,
      right: frame.right,
      ...(shown.feed ? { feed: shown.feed } : {}),
      ...(shown.shell ? { shell: shown.shell } : {}),
    };
    const want = paneOrder(
      panes,
      shown.agents.map((agent) => agent.paneId),
    );
    const have = [...shown.order];
    // A pane dwa did not put there: no layout of ours fits the window.
    if (want.length !== have.length || want.some((pane) => !have.includes(pane))) return;
    // tmux gives a layout's cells to the panes in their order, so the order is put right first.
    for (let index = 0; index < want.length; index++) {
      const pane = want[index] ?? "";
      const there = have[index] ?? "";
      if (pane === there) continue;
      await swapPanes(run, pane, there);
      have[have.indexOf(pane)] = there;
      have[index] = pane;
    }
    await applyLayout(run, layoutString(plan, panes));
  }

  /**
   * Brings a workspace started by an earlier version to the side panes of this one: each column
   * is one pane that draws all of its parts (`src/ui/columns.ts`). The panes the parts had to
   * themselves are closed, and the two that stay are started again with the views that draw a
   * whole column. Never during a zoom: the caller has checked.
   */
  private async mergeFrame(frame: Frame): Promise<void> {
    const { run, store, projectRoot } = this.deps;
    const old = frame as unknown as Record<string, string | undefined>;
    for (const part of STACKED) {
      const pane = old[part];
      if (pane) await killPane(run, pane).catch(() => undefined);
      delete old[part];
    }
    frame.views = FRAME_VIEWS;
    store.setMeta(META_FRAME, JSON.stringify(frame));
    for (const side of ["left", "right"] as const) {
      const [view, title] = SIDE_VIEWS[side];
      await respawnPane(run, {
        pane: frame[side],
        cwd: projectRoot,
        command: this.uiPane(view, title),
      });
    }
  }

  /** Moves the focus to a pane. That ends a zoom, so a layout that waited for it is applied. */
  private async focus(pane: string): Promise<void> {
    await focusPane(this.deps.run, pane);
    if (this.layoutOwed) await this.settle();
  }

  /** Applies a layout that waited for a zoom to end, then shows the agents that waited with it. */
  private async settle(): Promise<void> {
    await this.relayout();
    await this.fillNow();
  }

  /** Shows an agent that is in the pool, counts it as the one opened last, and focuses it. */
  private async showAgent(state: { main: AgentInfo }, agent: AgentInfo): Promise<void> {
    this.setHidden(agent.id, false);
    this.unwait(agent.id);
    if (!agent.open) await this.joinAgent(state, agent, "any");
    this.openedLast(agent.id);
    if (!agent.open) await this.relayout();
    await this.focus(agent.paneId);
  }

  /**
   * Brings an agent's pane from the pool into the window, after the agents shown there. With
   * no room left it takes the place of another agent, as far as `displace` lets it: of one that
   * is idle and has no focus ("idle"), failing that of the one opened longest ago ("any"), or
   * of none ("never"). The answer is false when it stays where it is. The layout is the
   * caller's to apply.
   */
  private async joinAgent(
    state: { main: { paneId: string } },
    agent: { paneId: string },
    displace: "never" | "idle" | "any",
  ): Promise<boolean> {
    const { run } = this.deps;
    const shown = await this.shown();
    const frame = this.frame();
    const plan = frame
      ? planLayout({
          ...(await windowInfo(run)),
          sizes: frame.sizes,
          feed: shown.feed !== null,
          shell: shown.shell !== null,
          agents: shown.agents.map((other) => other.paneId),
        })
      : null;
    const oldest = this.oldestFirst(shown.agents)[0];
    if (oldest && shown.agents.length >= (plan?.capacity ?? 1)) {
      if (displace === "never") return false;
      const leaves = this.replaceable(shown) ?? (displace === "any" ? oldest : undefined);
      if (!leaves) return false;
      // No room: this one takes the other's place.
      await showPane(run, { pane: agent.paneId, after: leaves.paneId });
      await returnToPool(run, { agent: leaves.paneId, name: leaves.name });
      this.displaced(leaves.id);
    } else {
      const after = shown.agents.at(-1)?.paneId ?? state.main.paneId;
      await showPane(run, { pane: agent.paneId, after });
    }
    return true;
  }

  /**
   * The shown agent another one may take the place of without being asked for: the one opened
   * longest ago among those that are idle and do not have the focus.
   */
  private replaceable(shown: Shown): Shown["agents"][number] | undefined {
    const { store } = this.deps;
    return this.oldestFirst(shown.agents).find(
      (agent) => agent.paneId !== shown.active && store.getRunning(agent.id)?.activity === "idle",
    );
  }

  private userHidden(): string[] {
    return parseJson<string[]>(this.deps.store.getMeta(META_USER_HIDDEN)) ?? [];
  }

  /** Records that the user hid an agent's pane, or showed it again. */
  private setHidden(agentId: string, hidden: boolean): void {
    const before = this.userHidden();
    if (before.includes(agentId) === hidden) return;
    const after = hidden ? [...before, agentId] : before.filter((id) => id !== agentId);
    this.deps.store.setMeta(META_USER_HIDDEN, after.length > 0 ? JSON.stringify(after) : null);
    if (hidden) this.unwait(agentId);
  }

  private unwait(agentId: string): void {
    this.waiting = this.waiting.filter((id) => id !== agentId);
  }

  /**
   * Whether an agent is one dwa shows by itself: another session started it (not as a step of
   * a workflow run), it is at work or starting, and the user has not hidden its pane.
   */
  private showsItself(agentId: string): boolean {
    const { store } = this.deps;
    const row = store.getRunning(agentId);
    if (row?.kind !== "agent" || !isBusy(row)) return false;
    if (!store.handover(agentId)?.spawnedBy || this.isStep(agentId)) return false;
    return !this.userHidden().includes(agentId);
  }

  /** An agent lost its pane to another one or to a smaller window: it waits when it is at work. */
  private displaced(agentId: string): void {
    if (this.showsItself(agentId) && !this.waiting.includes(agentId)) this.waiting.push(agentId);
  }

  /**
   * Shows an agent without being asked to, when it is one that is (`showsItself`) and
   * `[layout] auto_open` is not off. The focus stays where it is. With the window full it takes
   * the place of an agent that is idle and has no focus; with none such, or while a pane is
   * zoomed (a pane that joins ends the zoom), it waits. Runs inside the tmux queue; the answer
   * is whether it is shown now. A failure is reported and leaves it in the pool.
   */
  private async autoShowNow(agentId: string): Promise<boolean> {
    const { store, run } = this.deps;
    try {
      const row = store.getRunning(agentId);
      const main = store.running().find((other) => other.kind === "main");
      if (!row || !main || !this.showsItself(agentId)) {
        this.unwait(agentId);
        return false;
      }
      if ((await this.deps.loadConfig()).layout.auto_open === false) {
        this.unwait(agentId);
        return false;
      }
      if ((await this.shown()).agents.some((agent) => agent.id === agentId)) {
        this.unwait(agentId);
        return true;
      }
      const wait = () => {
        if (!this.waiting.includes(agentId)) this.waiting.push(agentId);
        return false;
      };
      if ((await windowInfo(run)).zoomed) {
        this.layoutOwed = true;
        return wait();
      }
      if (!(await this.joinAgent({ main }, row, "idle"))) return wait();
      this.unwait(agentId);
      this.openedLast(agentId);
      await this.relayout();
      return true;
    } catch (error) {
      console.error(`Could not show the agent: ${(error as Error).message}`);
      return false;
    }
  }

  /** Shows the agents that wait for a pane, the one that has waited longest first. */
  private async fillNow(): Promise<void> {
    for (const agentId of [...this.waiting]) {
      const shown = await this.autoShowNow(agentId);
      // Still waiting: there is no place, so none for the ones after it either.
      if (!shown && this.waiting.includes(agentId)) break;
    }
  }

  /**
   * An agent's activity changed. One that works again counts as opened just now, and is shown
   * when it is not; one that came to rest may give its pane to an agent that waits. Only
   * queued here, never awaited: a hook's answer does not wait for tmux.
   */
  private activityMoved(row: AgentRow, to: AgentActivity): void {
    if (row.kind !== "agent") return;
    const failed = (error: unknown) => console.error(error);
    if (to === "working" && !isBusy(row)) {
      void this.serial(async () => {
        if (!(await this.shown()).agents.some((agent) => agent.id === row.id)) {
          await this.autoShowNow(row.id);
        } else this.openedLast(row.id);
      }).catch(failed);
    } else if (!isBusy({ activity: to }) && this.waiting.length > 0) {
      void this.serial(() => this.fillNow()).catch(failed);
    }
  }

  /** Counts an agent as the one opened last. */
  private openedLast(agentId: string): void {
    const order = this.openOrder().filter((id) => id !== agentId);
    this.deps.store.setMeta(META_OPEN_ORDER, JSON.stringify([...order, agentId]));
  }

  private async hideAgent(agent: AgentInfo): Promise<void> {
    await returnToPool(this.deps.run, { agent: agent.paneId, name: agent.name });
  }

  focusMain(): Promise<void> {
    return this.serial(async () => {
      const state = await this.requireUp();
      await this.focus(state.main.paneId);
    });
  }

  stop(target: string): Promise<AgentInfo> {
    return this.serial(async () => {
      const state = await this.requireUp();
      const agent = this.find(state, target);
      await killPane(this.deps.run, agent.paneId);
      this.markStopped(agent.id);
      // The others take the room of one that was shown, and so does an agent that waits for it.
      if (agent.open) await this.settle();
      return { ...agent, state: "stopped", open: false };
    });
  }

  /**
   * A session started for a task gets it as its first prompt, but not as a launch argument:
   * it is typed in once the session's dwa tools have connected (`ready`), or after a while
   * when they never report in, so that the task is not lost with them.
   */
  private awaitTask(agentId: string): void {
    this.awaitingTask.add(agentId);
    this.taskTimer(() => this.giveTask(agentId), TASK_FALLBACK_MS);
  }

  /** A session's dwa MCP server reports that the session has connected to it. */
  ready(agentId: string): void {
    if (!this.awaitingTask.has(agentId)) return;
    this.taskTimer(() => this.giveTask(agentId), TASK_SETTLE_MS);
  }

  private giveTask(agentId: string): void {
    if (!this.awaitingTask.delete(agentId)) return;
    const row = this.deps.store.getRunning(agentId);
    if (!row?.task) return;
    void this.messaging.prompt(row, row.task).then((failure) => {
      if (failure) this.taskLost(row, failure);
    });
  }

  /**
   * A task that could not be typed in must not be lost quietly: the session would wait with
   * nothing to do and its starter for a result that never comes. Whoever started it is told,
   * or the user when nobody did or the starter is gone.
   */
  private taskLost(row: AgentRow, failure: string): void {
    const starter = this.deps.store.handover(row.id)?.spawnedBy;
    const to = starter && this.deps.store.getRunning(starter) ? starter : USER;
    try {
      this.messaging.send(
        WORKSPACE,
        to,
        `The task of "${row.name}" could not be typed into its session (${failure}). It is running without a task: send it the task with send_message, or stop it.`,
      );
    } catch (error) {
      console.error(`could not report the lost task of ${row.name}:`, error);
    }
    this.tell({
      kind: "agent_died",
      session: row.name,
      text: `Its task could not be typed in (${failure})`,
      key: row.id,
    });
  }

  /** Applies a lifecycle event reported by a session's hook. Unknown or stopped agents are ignored. */
  /** Whether a running session leads, the workspace or a part; remembered until it starts again. */
  private leadingOf(agentId: string): "leader" | "lead" | null {
    let leading = this.leading.get(agentId);
    if (leading === undefined) {
      const standing = this.standing(agentId);
      leading = standing === "leader" || standing === "lead" ? standing : null;
      this.leading.set(agentId, leading);
    }
    return leading;
  }

  /**
   * Where the count of what this main session and its agents have spent begins: at the start
   * of the workspace, and again wherever the main session starts over (the same points as the
   * feed's separator). What the main session had spent by then is not counted.
   */
  private startCostCount(mainId: string): void {
    const { store } = this.deps;
    store.setMeta(
      META_COST_EPOCH,
      JSON.stringify({ at: this.now(), mainSpent: spent(store.spend(mainId)) }),
    );
    store.setMeta(META_COST_TOLD, null);
  }

  /** `[main] cost_limits` as the config files are now, lowest first; none when they cannot be read. */
  private async costLimits(): Promise<number[]> {
    const now = this.now();
    return (await this.costConfig(now)).values;
  }

  /** The limits and the logo's settings, read from the config files at most every two seconds. */
  private async costConfig(
    now: number,
  ): Promise<{ values: number[]; logo: LogoSettings; notify: NotificationSettings }> {
    if (this.limits && now - this.limits.at < LIMITS_TTL_MS) return this.limits;
    let values: number[] = [];
    let logo: LogoSettings = DEFAULT_LOGO;
    let notify = notifySettings(undefined);
    try {
      const config = await this.deps.loadConfig();
      notify = notifySettings(config.notifications);
      values = sortedLimits(config.main.cost_limits);
      const [sweep, hot, blaze] = config.layout.logo_rates ?? DEFAULT_LOGO.rates;
      logo = {
        animate: config.layout.logo_animation ?? DEFAULT_LOGO.animate,
        rates: [
          sweep ?? DEFAULT_LOGO.rates[0],
          hot ?? DEFAULT_LOGO.rates[1],
          blaze ?? DEFAULT_LOGO.rates[2],
        ],
      };
    } catch {
      // A config that does not parse is reported by `config check`; there are no limits then.
    }
    this.limits = { at: now, values, logo, notify };
    return this.limits;
  }

  /** When the logo moves and whether the project's config says so. */
  async logoInfo(): Promise<LogoInfo> {
    this.limits = null;
    const own = ownLayout("project", this.roleContext());
    return {
      ...(await this.costConfig(this.now())).logo,
      project: own.logo_animation !== undefined || own.logo_rates !== undefined,
    };
  }

  /**
   * Changes when the logo moves: `[layout] logo_animation` and `logo_rates` in the personal
   * config. The settings that are the built-in ones take their key away. No session is touched.
   */
  async setLogo(request: LogoRequest): Promise<LogoInfo> {
    const info = await this.logoInfo();
    if (info.project) {
      throw new WorkspaceError(
        "The project's config.toml sets these ([layout] logo_animation, logo_rates), which wins over your personal one. Change them there.",
      );
    }
    const rates: unknown = request.rates ?? info.rates;
    if (
      !Array.isArray(rates) ||
      rates.length !== 3 ||
      rates.some(
        (rate, index) =>
          typeof rate !== "number" ||
          !(rate > 0) ||
          rate > 1000 ||
          (index > 0 && rate <= (rates[index - 1] as number)),
      )
    ) {
      throw new WorkspaceError(
        "Give three rates in dollars a minute, each higher than the one before, such as 0.10, 0.50, 1.50.",
      );
    }
    const animate = request.animate ?? info.animate;
    if (typeof animate !== "boolean") throw new WorkspaceError("Say whether the logo moves.");
    saveLayout(
      {
        logo_animation: animate === DEFAULT_LOGO.animate ? null : animate,
        logo_rates: rates.join() === DEFAULT_LOGO.rates.join() ? null : (rates as number[]),
      },
      "logo effects",
      "user",
      this.roleContext(),
      new Date(this.now()),
    );
    const after = await this.logoInfo();
    this.changed("logo");
    return after;
  }

  /** Which notifications are sent and how, as the personal config says now. */
  async notificationSettings(): Promise<NotificationSettings> {
    this.limits = null;
    return (await this.costConfig(this.now())).notify;
  }

  /**
   * Changes them: `[notifications]` in the personal config, the only file read for it. What is
   * not named stays as it is, a value that is the built-in one takes its key away, and `reset`
   * takes them all away. No session is touched.
   */
  async setNotifications(request: NotificationsRequest): Promise<NotificationSettings> {
    const before = await this.notificationSettings();
    const after: NotificationSettings = request.reset
      ? notifySettings(undefined)
      : {
          channels: { ...before.channels },
          events: { ...before.events },
          hideText: request.hideText ?? before.hideText,
          turnSeconds: request.turnSeconds ?? before.turnSeconds,
          usagePercent: request.usagePercent ?? before.usagePercent,
          // An empty text is the built-in sound; what is no text is refused below.
          soundName:
            typeof request.soundName === "string"
              ? request.soundName.trim() || DEFAULT_SOUND
              : (request.soundName ?? before.soundName),
        };
    const switches = (
      asked: unknown,
      known: readonly { key: string }[],
      into: Record<string, boolean>,
    ) => {
      if (asked === undefined) return;
      if (typeof asked !== "object" || asked === null) {
        throw new WorkspaceError("Give the switches as names with true or false.");
      }
      for (const [key, value] of Object.entries(asked)) {
        if (!known.some((entry) => entry.key === key) || typeof value !== "boolean") {
          throw new WorkspaceError(`"${key}" is not a notification switch with true or false.`);
        }
        into[key] = value;
      }
    };
    if (!request.reset) {
      switches(request.channels, NOTIFY_CHANNELS, after.channels);
      switches(request.events, NOTIFY_KINDS, after.events);
    }
    const within = (value: unknown, [low, high]: readonly [number, number]) =>
      typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;
    if (typeof after.hideText !== "boolean") {
      throw new WorkspaceError("Say whether the text is hidden.");
    }
    if (!within(after.turnSeconds, TURN_SECONDS_RANGE)) {
      throw new WorkspaceError(
        `Give the length of a turn in whole seconds, ${TURN_SECONDS_RANGE[0]} to ${TURN_SECONDS_RANGE[1]}.`,
      );
    }
    if (!within(after.usagePercent, USAGE_PERCENT_RANGE)) {
      throw new WorkspaceError(
        `Give the usage in whole percent, ${USAGE_PERCENT_RANGE[0]} to ${USAGE_PERCENT_RANGE[1]}.`,
      );
    }
    const problem = soundProblem(after.soundName);
    if (problem) throw new WorkspaceError(problem);
    saveNotifications(
      notifyKeys(after),
      "notification settings",
      this.roleContext(),
      new Date(this.now()),
    );
    const saved = await this.notificationSettings();
    this.changed("notifications");
    return saved;
  }

  /**
   * Tells of a turn's end. An agent's is told as it is (a switch that is off by default); the
   * main session's only when the user did not start the turn or it was a long one, since a
   * short answer to a prompt just typed is being watched.
   */
  private async tellTurn(
    row: AgentRow,
    start: TurnStart | undefined,
    text: string | undefined,
    now: number,
  ): Promise<void> {
    if (row.kind !== "main") {
      this.tell({ kind: "agent_turn", session: row.name, text, key: row.id });
      return;
    }
    const { turnSeconds } = (await this.costConfig(now)).notify;
    if (turnTold(start, now, turnSeconds)) {
      this.tell({ kind: "main_turn", session: row.name, text, key: row.id });
    }
  }

  /**
   * Says in the feed, once per window, that the use of a profile's 5-hour or 7-day window has
   * reached the percentage the user set. The notification follows from the item.
   */
  private async tellUsage(profile: string): Promise<void> {
    const threshold = (await this.costConfig(this.now())).notify.usagePercent;
    // No waiting from here on, so two reports cannot both find the window untold.
    const { store } = this.deps;
    this.usageTold ??= parseJson<UsageTold>(store.getMeta(META_USAGE_TOLD)) ?? {};
    const usage = this.usage.get(profile);
    const told = { ...this.usageTold[profile] };
    let changed = false;
    for (const [key, label] of USAGE_WINDOWS) {
      const limit = usage?.[key];
      if (!limit) continue;
      const result = usageCrossed(limit, threshold, told[key]);
      if (result.told !== told[key]) {
        changed = true;
        if (result.told === undefined) delete told[key];
        else told[key] = result.told;
      }
      if (!result.tell) continue;
      const percent = Math.round(limit.usedPercent);
      this.feed.add({
        kind: "lifecycle",
        title: `${label} usage at ${percent}% (profile ${profile})`,
        data: { usageWindow: key, percent, profile },
      });
    }
    if (!changed) return;
    this.usageTold = { ...this.usageTold, [profile]: told };
    store.setMeta(META_USAGE_TOLD, JSON.stringify(this.usageTold));
  }

  /** The limits on what is spent and whether the project's config sets them. */
  async costLimitsInfo(): Promise<CostLimitsInfo> {
    this.limits = null;
    return {
      limits: await this.costLimits(),
      project: ownMain("project", this.roleContext()).cost_limits !== undefined,
    };
  }

  /**
   * Changes those limits: `[main] cost_limits` in the personal config; an empty list takes the
   * key away. They only warn, so no session is touched.
   */
  async setCostLimits(request: CostLimitsRequest): Promise<CostLimitsInfo> {
    const info = await this.costLimitsInfo();
    if (info.project) {
      throw new WorkspaceError(
        "The project's config.toml sets these ([main] cost_limits), which wins over your personal one. Change them there.",
      );
    }
    const asked: unknown = request.limits;
    if (
      !Array.isArray(asked) ||
      asked.some((value) => typeof value !== "number" || !(value > 0) || value > 100000)
    ) {
      throw new WorkspaceError("Give amounts in dollars above 0, such as 5, 10, 25.");
    }
    const limits = sortedLimits(asked as number[]);
    if (limits.length > MAX_COST_LIMITS) {
      throw new WorkspaceError(`Give at most ${MAX_COST_LIMITS} amounts.`);
    }
    if (limits.join() === info.limits.join()) return info;
    saveMain(
      { cost_limits: limits.length > 0 ? limits : null },
      "limits on cost",
      "user",
      this.roleContext(),
      new Date(this.now()),
    );
    const after = await this.costLimitsInfo();
    this.changed("limits");
    return after;
  }

  /**
   * Says in the feed, once for each, that a limit on what is spent has been passed. Limits
   * that were passed together are said as the highest of them.
   */
  private async tellLimits(): Promise<void> {
    const limits = await this.costLimits();
    if (limits.length === 0) return;
    const { store } = this.deps;
    const main = store.running().find((row) => row.kind === "main");
    if (!main) return;
    const total = this.spentThisSession(main.id);
    const crossed = total === null ? null : crossedLimit(total, limits);
    if (total === null || crossed === null) return;
    if (crossed <= (Number(store.getMeta(META_COST_TOLD)) || 0)) return;
    store.setMeta(META_COST_TOLD, String(crossed));
    this.feed.add({
      kind: "lifecycle",
      agentId: main.id,
      agentName: main.name,
      title: `cost passed $${crossed}: $${total.toFixed(2)} spent since the main session began`,
      data: { costLimit: crossed, totalUsd: total },
    });
  }

  /** The sessions created from `since` on with what each has spent, for `dwa cost`. */
  costs(since: number): CostRow[] {
    return this.deps.store.costRows(since);
  }

  /** What the main session and the agents started since it began have spent; null when unknown. */
  private spentThisSession(mainId: string): number | null {
    const { store } = this.deps;
    const epoch = parseJson<{ at: number; mainSpent: number }>(store.getMeta(META_COST_EPOCH));
    const main = store.spend(mainId);
    const agents = store.spentByAgentsSince(epoch?.at ?? 0);
    if (main.last === null && agents === 0) return null;
    return Math.max(0, spent(main) - (epoch?.mainSpent ?? 0)) + agents;
  }

  /**
   * The reminder a session that leads gets after a tool call, when it has done a lot itself in
   * this turn (`src/shared/nudge.ts`): the main session while it leads, and one that leads a
   * part. Nothing for any other session.
   */
  private nudge(row: AgentRow, event: string, input: Record<string, unknown>): string | undefined {
    // A start may follow a change of the config or of what the session is: both are read again.
    if (event === "SessionStart") {
      this.leading.delete(row.id);
      if (row.kind === "main") this.checkCommands = undefined;
    }
    const leading = this.leadingOf(row.id);
    if (leading === null) return undefined;
    // A turn starts with a prompt and ends with Stop; a turn a message wakes has no prompt.
    if (event === "UserPromptSubmit" || event === "Stop") this.nudges.delete(row.id);
    const finished = event === "PostToolUse" || event === "PostToolUseFailure";
    if (!finished || typeof input.tool_name !== "string") return undefined;
    if (this.checkCommands === undefined) {
      // Read once; until it is there the usual commands count.
      this.checkCommands = null;
      this.deps
        .loadConfig()
        .then((config) => {
          this.checkCommands = config.main.check_commands ?? null;
          this.noSubleaders = config.main.max_subleaders === 0;
        })
        .catch(() => undefined);
    }
    const { state, kind } = afterCall(
      this.nudges.get(row.id) ?? newTurn(),
      { tool: input.tool_name, input: input.tool_input },
      this.checkCommands ?? undefined,
    );
    this.nudges.set(row.id, state);
    if (!kind) {
      const started =
        leading === "leader" && event === "PostToolUse" && startsAgent(input.tool_name);
      return started ? this.partsNudge(row.id) : undefined;
    }
    const roles = listRoles(this.roleContext()).map((role) => role.name);
    return nudgeText(kind, roles, leading === "lead");
  }

  /**
   * The reminder of the sessions that lead a part, after the main leader has started an agent:
   * when it has started many itself in this conversation and none of them leads a part. The
   * count is the rows it started, so a start that was refused brings nothing.
   */
  private partsNudge(mainId: string): string | undefined {
    if (this.noSubleaders) return undefined;
    const { store } = this.deps;
    const started = store.childrenOf(mainId);
    if (!partsDue(started.length, this.partsTold.get(mainId) ?? 0)) return undefined;
    const leads = (id: string) => parseJson<ResolvedSession>(store.getLaunch(id))?.lead === true;
    if (started.some((agent) => leads(agent.id))) return undefined;
    const ctx = this.roleContext();
    const roles = listRoles(ctx)
      .map((role) => role.name)
      .filter((name) => roleLeads(name, ctx));
    if (roles.length === 0) return undefined;
    this.partsTold.set(mainId, started.length);
    return partsText(started.length, roles);
  }

  /**
   * Keeps the record of calls that did not run. The Claude command tells a hook nothing when
   * its permissions refuse a call (docs/spikes.md, S14), so such a call is known by what is
   * missing: it was announced and no result followed by the time the turn ended. A call the
   * user interrupted looks the same. What the hook refused itself is recorded as that.
   */
  private noteCall(
    row: AgentRow,
    request: HookRequest,
    input: Record<string, unknown>,
    now: number,
  ): void {
    const { store } = this.deps;
    const agentId = row.id;
    const tool = typeof input.tool_name === "string" ? input.tool_name : null;
    const id = typeof input.tool_use_id === "string" ? input.tool_use_id : null;
    const open = this.calls.get(agentId) ?? new Map<string, OpenCall>();
    this.calls.set(agentId, open);
    const detail = callDetail(input.tool_input);
    const key = tool ? usageKey(tool, input.tool_input) : null;
    if (request.event === "PreToolUse" && tool && key) {
      const blocks = parseJson<string[]>(store.getBlocked(agentId)) ?? [];
      const blocked = isBlocked(tool, blocks);
      if (blocked || request.refused) {
        const source = blocked ? "blocked" : tool === "Skill" ? "skill" : "unreadable";
        store.addRefusal({ agentId, at: now, source, tool, detail });
        this.count(row, key, "refused", now);
      } else {
        this.usedBy(agentId).add(tool);
        if (id) open.set(id, { tool, detail, key });
      }
    } else if (request.event === "PostToolUse" || request.event === "PostToolUseFailure") {
      if (id) open.delete(id);
      // Only here is a call one that ran: it has a result, whatever the result says.
      if (key) this.count(row, key, "run", now);
    } else if (request.event === "PermissionDenied" && tool && key) {
      if (id) open.delete(id);
      store.addRefusal({ agentId, at: now, source: "permission", tool, detail });
      this.count(row, key, "refused", now);
    } else if (request.event === "Stop" || request.event === "UserPromptSubmit") {
      for (const call of open.values()) {
        store.addRefusal({
          agentId,
          at: now,
          source: "not-run",
          tool: call.tool,
          detail: call.detail,
        });
        this.count(row, call.key, "refused", now);
      }
      open.clear();
    } else if (request.event === "SessionStart") {
      // A restart ends the calls that were under way; nothing refused them.
      open.clear();
    }
  }

  /**
   * The role a session's calls are counted for: its role by name and by where the role was
   * found when the session started. Null for a session without a role, which is not counted.
   */
  private usageRole(row: AgentRow): UsageRole | null {
    if (!row.role) return null;
    const source = this.deps.store.getRoleSource(row.id);
    return source ? { name: row.role, source } : null;
  }

  /**
   * Counts a call for the role of its session: in the project's store, and for a personal
   * role in the personal one as well. The count is beside the point of a hook, so a failure
   * here never reaches it.
   */
  private count(row: AgentRow, key: UsageKey, what: UsageWhat, now: number): void {
    try {
      const role = this.usageRole(row);
      if (!role) return;
      this.deps.store.addUsage(role, key, what, now);
      if (role.source === "user") this.deps.personalUsage?.add(role, key, what, now);
    } catch {
      // Nothing of the session depends on the figures.
    }
  }

  /** What the sessions of a role have used: a personal role's figures are those of every project. */
  roleUsage(role: UsageRole): RoleUsage {
    if (role.source === "user" && this.deps.personalUsage) {
      return this.deps.personalUsage.read(role);
    }
    return this.deps.store.roleUsage(role);
  }

  /** Where a role is found now; null when there is none or its file cannot be read. */
  private roleSource(role: string | null | undefined): RoleSource | null {
    if (!role) return null;
    try {
      return findRole(role, this.roleContext())?.source ?? null;
    } catch {
      return null;
    }
  }

  hook(request: HookRequest): { deny?: string; context?: string } {
    const { store } = this.deps;
    const row = store.getRunning(request.agentId);
    if (!row) return {};
    const input = (
      typeof request.input === "object" && request.input !== null ? request.input : {}
    ) as Record<string, unknown>;
    const change = reduceHook(request.event, input);
    const now = this.now();
    this.noteCall(row, request, input, now);
    store.addEvent({
      agentId: row.id,
      at: now,
      event: request.event,
      summary: change?.detail ?? snippet(input.tool_name) ?? snippet(input.notification_type),
    });
    if (change && (change.activity !== row.activity || change.detail !== row.detail)) {
      // Keep the time of the last real change, so "idle for 5 min" stays meaningful.
      const since = change.activity === row.activity ? row.activitySince : now;
      store.setActivity(row.id, change.activity, change.detail, since);
      // What a session waits for is news too; a new detail of work under way is not.
      if (change.activity !== row.activity || change.activity === "needs_user") {
        this.changed("activity");
      }
      if (change.activity !== row.activity) this.activityMoved(row, change.activity);
      if (change.activity === "needs_user" && row.activity !== "needs_user") {
        this.tell({
          kind: "input_needed",
          session: row.name,
          text: change.detail ?? undefined,
          key: row.id,
        });
      }
    }
    if (request.event === "StopFailure") {
      this.turns.delete(row.id);
      this.tell({
        kind: "turn_failed",
        session: row.name,
        text: change?.detail ?? undefined,
        key: row.id,
      });
    }
    if (request.event === "SessionEnd" && typeof input.reason === "string") {
      this.endings.set(row.id, input.reason);
    }
    if (request.event === "UserPromptSubmit") {
      store.setHadTurn(row.id, true);
      const typed = now - (this.typedAt.get(row.id) ?? Number.NEGATIVE_INFINITY) < TYPED_WINDOW_MS;
      this.typedAt.delete(row.id);
      this.turns.set(row.id, { at: now, typed });
    }
    if (request.event === "SessionStart") {
      // Sent only now: before, the mailbox of the process that was replaced would take it.
      const note = this.notes.get(row.id);
      this.notes.delete(row.id);
      if (note) this.messaging.send(USER, row.name, note);
      // "/clear" in the main session is where the user starts something new.
      if (row.kind === "main" && input.source === "clear") {
        this.startCostCount(row.id);
        this.feed.add({
          kind: "session",
          agentId: row.id,
          agentName: row.name,
          title: "conversation cleared",
        });
      }
    }
    if (request.event === "Stop") {
      const reply = input.last_assistant_message;
      if (typeof reply === "string" && reply.trim() !== "") {
        this.feed.add({ kind: "recap", agentId: row.id, agentName: row.name, body: reply.trim() });
      }
      // A restart that was waiting for the turn to end. Only queued here, never awaited.
      if (store.pendingRestart(row.id)) {
        void this.serial(() => this.restartNow(row.id)).catch((error) => {
          const message = `Could not restart ${row.name}: ${(error as Error).message}`;
          console.error(message);
          this.deps.run(["display-message", "-d", "5000", message]).catch(() => undefined);
        });
      }
      this.emit({ type: "turn_ended", agentId: row.id });
      const start = this.turns.get(row.id);
      this.turns.delete(row.id);
      // Only a turn with a known start is counted: one that was interrupted has no `Stop`
      // (docs/spikes.md, S21), and its start is replaced by the next prompt's.
      if (start) store.addTurn(row.id, now - start.at);
      void this.tellTurn(row, start, snippet(reply) ?? undefined, now);
    }
    if (request.event === "PreToolUse" && typeof input.tool_name === "string") {
      const blocks = parseJson<string[]>(store.getBlocked(row.id)) ?? [];
      // The hook decides this from the session's own file; this answer is for a session
      // whose file is missing.
      const reason = blockedReason(input.tool_name, blocks);
      if (reason) return { deny: reason };
    }
    const context = this.nudge(row, request.event, input);
    return context ? { context } : {};
  }

  /** The workflows a run can be started from, for a leader's prompt; none when they cannot be read. */
  private workflowList(): WorkflowSummary[] {
    try {
      return listWorkflows(this.projectRoot, this.env);
    } catch {
      return [];
    }
  }

  /**
   * The roles a session can hand work to as they are now, for `list_roles`. `agentId` is the
   * session that asks; its own role is left out.
   */
  async roleList(agentId?: string): Promise<string> {
    const launch = agentId
      ? parseJson<ResolvedSession>(this.deps.store.getLaunch(agentId))
      : undefined;
    const config = await this.deps.loadConfig();
    const profiles = Object.keys(config.profiles);
    return roleGuideList(
      guideEntries(this.roleContext(), {
        except: launch?.role,
        profiles,
        defaults: config.defaults,
        leads: launch?.leader === true,
      }),
    );
  }

  /**
   * Writes the detail a session hands over beside its result into that session's run folder
   * and returns the path. An earlier report of the same session is kept: the next one gets a
   * number.
   */
  writeReport(agentId: string, text: string): string {
    const dir = join(this.deps.runDir, "agents", agentId);
    const file = (n: number) => join(dir, n === 1 ? "report.md" : `report-${n}.md`);
    let n = 1;
    while (existsSync(file(n))) n += 1;
    const write =
      this.deps.writeFile ??
      ((path: string, content: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      });
    write(file(n), text.endsWith("\n") ? text : `${text}\n`);
    return file(n);
  }

  /** The id of the running agent a name, an id or a list position stands for; null for none. */
  async agentId(target: string): Promise<string | null> {
    try {
      return this.find(await this.state(), target).id;
    } catch {
      return null;
    }
  }

  /** A progress note an agent reports about its own work. */
  progress(agentId: string, summary: string, percent?: number): void {
    const row = this.deps.store.getRunning(agentId);
    if (!row) throw new WorkspaceError("Unknown agent.");
    const note = snippet(summary) ?? "";
    const text =
      typeof percent === "number"
        ? `${Math.round(Math.max(0, Math.min(100, percent)))}% ${note}`
        : note;
    this.deps.store.setProgress(agentId, text.trim() || null);
    this.deps.store.addEvent({ agentId, at: this.now(), event: "Progress", summary: text });
    if (text.trim()) {
      this.feed.add({
        kind: "lifecycle",
        agentId,
        agentName: row.name,
        title: `progress: ${text.trim()}`,
        data: { progress: true },
      });
    }
  }

  /** Stores the figures from a session's statusline and returns the line the session shows. */
  statusline(request: StatuslineRequest): string {
    const row = this.deps.store.getRunning(request.agentId);
    if (!row) return "";
    const telemetry = parseStatusline(request.data, this.now());
    if (telemetry) {
      this.telemetry.set(request.agentId, telemetry);
      const known = this.usage.get(row.profile);
      this.usage.set(row.profile, {
        fiveHour: fresherLimit(known?.fiveHour ?? null, telemetry.fiveHour),
        sevenDay: fresherLimit(known?.sevenDay ?? null, telemetry.sevenDay),
      });
      void this.tellUsage(row.profile).catch((error) =>
        console.error("could not check the usage:", error),
      );
    }
    // Kept with the row, so what a session spent is known after it has ended.
    if (telemetry?.costUsd != null) {
      const before = this.deps.store.spend(request.agentId);
      if (before.last !== telemetry.costUsd) {
        this.deps.store.setSpend(request.agentId, costAfter(before, telemetry.costUsd));
        void this.tellLimits().catch((error) => console.error("could not check the cost:", error));
      }
    }
    // The fullest the context has been, kept the same way; written only when it has grown.
    if (telemetry?.contextPercent != null && telemetry.contextSize != null) {
      const used = Math.round((telemetry.contextPercent / 100) * telemetry.contextSize);
      if (used > (this.contextPeaks.get(request.agentId) ?? 0)) {
        this.contextPeaks.set(request.agentId, used);
        this.deps.store.raiseContextPeak(request.agentId, used);
      }
    }
    return sessionLine(row.role, this.telemetry.get(request.agentId) ?? null);
  }

  /** Shows a short message in the attached terminal, e.g. why a shortcut did nothing. */
  notify(message: string): Promise<void> {
    return this.serial(async () => {
      // Fails when no terminal is attached; there is nobody to tell then.
      await this.deps.run(["display-message", "-d", "3000", message]).catch(() => undefined);
    });
  }

  /** Ends every session and the private tmux server. */
  down(): Promise<void> {
    return this.serial(() => this.killServer());
  }

  private async killServer(): Promise<void> {
    try {
      await this.deps.run(["kill-server"]);
    } catch {
      // no server running
    }
    for (const row of this.deps.store.running()) this.markStopped(row.id);
    this.deps.store.setMeta(META_SHELL_PANE, null);
  }

  /** Brings the stored state in line with the panes that actually exist, then returns it. */
  private async snapshot(): Promise<WorkspaceState> {
    const { store, run, projectRoot } = this.deps;
    const up = await hasSession(run);
    const panes = new Map<string, PaneStatus>();
    if (up) for (const pane of await listPanes(run)) panes.set(pane.paneId, pane);

    const live: AgentInfo[] = [];
    for (const row of store.running()) {
      const pane = panes.get(row.paneId);
      if (!pane || pane.dead) {
        // The session ended on its own (or the server is gone). Dead panes are kept by
        // remain-on-exit, so remove an agent's leftover pane.
        if (pane && row.kind === "agent") await killPane(run, row.paneId).catch(() => undefined);
        // Its room, if it was shown, goes to the others.
        if (row.kind === "agent") this.layoutStale = true;
        // A main session that ran and has ended was left by the user. One that never got as
        // far as its first hook could not start: its pane stays, with what it printed.
        if (row.kind === "main" && pane?.dead && row.activity !== "starting") {
          this.mainExited = true;
        }
        // With the server gone every session is: that is the workspace ending, not a death.
        this.markStopped(
          row.id,
          up && (row.kind === "agent" || !this.mainExited) ? "gone" : "stopped",
        );
        continue;
      }
      const spawner = store.handover(row.id)?.spawnedBy;
      live.push({
        ...row,
        ...(spawner
          ? { startedBy: store.getAgentName(spawner) ?? spawner, startedById: spawner }
          : {}),
        ...(this.leadingOf(row.id) === "lead" ? { lead: true as const } : {}),
        telemetry: this.telemetry.get(row.id) ?? null,
        waitingOn: null,
        open: row.kind === "agent" && pane.inWorkspace,
        capabilities: this.capabilitiesOf(row.id),
        ...(this.usedBy(row.id).size > 0 ? { toolsUsed: [...this.usedBy(row.id)] } : {}),
        pendingRestart: store.pendingRestart(row.id) || undefined,
      });
    }
    if (up) {
      const behind = await this.behindIds(live);
      for (const agent of live) if (behind.has(agent.id)) agent.outOfDate = true;
    }

    // A feed pane whose program ended is removed; showing the feed again starts a new one.
    const feedPane = up ? store.getMeta(META_FEED_PANE) : null;
    let feed: WorkspaceState["feed"] = null;
    if (feedPane) {
      const pane = panes.get(feedPane);
      if (pane && !pane.dead) {
        feed = { open: pane.inWorkspace };
      } else {
        if (pane) await killPane(run, feedPane).catch(() => undefined);
        this.layoutStale = true;
        store.setMeta(META_FEED_PANE, null);
      }
    }
    // The shell is gone once the user exits it; its dead pane is removed like an agent's.
    const shellPane = up ? store.getMeta(META_SHELL_PANE) : null;
    let shell: WorkspaceState["shell"] = null;
    if (shellPane) {
      const pane = panes.get(shellPane);
      if (pane && !pane.dead) {
        shell = { open: pane.inWorkspace };
      } else {
        if (pane) await killPane(run, shellPane).catch(() => undefined);
        this.layoutStale = true;
        store.setMeta(META_SHELL_PANE, null);
      }
    }

    // The order agents were opened in holds exactly the shown ones.
    const open = live.filter((agent) => agent.open);
    const stored = up ? this.openOrder() : [];
    const kept = stored.filter((id) => open.some((agent) => agent.id === id));
    const order = [...kept, ...open.filter((agent) => !kept.includes(agent.id)).map((a) => a.id)];
    if (up && order.join() !== stored.join()) {
      store.setMeta(META_OPEN_ORDER, JSON.stringify(order));
    }
    // The agent the panes are about: the shown one with the focus, else the one that last had
    // it, else the one opened last.
    const active = open.find((agent) => {
      const pane = panes.get(agent.paneId);
      return pane?.active === true;
    });
    if (active) this.lastFocused = active.id;
    const focused = order.includes(this.lastFocused ?? "") ? this.lastFocused : order.at(-1);

    const questions = this.messaging.openQuestions();
    for (const agent of live) {
      agent.waitingOn = questions.find((question) => question.fromId === agent.id)?.to ?? null;
      const owed = store.handover(agent.id);
      if (owed && owed.finishedAt === null && owed.reminders <= MAX_REMINDERS) {
        agent.reportDue = true;
      }
    }

    // A part: how far its agents are, what it has cost, and the ones that have ended for it.
    const finished: FinishedAgent[] = [];
    for (const agent of live) {
      if (!agent.lead) continue;
      const children = store.childrenOf(agent.id);
      agent.part = {
        done: children.filter((child) => child.finishedAt !== null).length,
        total: children.length,
        costUsd: store.spentUnder(agent.id),
      };
      for (const gone of store.finishedUnder(agent.id)) {
        finished.push({ ...gone, parentId: agent.id });
      }
    }
    const main = live.find((agent) => agent.kind === "main") ?? null;
    const runsCleared = Number(store.getMeta(META_RUNS_CLEARED)) || 0;
    const workflows = workflowRuns(store, HISTORY_RUNS, runsCleared ? runsCleared + 1 : 0);
    // The ones shown under the session they ended for are not listed a second time.
    const under = new Set(finished.map((agent) => agent.id));
    const history = store
      .endedAgents(Number(store.getMeta(META_HISTORY_CLEARED)) || 0, HISTORY_AGENTS)
      .filter((agent) => !under.has(agent.id));
    const agents = treeOrder({
      main,
      agents: live.filter((agent) => agent.kind === "agent"),
      workflows,
    });
    const total = up && main ? this.spentThisSession(main.id) : null;
    const limits = total !== null ? await this.costLimits() : [];
    const now = this.now();
    if (total === null) this.spending = [];
    else if (now - (this.spending.at(-1)?.at ?? 0) >= RATE_STEP_MS || this.spending.length === 0) {
      this.spending = addSample(this.spending, now, total);
    }
    const epoch = parseJson<{ at: number }>(store.getMeta(META_COST_EPOCH));
    const tally = up && main ? store.tallySince(epoch?.at ?? 0, TALLY_RECENT) : null;
    const usage = main ? this.usage.get(main.profile) : undefined;

    const state: WorkspaceState = {
      projectRoot,
      keyPrefix: this.deps.keyPrefix ?? DEFAULT_KEY_PREFIX,
      up,
      main,
      agents,
      ...(finished.length > 0 ? { finished } : {}),
      ...(history.length > 0 ? { history } : {}),
      ...(total !== null
        ? {
            costs: {
              totalUsd: total,
              ...(limits.length > 0 ? { limits, crossed: crossedLimit(total, limits) } : {}),
              perMinute: perMinute(this.spending, now),
            },
          }
        : {}),
      ...(up && main ? { logo: (await this.costConfig(now)).logo } : {}),
      ...(usage && (usage.fiveHour || usage.sevenDay) ? { usage } : {}),
      ...(tally && tally.started > 0 ? { tally } : {}),
      questions,
      // Only messages from this run of the workspace; older ones belong to sessions that are gone.
      inbox: this.messaging.inbox(
        INBOX_SIZE,
        Number(store.getMeta(META_STARTED_AT)) || 0,
        Number(store.getMeta(META_INBOX_CLEARED)) || 0,
      ),
      workflows,
      shell,
      feed,
      ...(store.countPendingProposals() > 0 ? { fixes: store.countPendingProposals() } : {}),
      ...(focused ? { focused } : {}),
    };
    return state;
  }

  private async requireUp(): Promise<WorkspaceState & { main: AgentInfo }> {
    const state = await this.snapshot();
    if (!state.up || !state.main) {
      throw new WorkspaceError("The workspace is not running. Start it with `dwa up`.");
    }
    return state as WorkspaceState & { main: AgentInfo };
  }

  private find(state: WorkspaceState, target: string): AgentInfo {
    const byName = state.agents.find((agent) => agent.name === target || agent.id === target);
    if (byName) return byName;
    if (/^\d+$/.test(target)) {
      const byIndex = state.agents[Number(target) - 1];
      if (byIndex) return byIndex;
    }
    const names = state.agents.map((agent) => agent.name).join(", ") || "none running";
    throw new WorkspaceError(`No agent "${target}" (running: ${names})`);
  }

  private uniqueName(wanted: string, state: WorkspaceState): string {
    if (!NAME_PATTERN.test(wanted) || wanted === "main") {
      throw new WorkspaceError(
        `Invalid agent name "${wanted}": use letters, digits, ".", "_" or "-" (up to 40 characters), and not "main".`,
      );
    }
    const taken = new Set(state.agents.map((agent) => agent.name));
    if (!taken.has(wanted)) return wanted;
    for (let n = 2; ; n++) {
      const candidate = `${wanted}-${n}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  private insert(
    agent: {
      id: string;
      kind: AgentKind;
      name: string;
      profile: string;
      sessionId: string;
      role?: string;
      task?: string;
    },
    paneId: string,
    session: ResolvedSession,
    request: StoredRequest,
  ): AgentRow {
    const row: AgentRow = {
      id: agent.id,
      kind: agent.kind,
      name: agent.name,
      role: agent.role ?? null,
      profile: agent.profile,
      sessionId: agent.sessionId,
      paneId,
      state: "running",
      task: agent.task ?? null,
      createdAt: this.now(),
      activity: "starting",
      detail: null,
      activitySince: this.now(),
      progress: null,
    };
    this.deps.store.insertAgent(row);
    this.deps.store.setLaunch(row.id, JSON.stringify(session));
    // The daemon's own finding, like `spawner`: what the session's calls are counted under.
    this.deps.store.setRoleSource(row.id, this.roleSource(row.role));
    this.deps.store.setRequest(row.id, JSON.stringify(request));
    // Its first prompt, the task included, is typed in later; the hook then says so.
    this.deps.store.setHadTurn(row.id, false);
    this.capabilities.set(row.id, summarizeSession(session));
    return row;
  }

  /**
   * `[defaults]` as one config file has them, without the other layer: what is saved into the
   * project's file must not carry the user's personal defaults into the repository, and the
   * personal file must not take the project's.
   */
  private ownDefaults(source: Scope = "project"): Capabilities {
    const files = this.deps.roleFiles ?? diskFiles;
    const text = files.read(
      source === "user" ? userConfigPath(this.env) : projectConfigPath(this.deps.projectRoot),
    );
    if (text === null) return {};
    try {
      const parsed = Bun.TOML.parse(text) as { defaults?: Partial<Capabilities> };
      return pickCapabilities(parsed.defaults ?? {});
    } catch {
      return {};
    }
  }

  /**
   * Sets what a running session is refused. The list is also written next to the session's
   * other files, where its hook reads it, so a refusal holds while this daemon is down or slow.
   */
  private setBlocks(agentId: string, blocks: string[]): void {
    const before = parseJson<string[]>(this.deps.store.getBlocked(agentId)) ?? [];
    this.deps.store.setBlocked(agentId, blocks.length > 0 ? JSON.stringify(blocks) : null);
    if (before.join("\n") !== blocks.join("\n")) {
      this.feed.add({
        kind: "lifecycle",
        agentId,
        agentName: this.deps.store.getAgentName(agentId),
        title:
          blocks.length > 0 ? `refused until restart: ${blocks.join(", ")}` : "nothing refused",
      });
    }
    const file = join(this.deps.runDir, "agents", agentId, BLOCKED_FILE);
    const text = JSON.stringify(blocks);
    if (this.deps.writeFile) this.deps.writeFile(file, text);
    else {
      mkdirSync(dirname(file), { recursive: true });
      // Written whole and moved into place: the hook must never read half a list.
      writeFileSync(`${file}.tmp`, text);
      renameSync(`${file}.tmp`, file);
    }
  }

  /** Capability values per role that hold until the workspace stops. */
  private roleRun(): Record<string, Capabilities> {
    return parseJson<Record<string, Capabilities>>(this.deps.store.getMeta(META_ROLE_RUN)) ?? {};
  }

  /** The layers a session is resolved from, for a new session or one that is running. */
  private sessionRequest(
    config: Config,
    stored: StoredRequest,
    agent?: Capabilities,
  ): Parameters<typeof resolveSession>[0] {
    return {
      config,
      role: stored.role,
      main: stored.main,
      overrides: stored.overrides,
      narrowOnly: stored.narrowOnly,
      spawner: stored.spawner,
      inherited: stored.inherited,
      lead: stored.lead,
      step: stored.step,
      codeModeAuto: stored.codeModeAuto,
      roleRun: stored.role ? this.roleRun()[stored.role] : undefined,
      agent,
    };
  }

  /** What a session of that role would be started with now, with these values on top. */
  async preview(role: string | undefined, overrides: Capabilities): Promise<ResolvedSession> {
    const config = await this.deps.loadConfig();
    const asked: StoredRequest = { role, overrides };
    // With the profile it would run under: an agent in Code Mode is started in `auto`.
    let auto = false;
    try {
      auto = this.codeModeAuto(config, this.profileOf(config, asked), asked);
    } catch {
      // A profile that does not exist is told when the session is started.
    }
    return resolveSession(
      this.sessionRequest(config, withCodeMode(asked, false, auto)),
      this.roleContext(),
    );
  }

  private storedRequest(row: { id: string; kind: AgentKind; role: string | null }): StoredRequest {
    return (
      parseJson<StoredRequest>(this.deps.store.getRequest(row.id)) ??
      // A session from before requests were stored: what its row still says.
      (row.kind === "main" ? { main: true } : { role: row.role ?? undefined })
    );
  }

  private agentOverrides(agentId: string): Capabilities {
    return parseJson<Capabilities>(this.deps.store.getOverrides(agentId)) ?? {};
  }

  /** A running session by name, id or list position; "main" is the main session. */
  private findSession(state: WorkspaceState, target: string): AgentInfo {
    if (state.main && (target === "main" || target === state.main.id)) return state.main;
    return this.find(state, target);
  }

  private ref(agent: AgentInfo): SessionRef {
    return {
      id: agent.id,
      name: agent.name,
      role: agent.role,
      kind: agent.kind,
      activity: agent.activity,
    };
  }

  /**
   * The sessions that would be started differently now than they were: their role files or
   * the config changed, or values were saved for them that they do not have yet.
   */
  private async behindIds(live: AgentInfo[]): Promise<Set<string>> {
    if (this.now() - this.behind.at < BEHIND_TTL_MS) return this.behind.ids;
    const ids = new Set<string>();
    try {
      const config = await this.deps.loadConfig();
      for (const agent of live) {
        if (this.differs(agent, config).kind !== "unchanged") ids.add(agent.id);
      }
    } catch {
      // A config that does not parse is reported by `config check`, not by marking sessions.
    }
    this.behind = { at: this.now(), ids };
    return ids;
  }

  /**
   * How a running session differs from `wanted`, or from what it would be started with now:
   * not at all, in a way its hook can make up for by refusing calls (`blocks` is then the whole
   * list to refuse), or in a way that takes a restart.
   */
  private differs(
    agent: AgentInfo,
    config: Config,
    wanted?: ResolvedSession,
  ): { kind: "unchanged" } | { kind: "live"; blocks: string[] } | { kind: "restart" } {
    const before = parseJson<ResolvedSession>(this.deps.store.getLaunch(agent.id));
    if (!before) return { kind: "unchanged" };
    let now = wanted;
    if (!now) {
      try {
        const request = this.sessionRequest(
          config,
          this.storedRequest(agent),
          this.agentOverrides(agent.id),
        );
        now = resolveSession(request, this.roleContext());
      } catch {
        // Files that cannot be resolved right now do not make a session look changed.
        return { kind: "unchanged" };
      }
    }
    const blocks = liveBlocks(before, now);
    if (blocks === null) return { kind: "restart" };
    const current = parseJson<string[]>(this.deps.store.getBlocked(agent.id)) ?? [];
    return JSON.stringify(blocks) === JSON.stringify(current)
      ? { kind: "unchanged" }
      : { kind: "live", blocks };
  }

  /** What the tools dialog shows for a session. Asking MCP servers may take a moment. */
  /**
   * Takes the messages sent to the user so far out of what is shown. Nothing is deleted: only
   * the point from which messages are listed moves.
   */
  clearInbox(): void {
    const { store } = this.deps;
    const last = store.lastMessageTo(USER);
    if (last) store.setMeta(META_INBOX_CLEARED, String(last.id));
  }

  /**
   * Takes what has ended so far out of a history: the agents pane's of ended agents, or the
   * status pane's of ended workflow runs. Nothing is deleted: only the point from which they
   * are listed moves.
   */
  /** Takes one ended agent out of the history; the others stay, and nothing is deleted. */
  hideEnded(id: string): void {
    this.deps.store.hideEnded(id);
  }

  /** An ended agent with its task and its whole report, for the history's popup. */
  endedAgent(id: string): EndedAgent {
    const agent = this.deps.store.endedAgent(id);
    if (!agent) throw new WorkspaceError("That agent is not among the ended ones.");
    return agent;
  }

  clearHistory(of: "agents" | "runs"): void {
    this.deps.store.setMeta(
      of === "agents" ? META_HISTORY_CLEARED : META_RUNS_CLEARED,
      String(this.now()),
    );
  }

  async toolsInfo(target: string): Promise<ToolsInfo> {
    const state = await this.serial(() => this.requireUp());
    const agent = this.findSession(state, target);
    const config = await this.deps.loadConfig();
    const stored = this.storedRequest(agent);
    const layers = resolveLayers(
      this.sessionRequest(config, stored, this.agentOverrides(agent.id)),
      this.roleContext(),
    );
    const chain = [...layers.chain].reverse();
    // Every target says where its file is: one is in the repository, the other is the user's own.
    // A role built into dwa has no file to save in until it is copied into one of the two.
    const files: ToolsInfo["files"] = chain.filter(isRoleFile).map(({ name, source }) => ({
      label:
        `Role ${name}  (${scopeLabel(source)}` +
        (name === chain[0]?.name ? ")" : `; ${chain[0]?.name} starts from it; changes both)`),
      file: { kind: "role", name, source },
    }));
    files.push({
      label: "[defaults] in the project's config.toml  (every role without its own value)",
      file: { kind: "defaults" },
    });
    files.push({
      label: "Personal defaults  (your config.toml, for every project; the project's values win)",
      file: { kind: "defaults", source: "user" },
    });
    const view = toolView(layers.caps, layers.origins, await this.toolSources(config, agent.id));
    // An allow list gets the Skill tool by itself when the role lists skills.
    const skill = view.tools.find((tool) => tool.name === "Skill");
    if (skill && view.mode === "only" && (layers.caps.skills?.length ?? 0) > 0) {
      skill.on = true;
      skill.fixed = "needed for its skills";
    }
    // The figures are the role's, not this session's: the question is what the role needs.
    const source = agent.role ? this.deps.store.getRoleSource(agent.id) : null;
    const usage = agent.role && source ? this.roleUsage({ name: agent.role, source }) : undefined;
    return {
      agent: this.ref(agent),
      view,
      files,
      outOfDate: this.differs(agent, config).kind !== "unchanged",
      ...(usage ? { usage } : {}),
    };
  }

  private async toolSources(config: Config, agentId: string): Promise<ToolSources> {
    const project = this.projectMcpServers();
    const servers: Record<string, unknown> = { ...project, ...config.mcp };
    const ask =
      this.deps.listTools ??
      ((server: unknown) => listServerTools(server, { cwd: this.deps.projectRoot, env: this.env }));
    const serverTools: Record<string, string[] | null> = {};
    await Promise.all(
      Object.entries(servers).map(async ([name, server]) => {
        const key = JSON.stringify(server);
        const known = this.serverTools.get(key);
        if (known && this.now() - known.at < TOOLS_TTL_MS) {
          serverTools[name] = known.tools;
          return;
        }
        const tools = await ask(server).catch(() => null);
        this.serverTools.set(key, { at: this.now(), tools });
        serverTools[name] = tools;
      }),
    );
    return {
      projectServers: Object.keys(project),
      catalogue: Object.keys(config.mcp),
      serverTools,
      seen: this.deps.store.toolsUsed(agentId),
    };
  }

  /**
   * Saves what was switched in the tools dialog: for one session, for its role until the
   * workspace stops, or into a file. The first two also bring the session up to date; a save
   * into a file leaves the running sessions alone and says which ones are now behind.
   */
  /** Whether the main session leads as the config files are now. */
  async leaderInfo(): Promise<LeaderInfo> {
    const config = await this.deps.loadConfig();
    return {
      on: config.main.leader !== false,
      project: ownMain("project", this.roleContext()).leader !== undefined,
    };
  }

  /** How many sessions may run at a time when work is handed over, as the config is now. */
  async capsInfo(): Promise<CapsInfo> {
    const config = await this.deps.loadConfig();
    const own = (where: "user" | "project") => {
      const main = ownMain(where, this.roleContext());
      const numbers: { subleaders?: number; workers?: number } = {};
      if (typeof main.max_subleaders === "number") numbers.subleaders = main.max_subleaders;
      if (typeof main.max_workers === "number") numbers.workers = main.max_workers;
      return numbers;
    };
    return {
      subleaders: config.main.max_subleaders ?? DEFAULT_MAX_SUBLEADERS,
      workers: config.main.max_workers ?? DEFAULT_MAX_WORKERS,
      personal: own("user"),
      project: own("project"),
    };
  }

  /**
   * Changes those numbers: `[main] max_subleaders` and `max_workers` in the personal config,
   * and in the project's config for a number that file sets already (it wins over the personal
   * one, so both are kept). No session is restarted for it: the numbers are read at every start
   * of an agent, so the next one is held to the new ones, and what runs already is left alone.
   */
  async setCaps(request: CapsRequest): Promise<CapsInfo> {
    const info = await this.capsInfo();
    type Changes = { max_subleaders?: number; max_workers?: number };
    const changes: { user: Changes; project: Changes } = { user: {}, project: {} };
    const defaults = { subleaders: DEFAULT_MAX_SUBLEADERS, workers: DEFAULT_MAX_WORKERS };
    const take = (
      where: "user" | "project",
      what: "subleaders" | "workers",
      value: number | undefined,
    ) => {
      if (value === undefined) return;
      const key = what === "subleaders" ? "max_subleaders" : "max_workers";
      const set = (where === "user" ? info.personal : info.project)[what];
      // A number that is the default already is not written into a file that sets none.
      if (value === (set ?? (where === "user" ? defaults[what] : undefined))) return;
      if (!Number.isInteger(value) || value < 1 || value > 20) {
        throw new WorkspaceError("Give a whole number from 1 to 20.");
      }
      if (where === "project" && set === undefined) {
        throw new WorkspaceError(
          `The project's config.toml does not set [main] ${key}; your personal number holds.`,
        );
      }
      changes[where][key] = value;
    };
    take("user", "subleaders", request.subleaders);
    take("user", "workers", request.workers);
    take("project", "subleaders", request.project?.subleaders);
    take("project", "workers", request.project?.workers);
    let changed = false;
    for (const where of ["user", "project"] as const) {
      if (Object.keys(changes[where]).length === 0) continue;
      saveMain(changes[where], "limits on agents", where, this.roleContext(), new Date(this.now()));
      changed = true;
    }
    return changed ? this.capsInfo() : info;
  }

  /**
   * Switches leader mode: `[main] leader` in the personal config, then the main session is
   * started again with its conversation, because only a start reads the system prompt. Nothing
   * is written until the caller has said when to restart.
   */
  async setLeader(request: LeaderRequest): Promise<LeaderResult> {
    return this.serial(async () => {
      const state = await this.requireUp();
      const main = state.main;
      const ctx = this.roleContext();
      const info = await this.leaderInfo();
      if (info.project) {
        throw new WorkspaceError(
          `Leader mode is set in the project's config.toml ([main] leader = ${info.on}), which wins over your personal one. Change it there.`,
        );
      }
      if (info.on === request.on) return { ...info, applied: "unchanged" };
      if (!request.when) {
        return { ...info, applied: "ask", reason: isBusy(main) ? "working" : "main" };
      }
      // Absent means on, so turning it on takes the line out.
      saveMain(
        { leader: request.on ? null : false },
        "leader mode switch",
        "user",
        ctx,
        new Date(this.now()),
      );
      this.behind.at = 0;
      const applied = await this.bringUpToDate(main, await this.deps.loadConfig(), request.when);
      return { on: request.on, project: false, applied };
    });
  }

  /** Whether the workspace's sessions run in Code Mode, and what decides it. */
  async codeModeInfo(): Promise<CodeModeInfo> {
    const config = await this.deps.loadConfig();
    const workspaceProfile = this.deps.store.getMeta(META_PROFILE) ?? undefined;
    let profile: ResolvedProfile | null = null;
    try {
      profile = resolveProfile(config, { workspaceProfile }, this.env);
    } catch {
      // A profile that is gone decides nothing; what is wrong with it is told at a start.
    }
    const own = profile ? config.profiles[profile.name]?.code_mode : undefined;
    const main = (await this.snapshot()).main;
    return {
      on: profile?.codeMode === true,
      auto: !profile?.keepModes,
      project: ownMain("project", this.roleContext()).code_mode !== undefined,
      ...(profile && own !== undefined ? { profile: profile.name } : {}),
      ...(main ? { main: this.storedRequest(main).codeMode === true } : {}),
    };
  }

  /**
   * The switch of Code Mode: `[main] code_mode` and `code_mode_auto` in the personal config. No
   * session is restarted for it. The Claude command decides the mode when a conversation
   * begins and keeps it (docs/spikes.md, S24), so a restart that continues one changes
   * nothing: the agents started from now on take it, and the main session with a new
   * conversation (`freshMain`).
   */
  async setCodeMode(request: CodeModeRequest): Promise<CodeModeInfo> {
    return this.serial(async () => {
      const ctx = this.roleContext();
      const info = await this.codeModeInfo();
      const project = ownMain("project", ctx);
      const changes: MainChanges = {};
      if (request.on !== undefined && request.on !== info.on) {
        if (info.profile) {
          throw new WorkspaceError(
            `The profile "${info.profile}" sets code_mode itself ([profiles.${info.profile}] in config.toml), which wins. Change it there.`,
          );
        }
        if (info.project) {
          throw new WorkspaceError(
            "Code Mode is set in the project's config.toml ([main] code_mode), which wins over your personal one. Change it there.",
          );
        }
        // Absent means off, so turning it off takes the line out.
        changes.code_mode = request.on ? true : null;
      }
      if (request.auto !== undefined && request.auto !== info.auto) {
        if (project.code_mode_auto !== undefined) {
          throw new WorkspaceError(
            "The project's config.toml sets [main] code_mode_auto, which wins over your personal one. Change it there.",
          );
        }
        // Absent means on.
        changes.code_mode_auto = request.auto ? null : false;
      }
      if (Object.keys(changes).length > 0) {
        saveMain(changes, "code mode switch", "user", ctx, new Date(this.now()));
      }
      return this.codeModeInfo();
    });
  }

  /**
   * Starts the main session over in its pane with a new conversation: the one way a running
   * main session takes a changed Code Mode. What was said so far is not in the new one, and
   * whatever it is doing is interrupted; the agents are left as they are.
   */
  async freshMain(): Promise<{ ok: true }> {
    return this.serial(async () => {
      const state = await this.requireUp();
      await this.restartNow(state.main.id, true);
      return { ok: true as const };
    });
  }

  async saveTools(request: ToolsSaveRequest): Promise<ToolsSaveResult> {
    return this.serial(async () => {
      const state = await this.requireUp();
      const agent = this.findSession(state, request.target);
      const config = await this.deps.loadConfig();
      const ctx = this.roleContext();
      const stored = this.storedRequest(agent);
      const sources = { catalogue: Object.keys(config.mcp) };
      const own = this.agentOverrides(agent.id);

      if (request.scope === "file") {
        const file = request.file ?? { kind: "defaults" as const };
        const base =
          file.kind === "defaults"
            ? this.ownDefaults(file.source)
            : resolveLayers({ config, role: file.name }, ctx).caps;
        const delta = applyToolChanges(base, request.changes, sources);
        if (Object.keys(delta).length === 0) {
          return {
            applied: "unchanged",
            behind: [],
            note: `${describeTarget(file)} already says so.`,
          };
        }
        const version = saveValues(file, delta, "tools dialog", ctx, new Date(this.now()));
        this.behind.at = 0;
        const after = await this.deps.loadConfig();
        const behind = state.agents
          .concat(state.main)
          .filter((session) => this.differs(session, after).kind !== "unchanged");
        const reached = applyToolChanges(
          resolveLayers(this.sessionRequest(after, stored, own), ctx).caps,
          request.changes,
          sources,
        );
        return {
          applied: "unchanged",
          version: version.n,
          behind: behind.map((session) => this.ref(session)),
          note:
            Object.keys(reached).length > 0 && !behind.some((session) => session.id === agent.id)
              ? `This does not reach ${agent.name}: a nearer setting decides these values for it.`
              : undefined,
        };
      }

      let nextOwn = own;
      let nextRun: Record<string, Capabilities> | undefined;
      if (request.scope === "run") {
        if (!stored.role) throw new WorkspaceError(`${agent.name} has no role to save this for.`);
        const run = this.roleRun();
        const base = resolveLayers(
          { config, role: stored.role, roleRun: run[stored.role] },
          ctx,
        ).caps;
        const delta = applyToolChanges(base, request.changes, sources);
        nextRun = { ...run, [stored.role]: layerCapabilities(run[stored.role] ?? {}, delta) };
        // Where this session has a value of its own for the same list, that one decides for
        // it, so the change is made there as well.
        const mine = resolveLayers(
          { ...this.sessionRequest(config, stored, own), roleRun: nextRun[stored.role] },
          ctx,
        ).caps;
        nextOwn = layerCapabilities(own, applyToolChanges(mine, request.changes, sources));
      } else {
        const base = resolveLayers(this.sessionRequest(config, stored, own), ctx).caps;
        nextOwn = layerCapabilities(own, applyToolChanges(base, request.changes, sources));
      }

      // Worked out before anything is stored, so a refused or postponed change leaves no trace.
      const wanted = resolveSession(
        {
          ...this.sessionRequest(config, stored, nextOwn),
          roleRun:
            nextRun && stored.role ? nextRun[stored.role] : this.roleRun()[stored.role ?? ""],
        },
        ctx,
      );
      const restart = this.differs(agent, config, wanted).kind === "restart";
      const busy = isBusy(agent);
      if (restart && !request.when && (busy || agent.kind === "main")) {
        return { applied: "ask", reason: busy ? "working" : "main", behind: [] };
      }
      const previousRun = this.deps.store.getMeta(META_ROLE_RUN);
      if (nextRun) this.deps.store.setMeta(META_ROLE_RUN, JSON.stringify(nextRun));
      this.deps.store.setOverrides(agent.id, JSON.stringify(nextOwn));
      this.behind.at = 0;
      let applied: Applied;
      try {
        applied = await this.bringUpToDate(agent, config, request.when);
      } catch (error) {
        // The session could not be changed, so what was saved for it is taken back.
        this.deps.store.setMeta(META_ROLE_RUN, previousRun);
        this.deps.store.setOverrides(agent.id, JSON.stringify(own));
        this.behind.at = 0;
        throw error;
      }
      const others = nextRun
        ? state.agents.filter(
            (other) => other.id !== agent.id && this.differs(other, config).kind !== "unchanged",
          )
        : [];
      return {
        applied,
        behind: others.map((session) => this.ref(session)),
        note:
          others.length > 0
            ? `Running with the old setup: ${others.map((other) => other.name).join(", ")}.`
            : undefined,
      };
    });
  }

  /** What is known about a running session's setup; null for one that is not running. */
  async setup(agentId: string): Promise<SessionSetup | null> {
    const { store } = this.deps;
    const row = store.getRunning(agentId);
    if (!row) return null;
    const stored = this.storedRequest(row);
    const own = this.agentOverrides(agentId);
    const layers = resolveLayers(
      this.sessionRequest(await this.deps.loadConfig(), stored, own),
      this.roleContext(),
    );
    return {
      row,
      stored,
      own,
      layers,
      launch: parseJson<ResolvedSession>(store.getLaunch(agentId)),
      blocked: parseJson<string[]>(store.getBlocked(agentId)) ?? [],
    };
  }

  /**
   * Saves capability values for one running session and brings it in line with them. `delta`
   * gets what the session has now and returns the values to lay over it. Nothing is kept when
   * the session cannot be started with the result. With "later" the values are only saved, and
   * the session has them from its next restart.
   */
  overrideSession(
    target: string,
    delta: (base: Capabilities) => Capabilities,
    when: RestartWhen | "later",
  ): Promise<Applied> {
    return this.serial(async () => {
      const agent = this.findSession(await this.requireUp(), target);
      const config = await this.deps.loadConfig();
      const stored = this.storedRequest(agent);
      const own = this.agentOverrides(agent.id);
      const base = resolveLayers(this.sessionRequest(config, stored, own), this.roleContext()).caps;
      const nextOwn = layerCapabilities(own, delta(base));
      // Worked out before anything is stored, so a session that cannot start so keeps its values.
      this.resolve(agent.name, this.sessionRequest(config, stored, nextOwn));
      this.deps.store.setOverrides(agent.id, JSON.stringify(nextOwn));
      this.behind.at = 0;
      if (when === "later") return "unchanged";
      try {
        return await this.bringUpToDate(agent, config, when);
      } catch (error) {
        this.deps.store.setOverrides(agent.id, JSON.stringify(own));
        this.behind.at = 0;
        throw error;
      }
    });
  }

  /** Brings running sessions in line with their files and saved values. */
  refresh(request: RefreshRequest): Promise<RefreshResult> {
    return this.serial(async () => {
      const state = await this.requireUp();
      const config = await this.deps.loadConfig();
      const results: RefreshResult["results"] = [];
      for (const target of request.targets) {
        let name = target;
        try {
          const agent = this.findSession(state, target);
          name = agent.name;
          results.push({
            name,
            applied: await this.bringUpToDate(agent, config, request.when ?? "turn-end"),
          });
        } catch (error) {
          results.push({ name, applied: "unchanged", error: (error as Error).message });
        }
      }
      this.behind.at = 0;
      return { results };
    });
  }

  /**
   * Restarts a session with its conversation, whether or not anything changed for it. Asked
   * by an agent (`from`, its id) it is any session but the main one and its own: those two
   * hold the conversation the request came from, and are the user's to restart.
   */
  restart(target: string, when: RestartWhen = "now", from?: string): Promise<Applied> {
    return this.serial(async () => {
      const agent = this.findSession(await this.requireUp(), target);
      if (from !== undefined && agent.kind === "main") {
        throw new WorkspaceError("The main session is restarted by the user, not by an agent.");
      }
      if (from !== undefined && agent.id === from) {
        throw new WorkspaceError("A session cannot restart itself.");
      }
      if (when === "turn-end" && isBusy(agent)) {
        this.deps.store.setPendingRestart(agent.id, true);
        return "pending";
      }
      await this.restartNow(agent.id);
      return "restarted";
    });
  }

  /** Applies whatever a session is behind on. Called inside the queue. */
  private async bringUpToDate(
    agent: AgentInfo,
    config: Config,
    when: RestartWhen | undefined,
  ): Promise<Applied> {
    const difference = this.differs(agent, config);
    if (difference.kind === "unchanged") return "unchanged";
    if (difference.kind === "live") {
      // The session keeps running as it was started; its hook refuses what was taken away.
      const before = parseJson<string[]>(this.deps.store.getBlocked(agent.id)) ?? [];
      const back = before.filter((name) => !difference.blocks.includes(name));
      this.setBlocks(agent.id, difference.blocks);
      if (back.length > 0) {
        // It was told these were switched off, and would not try them again by itself.
        this.messaging.send(
          USER,
          agent.name,
          `${APP_NAME}: you can use ${back.join(", ")} again in this session. No reply is needed.`,
        );
      }
      this.capabilities.delete(agent.id);
      return "live";
    }
    if (when === "turn-end" && isBusy(agent)) {
      this.deps.store.setPendingRestart(agent.id, true);
      return "pending";
    }
    await this.restartNow(agent.id);
    return "restarted";
  }

  /**
   * Whether a session started with this profile runs in `auto` because of the profile's Code
   * Mode. Never the main session, which has the user to answer it. And never because a session
   * named the profile for an agent it starts: such a start may only take away (`narrowOnly`),
   * so the profile the agent would have had anyway has to say the same.
   */
  private codeModeAuto(config: Config, profile: ResolvedProfile, stored: StoredRequest): boolean {
    if (stored.main || !autoByCodeMode(profile)) return false;
    if (!stored.narrowOnly || stored.profile === undefined) return true;
    try {
      return autoByCodeMode(this.profileOf(config, { ...stored, profile: undefined }));
    } catch {
      return false;
    }
  }

  private profileOf(config: Config, stored: StoredRequest): ResolvedProfile {
    return resolveProfile(
      config,
      {
        // The main session runs with the workspace's profile, whatever its role names.
        agentProfile:
          stored.profile ??
          (stored.main ? undefined : roleProfile(stored.role, this.roleContext())),
        workspaceProfile: this.deps.store.getMeta(META_PROFILE) ?? undefined,
      },
      this.env,
    );
  }

  /**
   * Starts a session again in its own pane, from the files as they are now and with the same
   * conversation, or with a new one when `fresh` asks for that. It keeps its id, its name and
   * its place. Called inside the queue.
   */
  private async restartNow(agentId: string, fresh = false): Promise<void> {
    const { store } = this.deps;
    const row = store.getRunning(agentId);
    if (!row) return;
    this.leading.delete(agentId);
    const config = await this.deps.loadConfig();
    const stored = this.storedRequest(row);
    // A session that never had a prompt has no conversation to resume, and the Claude command
    // exits when asked to. It is started afresh under a new session id instead.
    const resume = !fresh && store.hadTurn(agentId);
    const found = this.profileOf(config, stored);
    const profile = resume ? continuedWith(found, stored.codeMode === true) : found;
    // The mode is the conversation's when it goes on and the profile's when a new one begins,
    // and the `auto` that comes with it follows the mode the session will be in.
    const next = withCodeMode(
      stored,
      profile.codeMode === true,
      this.codeModeAuto(config, profile, stored),
    );
    const session = this.resolve(
      row.name,
      this.sessionRequest(config, next, this.agentOverrides(agentId)),
    );
    const sessionId = resume ? row.sessionId : this.newId();
    const launch = this.deps.provider.buildLaunch({
      profile,
      sessionId,
      resume,
      name: row.name,
      session,
      ...this.sessionFiles(
        agentId,
        row.name,
        session,
        profile,
        Object.keys(config.profiles),
        config.defaults,
        stored.step === true,
      ),
    });
    await respawnPane(this.deps.run, {
      pane: row.paneId,
      cwd: this.deps.projectRoot,
      command: {
        argv: launch.argv,
        env: { ...launch.env, ...this.paneEnv(agentId) },
        title: row.name,
      },
    });
    // Only now: a restart that could not be made stays pending and is tried at the next turn end.
    store.setPendingRestart(agentId, false);
    if (!resume) {
      store.setSessionId(agentId, sessionId);
      // The new conversation has had no prompt, so the next restart has nothing to continue.
      store.setHadTurn(agentId, false);
    }
    if (JSON.stringify(next) !== JSON.stringify(stored)) {
      store.setRequest(agentId, JSON.stringify(next));
    }
    store.setLaunch(agentId, JSON.stringify(session));
    store.setRoleSource(agentId, this.roleSource(row.role));
    this.setBlocks(agentId, []);
    store.setActivity(agentId, "starting", null, this.now());
    store.addEvent({ agentId, at: this.now(), event: "Restart", summary: null });
    if (!resume && row.kind === "main") this.startCostCount(agentId);
    this.feed.add({
      // A main session that starts over without its conversation gets a separator.
      kind: !resume && row.kind === "main" ? "session" : "lifecycle",
      agentId,
      agentName: row.name,
      title: resume ? "restarted with changed settings" : "started afresh",
    });
    this.capabilities.set(agentId, summarizeSession(session));
    this.telemetry.delete(agentId);
    this.behind.at = 0;
    if (!resume) {
      // Started afresh, it gets its task again: the first start never took it up.
      if (row.task) this.awaitTask(agentId);
      return;
    }
    // The model still remembers the tools it had before, so it is told what it has now, once
    // the new process reports in.
    // Exactly what the launch gives it: the Skill tool a role with skills gets, and every
    // server in its MCP file, not only the ones its role lists by name.
    const skills = (session.skills?.length ?? 0) > 0 && !session.tools?.includes("Skill");
    const tools = session.tools
      ? `only ${[...session.tools, ...(skills ? ["Skill"] : [])].join(", ")}`
      : session.denyTools.length > 0
        ? `all except ${session.denyTools.join(", ")}`
        : "all";
    const servers = [
      APP_NAME,
      ...new Set([...Object.keys(this.projectMcpServers(session)), ...Object.keys(session.mcp)]),
    ];
    const lines = [
      `built-in tools: ${tools}`,
      `MCP servers: ${servers.join(", ")} (the ${APP_NAME} tools work as before)`,
      ...(session.deny.length > 0 ? [`refused: ${session.deny.join(", ")}`] : []),
    ];
    this.notes.set(
      agentId,
      `${APP_NAME} restarted this session with changed settings; the conversation was kept. ` +
        `What you have now: ${lines.join("; ")}. Tools you remember from before may be gone. ` +
        "If you were in the middle of something, carry on with it; otherwise no reply is needed.",
    );
  }

  /** Those of the given role names that have no role file. Reads files only, so it does not queue. */
  unknownRoles(roles: string[]): string[] {
    const ctx = this.roleContext();
    return [...new Set(roles)].filter((role) => findRole(role, ctx) === null);
  }

  /** The skill a spawn request names, from the places a role's skills are looked for. */
  private skillToRun(name: string): ResolvedSkill {
    const skill = NAME_PATTERN.test(name) ? findSkill(name, this.roleContext()) : null;
    if (!skill) {
      throw new WorkspaceError(
        `Unknown skill "${name}": there is no ${name}/${SKILL_FILE} in the project's or the workspace's skill folders. A built-in skill has no file and cannot be started this way.`,
      );
    }
    return skill;
  }

  /** The role a skill names for its agent, when the workspace has a role of that name. */
  private roleOfSkill(skill: ResolvedSkill): string | undefined {
    const ctx = this.roleContext();
    const text = (ctx.files ?? diskFiles).read(join(skill.path, SKILL_FILE)) ?? "";
    const wanted = skillHeader(text).agent;
    if (wanted === undefined) return undefined;
    try {
      return findRole(wanted, ctx) ? wanted : undefined;
    } catch {
      // A role file that does not parse: the session starts without a role instead.
      return undefined;
    }
  }

  private roleContext(): RoleContext {
    return { projectRoot: this.deps.projectRoot, env: this.env, files: this.deps.roleFiles };
  }

  /**
   * What a new session is started with. Refuses a session whose role asks for something this
   * machine does not have, so it never starts with less than its role says.
   */
  private resolve(name: string, request: Parameters<typeof resolveSession>[0]): ResolvedSession {
    const ctx = this.roleContext();
    // A role changed in an editor gets its version in the history before it is used.
    if (!this.deps.roleFiles) noticeEdits(ctx);
    const session = resolveSession(request, ctx);
    const missing = missingOnThisMachine(session, ctx);
    if (missing.length > 0) {
      throw new WorkspaceError(`Cannot start "${name}": ${missing.join("; ")}.`);
    }
    return session;
  }

  /** The short form of what a session was started with, kept in memory after the first look. */
  /** The tools a session has called: read from its events once, then kept as calls come in. */
  private usedBy(agentId: string): Set<string> {
    let used = this.used.get(agentId);
    if (!used) {
      used = new Set(this.deps.store.toolsUsed(agentId));
      this.used.set(agentId, used);
    }
    return used;
  }

  private capabilitiesOf(agentId: string): SessionSummary | null {
    const known = this.capabilities.get(agentId);
    if (known !== undefined) return known;
    let summary: SessionSummary | null = null;
    const stored = this.deps.store.getLaunch(agentId);
    if (stored) {
      try {
        summary = summarizeSession(JSON.parse(stored) as ResolvedSession);
        // What was switched off while it ran is refused like a deny rule, and shown as one.
        const blocks = parseJson<string[]>(this.deps.store.getBlocked(agentId)) ?? [];
        if (blocks.length > 0) summary = { ...summary, deny: [...summary.deny, ...blocks] };
      } catch {
        summary = null;
      }
    }
    this.capabilities.set(agentId, summary);
    return summary;
  }

  /** Writes a file of the run folder; replaced in tests (`deps.writeFile`). */
  private writeFile(file: string, content: string): void {
    if (this.deps.writeFile) {
      this.deps.writeFile(file, content);
      return;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  /**
   * Writes the per-session files that connect a session to this daemon and give it what its
   * role lists: settings (hooks, statusline, mailbox, permission rules), the MCP config (the dwa
   * tools and the role's servers), the text appended to its system prompt, and a plugin holding
   * the skills dwa hands to this session.
   */
  private sessionFiles(
    agentId: string,
    name: string,
    session: ResolvedSession,
    profile: ResolvedProfile,
    /** The profiles the config defines: a role that needs another one is not offered. */
    profiles: string[],
    /** `[defaults]`: the model and effort of a role that names none, for the list of roles. */
    defaults: Capabilities,
    /** Whether the workflow engine started it as a step: it gets the tools that end one. */
    step = false,
  ) {
    const { provider, selfArgv, runDir } = this.deps;
    const self = selfArgv.map(tmuxQuote).join(" ");
    const write = (file: string, content: string) => this.writeFile(file, content);
    const dir = join(runDir, "agents", agentId);
    const settingsPath = join(dir, "settings.json");
    const mcpConfigPath = join(dir, "mcp.json");
    const systemPromptPath = join(dir, "prompt.md");
    write(
      settingsPath,
      JSON.stringify(
        provider.buildSettings(
          {
            hook: `${self} hook`,
            statusline: `${self} statusline`,
            mailbox: `${self} mailbox`,
          },
          session,
          { personalMemory: this.personalMemory(profile) },
        ),
        null,
        2,
      ),
    );
    const [command = "", ...args] = selfArgv;
    write(
      mcpConfigPath,
      JSON.stringify(
        provider.buildMcpConfig(
          {
            command,
            args: [...args, "mcp"],
            // A leader's server offers the tools for leading; the others are not sent them.
            // The same goes for the tools of the session that handles reports, and for the
            // report tool, which that session and the two authors do not get.
            env: {
              ...this.paneEnv(agentId),
              // The main session while it leads, and a session that leads a part: each has
              // the tools for leading, the second for its own agents and runs only.
              ...(session.leader ? { DWA_LEADER: "1" } : {}),
              ...(session.lead ? { DWA_LEAD: "1" } : {}),
              ...(session.noSpawn ? { DWA_NO_SPAWN: "1" } : {}),
              ...(step ? { DWA_STEP: "1" } : {}),
              ...(session.role === SELFHEAL_ROLE ? { DWA_SELFHEAL: "1" } : {}),
              ...(session.role === ROLE_AUTHOR_ROLE ? { DWA_ROLE_AUTHOR: "1" } : {}),
              ...(NO_REPORT_ROLES.includes(session.role ?? "") ? { DWA_NO_REPORT: "1" } : {}),
            },
          },
          session,
          { ...this.pluginMcpServers(session), ...this.projectMcpServers(session) },
        ),
        null,
        2,
      ),
    );
    // The list of roles is made here and not kept with the session, so a restart gets the
    // roles as they are now and a role that changes does not make this session out of date.
    const roleGuide =
      session.roleList || session.leader || session.lead
        ? roleGuidePrompt(
            guideEntries(this.roleContext(), {
              except: session.role,
              profiles,
              defaults,
              leads: session.leader === true,
            }),
          )
        : undefined;
    // A skill that runs as an agent is started with spawn_agent, which such a session lacks.
    const skillGuide =
      session.agentSkills && !session.noSpawn
        ? skillGuidePrompt(skillGuideEntries(session.agentSkills, this.roleContext()))
        : undefined;
    const workflowGuide =
      session.leader || session.lead ? workflowGuidePrompt(this.workflowList()) : undefined;
    write(
      systemPromptPath,
      provider.systemPrompt(name, session, {
        roleGuide,
        workflowGuide,
        skillGuide,
        ...(step ? { step } : {}),
        ...(profile.codeMode ? { codeMode: true } : {}),
      }),
    );
    // Read by the session's hook on every call of the Skill tool (`skillVerdict`).
    write(join(dir, SKILLS_FILE), JSON.stringify(session.allowedSkills));
    return {
      settingsPath,
      mcpConfigPath,
      systemPromptPath,
      skillPluginPath: this.skillPlugin(dir, session, write),
    };
  }

  /**
   * Skills from the dwa skill folders reach a session as a plugin made for it: a manifest and
   * a link to each skill's directory. Project skills need none of this; Claude Code loads them.
   * Returns the plugin's directory, or nothing when the session has no such skill.
   */
  private skillPlugin(
    dir: string,
    session: ResolvedSession,
    write: (path: string, content: string) => void,
  ): string | undefined {
    const skills = (session.skills ?? []).filter((skill) => skill.source !== "project");
    const plugin = join(dir, "skills-plugin");
    // Links from an earlier start of this session would keep a skill its role dropped.
    if (!this.deps.linkDir) rmSync(plugin, { recursive: true, force: true });
    if (skills.length === 0) return undefined;
    const link =
      this.deps.linkDir ??
      ((target, path) => {
        mkdirSync(dirname(path), { recursive: true });
        // A restart writes the session's files again; the link may be there from the start.
        rmSync(path, { force: true });
        symlinkSync(target, path, "dir");
      });
    write(
      join(plugin, ".claude-plugin", "plugin.json"),
      JSON.stringify({
        name: APP_NAME,
        version: pkg.version,
        description: "Skills for this session",
      }),
    );
    for (const skill of skills) link(skill.path, join(plugin, "skills", skill.name));
    return plugin;
  }

  /**
   * The personal instruction files to keep out of a session: `CLAUDE.md` in every place the
   * profile's Claude config may be. Skipping the user's settings does not skip this file.
   */
  private personalMemory(profile: ResolvedProfile): string[] {
    const dirs = [
      profile.configDir,
      profile.env.CLAUDE_CONFIG_DIR,
      this.env.CLAUDE_CONFIG_DIR,
      (this.deps.wrapperConfigDir ?? wrapperConfigDir)(profile.command, this.env),
      join(homedir(), ".claude"),
    ];
    const files = dirs.flatMap((configDir) => (configDir ? [join(configDir, "CLAUDE.md")] : []));
    return [...new Set(files)];
  }

  /**
   * The MCP servers the session's plugins bring. A plugin's own servers are not started when
   * only the generated MCP config counts, so they are copied into it.
   */
  private pluginMcpServers(session: ResolvedSession): Record<string, unknown> {
    const files = this.deps.roleFiles ?? diskFiles;
    const servers: Record<string, unknown> = {};
    for (const plugin of session.plugins) {
      const text = files.read(join(plugin.path, ".mcp.json"));
      if (text === null) continue;
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder plugins use for their own directory
      Object.assign(servers, mcpServers(text.replaceAll("${CLAUDE_PLUGIN_ROOT}", plugin.path)));
    }
    return servers;
  }

  /**
   * The MCP servers the project defines for everyone in `.mcp.json`. They are part of the
   * project, so a session has them next to what its role lists, unless `off_mcp` names them.
   */
  private projectMcpServers(session?: ResolvedSession): Record<string, unknown> {
    const files = this.deps.roleFiles ?? diskFiles;
    const text = files.read(join(this.deps.projectRoot, ".mcp.json"));
    const servers = text === null ? {} : mcpServers(text);
    // A session stored before `off_mcp` existed has no list.
    const off = session?.offMcp ?? [];
    return Object.fromEntries(Object.entries(servers).filter(([name]) => !off.includes(name)));
  }

  private paneEnv(agentId?: string): Record<string, string> {
    const env: Record<string, string> = {
      DWA_PROJECT: this.deps.projectRoot,
      DWA_SOCKET: this.deps.socketPath,
    };
    if (agentId) env.DWA_AGENT_ID = agentId;
    return env;
  }

  private uiPane(view: string, title: string): PaneCommand {
    return { argv: [...this.deps.selfArgv, "ui", view], env: this.paneEnv(), title };
  }
}
