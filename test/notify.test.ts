import { describe, expect, test } from "bun:test";
import { feedEvent, NOTIFY_SETTLE_MS, Notifier } from "../src/daemon/notify.ts";
import { mergeConfig, parseConfig } from "../src/shared/config.ts";
import {
  bannerArgv,
  clean,
  type NotificationsTable,
  type NotifyEvent,
  notifierArgv,
  notifyKeys,
  notifySettings,
  notifyText,
  soundArgv,
  soundProblem,
  terminalBundle,
  terminalSequence,
  turnTold,
  unavailableChannels,
  usageCrossed,
} from "../src/shared/notify.ts";

describe("notification settings", () => {
  test("a key that is absent means the default", () => {
    const settings = notifySettings(undefined);
    expect(settings.channels).toEqual({
      banner: true,
      terminal: false,
      terminal_notifier: false,
      sound: false,
    });
    expect(settings.events.question).toBe(true);
    expect(settings.events.main_turn).toBe(true);
    expect(settings.events.usage_near).toBe(true);
    expect(settings.events.message).toBe(false);
    expect(settings.events.agent_turn).toBe(false);
    expect(settings.events.cost_limit).toBe(false);
    expect([settings.hideText, settings.turnSeconds, settings.usagePercent]).toEqual([
      false,
      30,
      90,
    ]);
    expect(settings.soundName).toBe("Glass");
  });

  test("the sound is a system sound's name or a file's path, and only that", () => {
    const settings = notifySettings({ sound_name: "Ping" });
    expect(settings.soundName).toBe("Ping");
    expect(notifyKeys(settings).sound_name).toBe("Ping");
    expect(notifyKeys(notifySettings({ sound_name: "Glass" })).sound_name).toBeNull();
    for (const sound of ["Ping", "My Sound_2", "/tmp/a b.wav", "~/Sounds/done.mp3"]) {
      expect(soundProblem(sound)).toBeNull();
    }
    for (const sound of ["", "-v", "../etc/x", "a/b", "~root/x", "Ping\n", 5, undefined]) {
      expect(soundProblem(sound)).toContain("system sound");
    }
    expect(soundArgv("Ping", "/Users/u")).toEqual(["afplay", "/System/Library/Sounds/Ping.aiff"]);
    expect(soundArgv("/tmp/a b.wav", "/Users/u")).toEqual(["afplay", "/tmp/a b.wav"]);
    expect(soundArgv("~/Sounds/done.mp3", "/Users/u")).toEqual([
      "afplay",
      "/Users/u/Sounds/done.mp3",
    ]);
    // What is no sound never reaches the player.
    expect(soundArgv("-v", "/Users/u")).toEqual(["afplay", "/System/Library/Sounds/Glass.aiff"]);
    expect(parseConfig('[notifications]\nsound_name = "Ping"\n', "user").notifications).toEqual({
      sound_name: "Ping",
    });
    expect(() => parseConfig('[notifications]\nsound_name = "-v"\n', "user")).toThrow();
  });

  test("the table is laid over the defaults, and only what differs is written", () => {
    const table: NotificationsTable = { sound: true, question: false, turn_seconds: 5 };
    const settings = notifySettings(table);
    expect(settings.channels.sound).toBe(true);
    expect(settings.events.question).toBe(false);
    const keys = notifyKeys(settings);
    expect(Object.fromEntries(Object.entries(keys).filter(([, value]) => value !== null))).toEqual({
      sound: true,
      question: false,
      turn_seconds: 5,
    });
    expect(keys.banner).toBeNull();
  });

  test("the config takes the table from the personal file only", () => {
    const user = parseConfig("[notifications]\nsound = true\nusage_percent = 80\n", "user");
    const project = parseConfig("[notifications]\nbanner = false\n", "project");
    const merged = mergeConfig(user, project);
    expect(merged.notifications).toEqual({ sound: true, usage_percent: 80 });
    expect(merged.projectNotifications).toBe(true);
    expect(mergeConfig(user, parseConfig("", "project")).projectNotifications).toBeUndefined();
    expect(() => parseConfig("[notifications]\nbell = true\n", "user")).toThrow();
    expect(() => parseConfig("[notifications]\nusage_percent = 10\n", "user")).toThrow();
  });

  test("the native channels are macOS only", () => {
    expect(unavailableChannels("darwin", true)).toEqual({});
    expect(Object.keys(unavailableChannels("darwin", false))).toEqual(["terminal_notifier"]);
    expect(Object.keys(unavailableChannels("linux", true)).sort()).toEqual([
      "banner",
      "sound",
      "terminal_notifier",
    ]);
  });
});

describe("the text of a notification", () => {
  const shown = { hideText: false };

  test("one event names its session and says its text", () => {
    const text = notifyText(
      "question",
      [{ kind: "question", session: "reviewer", text: "Which branch?" }],
      shown,
      "shop",
    );
    expect(text).toEqual({ title: "dwa · shop · reviewer", body: "Which branch?" });
  });

  test("hidden text leaves who and what kind", () => {
    const text = notifyText(
      "question",
      [{ kind: "question", session: "reviewer", text: "Which branch?" }],
      { hideText: true },
      "shop",
    );
    expect(text).toEqual({ title: "dwa · shop · reviewer", body: "Asks you a question" });
  });

  test("several of a kind are one text", () => {
    const events: NotifyEvent[] = ["a", "b", "c"].map((session) => ({
      kind: "input_needed",
      session,
      text: "permission: Bash",
    }));
    expect(notifyText("input_needed", events, shown, "shop")).toEqual({
      title: "dwa · shop",
      body: "3 sessions wait for you: a, b, c",
    });
    expect(notifyText("input_needed", events, { hideText: true }, "shop").body).toBe(
      "3 sessions wait for you",
    );
  });

  test("control characters never get through, and a long text is cut", () => {
    expect(clean("a\u001b]9;evil\u0007b\nc\u009cd")).toBe("a ]9;evil b c d");
    expect(clean("x".repeat(300))).toHaveLength(120);
    const text = notifyText(
      "main_turn",
      [{ kind: "main_turn", session: "main", text: "done\u001b[31m\u0007" }],
      shown,
      "shop",
    );
    expect(text.body).toBe("done [31m");
  });
});

describe("what a channel is given", () => {
  const text = { title: "dwa · shop", body: '"; do shell script "x' };

  test("the banner's texts are arguments, never script", () => {
    const argv = bannerArgv(text);
    expect(argv[0]).toBe("osascript");
    expect(argv.slice(-2)).toEqual([text.title, text.body]);
    expect(argv.slice(0, -2).join(" ")).not.toContain("shell");
  });

  test("terminal-notifier gets a group, the terminal to bring forward, and guarded values", () => {
    const argv = notifierArgv(
      "/bin/tn",
      { title: "dwa", body: "-rf" },
      "dwa:shop:question",
      "com.x",
    );
    expect(argv).toEqual([
      "/bin/tn",
      "-title",
      "dwa",
      "-message",
      "\\-rf",
      "-group",
      "dwa:shop:question",
      "-activate",
      "com.x",
    ]);
    expect(notifierArgv("/bin/tn", text, "g", undefined)).not.toContain("-activate");
    expect(terminalBundle({ __CFBundleIdentifier: "com.y", TERM_PROGRAM: "ghostty" })).toBe(
      "com.y",
    );
    expect(terminalBundle({ TERM_PROGRAM: "ghostty" })).toBe("com.mitchellh.ghostty");
    expect(terminalBundle({ TERM_PROGRAM: "unknown" })).toBeUndefined();
  });

  test("the escape sequence follows the terminal and cannot be ended from inside", () => {
    const plain = { title: "dwa · shop; x", body: "hello\u0007\u001b]0;evil" };
    expect(terminalSequence("xterm-256color", plain)).toBe(
      "\u001b]9;dwa · shop, x: hello ]0;evil\u0007",
    );
    expect(terminalSequence("xterm-ghostty", plain)).toBe(
      "\u001b]777;notify;dwa · shop, x;hello ]0;evil\u0007",
    );
    expect(terminalSequence("xterm-kitty", plain)).toContain("\u001b]99;i=1:d=1:p=body;hello");
  });
});

describe("when the main session's turn end is told", () => {
  test("a turn nobody typed, one the workspace typed, or a long one", () => {
    expect(turnTold(undefined, 100_000, 30)).toBe(true);
    expect(turnTold({ at: 99_000, typed: true }, 100_000, 30)).toBe(true);
    expect(turnTold({ at: 99_000, typed: false }, 100_000, 30)).toBe(false);
    expect(turnTold({ at: 60_000, typed: false }, 100_000, 30)).toBe(true);
  });
});

describe("when the use of a window is told", () => {
  test("once per window, and again in the next", () => {
    const first = usageCrossed({ usedPercent: 91, resetsAt: 5000 }, 90, undefined);
    expect(first).toEqual({ tell: true, told: 5000 });
    expect(usageCrossed({ usedPercent: 95, resetsAt: 5030 }, 90, first.told).tell).toBe(false);
    expect(usageCrossed({ usedPercent: 10, resetsAt: 9000 }, 90, first.told)).toEqual({
      tell: false,
      told: 5000,
    });
    expect(usageCrossed({ usedPercent: 92, resetsAt: 9000 }, 90, first.told)).toEqual({
      tell: true,
      told: 9000,
    });
  });

  test("a window without a reset time is over when its use has dropped", () => {
    const first = usageCrossed({ usedPercent: 91, resetsAt: null }, 90, undefined);
    expect(first).toEqual({ tell: true, told: 0 });
    expect(usageCrossed({ usedPercent: 93, resetsAt: null }, 90, 0).tell).toBe(false);
    expect(usageCrossed({ usedPercent: 93, resetsAt: 7000 }, 90, 0)).toEqual({
      tell: false,
      told: 7000,
    });
    expect(usageCrossed({ usedPercent: 3, resetsAt: null }, 90, 0).told).toBeUndefined();
  });
});

describe("the notification a feed item stands for", () => {
  test("what is for the user, and nothing else", () => {
    expect(
      feedEvent({
        kind: "question",
        agentId: "a1",
        agentName: "reviewer",
        refId: null,
        body: "Which branch?\n\nSuggested answers: a | b",
        data: { questionId: 4 },
      }),
    ).toEqual({ kind: "question", session: "reviewer", text: "Which branch?", key: "question:4" });
    expect(feedEvent({ kind: "question", agentId: "a1", refId: "a2", body: "x" })).toBeNull();
    expect(
      feedEvent({ kind: "finish", agentId: "a1", agentName: "w", refId: null, body: "done" })?.kind,
    ).toBe("agent_result");
    expect(feedEvent({ kind: "finish", agentId: "a1", refId: "main", body: "done" })).toBeNull();
    // A message the workspace or the workflow engine sends has its own event.
    expect(feedEvent({ kind: "message", agentId: null, refId: null, body: "x" })).toBeNull();
    expect(feedEvent({ kind: "message", agentId: "a1", refId: null, body: "x" })?.kind).toBe(
      "message",
    );
  });

  test("a run's end, a fix that waits, and the limits", () => {
    expect(
      feedEvent({ kind: "step", title: "build #3 failed", data: { runId: 3, state: "failed" } }),
    ).toEqual({ kind: "workflow_ended", text: "build #3 failed", key: "run:3" });
    expect(feedEvent({ kind: "step", title: "build #3 started", data: { runId: 3 } })).toBeNull();
    expect(
      feedEvent({ kind: "step", data: { runId: 3, stepId: "a", attempt: 1, state: "done" } }),
    ).toBeNull();
    expect(feedEvent({ kind: "selfheal", data: { proposal: 1, waits: true } })?.kind).toBe(
      "fix_waiting",
    );
    expect(feedEvent({ kind: "selfheal", data: { proposal: 1 } })).toBeNull();
    expect(feedEvent({ kind: "lifecycle", data: { costLimit: 5 } })?.kind).toBe("cost_limit");
    expect(feedEvent({ kind: "lifecycle", data: { usageWindow: "fiveHour" } })?.kind).toBe(
      "usage_near",
    );
    expect(feedEvent({ kind: "lifecycle", title: "stopped" })).toBeNull();
    expect(feedEvent({ kind: "recap", body: "x" })).toBeNull();
  });
});

/** A notifier whose timers, commands and terminals a test runs by hand. */
function setup(
  table: NotificationsTable = {},
  options: { platform?: string; notifier?: boolean; fail?: string[]; clients?: string } = {},
) {
  const timers: { run: () => void; ms: number }[] = [];
  const runs: string[][] = [];
  const written: { path: string; data: string }[] = [];
  const notifier = new Notifier({
    settings: async () => notifySettings(table),
    project: "shop",
    env: { TERM_PROGRAM: "ghostty" },
    tmux: async () => options.clients ?? "",
    spawn: async (argv) => {
      runs.push(argv);
      if (options.fail?.includes(argv[0] ?? "")) throw new Error("it failed");
    },
    writeTty: (path, data) => void written.push({ path, data }),
    which: () => (options.notifier ? "/bin/terminal-notifier" : null),
    platform: options.platform ?? "darwin",
    schedule: (run, ms) => timers.push({ run, ms }),
    now: () => 10_000,
  });
  const fire = async () => {
    for (const timer of timers.splice(0)) timer.run();
    for (let turn = 0; turn < 20; turn++) await Bun.sleep(0);
  };
  return { notifier, timers, runs, written, fire };
}

describe("the notifier", () => {
  test("a burst of one kind is one banner, sent after a moment", async () => {
    const { notifier, timers, runs, fire } = setup();
    for (const session of ["a", "b", "c"]) {
      notifier.notify({ kind: "input_needed", session, key: session });
    }
    // The same session said twice is one.
    notifier.notify({ kind: "input_needed", session: "a", key: "a" });
    notifier.notify({ kind: "question", session: "a", text: "Which?" });
    expect(timers.map((timer) => timer.ms)).toEqual([NOTIFY_SETTLE_MS]);
    expect(runs).toHaveLength(0);
    await fire();
    expect(runs.map((argv) => argv.at(-1))).toEqual(["3 sessions wait for you: a, b, c", "Which?"]);
    expect(runs.every((argv) => argv[0] === "osascript")).toBe(true);
  });

  test("a kind that is switched off is not sent, and the sound plays once", async () => {
    const { notifier, runs, fire } = setup({ sound: true, agent_turn: false });
    notifier.notify({ kind: "agent_turn", session: "a" });
    await fire();
    expect(runs).toHaveLength(0);
    notifier.notify({ kind: "question", session: "a" });
    notifier.notify({ kind: "turn_failed", session: "b" });
    await fire();
    expect(runs.map((argv) => argv[0])).toEqual(["osascript", "osascript", "afplay"]);
    expect(runs.at(-1)).toEqual(["afplay", "/System/Library/Sounds/Glass.aiff"]);
  });

  test("the sound that plays is the one the settings name", async () => {
    const { notifier, runs, fire } = setup({ sound: true, banner: false, sound_name: "Ping" });
    notifier.notify({ kind: "question", session: "a" });
    await fire();
    expect(runs).toEqual([["afplay", "/System/Library/Sounds/Ping.aiff"]]);
  });

  test("terminal-notifier takes the banner's place, and the banner stands in when it fails", async () => {
    const works = setup({ terminal_notifier: true }, { notifier: true });
    works.notifier.notify({ kind: "question", session: "a" });
    await works.fire();
    expect(works.runs.map((argv) => argv[0])).toEqual(["/bin/terminal-notifier"]);
    expect(works.runs[0]).toContain("com.mitchellh.ghostty");

    const fails = setup(
      { terminal_notifier: true, banner: false },
      { notifier: true, fail: ["/bin/terminal-notifier"] },
    );
    fails.notifier.notify({ kind: "question", session: "a" });
    await fails.fire();
    expect(fails.runs.map((argv) => argv[0])).toEqual(["/bin/terminal-notifier", "osascript"]);

    const missing = setup({ terminal_notifier: true, banner: false });
    missing.notifier.notify({ kind: "question", session: "a" });
    await missing.fire();
    expect(missing.runs.map((argv) => argv[0])).toEqual(["osascript"]);
  });

  test("the terminal channel writes to every attached terminal in its own dialect", async () => {
    const { notifier, runs, written, fire } = setup(
      { terminal: true, banner: false },
      { clients: "/dev/ttys001\txterm-ghostty\n/dev/ttys002\txterm-256color\nnot-a-tty\tx" },
    );
    notifier.notify({ kind: "question", session: "a", text: "Which?" });
    await fire();
    expect(runs).toHaveLength(0);
    expect(written.map((entry) => entry.path)).toEqual(["/dev/ttys001", "/dev/ttys002"]);
    expect(written[0]?.data).toStartWith("\u001b]777;notify;");
    expect(written[1]?.data).toStartWith("\u001b]9;");
  });

  test("off macOS only the terminal channel does anything", async () => {
    const { notifier, runs, written, fire } = setup(
      { terminal: true, sound: true },
      { platform: "linux", clients: "/dev/pts/3\txterm" },
    );
    expect(Object.keys(notifier.unavailable()).sort()).toEqual([
      "banner",
      "sound",
      "terminal_notifier",
    ]);
    notifier.notify({ kind: "question", session: "a" });
    await fire();
    expect(runs).toHaveLength(0);
    expect(written).toHaveLength(1);
  });

  test("a test says how each channel went, at once", async () => {
    const { notifier, timers } = setup(
      { terminal: true, sound: true },
      { fail: ["afplay"], clients: "" },
    );
    const result = await notifier.test();
    expect(timers).toHaveLength(0);
    expect(result.sent).toEqual(["banner"]);
    expect(result.failed).toEqual([
      { channel: "terminal", error: "no terminal is attached" },
      { channel: "sound", error: "it failed" },
    ]);
  });

  test("settings that cannot be read mean the defaults, and nothing is thrown", async () => {
    const timers: (() => void)[] = [];
    const runs: string[][] = [];
    const notifier = new Notifier({
      settings: async () => {
        throw new Error("bad config");
      },
      project: "shop",
      env: {},
      tmux: async () => "",
      spawn: async (argv) => void runs.push(argv),
      which: () => null,
      platform: "darwin",
      schedule: (run) => timers.push(run),
    });
    notifier.notify({ kind: "question", session: "a" });
    notifier.notify({ kind: "message", session: "a" });
    for (const run of timers.splice(0)) run();
    for (let turn = 0; turn < 20; turn++) await Bun.sleep(0);
    expect(runs).toHaveLength(1);
  });
});
