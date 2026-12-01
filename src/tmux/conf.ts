import { APP_NAME, DEFAULT_KEY_PREFIX } from "../shared/constants.ts";
import type { PopupKind } from "../shared/protocol.ts";
import {
  categoryShortcuts,
  SHORTCUT_HINTS,
  SHORTCUTS,
  type ShortcutAction,
  type ShortcutCategory,
} from "../shared/shortcuts.ts";

/** Quotes a value for a tmux config file or command string. */
export function tmuxQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** The shell command that runs the dwa CLI for a project, as tmux needs it for popups and keys. */
export function selfCommand(selfArgv: string[], projectRoot: string): string {
  return `DWA_PROJECT=${tmuxQuote(projectRoot)} ${selfArgv.map(tmuxQuote).join(" ")}`;
}

const POPUPS: Record<PopupKind, { title: string; command: string; width: number; height: number }> =
  {
    // As large as the designer's, which can be opened from this one: a popup keeps its size.
    workflows: { title: "Workflows", command: "wizard workflows", width: 90, height: 90 },
    agent: { title: "New agent", command: "wizard agent", width: 70, height: 80 },
    tools: { title: "Agent tools", command: "wizard tools", width: 70, height: 90 },
    roles: { title: "Role settings", command: "wizard roles", width: 70, height: 90 },
    design: { title: "Workflow designer", command: "wizard design", width: 90, height: 90 },
    messages: { title: "Messages to you", command: "wizard messages", width: 70, height: 70 },
    feed: { title: "Event", command: "wizard feed", width: 70, height: 80 },
    leader: { title: "Leader mode", command: "wizard leader", width: 70, height: 50 },
    limits: { title: "Cost limits", command: "wizard limits", width: 70, height: 50 },
    fixes: { title: "Proposed fixes", command: "wizard fixes", width: 80, height: 90 },
    questions: { title: "Questions", command: "wizard questions", width: 80, height: 60 },
    ended: { title: "Ended agent", command: "wizard ended", width: 70, height: 80 },
    logo: { title: "Logo effects", command: "wizard logo", width: 70, height: 60 },
    settings: {
      title: `${APP_NAME} settings`,
      command: "wizard settings",
      width: 70,
      height: 90,
    },
    palette: { title: APP_NAME, command: "palette", width: 60, height: 70 },
  };

/** tmux arguments that open one of dwa's popups over the workspace. */
export function popupArgs(self: string, kind: PopupKind, subject?: string): string[] {
  const { title, width, height } = POPUPS[kind];
  // What the popup is about (a session for the tools dialog) goes to its command as a word.
  const command = subject ? `${POPUPS[kind].command} ${tmuxQuote(subject)}` : POPUPS[kind].command;
  return [
    "display-popup",
    "-E",
    "-w",
    `${width}%`,
    "-h",
    `${height}%`,
    "-T",
    ` ${title} `,
    `${self} ${command}`,
  ];
}

/** How dwa's popups look, in tmux's style words: colours of the terminal's own palette. */
export const POPUP_STYLE = "bg=black,fg=white";

export interface ConfOptions {
  /** Key pressed before a dwa shortcut, in tmux notation. */
  prefix?: string;
  /** Command that runs the dwa CLI for this project, e.g. [bun, /path/to/cli/index.ts]. */
  selfArgv: string[];
  projectRoot: string;
}

/** The tmux command a shortcut runs, as one string for a binding or a menu item. */
export function shortcutCommand(self: string, action: ShortcutAction): string {
  if ("tmux" in action) return action.tmux;
  if ("key" in action) return `run-shell -b ${tmuxQuote(`${self} key ${action.key.join(" ")}`)}`;
  return popupArgs(self, action.popup)
    .map((arg, index) => (index === 0 || /^-[A-Za-z]$|^\d+%$/.test(arg) ? arg : tmuxQuote(arg)))
    .join(" ");
}

/**
 * tmux arguments that open a category's dropdown with its top-left corner at column `x`, row
 * `top`. tmux takes `-y` as the row under the menu's last line, so the menu's height is added.
 */
export function menuArgs(
  self: string,
  category: ShortcutCategory,
  x: number,
  top: number,
): string[] {
  const items = categoryShortcuts(category).flatMap((entry) => [
    entry.label,
    entry.key,
    shortcutCommand(self, entry.action),
  ]);
  // A name that starts with "-" is shown dim and cannot be chosen.
  const hints = SHORTCUT_HINTS.filter((hint) => hint.category === category).flatMap((hint) => [
    `-${hint.label}  ${hint.key}`,
    "",
    "",
  ]);
  const lines = items.length / 3 + hints.length / 3;
  // Two border lines around the items.
  const height = lines + 2;
  return [
    "display-menu",
    // Without it, a menu not opened by a tmux mouse binding takes keys only: clicks on its
    // items do nothing (docs/spikes.md, S10).
    "-M",
    "-x",
    String(Math.max(0, x)),
    "-y",
    String(top + height),
    "-T",
    ` ${category} `,
    ...items,
    ...hints,
  ];
}

/**
 * tmux arguments for the menu that asks before the workspace is stopped: under the top bar
 * with its top-left corner at `at`, or in the middle of the window. Leaving the menu (Escape,
 * a click elsewhere) stops nothing.
 */
export function stopMenuArgs(self: string, at?: { x: number; top: number }): string[] {
  // One item, the hint and two border lines.
  const height = 4;
  return [
    "display-menu",
    "-M",
    "-x",
    at ? String(Math.max(0, at.x)) : "C",
    "-y",
    at ? String(at.top + height) : "C",
    "-T",
    " Stop the workspace? ",
    "Stop: end every session",
    "y",
    `run-shell -b ${tmuxQuote(`${self} down`)}`,
    "-Esc  keep it running",
    "",
    "",
  ];
}

/**
 * The private tmux server's config. Terminal settings are the ones verified with Claude Code in
 * docs/spikes.md (S1). Shortcuts are reached through a prefix key (Ctrl+Q by default), which
 * works on every keyboard layout. The same actions are also bound to Alt for terminals that send
 * Option as Meta. tmux's own default bindings are removed so nothing unexpected is reachable.
 */
export function buildTmuxConf(options: ConfOptions): string {
  const dwa = selfCommand(options.selfArgv, options.projectRoot);
  const prefix = options.prefix ?? DEFAULT_KEY_PREFIX;
  const bound = SHORTCUTS.map((entry) => ({
    ...entry,
    command: shortcutCommand(dwa, entry.action),
  }));
  const lines = [
    "# Generated by dwa. Changes are overwritten on the next `dwa up`.",
    'set -g default-terminal "tmux-256color"',
    "set -as terminal-features 'xterm*:extkeys'",
    "set -g allow-passthrough on",
    "set -g focus-events on",
    "set -g extended-keys always",
    "set -g extended-keys-format csi-u",
    "set -g mouse on",
    "set -g escape-time 0",
    "set -g history-limit 20000",
    "set -g status off",
    "set -g remain-on-exit on",
    "set -g pane-border-status top",
    "set -g pane-border-format ' #{pane_title} '",
    // Popups stand out from the panes behind them: the palette's black as their
    // background, with its white for text, a pair that reads on dark and light themes.
    `set -g popup-style '${POPUP_STYLE}'`,
    `set -g popup-border-style '${POPUP_STYLE}'`,
    "",
    "# Shortcuts after <prefix> (the same list is in the top bar's menus):",
    ...bound.filter((entry) => !entry.hidden).map((entry) => `#   ${entry.key}  ${entry.label}`),
    ...SHORTCUT_HINTS.map((hint) => `#   ${hint.key}  ${hint.label}`),
    "# Pressing the prefix twice sends it to the program.",
    "unbind -a -T prefix",
    "unbind -a -T root",
    `set -g prefix ${prefix}`,
    "set -g prefix2 None",
    `bind ${prefix} send-prefix`,
    ...bound.map((entry) => `bind ${entry.key} ${entry.command}`),
    "",
    "# The same actions on Alt, for terminals that send Option as Meta.",
    ...bound
      .filter((entry) => !entry.prefixOnly)
      .map((entry) => `bind -n M-${entry.key} ${entry.command}`),
    "",
    "# Mouse: click focuses a pane, drag on a border resizes, wheel scrolls.",
    "bind -n MouseDown1Pane select-pane -t = \\; send-keys -M",
    "bind -n MouseDrag1Border resize-pane -M",
    "bind -n WheelUpPane if-shell -F -t = '#{||:#{mouse_any_flag},#{alternate_on}}' 'send-keys -M' 'copy-mode -e -t ='",
    "",
  ];
  return lines.join("\n");
}
