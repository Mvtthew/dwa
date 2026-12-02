// The settings of the workspace itself, as wizard screens: the page of notifications, the
// switch of Code Mode, and the way to the settings that have a screen of their own. Pure data:
// no terminal code.

import { APP_NAME } from "../shared/constants.ts";
import {
  DEFAULT_SOUND,
  DEFAULT_TURN_SECONDS,
  DEFAULT_USAGE_PERCENT,
  NOTIFY_CHANNELS,
  NOTIFY_GROUPS,
  NOTIFY_KINDS,
  SYSTEM_SOUNDS,
  soundProblem,
  TURN_SECONDS_RANGE,
  USAGE_PERCENT_RANGE,
} from "../shared/notify.ts";
import type {
  CodeModeInfo,
  CodeModeRequest,
  NotificationsInfo,
  NotificationsRequest,
  NotificationsTestResult,
} from "../shared/protocol.ts";
import type { Tone } from "./model.ts";
import { leaderScreen, limitsScreen, logoScreen } from "./tool-screens.ts";
import { OFF, ON, type Outcome, type Row, type Screen, type Values } from "./wizard.ts";
import type { WizardApi } from "./wizards.ts";

const close: Row = { kind: "button", label: "Close", run: () => ({ close: true }) };

const channelKey = (key: string) => `channel:${key}`;
const eventKey = (key: string) => `event:${key}`;
const HIDE = "hide_text";
const TURN = "turn_seconds";
const USAGE = "usage_percent";
const SOUND = "sound_name";

const WHAT = `What ${APP_NAME} tells you about outside its window. A switch holds as soon as it is flipped;\nall of it is kept in your personal config, for every project. The Claude command's own\nnotifications are off in every session.`;

/** The switches of the form as the request that saves them. */
function switches(values: Values): NotificationsRequest {
  return {
    channels: Object.fromEntries(
      NOTIFY_CHANNELS.map(({ key }) => [key, values[channelKey(key)] === ON]),
    ),
    events: Object.fromEntries(NOTIFY_KINDS.map(({ key }) => [key, values[eventKey(key)] === ON])),
    hideText: values[HIDE] === ON,
  };
}

function whole(text: string | undefined, what: string, [low, high]: readonly [number, number]) {
  const value = Number((text ?? "").trim());
  if ((text ?? "").trim() === "" || !Number.isInteger(value) || value < low || value > high) {
    throw new Error(`"${text ?? ""}" is not ${what}. Give a whole number, ${low} to ${high}.`);
  }
  return value;
}

function testLine(result: NotificationsTestResult): { text: string; tone: Tone } {
  const label = (key: string) => NOTIFY_CHANNELS.find((entry) => entry.key === key)?.label ?? key;
  const sent = result.sent.map(label).join(", ");
  const failed = result.failed.map(({ channel, error }) => `${label(channel)}: ${error}`);
  if (failed.length > 0) {
    return {
      text: [...(sent ? [`Sent: ${sent}.`] : []), ...failed.map((line) => `Failed: ${line}`)].join(
        "\n",
      ),
      tone: "bad",
    };
  }
  return sent
    ? { text: `A test was sent: ${sent}.`, tone: "good" }
    : { text: "Nothing was sent: no way of delivery is switched on.", tone: "attention" };
}

function notificationRows(
  api: WizardApi,
  info: NotificationsInfo,
  said?: { text: string; tone: Tone },
): Row[] {
  // Saved as flipped. The rows stay as they are, so nothing typed into the numbers is lost.
  const changed = async (values: Values): Promise<Outcome> => {
    const saved = await api.call<NotificationsInfo>("POST", "/notifications", switches(values));
    return { replace: { ...notificationsFrom(api, saved), values: {} } };
  };
  const rows: Row[] = [{ kind: "note", text: WHAT }];
  if (said) rows.push({ kind: "note", text: said.text, tone: said.tone });
  rows.push({ kind: "heading", text: "DELIVERY" });
  for (const { key, label } of NOTIFY_CHANNELS) {
    const reason = info.unavailable[key];
    rows.push({
      kind: "check",
      key: channelKey(key),
      label,
      ...(reason ? { hint: reason } : {}),
      // terminal-notifier that is missing can still be switched: the banner stands in for it.
      ...(reason && key !== "terminal_notifier" ? { fixed: reason } : {}),
      changed,
    });
  }
  rows.push({
    kind: "check",
    key: HIDE,
    label: "Hide the text",
    hint: "only who and what kind, nothing of what was said",
    changed,
  });
  for (const group of NOTIFY_GROUPS) {
    rows.push({ kind: "heading", text: group.title });
    for (const { key, label } of NOTIFY_KINDS.filter((kind) => kind.group === group.key)) {
      rows.push({ kind: "check", key: eventKey(key), label, changed });
    }
  }
  rows.push(
    { kind: "heading", text: "SOUND" },
    {
      kind: "note",
      text: `What "Sound" plays: one of ${SYSTEM_SOUNDS.join(", ")},\nor the path of a sound file of your own (/… or ~/…).`,
    },
    { kind: "input", key: SOUND, label: "Sound", placeholder: DEFAULT_SOUND },
    {
      kind: "button",
      label: "Save the sound",
      tone: "good",
      hint: '"Send a test" plays it when the sound is on',
      run: async (values) => {
        const soundName = (values[SOUND] ?? "").trim() || DEFAULT_SOUND;
        const problem = soundProblem(soundName);
        if (problem) throw new Error(problem);
        const saved = await api.call<NotificationsInfo>("POST", "/notifications", {
          soundName,
        } satisfies NotificationsRequest);
        return {
          replace: notificationsFrom(api, saved, { text: "The sound is saved.", tone: "good" }),
        };
      },
    },
    { kind: "heading", text: "NUMBERS" },
    {
      kind: "input",
      key: TURN,
      label: "A turn of the main session you started counts as long from (seconds)",
      placeholder: String(DEFAULT_TURN_SECONDS),
    },
    {
      kind: "input",
      key: USAGE,
      label: "A usage limit is near from (percent)",
      placeholder: String(DEFAULT_USAGE_PERCENT),
    },
    {
      kind: "button",
      label: "Save the numbers",
      tone: "good",
      run: async (values) => {
        const saved = await api.call<NotificationsInfo>("POST", "/notifications", {
          turnSeconds: whole(values[TURN], "a number of seconds", TURN_SECONDS_RANGE),
          usagePercent: whole(values[USAGE], "a percentage", USAGE_PERCENT_RANGE),
        } satisfies NotificationsRequest);
        return {
          replace: notificationsFrom(api, saved, { text: "The numbers are saved.", tone: "good" }),
        };
      },
    },
    {
      kind: "button",
      label: "Send a test",
      hint: "one notification through every way that is on",
      run: async () => {
        const result = await api.call<NotificationsTestResult>("POST", "/notifications/test");
        return { replace: { ...notificationsFrom(api, info, testLine(result)), values: {} } };
      },
    },
    {
      kind: "button",
      label: "Back to defaults",
      run: async () => {
        const saved = await api.call<NotificationsInfo>("POST", "/notifications", {
          reset: true,
        } satisfies NotificationsRequest);
        return {
          replace: notificationsFrom(api, saved, { text: "Back to the defaults.", tone: "good" }),
        };
      },
    },
    close,
  );
  return rows;
}

function notificationsFrom(
  api: WizardApi,
  info: NotificationsInfo,
  said?: { text: string; tone: Tone },
): Screen {
  const flag = (on: boolean) => (on ? ON : OFF);
  return {
    title: "Notifications",
    rows: notificationRows(api, info, said),
    values: {
      ...Object.fromEntries(
        NOTIFY_CHANNELS.map(({ key }) => [channelKey(key), flag(info.channels[key])]),
      ),
      ...Object.fromEntries(NOTIFY_KINDS.map(({ key }) => [eventKey(key), flag(info.events[key])])),
      [HIDE]: flag(info.hideText),
      [TURN]: String(info.turnSeconds),
      [USAGE]: String(info.usagePercent),
      [SOUND]: info.soundName,
    },
  };
}

/** Which of the workspace's own notifications are sent, and how. */
export async function notificationsScreen(api: WizardApi): Promise<Screen> {
  return notificationsFrom(api, await api.call<NotificationsInfo>("GET", "/notifications"));
}

const back: Row = { kind: "button", label: "Back", run: () => ({ back: true }) };

/** Asks before the main session's conversation is ended for a new one. */
function freshMainScreen(api: WizardApi, on: boolean): Screen {
  return {
    title: "Start the main session over?",
    rows: [
      {
        kind: "note",
        tone: "attention",
        text: "This ends the main session's conversation. It starts a new one in the same pane,\nwithout what was said so far, and whatever it is doing right now is interrupted.\nThe agents that run are not touched and keep the mode they have.",
      },
      {
        kind: "button",
        label: "Start it over now",
        run: async () => {
          await api.call("POST", "/main/fresh");
          return {
            to: {
              title: `Code Mode: ${on ? "on" : "off"}`,
              rows: [
                {
                  kind: "note",
                  text: `The main session was started over with a new conversation, ${on ? "in Code Mode" : "without Code Mode"}.`,
                },
                close,
              ],
            },
          };
        },
      },
      back,
    ],
  };
}

function codeModeFrom(api: WizardApi, info: CodeModeInfo, saved?: string): Screen {
  const send = async (request: CodeModeRequest, said: string): Promise<Outcome> => {
    const next = await api.call<CodeModeInfo>("POST", "/main/code-mode", request);
    return { replace: codeModeFrom(api, next, said) };
  };
  const rows: Row[] = [
    {
      kind: "note",
      text: "In the Claude command's experimental Code Mode a session writes scripts that call its\ntools, so many calls take one request. It pays where a session would make many calls of\nits own; compare with `dwa cost --by profile`.",
    },
  ];
  if (saved) rows.push({ kind: "note", tone: "good", text: saved });
  if (info.profile) {
    rows.push({
      kind: "note",
      tone: "attention",
      text: `The profile "${info.profile}" sets code_mode itself, which wins over this switch.\nChange it in config.toml ([profiles.${info.profile}]).`,
    });
  } else if (info.project) {
    rows.push({
      kind: "note",
      tone: "attention",
      text: "The project's .dwa/config.toml sets this ([main] code_mode), which wins over your\npersonal setting. Change it there.",
    });
  } else {
    rows.push(
      {
        kind: "note",
        text: info.on
          ? "The setting is yours, for every project ([main] code_mode in your personal config.toml)."
          : "The setting is yours, for every project ([main] code_mode in your personal config.toml).\nThe Claude command asks once to confirm Code Mode: start it by hand with\nCLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1 before you turn this on.",
      },
      {
        kind: "button",
        label: info.on ? "Turn Code Mode off" : "Turn Code Mode on",
        tone: "good",
        run: () =>
          send(
            { on: !info.on },
            `Saved in your personal config. No session was restarted: a conversation keeps the mode\nit began in. The agents started from now on run ${info.on ? "without" : "in"} Code Mode.`,
          ),
      },
    );
  }
  if (info.on) {
    rows.push(
      {
        kind: "note",
        text: info.auto
          ? "Agents in Code Mode run in the auto permission mode, whatever their role says: a\npermission prompt holds up a whole script. The main session keeps its own mode."
          : 'Agents in Code Mode keep the permission mode of their role. A permission prompt holds\nup a whole script, and a "No" ends it.',
      },
      {
        kind: "button",
        label: info.auto
          ? "Let agents keep their roles' permission modes"
          : "Run agents in auto mode",
        run: () =>
          send(
            { auto: !info.auto },
            "Saved in your personal config. It holds for the agents started from now on.",
          ),
      },
    );
  }
  if (info.main !== undefined && info.main !== info.on) {
    rows.push(
      {
        kind: "note",
        tone: "attention",
        text: `The main session runs ${info.main ? "in" : "without"} Code Mode and keeps that for as long as its conversation\nlasts. It takes the new mode with a new conversation.`,
      },
      {
        kind: "button",
        label: "Start the main session over…",
        run: () => ({ to: freshMainScreen(api, info.on) }),
      },
    );
  }
  rows.push(close);
  return { title: `Code Mode: ${info.on ? "on" : "off"}`, rows };
}

/** Whether the workspace's sessions run in the Claude command's Code Mode. */
export async function codeModeScreen(api: WizardApi): Promise<Screen> {
  return codeModeFrom(api, await api.call<CodeModeInfo>("GET", "/main/code-mode"));
}

/** The settings of the workspace: one door to the screens that hold them. */
export function settingsScreen(api: WizardApi): Screen {
  return {
    title: `${APP_NAME} settings`,
    rows: [
      {
        kind: "button",
        label: "Notifications…",
        hint: "what you are told about outside the window, and how",
        run: async () => ({ to: await notificationsScreen(api) }),
      },
      {
        kind: "button",
        label: "Leader mode…",
        hint: "whether the main session hands work to agents",
        run: async () => ({ to: await leaderScreen(api) }),
      },
      {
        kind: "button",
        label: "Code Mode…",
        hint: "whether sessions write scripts that call their tools (experimental)",
        run: async () => ({ to: await codeModeScreen(api) }),
      },
      {
        kind: "button",
        label: "Cost limits…",
        hint: "amounts at which you are warned about what was spent",
        run: async () => ({ to: await limitsScreen(api) }),
      },
      {
        kind: "button",
        label: "Logo effects…",
        hint: "when the logo moves",
        run: async () => ({ to: await logoScreen(api) }),
      },
      close,
    ],
  };
}
