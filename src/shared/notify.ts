// The workspace's own notifications, as far as they are pure: which events there are, what the
// personal config's `[notifications]` table makes of them, the text of one, and the command or
// escape sequence of each channel. The daemon's side is src/daemon/notify.ts.

import { APP_NAME } from "./constants.ts";

export type NotifyGroup = "needs" | "ended" | "problems";

export const NOTIFY_GROUPS: readonly { key: NotifyGroup; title: string }[] = [
  { key: "needs", title: "NEEDS YOU" },
  { key: "ended", title: "WORK ENDED" },
  { key: "problems", title: "PROBLEMS" },
];

/**
 * Every event that can notify, with the key it has in `[notifications]`, whether it notifies
 * without that key, and how one and several of it are said.
 */
export const NOTIFY_KINDS = [
  {
    key: "question",
    group: "needs",
    on: true,
    label: "A question for you",
    one: "asks you a question",
    many: "questions wait for you",
  },
  {
    key: "input_needed",
    group: "needs",
    on: true,
    label: "A session waits for a permission or input",
    one: "waits for you",
    many: "sessions wait for you",
  },
  {
    key: "fix_waiting",
    group: "needs",
    on: true,
    label: "A proposed fix waits for your decision",
    one: "a fix waits for your decision",
    many: "fixes wait for your decision",
  },
  {
    key: "message",
    group: "needs",
    on: false,
    label: "A message to you",
    one: "sent you a message",
    many: "messages for you",
  },
  {
    key: "main_turn",
    group: "ended",
    on: true,
    label: "The main session ended a turn you did not start, or a long one",
    one: "finished its turn",
    many: "turns ended",
  },
  {
    key: "workflow_ended",
    group: "ended",
    on: true,
    label: "A workflow run ended",
    one: "a workflow run ended",
    many: "workflow runs ended",
  },
  {
    key: "agent_result",
    group: "ended",
    on: true,
    label: "An agent's result that goes to you",
    one: "reported to you",
    many: "agents reported to you",
  },
  {
    key: "agent_turn",
    group: "ended",
    on: false,
    label: "Every agent's turn end",
    one: "finished its turn",
    many: "agents finished a turn",
  },
  {
    key: "turn_failed",
    group: "problems",
    on: true,
    label: "A turn failed",
    one: "its turn failed",
    many: "turns failed",
  },
  {
    key: "agent_died",
    group: "problems",
    on: true,
    label: "An agent ended unexpectedly or never got its task",
    one: "ended unexpectedly",
    many: "agents ended unexpectedly",
  },
  {
    key: "usage_near",
    group: "problems",
    on: true,
    label: "A usage limit is near",
    one: "a usage limit is near",
    many: "usage limits are near",
  },
  {
    key: "cost_limit",
    group: "problems",
    on: false,
    label: "A cost limit was passed",
    one: "a cost limit was passed",
    many: "cost limits were passed",
  },
] as const satisfies readonly {
  key: string;
  group: NotifyGroup;
  on: boolean;
  label: string;
  one: string;
  many: string;
}[];

export type NotifyKind = (typeof NOTIFY_KINDS)[number]["key"];

/** The ways a notification is delivered; any number of them can be on. */
export const NOTIFY_CHANNELS = [
  { key: "banner", on: true, label: "System banner" },
  { key: "terminal", on: false, label: "Through the terminal" },
  { key: "terminal_notifier", on: false, label: "terminal-notifier, when it is installed" },
  { key: "sound", on: false, label: "Sound" },
] as const satisfies readonly { key: string; on: boolean; label: string }[];

export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number]["key"];

export const DEFAULT_TURN_SECONDS = 30;
export const DEFAULT_USAGE_PERCENT = 90;
export const TURN_SECONDS_RANGE = [0, 3600] as const;
export const USAGE_PERCENT_RANGE = [50, 100] as const;

/** The sound channel's sound without `sound_name`, and where a sound that is a name is found. */
export const DEFAULT_SOUND = "Glass";
export const SYSTEM_SOUNDS_DIR = "/System/Library/Sounds";
/** The sounds macOS carries, for the hint of the settings; any other name there works too. */
export const SYSTEM_SOUNDS = [
  "Basso",
  "Blow",
  "Bottle",
  "Frog",
  "Funk",
  "Glass",
  "Hero",
  "Morse",
  "Ping",
  "Pop",
  "Purr",
  "Sosumi",
  "Submarine",
  "Tink",
] as const;
export const SOUND_NAME_LENGTH = 1024;

/**
 * Why a text is no sound, or null: a sound is the name of a system sound ("Ping") or the path
 * of a sound file, from the root or from the home folder ("~/…"). A name begins with a letter or
 * a digit and a path with `/` or `~/`, so the player never reads one as an option.
 */
export function soundProblem(value: unknown): string | null {
  const what = `Give the name of a system sound, like ${DEFAULT_SOUND} or Ping, or the path of a sound file that begins with / or ~/.`;
  if (typeof value !== "string" || value === "" || value.length > SOUND_NAME_LENGTH) return what;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point
  if (/[\u0000-\u001f\u007f]/.test(value)) return what;
  if (value.startsWith("/") || value.startsWith("~/")) return null;
  return /^[A-Za-z0-9][A-Za-z0-9 _.-]*$/.test(value) && !value.includes("..") ? null : what;
}

/** The file a sound is: a path as it is (with the home folder for `~`), a name among the system's. */
export function soundFile(sound: string, home: string | undefined): string {
  if (sound.startsWith("~/")) return `${home ?? ""}${sound.slice(1)}`;
  if (sound.startsWith("/")) return sound;
  return `${SYSTEM_SOUNDS_DIR}/${sound}.aiff`;
}

/** `[notifications]` as a config file has it: a key that is absent means the default. */
export type NotificationsTable = Partial<Record<NotifyKind | NotifyChannel, boolean>> & {
  hide_text?: boolean;
  turn_seconds?: number;
  usage_percent?: number;
  sound_name?: string;
};

export interface NotificationSettings {
  channels: Record<NotifyChannel, boolean>;
  events: Record<NotifyKind, boolean>;
  /** Only who and what kind, nothing of what was said. */
  hideText: boolean;
  /** A turn of the main session the user started notifies when it took at least this long. */
  turnSeconds: number;
  /** The use of a 5-hour or 7-day window, in percent, from which it is told. */
  usagePercent: number;
  /** What the sound channel plays: a system sound's name or a sound file's path. */
  soundName: string;
}

/** The table laid over the defaults. */
export function notifySettings(table: NotificationsTable | undefined): NotificationSettings {
  return {
    channels: Object.fromEntries(
      NOTIFY_CHANNELS.map(({ key, on }) => [key, table?.[key] ?? on]),
    ) as Record<NotifyChannel, boolean>,
    events: Object.fromEntries(
      NOTIFY_KINDS.map(({ key, on }) => [key, table?.[key] ?? on]),
    ) as Record<NotifyKind, boolean>,
    hideText: table?.hide_text ?? false,
    turnSeconds: table?.turn_seconds ?? DEFAULT_TURN_SECONDS,
    usagePercent: table?.usage_percent ?? DEFAULT_USAGE_PERCENT,
    soundName: table?.sound_name ?? DEFAULT_SOUND,
  };
}

/**
 * The settings as the keys to write: a value that is the default is `null`, which takes its
 * key out of the file, so the file says only what the user changed.
 */
export function notifyKeys(
  settings: NotificationSettings,
): Record<string, boolean | number | string | null> {
  const keys: Record<string, boolean | number | string | null> = {};
  for (const { key, on } of NOTIFY_CHANNELS) {
    keys[key] = settings.channels[key] === on ? null : settings.channels[key];
  }
  for (const { key, on } of NOTIFY_KINDS) {
    keys[key] = settings.events[key] === on ? null : settings.events[key];
  }
  keys.hide_text = settings.hideText ? true : null;
  keys.turn_seconds = settings.turnSeconds === DEFAULT_TURN_SECONDS ? null : settings.turnSeconds;
  keys.usage_percent =
    settings.usagePercent === DEFAULT_USAGE_PERCENT ? null : settings.usagePercent;
  keys.sound_name = settings.soundName === DEFAULT_SOUND ? null : settings.soundName;
  return keys;
}

/** Why a channel cannot be used here, for the ones that cannot. */
export function unavailableChannels(
  platform: string,
  hasNotifier: boolean,
): Partial<Record<NotifyChannel, string>> {
  if (platform !== "darwin") {
    const reason = "macOS only";
    return { banner: reason, terminal_notifier: reason, sound: reason };
  }
  return hasNotifier ? {} : { terminal_notifier: "not installed: the system banner is used" };
}

/** One thing to tell the user about. */
export interface NotifyEvent {
  kind: NotifyKind;
  /** The session, run or sender it is about. */
  session?: string;
  /** One line of what was said; left out of the notification when the text is hidden. */
  text?: string;
  /** Events of one kind with the same key are one event while they wait to be sent. */
  key?: string;
}

export const NOTIFY_TEXT_LENGTH = 120;

/**
 * A text that is safe to hand to a terminal or a command: one line, no control characters (the
 * text is a model's output, and the terminal channel writes it into the user's terminal), and
 * not longer than a banner shows.
 */
export function clean(text: string, length = NOTIFY_TEXT_LENGTH): string {
  const line = text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: taking them out is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export interface NotifyText {
  title: string;
  body: string;
}

/** The title and body for the events of one kind that are sent as one notification. */
export function notifyText(
  kind: NotifyKind,
  events: readonly NotifyEvent[],
  settings: Pick<NotificationSettings, "hideText">,
  project: string,
): NotifyText {
  const words = NOTIFY_KINDS.find((entry) => entry.key === kind) ?? NOTIFY_KINDS[0];
  const base = `${APP_NAME} · ${clean(project, 40)}`;
  const [first] = events;
  if (events.length === 1 && first) {
    const session = first.session ? clean(first.session, 40) : "";
    const text = settings.hideText || !first.text ? "" : clean(first.text);
    return {
      title: session ? `${base} · ${session}` : base,
      body: text || sentence(words.one),
    };
  }
  const names = [...new Set(events.flatMap((event) => (event.session ? [event.session] : [])))];
  const count = `${events.length} ${words.many}`;
  return {
    title: base,
    body: clean(names.length > 0 && !settings.hideText ? `${count}: ${names.join(", ")}` : count),
  };
}

/**
 * The system banner of macOS. The texts are arguments of the script, never part of it, so
 * nothing in them is run.
 */
export function bannerArgv(text: NotifyText): string[] {
  return [
    "osascript",
    "-e",
    "on run argv",
    "-e",
    "display notification (item 2 of argv) with title (item 1 of argv)",
    "-e",
    "end run",
    text.title,
    text.body,
  ];
}

/** terminal-notifier reads a value that starts like an option or a bracket as something else. */
function guarded(value: string): string {
  return /^[-[(<]/.test(value) ? `\\${value}` : value;
}

/** `group` makes a later notification of the same kind take the place of the earlier one. */
export function notifierArgv(
  command: string,
  text: NotifyText,
  group: string,
  bundle: string | undefined,
): string[] {
  return [
    command,
    "-title",
    guarded(text.title),
    "-message",
    guarded(text.body),
    "-group",
    group,
    ...(bundle ? ["-activate", bundle] : []),
  ];
}

/** The sound is a file's path as an argument of the player, never an option of it. */
export function soundArgv(sound: string, home: string | undefined): string[] {
  return ["afplay", soundFile(soundProblem(sound) === null ? sound : DEFAULT_SOUND, home)];
}

const TERMINAL_BUNDLES: Record<string, string> = {
  Apple_Terminal: "com.apple.Terminal",
  "iTerm.app": "com.googlecode.iterm2",
  ghostty: "com.mitchellh.ghostty",
  WezTerm: "com.github.wez.wezterm",
  kitty: "net.kovidgoyal.kitty",
  vscode: "com.microsoft.VSCode",
};

/** The application a click on a notification brings forward: the terminal the daemon began in. */
export function terminalBundle(env: Record<string, string | undefined>): string | undefined {
  return env.__CFBundleIdentifier || TERMINAL_BUNDLES[env.TERM_PROGRAM ?? ""];
}

const ESC = "\u001b";
const BEL = "\u0007";

/**
 * The escape sequence that makes a terminal show a notification, by the terminal a tmux client
 * names (`#{client_termname}`): kitty's own (OSC 99), the one Ghostty and others take with a
 * title (OSC 777), and otherwise iTerm2's (OSC 9), which most terminals know. The texts must
 * have been through `clean`; they are cleaned again here because a `;` or an escape would end
 * the sequence early.
 */
export function terminalSequence(termName: string, text: NotifyText): string {
  const title = clean(text.title).replaceAll(";", ",");
  const body = clean(text.body);
  if (termName.includes("kitty")) {
    return `${ESC}]99;i=1:d=0;${title}${ESC}\\${ESC}]99;i=1:d=1:p=body;${body}${ESC}\\`;
  }
  if (termName.includes("ghostty")) return `${ESC}]777;notify;${title};${body}${BEL}`;
  // The title begins with the product's name, never a digit: `9;4;…` is a progress bar.
  return `${ESC}]9;${title}: ${body}${BEL}`;
}

/** What is known of the turn a session is in: when it began and whether the workspace typed it. */
export interface TurnStart {
  at: number;
  /** The prompt was typed in or handed over by the workspace, not by the user. */
  typed: boolean;
}

/**
 * Whether the end of a main session's turn is told: a turn the user did not start (no prompt
 * was seen, so something woke the session, or the workspace typed the prompt), or one that
 * took at least `turnSeconds`.
 */
export function turnTold(start: TurnStart | undefined, now: number, turnSeconds: number): boolean {
  if (!start || start.typed) return true;
  return now - start.at >= turnSeconds * 1000;
}

/** Reset times this close together (seconds) are the same window. */
const SAME_WINDOW = 60;

/**
 * Whether the use of a window is told now, once per window. `told` is the reset time of the
 * window last told about (0 when that window gave none), undefined for none; the new value to
 * keep comes back with the answer.
 */
export function usageCrossed(
  limit: { usedPercent: number; resetsAt: number | null },
  threshold: number,
  told: number | undefined,
): { tell: boolean; told: number | undefined } {
  if (limit.usedPercent < threshold) {
    // A window without a reset time is known to be over only by its use having dropped.
    return { tell: false, told: told === 0 ? undefined : told };
  }
  if (limit.resetsAt === null) return { tell: told === undefined, told: told ?? 0 };
  if (told === undefined) return { tell: true, told: limit.resetsAt };
  // Told before the window's end was known: the same window, now with its time.
  if (told === 0) return { tell: false, told: limit.resetsAt };
  return limit.resetsAt > told + SAME_WINDOW
    ? { tell: true, told: limit.resetsAt }
    : { tell: false, told };
}
