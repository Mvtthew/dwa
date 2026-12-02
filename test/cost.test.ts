import { describe, expect, test } from "bun:test";
import { type AgentRow, Store } from "../src/daemon/db.ts";
import { type CostRow, formatCosts, summarizeCosts } from "../src/shared/cost.ts";

const MINUTE = 60_000;

function row(id: string, values: Partial<CostRow> = {}): CostRow {
  return {
    id,
    name: id,
    role: "developer",
    kind: "agent",
    profile: "default",
    model: "sonnet",
    effort: "medium",
    spentUsd: 1,
    createdAt: 0,
    endedAt: MINUTE,
    spawnedBy: null,
    turns: 0,
    turnMs: 0,
    ...values,
  };
}

const ROWS: CostRow[] = [
  row("main", { kind: "main", role: null, model: "opus", spentUsd: 3, endedAt: null }),
  row("lead", { role: "lead", model: "opus", spentUsd: 4, spawnedBy: "main" }),
  row("a", { spentUsd: 0.5, spawnedBy: "lead", endedAt: 2 * MINUTE, contextPeak: 120_400 }),
  row("b", { spentUsd: 1.5, spawnedBy: "lead", effort: "high", endedAt: 4 * MINUTE }),
  row("c", { spentUsd: null, spawnedBy: "main", endedAt: 9 * MINUTE }),
  row("alone", { role: "runner", model: "haiku", effort: "low", spentUsd: 0 }),
];

describe("the cost report", () => {
  test("sums and medians per role, the dearest first, and counts what has no cost", () => {
    const summary = summarizeCosts(ROWS, "role", 10 * MINUTE);
    expect(summary.lines.map((line) => line.key)).toEqual(["lead", "main", "developer", "runner"]);
    expect(summary.lines[2]).toEqual({
      key: "developer",
      detail: "sonnet",
      sessions: 3,
      unknown: 1,
      totalUsd: 2,
      medianUsd: 1,
      totalMs: 15 * MINUTE,
      medianMs: 4 * MINUTE,
      medianContext: 120_400,
      maxContext: 120_400,
      turns: 0,
      turnMs: 0,
      usdPerTurn: null,
    });
    expect(summary).toMatchObject({ sessions: 6, unknown: 1, totalUsd: 9 });
  });

  test("a session that still runs has run until now", () => {
    const main = summarizeCosts(ROWS, "role", 10 * MINUTE).lines[1];
    expect(main?.totalMs).toBe(10 * MINUTE);
  });

  test("groups by model and by effort", () => {
    const by = (grouping: "model" | "effort") =>
      Object.fromEntries(
        summarizeCosts(ROWS, grouping, 0).lines.map((line) => [line.key, line.totalUsd]),
      );
    expect(by("model")).toEqual({ opus: 7, sonnet: 2, haiku: 0 });
    expect(by("effort")).toEqual({ medium: 7.5, high: 1.5, low: 0 });
  });

  test("groups by profile, with the turns, their time and what a turn cost", () => {
    const rows = [
      row("p1", { spentUsd: 1, turns: 4, turnMs: 80_000 }),
      row("p2", { spentUsd: 3, turns: 6, turnMs: 220_000 }),
      // Without a cost, and from before turns were counted: neither is in the cost of a turn.
      row("p3", { spentUsd: null, turns: 2, turnMs: 10_000 }),
      row("p4", { spentUsd: 5 }),
      row("c1", { profile: "codemode", spentUsd: 0.5, turns: 2, turnMs: 400_000 }),
    ];
    const summary = summarizeCosts(rows, "profile", 0);
    expect(summary.lines.map((line) => line.key)).toEqual(["default", "codemode"]);
    expect(summary.lines[0]).toMatchObject({ turns: 12, turnMs: 310_000, usdPerTurn: 0.4 });
    expect(summary.lines[1]).toMatchObject({ turns: 2, turnMs: 400_000, usdPerTurn: 0.25 });
    const lines = formatCosts(summary).split("\n");
    expect(lines[1]).toMatch(/^default\s.*\s12\s+26s\s+\$0\.400$/);
    expect(lines[2]).toMatch(/^codemode\s.*\s2\s+3\.3m\s+\$0\.250$/);
  });

  test("a task is a session nobody started with everything under it, however deep", () => {
    const summary = summarizeCosts(ROWS, "task", 0);
    expect(summary.lines.map((line) => [line.sessions, line.totalUsd])).toEqual([
      [5, 9],
      [1, 0],
    ]);
    expect(summary.lines[0]?.key.startsWith("main ")).toBe(true);
  });

  test("a starter outside the rows, or a loop, ends the walk", () => {
    const rows = [
      row("x", { spawnedBy: "gone" }),
      row("y", { spawnedBy: "z" }),
      row("z", { spawnedBy: "y" }),
    ];
    expect(summarizeCosts(rows, "task", 0).sessions).toBe(3);
  });

  test("prints a table, and says how many sessions have no recorded cost", () => {
    const text = formatCosts(summarizeCosts(ROWS, "role", 10 * MINUTE));
    const lines = text.split("\n");
    expect(lines[0]).toMatch(
      /^role\s+model\s+sessions\s+cost\s+median\s+time\s+median\s+context\s+max\s+turns\s+per turn\s+\$\/turn$/,
    );
    expect(lines[3]).toMatch(
      /^developer\s+sonnet\s+3 \(1 no cost\)\s+\$2\.00\s+\$1\.00\s+15\.0m\s+4\.0m\s+120k\s+120k\s+0\s+-\s+-$/,
    );
    expect(text).toContain("1 of 6 sessions have no recorded cost");
    expect(formatCosts(summarizeCosts([], "role", 0))).toBe("No sessions in that time.");
  });
});

describe("the store's cost rows", () => {
  const agent = (id: string, createdAt: number, kind: AgentRow["kind"] = "agent"): AgentRow => ({
    id,
    kind,
    name: id,
    role: kind === "main" ? null : "developer",
    profile: "default",
    sessionId: `s-${id}`,
    paneId: "%1",
    state: "running",
    task: null,
    createdAt,
    activity: "idle",
    detail: null,
    activitySince: createdAt,
    progress: null,
  });

  test("reads model and effort from the stored launch, spend, turns, end and starter", () => {
    const store = new Store(":memory:");
    store.insertAgent(agent("main", 100, "main"));
    store.insertAgent(agent("a", 200));
    store.insertAgent(agent("old", 50));
    store.setLaunch("a", JSON.stringify({ model: "sonnet", effort: "high" }));
    store.setSpawner("a", "main", false);
    store.setSpend("a", { base: 0.25, last: 1 });
    // The fullest it has been stays, whatever is reported after a compaction.
    store.raiseContextPeak("a", 90_000);
    store.raiseContextPeak("a", 40_000);
    store.addTurn("a", 1500);
    store.addTurn("a", 2500.4);
    store.markStopped("a", 900);
    expect(store.costRows(100)).toEqual([
      {
        id: "main",
        name: "main",
        role: null,
        kind: "main",
        profile: "default",
        model: null,
        effort: null,
        spentUsd: null,
        createdAt: 100,
        endedAt: null,
        spawnedBy: null,
        contextPeak: null,
        turns: 0,
        turnMs: 0,
      },
      {
        id: "a",
        name: "a",
        role: "developer",
        kind: "agent",
        profile: "default",
        model: "sonnet",
        effort: "high",
        spentUsd: 1.25,
        createdAt: 200,
        endedAt: 900,
        spawnedBy: "main",
        contextPeak: 90_000,
        turns: 2,
        turnMs: 4000,
      },
    ]);
    expect(store.costRows(0)).toHaveLength(3);
    store.close();
  });

  test("a run's spend is that of its steps' agents, and the ended agents are listed newest first", () => {
    const store = new Store(":memory:");
    store.insertAgent(agent("build", 100));
    store.insertAgent(agent("review", 200));
    store.insertAgent(agent("silent", 300));
    store.setSpend("build", { base: 1, last: 0.5 });
    store.setSpend("review", { base: 0, last: 0.25 });
    const run = store.addWorkflowRun(
      { name: "feature", definition: "{}", input: "", startedBy: "user", createdAt: 100 },
      ["build", "review", "idle"],
    );
    for (const step of ["build", "review", "idle"]) store.startStep(run, step, 150);
    store.setStepAgent(run, "build", "build");
    store.setStepAgent(run, "review", "review");
    store.setStepAgent(run, "idle", "silent");
    // A second attempt by the same session counts that session once.
    store.addStepAttempt(run, "build", 2, { agentId: "build", now: 400 });
    const spend = store.runSpend(run).sort((a, b) => a.stepId.localeCompare(b.stepId));
    expect(spend).toEqual([
      { stepId: "build", agentId: "build", spentUsd: 1.5 },
      { stepId: "idle", agentId: "silent", spentUsd: null },
      { stepId: "review", agentId: "review", spentUsd: 0.25 },
    ]);

    store.markStopped("build", 500);
    store.markStopped("silent", 600);
    expect(store.endedAgents(0, 10).map((row) => [row.id, row.costUsd, row.endedAt])).toEqual([
      ["silent", null, 600],
      ["build", 1.5, 500],
    ]);
    expect(store.endedAgents(500, 10).map((row) => row.id)).toEqual(["silent"]);
    expect(store.endedAgents(0, 1).map((row) => row.id)).toEqual(["silent"]);

    store.finishWorkflowRun(run, "done", 700);
    expect(store.visibleWorkflowRuns(3).map((row) => row.id)).toEqual([run]);
    expect(store.visibleWorkflowRuns(3, 700).map((row) => row.id)).toEqual([run]);
    expect(store.visibleWorkflowRuns(3, 701)).toEqual([]);
    store.close();
  });

  test("an ended agent the user hid is out of the history, and nothing of it is deleted", () => {
    const store = new Store(":memory:");
    for (const [id, at] of [
      ["a", 100],
      ["b", 200],
      ["c", 300],
      ["live", 400],
    ] as const) {
      store.insertAgent(agent(id, at));
    }
    store.insertAgent(agent("main", 50, "main"));
    store.setSpend("a", { base: 1, last: 0.5 });
    store.setResultLine("a", "Done.");
    store.markStopped("a", 500);
    store.markStopped("b", 600);
    store.markStopped("c", 700);
    const listed = () => store.endedAgents(0, 10).map((row) => row.id);
    expect(listed()).toEqual(["c", "b", "a"]);

    store.hideEnded("b");
    expect(listed()).toEqual(["c", "a"]);
    // Again changes nothing, and the others keep their place, with a limit too.
    store.hideEnded("b");
    expect(listed()).toEqual(["c", "a"]);
    expect(store.endedAgents(0, 1).map((row) => row.id)).toEqual(["c"]);
    expect(store.endedAgents(500, 10).map((row) => row.id)).toEqual(["c"]);
    // The row is still there, with what it cost: the cost report counts it as before.
    expect(store.costRows(0).map((row) => row.id)).toContain("b");
    expect(store.endedAgent("b")).toMatchObject({ id: "b", endedAt: 600 });

    // Only an agent that has ended can be hidden: one that runs is listed when it ends.
    store.hideEnded("live");
    store.hideEnded("nobody");
    store.markStopped("live", 800);
    expect(listed()).toEqual(["live", "c", "a"]);
    store.hideEnded("a");
    store.hideEnded("c");
    store.hideEnded("live");
    expect(listed()).toEqual([]);
    expect(store.endedAgent("a")).toMatchObject({ name: "a", costUsd: 1.5, result: "Done." });
    store.close();
  });

  test("an ended agent is read with its task and the whole of what it reported", () => {
    const store = new Store(":memory:");
    const feed = (agentId: string, kind: string, body: string, at: number) =>
      store.addFeed({
        at,
        kind,
        agentId,
        agentName: agentId,
        refId: null,
        refName: null,
        title: body.split("\n")[0] ?? "",
        body,
        data: null,
      } as Parameters<Store["addFeed"]>[0]);
    store.insertAgent({ ...agent("dev", 100), task: "Fix the parser.\nThen run the tests." });
    store.insertAgent(agent("quiet", 110));
    store.insertAgent(agent("line", 120));
    store.insertAgent(agent("live", 130));
    store.insertAgent(agent("main", 50, "main"));
    store.setSpend("dev", { base: 2, last: 0.25 });
    store.setResultLine("dev", "Fixed.");
    feed("dev", "recap", "Reading the parser.", 150);
    feed("dev", "finish", "An earlier report.", 160);
    feed("dev", "finish", "Fixed.\nThe parser took a tab for a space.\nAll tests pass.", 170);
    feed("quiet", "finish", "Somebody else's report.", 180);
    feed("dev", "message", "A note after the report.", 190);
    store.setResultLine("line", "Only the first line is left.");
    for (const [id, at] of [
      ["dev", 500],
      ["line", 600],
      ["main", 700],
    ] as const) {
      store.markStopped(id, at);
    }

    // The newest report in the feed, whole; the list has its first line only.
    expect(store.endedAgent("dev")).toEqual({
      id: "dev",
      name: "dev",
      role: "developer",
      task: "Fix the parser.\nThen run the tests.",
      costUsd: 2.25,
      endedAt: 500,
      result: "Fixed.\nThe parser took a tab for a space.\nAll tests pass.",
    });
    expect(store.endedAgents(0, 10).find((row) => row.id === "dev")?.result).toBe("Fixed.");
    // The feed has dropped the item, or never had one: the line the row keeps.
    expect(store.endedAgent("line")).toMatchObject({
      task: null,
      costUsd: null,
      result: "Only the first line is left.",
    });
    // Stopped without a report: no result, and not another agent's.
    store.insertAgent(agent("silent", 140));
    store.markStopped("silent", 800);
    expect(store.endedAgent("silent")).toMatchObject({ task: null, result: null });
    // Not an agent that still runs, not the main session, not an unknown id.
    expect(store.endedAgent("live")).toBeNull();
    expect(store.endedAgent("quiet")).toBeNull();
    expect(store.endedAgent("main")).toBeNull();
    expect(store.endedAgent("nobody")).toBeNull();
    store.close();
  });
});
