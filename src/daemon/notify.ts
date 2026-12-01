// The workspace's own notifications: what the daemon tells the user about outside the window,
// through the channels the personal config's `[notifications]` switches on. Which events there
// are and what each channel is given is src/shared/notify.ts; this file gathers the events and
// runs the commands.

import { closeSync, constants, openSync, writeSync } from "node:fs";
import { APP_NAME } from "../shared/constants.ts";
import {
  bannerArgv,
  type NotificationSettings,
  type NotifyChannel,
  type NotifyEvent,
  type NotifyKind,
  type NotifyText,
  notifierArgv,
  notifySettings,
  notifyText,
  soundArgv,
  terminalBundle,
  terminalSequence,
  unavailableChannels,
} from "../shared/notify.ts";
import type { NotificationsTestResult } from "../shared/protocol.ts";
import type { FeedEntry } from "./feed.ts";

/** How long events are gathered before they are sent, so a burst of one kind is one notification. */
export const NOTIFY_SETTLE_MS = 2000;
/** The least time between two rounds of sending. */
export const NOTIFY_GAP_MS = 1000;
/** A command that takes longer than this is ended. */
export const NOTIFY_TIMEOUT_MS = 15_000;
/** Events that wait beyond this many are dropped: nobody reads fifty banners. */
export const NOTIFY_QUEUE = 50;

const NOTIFIER = "terminal-notifier";

type Env = Record<string, string | undefined>;

export interface NotifierDeps {
  /** `[notifications]` as the personal config has it now; a config that cannot be read throws. */
  settings: () => Promise<NotificationSettings>;
  /** The project's name, for the title. */
  project: string;
  /** The daemon's environment: the commands run in it, and it names the terminal. */
  env: Env;
  /** A tmux command on the private server, outside the workspace's queue. */
  tmux: (args: string[]) => Promise<string>;
  /** Runs a command to its end and throws when it fails; replaced in tests. */
  spawn?: (argv: string[], env: Env) => Promise<void>;
  /** Writes to a terminal device; replaced in tests. */
  writeTty?: (path: string, data: string) => void;
  /** The path of a command, or null; replaced in tests. */
  which?: (command: string) => string | null;
  platform?: string;
  schedule?: (callback: () => void, ms: number) => void;
  now?: () => number;
}

async function runCommand(argv: string[], env: Env): Promise<void> {
  const child = Bun.spawn(argv, {
    env,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
    timeout: NOTIFY_TIMEOUT_MS,
  });
  const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(stderr.trim().split("\n")[0] || `${argv[0]} ended with ${code}`);
}

/** Never waits for a terminal that does not take input, and never makes it this process's own. */
function writeDevice(path: string, data: string): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_NOCTTY | constants.O_NONBLOCK);
  try {
    writeSync(fd, data);
  } finally {
    closeSync(fd);
  }
}

function firstLine(text: string | undefined): string | undefined {
  return text
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");
}

/**
 * The notification a feed item stands for, or null: most of what the user is told about is
 * written to the feed where it happens, so the feed's one write is where it is seen.
 */
export function feedEvent(entry: FeedEntry): NotifyEvent | null {
  const session = entry.agentName ?? undefined;
  const toUser = entry.refId === null || entry.refId === undefined;
  const data = entry.data ?? {};
  switch (entry.kind) {
    case "question":
      if (!toUser) return null;
      return {
        kind: "question",
        session,
        text: firstLine(entry.body),
        key: `question:${String(data.questionId)}`,
      };
    case "message":
      // From a session only: what the workspace itself sends the user has its own event.
      if (!toUser || !entry.agentId) return null;
      return { kind: "message", session, text: firstLine(entry.body) };
    case "finish":
      if (!toUser) return null;
      return {
        kind: "agent_result",
        session,
        text: firstLine(entry.body),
        key: entry.agentId ?? "",
      };
    case "step":
      // The item of a run's end has a state and no step.
      if (data.state === undefined || data.stepId !== undefined) return null;
      return { kind: "workflow_ended", text: entry.title, key: `run:${String(data.runId)}` };
    case "selfheal":
      if (data.waits !== true) return null;
      return { kind: "fix_waiting", session, text: entry.title };
    case "lifecycle":
      if (data.costLimit !== undefined) return { kind: "cost_limit", text: entry.title };
      if (data.usageWindow !== undefined) return { kind: "usage_near", text: entry.title };
      return null;
    default:
      return null;
  }
}

/**
 * Sends the notifications. `notify` only notes the event and returns, so it is safe anywhere,
 * also inside the workspace's tmux queue, and it never throws. What was noted is sent a moment
 * later: the events of one kind as one notification, the sound once, one command at a time. A
 * channel that fails is the log's problem alone.
 */
export class Notifier {
  private readonly spawn: NonNullable<NotifierDeps["spawn"]>;
  private readonly writeTty: NonNullable<NotifierDeps["writeTty"]>;
  private readonly which: NonNullable<NotifierDeps["which"]>;
  private readonly platform: string;
  private readonly schedule: NonNullable<NotifierDeps["schedule"]>;
  private readonly now: () => number;
  private queue: NotifyEvent[] = [];
  private waiting = false;
  private running = false;
  private lastStart = Number.NEGATIVE_INFINITY;

  constructor(private readonly deps: NotifierDeps) {
    this.spawn = deps.spawn ?? runCommand;
    this.writeTty = deps.writeTty ?? writeDevice;
    this.which = deps.which ?? ((command) => Bun.which(command, { PATH: deps.env.PATH ?? "" }));
    this.platform = deps.platform ?? process.platform;
    this.schedule = deps.schedule ?? ((callback, ms) => void setTimeout(callback, ms).unref());
    this.now = deps.now ?? Date.now;
  }

  /** Notes an event; it is sent soon, if its kind is switched on then. */
  notify(event: NotifyEvent): void {
    try {
      const same = (other: NotifyEvent) =>
        other.kind === event.kind && event.key !== undefined && other.key === event.key;
      if (this.queue.some(same) || this.queue.length >= NOTIFY_QUEUE) return;
      this.queue.push(event);
      this.arm();
    } catch (error) {
      console.error("could not note a notification:", error);
    }
  }

  /** Why a channel cannot be used on this machine, for the settings. */
  unavailable(): Partial<Record<NotifyChannel, string>> {
    return unavailableChannels(this.platform, this.which(NOTIFIER) !== null);
  }

  /** Sends one notification now through every channel that is on, and says how each went. */
  async test(): Promise<NotificationsTestResult> {
    const settings = await this.settings();
    const text = { title: `${APP_NAME} · ${this.deps.project}`, body: "This is a test." };
    const result = await this.deliver(text, "test", settings, true);
    if (settings.channels.sound) await this.sound(result, settings);
    return result;
  }

  private arm(): void {
    if (this.waiting || this.running) return;
    this.waiting = true;
    const wait = Math.max(NOTIFY_SETTLE_MS, this.lastStart + NOTIFY_GAP_MS - this.now());
    this.schedule(() => {
      this.waiting = false;
      void this.flush();
    }, wait);
  }

  private async settings(): Promise<NotificationSettings> {
    try {
      return await this.deps.settings();
    } catch {
      // A config that does not parse is reported where it is loaded; the defaults hold here.
      return notifySettings(undefined);
    }
  }

  private async flush(): Promise<void> {
    if (this.running) return;
    const events = this.queue;
    this.queue = [];
    if (events.length === 0) return;
    this.running = true;
    this.lastStart = this.now();
    try {
      const settings = await this.settings();
      const kinds = new Map<NotifyKind, NotifyEvent[]>();
      for (const event of events) {
        if (!settings.events[event.kind]) continue;
        kinds.set(event.kind, [...(kinds.get(event.kind) ?? []), event]);
      }
      const all: NotificationsTestResult = { sent: [], failed: [] };
      for (const [kind, batch] of kinds) {
        const text = notifyText(kind, batch, settings, this.deps.project);
        const result = await this.deliver(text, kind, settings, false);
        all.sent.push(...result.sent);
        all.failed.push(...result.failed);
      }
      if (kinds.size > 0 && settings.channels.sound) await this.sound(all, settings);
      for (const { channel, error } of all.failed) {
        console.error(`a notification could not be sent (${channel}): ${error}`);
      }
    } catch (error) {
      console.error("the notifications could not be sent:", error);
    } finally {
      this.running = false;
    }
    // What was noted while this ran is for the next round.
    if (this.queue.length > 0) this.arm();
  }

  /**
   * One notification through the channels that are on. terminal-notifier takes the banner's
   * place when it works and leaves it to the banner when it does not. `strict` is for the
   * test: there a terminal channel with nobody attached is a failure worth saying.
   */
  private async deliver(
    text: NotifyText,
    group: string,
    settings: NotificationSettings,
    strict: boolean,
  ): Promise<NotificationsTestResult> {
    const result: NotificationsTestResult = { sent: [], failed: [] };
    const mac = this.platform === "darwin";
    const attempt = async (channel: NotifyChannel, send: () => Promise<void>) => {
      try {
        await send();
        result.sent.push(channel);
        return true;
      } catch (error) {
        result.failed.push({ channel, error: (error as Error).message });
        return false;
      }
    };
    let shown = false;
    if (mac && settings.channels.terminal_notifier) {
      const command = this.which(NOTIFIER);
      if (command) {
        const argv = notifierArgv(
          command,
          text,
          `${APP_NAME}:${this.deps.project}:${group}`,
          terminalBundle(this.deps.env),
        );
        shown = await attempt("terminal_notifier", () => this.spawn(argv, this.deps.env));
      }
    }
    if (mac && !shown && (settings.channels.banner || settings.channels.terminal_notifier)) {
      await attempt("banner", () => this.spawn(bannerArgv(text), this.deps.env));
    }
    if (settings.channels.terminal) {
      await attempt("terminal", async () => {
        const clients = await this.clients();
        if (clients.length === 0) {
          if (strict) throw new Error("no terminal is attached");
          return;
        }
        for (const client of clients) {
          this.writeTty(client.tty, terminalSequence(client.term, text));
        }
      });
    }
    return result;
  }

  private async sound(
    result: NotificationsTestResult,
    settings: NotificationSettings,
  ): Promise<void> {
    if (this.platform !== "darwin") return;
    try {
      await this.spawn(soundArgv(settings.soundName, this.deps.env.HOME), this.deps.env);
      result.sent.push("sound");
    } catch (error) {
      result.failed.push({ channel: "sound", error: (error as Error).message });
    }
  }

  /** The terminals attached to the workspace, each with the name it gave tmux. */
  private async clients(): Promise<{ tty: string; term: string }[]> {
    let listed: string;
    try {
      listed = await this.deps.tmux(["list-clients", "-F", "#{client_tty}\t#{client_termname}"]);
    } catch {
      // No server: nobody is attached.
      return [];
    }
    return listed
      .split("\n")
      .map((line) => line.split("\t"))
      .flatMap(([tty, term]) => (tty?.startsWith("/dev/") ? [{ tty, term: term ?? "" }] : []));
  }
}
