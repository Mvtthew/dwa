// The settings of the workspace itself, as wizard screens: the page of notifications, and the
// way to the settings that have a screen of their own. Pure data: no terminal code.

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
