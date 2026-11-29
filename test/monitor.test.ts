import { describe, expect, test } from "bun:test";
import { crossedLimit, sortedLimits } from "../src/daemon/activity.ts";
import { MONITOR_GAP_MS, MONITOR_SETTLE_MS, Monitor } from "../src/daemon/monitor.ts";
import { mergeConfig, parseConfig } from "../src/shared/config.ts";
import { costLine } from "../src/ui/model.ts";
import { parseLimits } from "../src/ui/tool-screens.ts";

/** A monitor whose timers and command a test runs by hand. */
function setup(command: string | null = "notify") {
  const timers: { run: () => void; ms: number }[] = [];
  const runs: { command: string; event: string | undefined; end: () => void }[] = [];
  let now = 10_000;
  const monitor = new Monitor({
    command: async () => command ?? undefined,
    env: { DWA_PROJECT: "/project" },
    spawn: (text, env) =>
      new Promise<void>((resolve) => {
        runs.push({ command: text, event: env.DWA_EVENT, end: resolve });
      }),
    schedule: (run, ms) => timers.push({ run, ms }),
    now: () => now,
  });
  /** Runs the timers that are due and lets what they started get going. */
  const fire = async () => {
    for (const timer of timers.splice(0)) timer.run();
    await Bun.sleep(0);
  };
  const settle = () => Bun.sleep(0);
  return { monitor, timers, runs, fire, settle, pass: (ms: number) => (now += ms) };
}

describe("the monitor command", () => {
  test("a burst of changes is one run that names each once", async () => {
    const { monitor, timers, runs, fire } = setup();
    monitor.poke("spawn");
    monitor.poke("activity");
    monitor.poke("spawn");
    expect(timers.map((timer) => timer.ms)).toEqual([MONITOR_SETTLE_MS]);
    expect(runs).toHaveLength(0);
    await fire();
    expect(runs.map((run) => [run.command, run.event])).toEqual([["notify", "spawn,activity"]]);
  });

  test("runs one at a time and again for what changed meanwhile, not sooner than the gap", async () => {
    const { monitor, timers, runs, fire, settle, pass } = setup();
    monitor.poke("spawn");
    await fire();
    monitor.poke("question");
    monitor.poke("finish");
    // Nothing is planned while the command runs.
    expect(timers).toHaveLength(0);
    pass(300);
    runs[0]?.end();
    await settle();
    expect(timers.map((timer) => timer.ms)).toEqual([MONITOR_GAP_MS - 300]);
    await fire();
    expect(runs.map((run) => run.event)).toEqual(["spawn", "question,finish"]);
    runs[1]?.end();
    await settle();
    expect(timers).toHaveLength(0);
  });

  test("without a command nothing runs, and a command that fails is not passed on", async () => {
    const none = setup(null);
    none.monitor.poke("spawn");
    await none.fire();
    expect(none.runs).toHaveLength(0);

    const timers: (() => void)[] = [];
    const monitor = new Monitor({
      command: async () => "broken",
      env: {},
      spawn: async () => {
        throw new Error("no such command");
      },
      schedule: (run) => timers.push(run),
    });
    monitor.poke("spawn");
    for (const run of timers.splice(0)) run();
    await Bun.sleep(0);
    // The next change is still acted on.
    monitor.poke("stop");
    expect(timers).toHaveLength(1);
  });

  test("the last run of a daemon that stops is waited for", async () => {
    const { monitor, runs } = setup();
    const done = monitor.last("down");
    await Bun.sleep(0);
    expect(runs.map((run) => run.event)).toEqual(["down"]);
    runs[0]?.end();
    await done;
  });

  test("only the personal config names the command", () => {
    const personal = parseConfig('[monitor]\ncommand = "mine"\n', "personal");
    const project = parseConfig('[monitor]\ncommand = "theirs"\n', "project");
    const empty = parseConfig("", "empty");
    expect(mergeConfig(personal, project).monitor).toEqual({ command: "mine" });
    expect(mergeConfig(personal, project).projectMonitor).toBe(true);
    expect(mergeConfig(empty, project).monitor).toBeUndefined();
    expect(mergeConfig(personal, empty).projectMonitor).toBeUndefined();
  });
});

describe("limits on cost", () => {
  test("the highest limit reached is the one that counts", () => {
    expect(crossedLimit(0.5, [1, 2, 5])).toBeNull();
    expect(crossedLimit(1, [1, 2, 5])).toBe(1);
    expect(crossedLimit(4.99, [5, 2, 1])).toBe(2);
    expect(crossedLimit(9, [])).toBeNull();
  });

  test("limits are used sorted and without repeats", () => {
    expect(sortedLimits([10, 2.5, 10])).toEqual([2.5, 10]);
    expect(sortedLimits(undefined)).toEqual([]);
  });

  test("the cost is shown against the next limit, and against the highest once all are passed", () => {
    expect(costLine(undefined)).toBeNull();
    expect(costLine({ totalUsd: 3.416 })).toEqual({ text: "$3.42", passed: false, percent: null });
    expect(costLine({ totalUsd: 2.5, limits: [5, 10], crossed: null })).toEqual({
      text: "$2.50 / $5",
      passed: false,
      percent: 50,
    });
    expect(costLine({ totalUsd: 6, limits: [5, 10], crossed: 5 })).toMatchObject({
      text: "$6.00 / $10",
      passed: true,
    });
    expect(costLine({ totalUsd: 12, limits: [5, 10.5], crossed: 10.5 })).toEqual({
      text: "$12.00 > $10.50",
      passed: true,
      percent: 100,
    });
  });

  test("the popup reads amounts apart by commas or spaces", () => {
    expect(parseLimits("5, 10 $25")).toEqual([5, 10, 25]);
    expect(parseLimits("  ")).toEqual([]);
    expect(() => parseLimits("5, ten")).toThrow('"ten" is not an amount');
    expect(() => parseLimits("-1")).toThrow("not an amount");
  });

  test("the config takes amounts above zero only", () => {
    expect(parseConfig("[main]\ncost_limits = [5, 10.5]\n", "c").main.cost_limits).toEqual([
      5, 10.5,
    ]);
    expect(() => parseConfig("[main]\ncost_limits = [0]\n", "c")).toThrow();
    expect(() => parseConfig('[main]\ncost_limits = ["5"]\n', "c")).toThrow();
  });
});
