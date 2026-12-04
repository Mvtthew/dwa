import { afterEach, describe, expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { APP_NAME } from "../src/shared/constants.ts";
import { contextText } from "../src/shared/context.ts";
import type {
  AgentInfo,
  EndedAgent,
  WorkflowRunInfo,
  WorkspaceState,
} from "../src/shared/protocol.ts";
import { HISTORY_FOOT, sideHeights, sideWants } from "../src/shared/side.ts";
import { createAgentsView } from "../src/ui/agents.ts";
import { createLeftView, createRightView } from "../src/ui/columns.ts";
import { createHistoryView } from "../src/ui/history.ts";
import {
  agentsRange,
  agentsSummary,
  bar,
  formatKey,
  historyEntries,
  historyLine,
  moveCursor,
  percentTone,
  statusModel,
  type TreeRow,
  toolCount,
  topbarHit,
  topbarModel,
  tree,
  treeLines,
  untilReset,
  workflowLine,
  wrapAll,
} from "../src/ui/model.ts";
import { createRunsView } from "../src/ui/runs.ts";
import { createStatusView } from "../src/ui/status.ts";
import { createTopbarView } from "../src/ui/topbar.ts";
import { createUsageView } from "../src/ui/usage.ts";
import type { Row } from "../src/ui/wizard.ts";
import { endedScreen, type WizardApi } from "../src/ui/wizards.ts";

const quiet = {
  toggle() {},
  openGroup() {},
  close() {},
  tools() {},
  stop() {},
  restart() {},
  questions() {},
  run() {},
  main() {},
};
/** A runs pane whose clicks do nothing. */
const noRuns = { open() {}, clear() {} };
/** A history pane whose keys and clicks do nothing. */
const noHistory = { report() {}, hide() {}, clear() {} };

/** The rows that stand for running agents, without the main session's. */
function agentRows(state: WorkspaceState): TreeRow[] {
  return tree(state).filter((row) => row.position !== undefined);
}

/** A row as the pane draws it at `width` columns of text, marks left out. */
function drawn(row: TreeRow, width: number): string[] {
  return treeLines(row, width).map((line) => line.map((seg) => seg.text).join(""));
}

function agent(name: string, overrides: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id: `id-${name}`,
    kind: "agent",
    name,
    role: null,
    profile: "me",
    sessionId: `s-${name}`,
    paneId: "%1",
    state: "running",
    task: null,
    createdAt: 0,
    activity: "idle",
    detail: null,
    activitySince: 0,
    telemetry: null,
    progress: null,
    waitingOn: null,
    open: false,
    capabilities: null,
    ...overrides,
  };
}

function workspace(agents: AgentInfo[], main: Partial<AgentInfo> = {}): WorkspaceState {
  return {
    projectRoot: "/project",
    keyPrefix: "C-q",
    up: true,
    main: agent("main", { kind: "main", ...main }),
    agents,
    questions: [],
    inbox: [],
    workflows: [],
    shell: null,
    feed: null,
  };
}

const NOW = Date.UTC(2026, 10, 24, 18, 0, 0);
const telemetry = {
  contextPercent: 41,
  contextSize: 200000,
  costUsd: 0.7,
  model: "Opus 5.5",
  fiveHour: { usedPercent: 19, resetsAt: NOW / 1000 + 2 * 3600 + 5 * 60 },
  sevenDay: { usedPercent: 92, resetsAt: NOW / 1000 + 2 * 86400 + 14 * 3600 },
  updatedAt: NOW,
};

describe("model", () => {
  test("the title shows a range only when the rows do not fit", () => {
    const rows = tree(workspace(Array.from({ length: 15 }, (_, i) => agent(`a${i + 1}`))));
    expect(agentsRange(tree(workspace([])), 0, 36)).toBe("AGENTS 0");
    // The main session's row and fifteen agents: sixteen lines.
    expect(agentsRange(rows, 0, 36)).toBe("AGENTS 15");
    expect(agentsRange(rows, 0, 10)).toBe("AGENTS 1–9 of 15");
    expect(agentsRange(rows, 6, 10)).toBe("AGENTS 6–15 of 15");
  });

  test("moveCursor stays inside the list", () => {
    expect(moveCursor(0, -1, 3)).toBe(0);
    expect(moveCursor(2, 1, 3)).toBe(2);
    expect(moveCursor(5, 0, 3)).toBe(2);
    expect(moveCursor(0, 1, 0)).toBe(0);
  });

  test("bar, percentTone, untilReset and formatKey", () => {
    expect(bar(50, 10)).toEqual(["━━━━━", "─────"]);
    expect(bar(140, 4)).toEqual(["━━━━", ""]);
    // Anything in use shows, however little.
    expect(bar(1, 10)).toEqual(["━", "─────────"]);
    expect(bar(0, 3)).toEqual(["", "───"]);
    expect([percentTone(10), percentTone(75), percentTone(95)]).toEqual([
      "good",
      "attention",
      "bad",
    ]);
    expect(untilReset(NOW / 1000 + 125 * 60, NOW)).toBe("in 2h 5m");
    expect(untilReset(NOW / 1000 + 62 * 3600, NOW)).toBe("in 2d 14h");
    expect(untilReset(NOW / 1000 + 12 * 60, NOW)).toBe("in 12m");
    expect(untilReset(NOW / 1000 - 60, NOW)).toBeNull();
    expect(untilReset(null, NOW)).toBeNull();
    expect([formatKey("C-q"), formatKey("M-a"), formatKey("F5")]).toEqual([
      "Ctrl+Q",
      "Alt+A",
      "F5",
    ]);
  });

  test("the rows number the agents and hide a role equal to the name", () => {
    const result = agentRows(
      workspace([
        agent("explore", { role: "explore", activity: "working", detail: "Bash" }),
        agent("dev-2", { role: "developer", activity: "needs_user", open: true }),
      ]),
    );
    expect(result.map((tile) => [tile.position, tile.name, tile.role, tile.style.label])).toEqual([
      [1, "explore", null, "working"],
      [2, "dev-2", "developer", "needs you"],
    ]);
  });

  test("a row carries what the session may use, in short lines", () => {
    const capabilities = {
      denyTools: ["Edit", "Write"],
      allow: [],
      deny: [],
      mcp: ["github"],
      plugins: [],
      skills: ["review"],
      memory: false,
    };
    const [limited, open, old] = agentRows(
      workspace([
        agent("rev", { capabilities }),
        agent("dev", {
          capabilities: { ...capabilities, denyTools: [], mcp: [], skills: undefined },
        }),
        agent("old"),
      ]),
    );
    expect(limited?.capabilities).toEqual(["mcp github", "skills review"]);
    expect(open?.capabilities).toEqual([]);
    expect(old?.capabilities).toEqual([]);
  });

  test("statusModel follows the open agent and reports missing figures as null", () => {
    const state = workspace(
      [
        agent("a", { activity: "working" }),
        // A later report with other limits: it must not replace main's.
        agent("b", {
          open: true,
          activity: "needs_user",
          telemetry: {
            ...telemetry,
            costUsd: null,
            fiveHour: { usedPercent: 55, resetsAt: NOW / 1000 + 60 },
            sevenDay: null,
            updatedAt: NOW + 5000,
          },
        }),
      ],
      { telemetry },
    );
    const model = statusModel(state, NOW);
    expect(model.subject?.name).toBe("b");
    // The context shown is always main's, whoever is selected; the cost is the selected agent's.
    expect(model.context).toEqual({
      label: "main context",
      percent: 41,
      value: "41%/200k",
      note: null,
    });
    expect(model.cost).toBeNull();
    // The limits are main's too, though b is selected and reported later.
    expect(model.limits.map((limit) => [limit.percent, limit.note])).toEqual([
      [19, "in 2h 5m"],
      [92, "in 2d 14h"],
    ]);
    // What the daemon keeps for the account is fresher than what the main session repeats.
    const usage = { fiveHour: { usedPercent: 24, resetsAt: NOW / 1000 + 3600 }, sevenDay: null };
    expect(statusModel({ ...state, usage }, NOW).limits.map((limit) => limit.value)).toEqual([
      "24%",
      null,
    ]);
    // The counts of the agents pane: what needs the user first, and no state nobody is in.
    expect(agentsSummary(state)).toBe("1 needs you · 1 working");
    expect(
      agentsSummary(
        workspace([
          agent("a"),
          agent("b"),
          agent("c", { activity: "working", waitingOn: "a" }),
          agent("d", { activity: "working", waitingOn: "user" }),
        ]),
      ),
    ).toBe("1 needs you · 1 waiting · 2 idle");
    expect(agentsSummary(workspace([]))).toBe("");
    expect(model.waiting).toEqual([{ name: "b", detail: null }]);
  });
});

describe("contextText", () => {
  test("says the part in use and the size of the window", () => {
    expect(contextText(5, 1_000_000)).toBe("5%/1M");
    expect(contextText(0.1, 1_000_000)).toBe("0.1%/1M");
    expect(contextText(41.4, 200_000)).toBe("41%/200k");
    expect(contextText(41, null)).toBe("41%");
    expect(contextText(null, 200_000)).toBeNull();
  });
});

describe("questions and messages", () => {
  const question = {
    id: 3,
    from: "dev",
    to: "user",
    fromId: "id-dev",
    toId: "user",
    question: "Which database\nshould I use?",
    options: [],
    createdAt: NOW,
  };

  test("an agent that asked the user is shown as asking, one waiting on an agent as waiting", () => {
    const result = agentRows(
      workspace([
        agent("dev", { activity: "working", detail: "mcp__dwa__ask", waitingOn: "user" }),
        agent("rev", { activity: "working", detail: "mcp__dwa__ask", waitingOn: "dev" }),
        agent("doc", { activity: "working", detail: "Edit", progress: "40% writing" }),
        agent("ops", { activity: "idle", detail: "done", progress: "90% deploying" }),
      ]),
    );
    expect(result.map((tile) => [tile.style.label, tile.style.tone, tile.detail])).toEqual([
      ["asks you", "attention", null],
      ["waiting on dev", "muted", null],
      ["working", "good", "40% writing"],
      ["idle", "muted", "done"],
    ]);
  });

  test("the agents pane leaves questions and messages to the top bar and the feed", async () => {
    const harness = await createTestRenderer({ width: 30, height: 40 });
    const view = createAgentsView(harness.renderer, quiet);
    view.update(
      {
        ...workspace([agent("dev", { waitingOn: "user" })]),
        questions: [question],
        inbox: [{ id: 1, from: "dev", body: "The fix is ready for review.", createdAt: NOW }],
      },
      NOW,
    );
    await harness.renderOnce();
    const frame = harness.captureCharFrame();
    harness.renderer.destroy();
    expect(frame).toContain("1 dev");
    expect(frame).not.toContain("QUESTIONS");
    expect(frame).not.toContain("MESSAGES TO YOU");
  });
});

describe("workflow runs in their panes", () => {
  const step = {
    attempt: 1,
    dependsOn: [],
    agent: null,
    result: null,
    error: null,
    needsAttention: false,
  };
  const run: WorkflowRunInfo = {
    id: 3,
    name: "feature",
    input: "",
    state: "running",
    startedBy: "user",
    createdAt: NOW,
    finishedAt: null,
    steps: [
      { ...step, id: "explore", state: "done" },
      { ...step, id: "build", state: "running", needsAttention: true },
      { ...step, id: "review", state: "pending" },
    ],
  };

  test("a run in progress shows its steps, a finished one only its outcome", () => {
    expect(workflowLine(run)).toEqual({
      id: 3,
      heading: "#3 feature",
      state: "running",
      tone: "good",
      steps: [
        { name: "explore", style: { glyph: "✓", label: "done", tone: "good" }, cost: null },
        { name: "build", style: { glyph: "◆", label: "needs you", tone: "attention" }, cost: null },
        { name: "review", style: { glyph: "○", label: "pending", tone: "muted" }, cost: null },
      ],
      cost: null,
    });
    expect(workflowLine({ ...run, state: "failed" })).toEqual({
      id: 3,
      heading: "#3 feature",
      state: "failed",
      tone: "bad",
      cost: null,
      steps: [],
      expanded: false,
    });
    expect(workflowLine({ ...run, state: "failed" }, true)).toMatchObject({
      expanded: true,
      steps: [{ name: "explore" }, { name: "build" }, { name: "review" }],
    });
  });

  test("the runs in progress have a pane, the ended ones another, and each says when it is empty", async () => {
    const state = { ...workspace([]), workflows: [run, { ...run, id: 2, state: "done" as const }] };
    const draw = async (ended: boolean, shown: WorkspaceState) => {
      const harness = await createTestRenderer({ width: 30, height: 40 });
      createRunsView(harness.renderer, { ...noRuns, ended }).update(shown, NOW);
      await harness.renderOnce();
      const frame = harness.captureCharFrame();
      harness.renderer.destroy();
      return frame;
    };
    const running = await draw(false, state);
    expect(running).toMatch(/#3 feature\s+running/);
    expect(running).toContain("  ✓ explore");
    expect(running).toContain("  ◆ build needs you");
    expect(running).toContain("  ○ review");
    // No title over them, and nothing of the run that has ended.
    expect(running.split("\n")[0]).toMatch(/^ #3 feature\s+running/);
    expect(running).not.toContain("#2 feature");
    expect(running).not.toContain("ended");

    const ended = await draw(true, state);
    expect(ended.split("\n")[0]).toMatch(/^ 1 ended\s+clear $/);
    expect(ended).toMatch(/#2 feature\s+done/);
    expect(ended).not.toContain("#3 feature");
    expect(ended).not.toContain("explore");

    expect((await draw(false, workspace([]))).trim()).toBe("no runs");
    expect((await draw(true, workspace([]))).trim()).toBe("no ended runs");
    // A run that has ended is not "no runs" in progress, and the other way round.
    expect((await draw(false, { ...state, workflows: state.workflows.slice(1) })).trim()).toBe(
      "no runs",
    );
    expect((await draw(true, { ...state, workflows: [run] })).trim()).toBe("no ended runs");
  });
});

describe("panes", () => {
  let dispose: (() => void | Promise<void>) | undefined;
  afterEach(async () => {
    await dispose?.();
    dispose = undefined;
  });

  async function setup(width: number, height: number) {
    const harness = await createTestRenderer({ width, height });
    dispose = () => harness.renderer.destroy();
    return harness;
  }

  test("the agents pane lists running agents with their state", async () => {
    const harness = await setup(34, 20);
    const view = createAgentsView(harness.renderer, quiet);
    view.update(
      workspace([
        agent("explore", { activity: "working", detail: "Bash" }),
        agent("dev", {
          role: "developer",
          activity: "needs_user",
          detail: "permission: Bash",
          open: true,
        }),
      ]),
      NOW,
    );
    await harness.renderOnce();
    const frame = harness.captureCharFrame();
    expect(frame).toContain("AGENTS 2");
    // The counts under the title: only the states some agent is in.
    expect(frame).toContain("1 needs you · 1 working");
    // The main session is the first row; an agent takes one line, its state at the right.
    expect(frame).toContain("main  ○ idle");
    expect(frame).toMatch(/1 explore +● Bash/);
    expect(frame).toMatch(/▸2 dev {2}developer +◆ needs you/);
  });

  test("the agents pane keeps what the selected agent may use on its last rows", async () => {
    const harness = await setup(34, 60);
    const view = createAgentsView(harness.renderer, quiet);
    view.update(workspace([agent("explore"), agent("dev")]), NOW);
    await harness.renderOnce();
    const lines = harness.captureCharFrame().trimEnd().split("\n");
    expect(lines.length).toBe(60);
    expect(lines.slice(58).join(" ").replace(/\s+/g, " ")).toContain(
      "enter: show / hide · t: tools · s: stop · r: restart",
    );
    expect(lines[1]).toContain("2 idle");
    expect(lines[3]).toContain("main");
    expect(lines[4]).toContain("▌ 1 explore");
    expect(lines[5]).toContain("2 dev");
  });

  test("the status pane shows the status alone, and a click on it does nothing", async () => {
    const harness = await setup(30, 50);
    const view = createStatusView(harness.renderer);
    view.update(workspace([], { detail: "I have started a reviewer agent on this branch." }), NOW);
    await harness.renderOnce();
    const lines = harness.captureCharFrame().split("\n");
    expect(lines[0]?.trim()).toBe("MAIN");
    expect(lines[1]?.trim()).toBe("○ idle");
    expect(lines[2]).toContain("model N/A · cost N/A");
    expect(lines[3]?.trim()).toBe("profile me");
    // Nothing else: what the session said, the meters, the runs and the logo are elsewhere.
    expect(lines.slice(4).join("").trim()).toBe("");
    await harness.mockMouse.click(4, 1);
    await harness.renderOnce();
    expect(harness.captureCharFrame().split("\n").slice(0, 4)).toEqual(lines.slice(0, 4));
  });

  test("the status pane follows the shown agent, with its cost beside everyone's, and names who waits", async () => {
    const harness = await setup(30, 20);
    const view = createStatusView(harness.renderer);
    view.update(
      {
        ...workspace(
          [
            agent("dev", {
              open: true,
              activity: "needs_user",
              detail: "permission: Bash",
              profile: "work",
              telemetry: { ...telemetry, costUsd: 0.25 },
            }),
            agent("rev", { activity: "needs_user" }),
          ],
          { telemetry },
        ),
        costs: { totalUsd: 3.5 },
      },
      NOW,
    );
    await harness.renderOnce();
    const lines = harness
      .captureCharFrame()
      .trimEnd()
      .split("\n")
      .map((line) => line.trim());
    expect(lines).toEqual([
      "DEV",
      "◆ needs you",
      "Opus 5.5",
      "$0.25 own · $3.50 all agents",
      "profile work",
      "",
      "NEEDS YOU",
      "◆ dev",
      "permission: Bash",
      "◆ rev",
    ]);

    // A workspace that is not running, and a message in place of everything.
    view.update({ ...workspace([]), up: false, main: null }, NOW);
    await harness.renderOnce();
    expect(
      harness
        .captureCharFrame()
        .trim()
        .split(/\s*\n\s*/),
    ).toEqual(["MAIN", "not running"]);
    view.showMessage("The daemon is not running.");
    await harness.renderOnce();
    expect(harness.captureCharFrame()).toContain("The daemon is not running.");
  });

  test("the usage pane has the meters: context, cost against its limit, the account's limits", async () => {
    const harness = await setup(30, 20);
    const view = createUsageView(harness.renderer);
    const rows = async () => {
      await harness.renderOnce();
      return harness
        .captureCharFrame()
        .trimEnd()
        .split("\n")
        .map((line) => line.trimEnd());
    };
    view.update(workspace([], { telemetry }), NOW);
    let lines = await rows();
    expect(lines).toHaveLength(7);
    expect(lines[0]).toMatch(/^ context\s+41%\/200k$/);
    expect(lines[1]).toMatch(/^ ━+─+$/);
    expect(lines[1]).toHaveLength(29);
    expect(lines[2]).toBe("");
    expect(lines[3]).toMatch(/^ 5 hours {2}in 2h 5m\s+19%$/);
    expect(lines[5]).toMatch(/^ 7 days {2}in 2d 14h\s+92%$/);
    // Nearly all of it in use: the bar is nearly full.
    expect((lines[6]?.match(/━/g) ?? []).length).toBeGreaterThan(24);

    // With a limit on the cost, what was spent stands against it, under the context.
    view.update(
      {
        ...workspace([agent("dev", { open: true })], { telemetry }),
        costs: { totalUsd: 1, limits: [5, 10] },
      },
      NOW,
    );
    lines = await rows();
    expect(lines).toHaveLength(9);
    // Always the main session's context, whoever is shown.
    expect(lines[0]).toMatch(/^ main context\s+41%\/200k$/);
    expect(lines[2]).toMatch(/^ cost\s+\$1\.00 \/ \$5$/);
    expect(lines[4]).toBe("");
    expect(lines[5]).toMatch(/^ 5 hours/);

    // Nothing reported: said, never guessed.
    view.update(workspace([]), NOW);
    lines = await rows();
    expect(lines[0]).toMatch(/^ context\s+N\/A$/);
    expect(lines[3]).toMatch(/^ 5 hours\s+N\/A$/);
    expect(lines[5]).toMatch(/^ 7 days\s+N\/A$/);
    view.showMessage("The daemon is not running.");
    expect((await rows()).join("").trim()).toBe("The daemon is not running.");
  });

  test("an empty list says how to start an agent", async () => {
    const harness = await setup(34, 12);
    const view = createAgentsView(harness.renderer, quiet);
    view.update(workspace([]), NOW);
    await harness.renderOnce();
    const frame = harness.captureCharFrame();
    expect(frame).toContain("AGENTS 0");
    expect(frame).toContain("No agents running.");
  });

  test("keys move the cursor and show or hide agents", async () => {
    const harness = await setup(34, 20);
    const opened: string[] = [];
    const tooled: string[] = [];
    let closed = 0;
    const stopped: string[] = [];
    const restarted: string[] = [];
    const view = createAgentsView(harness.renderer, {
      ...quiet,
      toggle: (id) => opened.push(id),
      close: () => closed++,
      tools: (id) => tooled.push(id),
      stop: (id) => stopped.push(id),
      restart: (id) => restarted.push(id),
    });
    view.update(workspace([agent("a"), agent("b"), agent("c")]), NOW);
    await harness.renderOnce();

    harness.mockInput.pressKey("j");
    harness.mockInput.pressKey("t");
    harness.mockInput.pressEnter();
    harness.mockInput.pressKey("3");
    harness.mockInput.pressKey("9");
    harness.mockInput.pressKey("x");
    await harness.renderOnce();
    expect(opened).toEqual(["id-b", "id-c"]);
    expect(tooled).toEqual(["id-b"]);
    expect(closed).toBe(1);

    // Stopping and restarting ask first; any key but y leaves the agent alone.
    harness.mockInput.pressKey("s");
    await harness.renderOnce();
    expect(harness.captureCharFrame()).toContain("Stop c?");
    harness.mockInput.pressKey("n");
    harness.mockInput.pressKey("r");
    await harness.renderOnce();
    expect(harness.captureCharFrame()).toContain("Restart c?");
    harness.mockInput.pressKey("y");
    harness.mockInput.pressKey("s");
    harness.mockInput.pressKey("y");
    expect(restarted).toEqual(["id-c"]);
    expect(stopped).toEqual(["id-c"]);
  });

  test("clicking a row shows or hides that agent", async () => {
    const harness = await setup(34, 20);
    const opened: string[] = [];
    const view = createAgentsView(harness.renderer, {
      ...quiet,
      toggle: (id) => opened.push(id),
    });
    view.update(workspace([agent("a"), agent("b")]), NOW);
    await harness.renderOnce();
    const row = harness
      .captureCharFrame()
      .split("\n")
      .findIndex((line) => line.includes("2 b"));
    expect(row).toBeGreaterThan(0);
    await harness.mockMouse.click(5, row);
    await harness.renderOnce();
    expect(opened).toEqual(["id-b"]);
  });

  test("the status pane has no shortcut buttons: they are in the top bar", async () => {
    const harness = await setup(30, 42);
    const view = createStatusView(harness.renderer);
    view.update(workspace([agent("dev")]), NOW);
    await harness.renderOnce();
    const frame = harness.captureCharFrame();
    for (const gone of ["▸ Workflows  w", "▸ Detach  d", "shortcuts  ctrl+q, then"]) {
      expect(frame).not.toContain(gone);
    }
    // Nor the sections that have a pane of their own now.
    for (const moved of ["USAGE", "WORKFLOWS", "HISTORY", "context", "5 hours", "dwa 1.2.3"]) {
      expect(frame).not.toContain(moved);
    }
  });

  test("more rows than fit show a range and scroll to the cursor", async () => {
    const harness = await setup(34, 45);
    const view = createAgentsView(harness.renderer, quiet);
    const many = Array.from({ length: 40 }, (_, i) => agent(`agent${i + 1}`));
    view.update(workspace(many), NOW);
    await harness.renderOnce();
    view.update(workspace(many), NOW);
    await harness.renderOnce();
    let frame = harness.captureCharFrame();
    expect(frame).toContain("AGENTS 1–35 of 40");
    expect(frame).toContain("35 agent35");
    expect(frame).not.toContain("36 agent36");

    for (let i = 0; i < 39; i++) harness.mockInput.pressKey("j");
    await harness.renderOnce();
    view.update(workspace(many), NOW);
    await harness.renderOnce();
    frame = harness.captureCharFrame();
    expect(frame).toContain("40 agent40");
    expect(frame).toContain("AGENTS 5–40 of 40");
  });
});

describe("the agents pane as a tree", () => {
  let dispose: (() => void) | undefined;
  afterEach(() => {
    dispose?.();
    dispose = undefined;
  });

  /** The main session with two parts, its own agent and one the user started. */
  function parts(): WorkspaceState {
    const main = "id-main";
    return {
      ...workspace(
        [
          agent("api", {
            role: "lead",
            lead: true,
            startedById: main,
            activity: "working",
            part: { done: 2, total: 3, costUsd: null },
          }),
          agent("api-dev", { startedById: "id-api", activity: "working", detail: "Edit" }),
          agent("api-tests", { startedById: "id-api", activity: "working", detail: "Bash" }),
          agent("lint", {
            role: "runner",
            startedById: main,
            activity: "working",
            detail: "Bash",
          }),
          agent("scratch"),
        ],
        { activity: "working", telemetry: { ...telemetry, contextPercent: 31 } },
      ),
    };
  }

  test("draws who works for whom, a part on two lines and an agent on one", () => {
    const lines = tree(parts()).flatMap((row) => drawn(row, 28));
    expect(lines).toEqual([
      "main  ● working  ctx 31%",
      "├ 1 api  lead",
      "│ │  ● working · 2 of 3 done",
      "│ ├ 2 api-dev         ● Edit",
      "│ └ 3 api-tests       ● Bash",
      "└ 4 lint  runner      ● Bash",
      "5 scratch             ○ idle",
    ]);
    // An agent that waits for another one says for whom.
    const waiting = tree(workspace([agent("d2", { activity: "working", waitingOn: "docs" })]));
    expect(drawn(waiting[1] as TreeRow, 28)).toEqual(["1 d2                  ◷ docs"]);
    // One column less and the count is said shorter, not cut.
    expect(drawn(tree(parts())[1] as TreeRow, 27)[1]).toBe("│ │  ● working · 2/3");
  });

  test("a part shows how full its context is and what it has cost, an ended agent its result", () => {
    const state = parts();
    const api = state.agents[0] as AgentInfo;
    api.telemetry = { ...telemetry, contextPercent: 74 };
    api.part = { done: 2, total: 3, costUsd: 1.234 };
    state.finished = [
      {
        id: "x",
        name: "api-explore",
        role: "explore",
        parentId: "id-api",
        result: "Found the parser.",
      },
      { id: "y", name: "api-old", role: null, parentId: "id-api", result: null },
    ];
    const rows = tree(state);
    expect(rows.slice(1, 5).flatMap((row) => drawn(row, 30))).toEqual([
      "├ 1 api  lead        74% $1.23",
      "│ │  ● working · 2 of 3 done",
      "│ ├ ✓ api-explore  Found the …",
      "│ ├ – api-old",
      "│ ├ 2 api-dev           ● Edit",
    ]);
    // A context that is getting full stands out; the ended agents have no number and no session.
    const figures = treeLines(rows[1] as TreeRow, 30)[0]?.find((seg) => seg.text === "74%");
    expect(figures?.tone).toBe("attention");
    expect(rows.slice(2, 4).map((row) => [row.kind, row.position, row.agentId])).toEqual([
      ["finished", undefined, undefined],
      ["finished", undefined, undefined],
    ]);
    // What ends with a part when it is stopped.
    expect(rows[1]?.workers).toEqual(["api-dev", "api-tests"]);
    expect(rows[0]?.workers).toEqual(["api", "api-dev", "api-tests", "lint"]);
  });

  test("a workflow run is a group under whoever started it", () => {
    const state = parts();
    const step = (id: string, stepState: "done" | "running", agentId: string | null) => ({
      id,
      state: stepState,
      attempt: 1,
      dependsOn: [],
      agent: id,
      agentId,
      result: null,
      error: null,
      needsAttention: false,
    });
    state.agents.push(agent("build", { activity: "working", detail: "Edit" }));
    state.workflows = [
      {
        id: 3,
        name: "feature",
        input: "",
        state: "running",
        startedBy: "api",
        startedById: "id-api",
        createdAt: NOW,
        finishedAt: null,
        steps: [step("explore", "done", null), step("build", "running", "id-build")],
      },
    ];
    const rows = tree(state);
    const at = rows.findIndex((row) => row.kind === "workflow");
    expect(rows.slice(at, at + 2).flatMap((row) => drawn(row, 30))).toEqual([
      "│ └ #3 feature",
      "│   │  ● running · 1/2",
      "│   └ 6 build           ● Edit",
    ]);
  });

  test("a narrow pane keeps the tree with less: one column a level, then none", () => {
    const rows = tree(parts());
    expect(rows.flatMap((row) => drawn(row, 20))).toEqual([
      "main  ●  ctx 31%",
      "├1 api  lead",
      "││ ● · 2/3",
      "│├2 api-dev        ●",
      "│└3 api-tests      ●",
      "└4 lint  runner    ●",
      "5 scratch          ○",
    ]);
    expect(rows.flatMap((row) => drawn(row, 10))).toEqual([
      "main  ●",
      " 1 api",
      "  ● · 2/3",
      "  2 api… ●",
      "  3 api… ●",
      " 4 lint  ●",
      "5 scrat… ○",
    ]);
    for (const width of [10, 12, 16, 20, 24, 32, 46]) {
      for (const line of rows.flatMap((row) => drawn(row, width))) {
        expect(line.length).toBeLessThanOrEqual(width);
      }
    }
  });

  test("the pane shows the tree, opens a part with its agents and names who stops with it", async () => {
    const harness = await createTestRenderer({ width: 34, height: 30 });
    dispose = () => harness.renderer.destroy();
    const calls: string[] = [];
    const view = createAgentsView(harness.renderer, {
      ...quiet,
      toggle: (id) => calls.push(`toggle ${id}`),
      openGroup: (id) => calls.push(`group ${id}`),
      stop: (id) => calls.push(`stop ${id}`),
      questions: () => calls.push("questions"),
      main: () => calls.push("main"),
    });
    const state = parts();
    state.questions = [
      {
        id: 7,
        from: "api",
        to: "user",
        fromId: "id-api",
        toId: "user",
        question: "Which one?",
        options: [],
        createdAt: NOW,
      },
    ];
    (state.agents[0] as AgentInfo).waitingOn = "user";
    view.update(state, NOW);
    await harness.renderOnce();
    const lines = harness.captureCharFrame().split("\n");
    expect(lines[3]).toContain("main  ● working  ctx 31%");
    expect(lines[4]).toContain("▌ ├ 1 api  lead");
    expect(lines[5]).toContain("│ │  ◆ asks you · 2 of 3 done");
    expect(lines[6]).toMatch(/│ ├ 2 api-dev +● Edit/);
    expect(lines[9]).toMatch(/5 scratch +○ idle/);

    // Enter on a part that is not shown brings its agents with it; q goes to its question.
    harness.mockInput.pressEnter();
    harness.mockInput.pressKey("q");
    harness.mockInput.pressKey("s");
    await harness.renderOnce();
    expect(harness.captureCharFrame().replace(/\s+/g, " ")).toContain(
      "Stop api and its 2 agents (api-dev, api-tests)?",
    );
    harness.mockInput.pressKey("y");
    harness.mockInput.pressKey("k");
    harness.mockInput.pressEnter();
    harness.mockInput.pressKey("s");
    harness.mockInput.pressKey("y");
    expect(calls).toEqual(["group id-api", "questions", "stop id-api", "main"]);
  });
});

describe("clicking lines of the runs pane", () => {
  const step = {
    attempt: 1,
    dependsOn: [],
    agent: null,
    result: null,
    error: null,
    needsAttention: false,
  };
  const run: WorkflowRunInfo = {
    id: 3,
    name: "feature",
    input: "",
    state: "running",
    startedBy: "user",
    createdAt: NOW,
    finishedAt: null,
    steps: [{ ...step, id: "build", state: "running" }],
  };
  const question = {
    id: 7,
    from: "dev",
    to: "user",
    fromId: "id-dev",
    toId: "user",
    question: "Which database?",
    options: [],
    createdAt: NOW,
  };

  test("a run and a step open that run, other lines nothing", async () => {
    const harness = await createTestRenderer({ width: 30, height: 50 });
    const pressed: number[] = [];
    let cleared = 0;
    const view = createRunsView(harness.renderer, {
      ended: false,
      open: (runId) => pressed.push(runId),
      clear: () => cleared++,
    });
    view.update(
      {
        ...workspace([agent("dev")]),
        workflows: [run, { ...run, id: 4, name: "docs" }],
        questions: [question],
        inbox: [{ id: 1, from: "dev", body: "The fix is ready for review.", createdAt: NOW }],
      },
      NOW,
    );
    await harness.renderOnce();
    const lines = harness.captureCharFrame().split("\n");
    const click = async (part: string, x = 4) => {
      const row = lines.findIndex((line) => line.includes(part));
      expect(row).toBeGreaterThan(-1);
      await harness.mockMouse.click(x, row);
      await harness.renderOnce();
    };
    await click("#3 feature");
    await click("● build");
    await click("#4 docs");
    // The runs in progress have no title: their first line is a run, at its right end too.
    await click("#3 feature", 27);
    // Under the last line there is nothing to open.
    await harness.mockMouse.click(4, 10);
    await harness.mockMouse.click(4, 49);
    harness.renderer.destroy();
    expect(pressed).toEqual([3, 3, 4, 3]);
    expect(cleared).toBe(0);
  });

  test("after a message replaced the text nothing is clickable", async () => {
    for (const ended of [false, true]) {
      const harness = await createTestRenderer({ width: 30, height: 50 });
      const pressed: string[] = [];
      const view = createRunsView(harness.renderer, {
        ended,
        open: (runId) => pressed.push(`open ${runId}`),
        clear: () => pressed.push("clear"),
      });
      const shown = { ...run, state: ended ? ("done" as const) : run.state };
      view.update({ ...workspace([agent("dev")]), workflows: [shown], questions: [question] }, NOW);
      await harness.renderOnce();
      const row = harness
        .captureCharFrame()
        .split("\n")
        .findIndex((line) => line.includes("#3 feature"));
      view.showMessage("The daemon is not running.");
      await harness.renderOnce();
      expect(harness.captureCharFrame().trim()).toBe("The daemon is not running.");
      await harness.mockMouse.click(4, row);
      // Not the title's "clear" either, which was on the first line.
      await harness.mockMouse.click(27, 0);
      harness.renderer.destroy();
      expect(pressed).toEqual([]);
    }
  });
});

describe("wrapAll", () => {
  test("keeps every word and the indent of a continued line", () => {
    expect(wrapAll("  step: done\n      one two three four", 16)).toEqual([
      "  step: done",
      "      one two",
      "      three four",
    ]);
    expect(wrapAll("short", 16)).toEqual(["short"]);
    expect(wrapAll("a\n\nb", 16)).toEqual(["a", "", "b"]);
    // A word longer than the row is cut, not dropped.
    expect(wrapAll("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });
});

describe("the top bar", () => {
  const asked = {
    id: 3,
    from: "dev",
    to: "user",
    fromId: "id-dev",
    toId: "user",
    question: "Which database?",
    options: [],
    createdAt: NOW,
  };
  const busy = (): WorkspaceState => ({
    ...workspace([]),
    questions: [asked, { ...asked, id: 4, to: "rev", toId: "id-rev" }],
    inbox: [{ id: 1, from: "dev", body: "Done.", createdAt: NOW }],
    shell: { open: true },
    feed: { open: false },
  });

  test("categories, the shell toggle, what waits for the user, and the keys", () => {
    const segments = topbarModel(busy(), 160);
    expect(segments.map((segment) => segment.text.trim()).filter(Boolean)).toEqual([
      "Workflows",
      "Agents",
      "Panes",
      "Workspace",
      "│",
      "Shell",
      "Feed",
      "│",
      "Report",
      "Cost",
      "│",
      "? 1",
      "✉ 1",
      "│",
      "dwa settings",
      "Ctrl+Q then key · Alt+key",
      "│",
      "Detach",
      "Stop",
    ]);
    // The buttons that leave the workspace end at the right edge.
    const stop = segments.at(-1);
    expect([(stop?.x ?? 0) + (stop?.text.length ?? 0), stop?.action]).toEqual([
      160,
      { workspace: "stop" },
    ]);
    expect(topbarHit(segments, 160 - " Detach  Stop ".length)?.action).toEqual({
      workspace: "detach",
    });
    expect(segments.find((segment) => segment.text === " Shell ")?.on).toBe(true);
    // Only the question to the user is counted: the one between sessions is not the user's.
    expect(segments.find((segment) => segment.text === " ? 1 ")?.tone).toBe("attention");
    expect(topbarHit(segments, 1)?.action).toEqual({ menu: "Workflows" });
    expect(topbarHit(segments, " Workflows ".length)?.action).toEqual({ menu: "Agents" });
    const settings = segments.find((segment) => segment.text === " dwa settings ");
    expect(topbarHit(segments, (settings?.x ?? -2) + 1)?.action).toEqual({ popup: "settings" });
    const separator = segments.find((segment) => segment.quiet);
    expect(topbarHit(segments, separator?.x ?? -1)).toBeUndefined();
  });

  test("a narrow bar leaves out from the right, and nothing waiting shows no counts", () => {
    const quietBar = topbarModel(workspace([]), 120).map((segment) => segment.text.trim());
    expect(quietBar).not.toContain("? 0");
    const narrow = topbarModel(busy(), 40).map((segment) => segment.text.trim());
    expect(narrow).toContain("Workspace");
    expect(narrow).not.toContain("✉ 1");
    // The settings come last on the left, so they give way before what waits for the user.
    const tight = topbarModel(busy(), 90).map((segment) => segment.text.trim());
    expect(tight).toContain("✉ 1");
    expect(tight).not.toContain("dwa settings");
    expect(narrow.some((text) => text.includes("Alt+key"))).toBe(false);
    expect(narrow).not.toContain("Stop");
    // The buttons come before the keys: a bar with room for one of the two has the buttons.
    const medium = topbarModel(busy(), 120).map((segment) => segment.text.trim());
    expect(medium.slice(-2)).toEqual(["Detach", "Stop"]);
    expect(medium.some((text) => text.includes("Alt+key"))).toBe(false);
  });

  test("clicks open a menu at its button, toggle the shell, open the questions", async () => {
    const harness = await createTestRenderer({ width: 120, height: 1 });
    const pressed: [unknown, number][] = [];
    const view = createTopbarView(harness.renderer, (action, x) => pressed.push([action, x]));
    view.update(busy(), NOW);
    await harness.renderOnce();
    const line = harness.captureCharFrame().split("\n")[0] ?? "";
    expect(line).toContain(
      "Workflows  Agents  Panes  Workspace  │  Shell  Feed  │  Report  Cost  │  ? 1  ✉ 1",
    );
    expect(line.endsWith(" Detach  Stop ")).toBe(true);
    for (const label of ["Agents", "Shell", "Feed", "Report", "? 1", "✉ 1", "Detach", "Stop"]) {
      await harness.mockMouse.click(line.indexOf(label), 0);
    }
    harness.renderer.destroy();
    expect(pressed).toEqual([
      [{ menu: "Agents" }, line.indexOf("Agents") - 1],
      [{ toggle: "shell" }, line.indexOf("Shell") - 1],
      [{ toggle: "feed" }, line.indexOf("Feed") - 1],
      [{ popup: "fixes", subject: "report" }, line.indexOf("Report") - 1],
      [{ popup: "questions" }, line.indexOf("? 1") - 1],
      [{ popup: "messages" }, line.indexOf("✉ 1") - 1],
      [{ workspace: "detach" }, line.indexOf("Detach") - 1],
      [{ workspace: "stop" }, line.indexOf("Stop") - 1],
    ]);
  });
});

describe("the history and the tools of a session", () => {
  const summary = {
    tools: ["Read", "Edit", "Bash"],
    denyTools: ["Edit"],
    allow: [],
    deny: [],
    mcp: [],
    plugins: [],
    memory: false,
  };
  const fixed = {
    id: "g2",
    name: "fix",
    role: "developer",
    result: "Fixed the parser.",
    costUsd: 1.5,
    endedAt: 2,
  };
  const history = [
    fixed,
    { id: "g1", name: "scout", role: null, result: null, costUsd: null, endedAt: 1 },
  ];

  test("the tools are counted: those called among those the session has", () => {
    expect(toolCount(summary, ["Read", "Edit", "mcp__dwa__ask"])).toEqual({ used: 1, total: 2 });
    expect(toolCount(null, ["Read"])).toBeNull();
    // Every tool but the ones taken away, when the session has no list.
    const all = toolCount({ ...summary, tools: undefined }, []);
    expect(all?.used).toBe(0);
    expect(all?.total).toBeGreaterThan(3);
    const [row] = agentRows(
      workspace([agent("a", { capabilities: summary, toolsUsed: ["Bash"] })]),
    );
    expect(row?.tools).toEqual({ used: 1, total: 2 });
  });

  test("the ended agents are the history's entries, and no rows of the tree", () => {
    const state = { ...workspace([agent("a")]), history };
    const entries = historyEntries(state);
    expect(entries.map((entry) => [entry.id, entry.name, entry.role, entry.cost])).toEqual([
      ["g2", "fix", "developer", "$1.50"],
      ["g1", "scout", null, null],
    ]);
    expect(entries.map((entry) => [entry.style.glyph, entry.detail])).toEqual([
      ["✓", "Fixed the parser."],
      ["–", null],
    ]);
    // A role equal to the name is not said twice.
    const same = { ...fixed, id: "g3", name: "developer" };
    expect(historyEntries({ ...state, history: [same] })[0]?.role).toBeNull();
    expect(historyEntries(workspace([agent("a")]))).toEqual([]);

    // They are not rows of the agents pane and are not counted among the agents.
    const rows = tree(state);
    expect(rows.map((row) => row.key)).toEqual(tree(workspace([agent("a")])).map((row) => row.key));
    expect(rows.map((row) => row.kind)).toEqual(["main", "agent"]);
    expect(agentsRange(rows, 0, 40)).toBe("AGENTS 1");
  });

  test("a line of the history has the name and role at the left, the cost at the right", () => {
    const [fix, scout] = historyEntries({ ...workspace([]), history });
    const line = (entry: typeof fix, width: number) =>
      entry
        ? historyLine(entry, width)
            .map((seg) => seg.text)
            .join("")
        : "";
    expect(line(fix, 26)).toBe("✓ fix  developer     $1.50");
    expect(line(scout, 26)).toBe("– scout");
    // Narrower, the role is cut and then left out; the cost stays whole.
    expect(line(fix, 18)).toBe("✓ fix  deve… $1.50");
    expect(line(fix, 12)).toBe("✓ fix  $1.50");
    expect(line(fix, 9)).toBe("✓ … $1.50");
    for (const width of [8, 10, 14, 20, 26, 32, 46]) {
      for (const entry of [fix, scout]) {
        expect(line(entry, width).length).toBeLessThanOrEqual(width);
      }
      expect(line(fix, width).endsWith("$1.50")).toBe(true);
    }
    const long = historyEntries({
      ...workspace([]),
      history: [{ ...fixed, id: "g4", name: "a-very-long-agent-name-indeed", costUsd: null }],
    })[0];
    expect(line(long, 20)).toBe("✓ a-very-long-agent…");
    // Every part is dimmed: these agents are gone.
    expect(
      historyLine(fix as NonNullable<typeof fix>, 26).filter((seg) => seg.text.trim()),
    ).toEqual([
      { text: "✓ fix  developer", dim: true },
      { text: "$1.50", dim: true },
    ]);
  });

  test("the agents pane has no history: its tools open at a click and c does nothing", async () => {
    const harness = await createTestRenderer({ width: 34, height: 30 });
    const tooled: string[] = [];
    const view = createAgentsView(harness.renderer, {
      ...quiet,
      tools: (id) => tooled.push(id),
    });
    view.update(
      { ...workspace([agent("a", { capabilities: summary, toolsUsed: ["Read"] })]), history },
      NOW,
    );
    await harness.renderOnce();
    const lines = harness.captureCharFrame().split("\n");
    for (const gone of ["HISTORY", "ended", "✓ fix", "scout", "clear"]) {
      expect(lines.some((line) => line.includes(gone))).toBe(false);
    }

    const button = lines.findIndex((line) => line.includes("tools (1/2)"));
    expect(button).toBeGreaterThan(-1);
    await harness.mockMouse.click(4, button);
    expect(tooled).toEqual(["id-a"]);

    harness.mockInput.pressKey("c");
    await harness.renderOnce();
    expect(harness.captureCharFrame()).not.toContain("Clear the history");
    harness.renderer.destroy();
  });

  test("the ended runs are a line each with their cost, and a click opens the run", async () => {
    const step = {
      attempt: 1,
      dependsOn: [],
      agent: null,
      result: null,
      error: null,
      needsAttention: false,
    };
    const run: WorkflowRunInfo = {
      id: 5,
      name: "feature",
      input: "",
      state: "running",
      startedBy: "user",
      createdAt: NOW,
      finishedAt: null,
      costUsd: 0.5,
      steps: [{ ...step, id: "build", state: "running", costUsd: 0.5 }],
    };
    const done: WorkflowRunInfo = {
      ...run,
      id: 4,
      state: "done",
      costUsd: 2.25,
      steps: [{ ...step, id: "build", state: "done", costUsd: 2.25 }],
    };
    const state = {
      ...workspace([]),
      workflows: [run, done, { ...done, id: 3, state: "failed" as const }],
    };
    const model = statusModel(state, NOW);
    expect(model.workflows.map((line) => [line.id, line.cost, line.steps.length])).toEqual([
      [5, "$0.50", 1],
    ]);
    expect(model.history.map((line) => [line.id, line.cost, line.steps.length])).toEqual([
      [4, "$2.25", 0],
      [3, "$2.25", 0],
    ]);

    const pane = async (ended: boolean) => {
      const harness = await createTestRenderer({ width: 30, height: 20 });
      const calls: string[] = [];
      const view = createRunsView(harness.renderer, {
        ended,
        open: (runId) => calls.push(`run:${runId}`),
        clear: () => calls.push("clear"),
      });
      view.update(state, NOW);
      const frame = async () => {
        await harness.renderOnce();
        return harness.captureCharFrame().split("\n");
      };
      return { harness, view, calls, frame };
    };

    // In progress: the run with what it cost so far, and its steps with theirs.
    const going = await pane(false);
    let lines = await going.frame();
    expect(lines[0]).toMatch(/^ #5 feature\s+\$0\.50 running $/);
    expect(lines[1]).toMatch(/^ {3}● build\s+\$0\.50 $/);
    expect(lines.slice(2).join("").trim()).toBe("");
    await going.harness.mockMouse.click(4, 0);
    await going.harness.mockMouse.click(4, 1);
    await going.harness.mockMouse.click(4, 2);
    expect(going.calls).toEqual(["run:5", "run:5"]);
    going.harness.renderer.destroy();

    // Ended: a title that counts them, then a line each, the newest first, and no steps.
    const ended = await pane(true);
    lines = await ended.frame();
    expect(lines[0]).toMatch(/^ 2 ended\s+clear $/);
    expect(lines[1]).toMatch(/^ #4 feature\s+\$2\.25 done $/);
    expect(lines[2]).toMatch(/^ #3 feature\s+\$2\.25 failed $/);
    expect(lines.slice(3).join("").trim()).toBe("");
    // A click on a run opens it in the designer; its steps are not shown in place.
    await ended.harness.mockMouse.click(4, 1);
    expect(ended.calls).toEqual(["run:4"]);
    ended.view.update(structuredClone(state), NOW + 1000);
    lines = await ended.frame();
    expect(lines.some((line) => /build|▸|▾/.test(line))).toBe(false);
    expect(lines[2]).toMatch(/^ #3 feature/);
    await ended.harness.mockMouse.click(20, 2);
    expect(ended.calls).toEqual(["run:4", "run:3"]);
    // Only the word at the right of the title clears.
    await ended.harness.mockMouse.click(3, 0);
    await ended.harness.mockMouse.click(15, 0);
    expect(ended.calls).toEqual(["run:4", "run:3"]);
    await ended.harness.mockMouse.click(lines[0]?.indexOf("clear") ?? 0, 0);
    await ended.harness.mockMouse.click((lines[0]?.indexOf("clear") ?? 0) + 4, 0);
    expect(ended.calls).toEqual(["run:4", "run:3", "clear", "clear"]);
    ended.harness.renderer.destroy();
  });
});

describe("the history pane", () => {
  const gone = (
    id: string,
    name: string,
    result: string | null,
    costUsd: number | null = null,
  ) => ({
    id,
    name,
    role: null,
    result,
    costUsd,
    endedAt: 1,
  });
  const history = [
    { ...gone("g3", "fix", "Fixed the parser.", 1.5), role: "developer" },
    gone("g2", "scout", null),
    gone(
      "g1",
      "docs",
      "Wrote the page about the layout of the panes and where each one goes.",
      0.25,
    ),
  ];

  async function setup(width = 34, height = 14) {
    const harness = await createTestRenderer({ width, height });
    const calls: string[] = [];
    const view = createHistoryView(harness.renderer, {
      report: (id) => calls.push(`report ${id}`),
      hide: (id) => calls.push(`hide ${id}`),
      clear: () => calls.push("clear"),
    });
    const lines = async () => {
      await harness.renderOnce();
      return harness.captureCharFrame().split("\n");
    };
    const text = async () => (await lines()).join(" ").replace(/\s+/g, " ");
    return { harness, view, calls, lines, text };
  }

  test("lists the ended agents under a title, with the chosen one's result and the keys", async () => {
    const { harness, view, lines } = await setup();
    view.update({ ...workspace([]), history }, NOW);
    const rows = await lines();
    expect(rows[0]).toMatch(/^ 3 ended\s+clear $/);
    expect(rows[1]).toMatch(/^ ▌ ✓ fix {2}developer\s+\$1\.50 $/);
    expect(rows[2]).toMatch(/^ {3}– scout\s*$/);
    expect(rows[3]).toMatch(/^ {3}✓ docs\s+\$0\.25 $/);
    // The last rows are the chosen one's: what it reported, then the keys, whole.
    const foot = rows
      .slice(4)
      .map((row) => row.trim())
      .filter(Boolean);
    expect(foot[0]).toBe("Fixed the parser.");
    expect(foot.slice(1).join(" ")).toBe("enter: report · h: hide · c: clear");
    expect(rows.slice(0, 14).at(-1)?.trim()).toBe(foot.at(-1) ?? "");
    harness.renderer.destroy();
  });

  test("keys move the cursor, open the report and hide the chosen agent", async () => {
    const { harness, view, calls, lines, text } = await setup();
    view.update({ ...workspace([]), history }, NOW);
    await lines();
    harness.mockInput.pressKey("k");
    harness.mockInput.pressEnter();
    harness.mockInput.pressKey("j");
    let rows = await lines();
    expect(rows[1]).toMatch(/^ {3}✓ fix/);
    expect(rows[2]).toMatch(/^ ▌ – scout/);
    // One that was stopped has no result to show.
    expect(await text()).toContain("stopped without a report");
    harness.mockInput.pressEnter();
    harness.mockInput.pressKey("h");
    harness.mockInput.pressKey("j");
    harness.mockInput.pressKey("j");
    harness.mockInput.pressKey("j");
    rows = await lines();
    expect(rows[3]).toMatch(/^ ▌ ✓ docs/);
    // A long result is cut to two rows; the report has all of it.
    const shown = await text();
    expect(shown).toContain("Wrote the page about the layout");
    expect(shown).not.toContain("each one goes.");
    harness.mockInput.pressKey("h");
    harness.mockInput.pressEnter();
    expect(calls).toEqual(["report g3", "report g2", "hide g2", "hide g1", "report g1"]);

    // The cursor stays on the same agent when another leaves the list or a new one ends.
    view.update(
      { ...workspace([]), history: [history[0], history[2]].flatMap((e) => (e ? [e] : [])) },
      NOW,
    );
    rows = await lines();
    expect(rows[0]).toMatch(/^ 2 ended\s+clear $/);
    expect(rows[2]).toMatch(/^ ▌ ✓ docs/);
    view.update({ ...workspace([]), history: [gone("g4", "new", "Done."), ...history] }, NOW);
    rows = await lines();
    expect(rows[0]).toMatch(/^ 4 ended/);
    expect(rows[4]).toMatch(/^ ▌ ✓ docs/);
    // Its own leaving puts the cursor on what took its place.
    view.update({ ...workspace([]), history: history.slice(0, 2) }, NOW);
    rows = await lines();
    expect(rows[2]).toMatch(/^ ▌ – scout/);
    harness.mockInput.pressKey("h");
    expect(calls.at(-1)).toBe("hide g2");
    harness.renderer.destroy();
  });

  test("a click on a row opens that agent's report", async () => {
    const { harness, view, calls, lines } = await setup();
    view.update({ ...workspace([]), history }, NOW);
    await lines();
    await harness.mockMouse.click(6, 3);
    await harness.mockMouse.click(30, 2);
    const rows = await lines();
    expect(rows[2]).toMatch(/^ ▌ – scout/);
    // The rows under the list are not an agent.
    await harness.mockMouse.click(6, 6);
    await harness.mockMouse.click(6, 13);
    expect(calls).toEqual(["report g1", "report g2"]);
    harness.renderer.destroy();
  });

  test("clearing asks first, by c or a click on the word, and only y does it", async () => {
    const { harness, view, calls, lines, text } = await setup();
    view.update({ ...workspace([]), history }, NOW);
    const rows = await lines();
    harness.mockInput.pressKey("c");
    expect(await text()).toContain("Clear the history of ended agents? y: yes · any other key: no");
    // Any other key is the answer no, and nothing else.
    harness.mockInput.pressKey("h");
    expect(await text()).not.toContain("Clear the history");
    expect(calls).toEqual([]);
    harness.mockInput.pressKey("c");
    harness.mockInput.pressKey("y");
    expect(calls).toEqual(["clear"]);
    expect(await text()).toContain("enter: report");

    // Only the word at the right of the title asks.
    await harness.mockMouse.click(3, 0);
    expect(await text()).not.toContain("Clear the history");
    await harness.mockMouse.click(rows[0]?.indexOf("clear") ?? 0, 0);
    expect(await text()).toContain("Clear the history of ended agents?");
    // The state coming again does not take the question away.
    view.update({ ...workspace([]), history: structuredClone(history) }, NOW + 500);
    expect(await text()).toContain("Clear the history of ended agents?");
    harness.mockInput.pressKey("y");
    expect(calls).toEqual(["clear", "clear"]);
    // A click on a row while it asks is an answer no and opens the report.
    harness.mockInput.pressKey("c");
    await harness.mockMouse.click(6, 1);
    expect(await text()).not.toContain("Clear the history");
    harness.mockInput.pressKey("y");
    expect(calls).toEqual(["clear", "clear", "report g3"]);
    harness.renderer.destroy();
  });

  test("an empty history says so, and has nothing to act on", async () => {
    const { harness, view, calls, lines, text } = await setup(34, 6);
    view.update(workspace([]), NOW);
    expect((await lines()).join("").trim()).toBe("no ended agents");
    for (const key of ["j", "k", "h", "c", "y"]) harness.mockInput.pressKey(key);
    harness.mockInput.pressEnter();
    await harness.mockMouse.click(30, 0);
    harness.mockInput.pressKey("y");
    expect(calls).toEqual([]);
    expect((await lines()).join("").trim()).toBe("no ended agents");

    // A question that was open when the list emptied is gone with it.
    view.update({ ...workspace([]), history }, NOW);
    harness.mockInput.pressKey("c");
    view.update(workspace([]), NOW);
    view.update({ ...workspace([]), history }, NOW);
    harness.mockInput.pressKey("y");
    expect(calls).toEqual([]);
    expect(await text()).toContain("3 ended");

    view.showMessage("The daemon is not running.");
    expect((await lines()).join("").trim()).toBe("The daemon is not running.");
    harness.mockInput.pressKey("h");
    harness.mockInput.pressEnter();
    expect(calls).toEqual([]);
    harness.renderer.destroy();
  });

  test("a list longer than the pane scrolls to the cursor, and the title counts them all", async () => {
    const { harness, view, calls, lines } = await setup(34, 10);
    const many = Array.from({ length: 12 }, (_, i) => gone(`m${i + 1}`, `agent${i + 1}`, "Done."));
    view.update({ ...workspace([]), history: many }, NOW);
    let rows = await lines();
    expect(rows[0]).toMatch(/^ 12 ended\s+clear $/);
    expect(rows.join("\n")).toContain("agent1 ");
    expect(rows.join("\n")).not.toContain("agent12");
    // The title and the rows of the chosen one keep their place.
    expect(rows.slice(1).join(" ").replace(/\s+/g, " ")).toContain(
      "Done. enter: report · h: hide · c: clear",
    );
    for (let i = 0; i < 11; i++) harness.mockInput.pressKey("j");
    view.update({ ...workspace([]), history: many }, NOW);
    rows = await lines();
    expect(rows[0]).toMatch(/^ 12 ended/);
    expect(rows.some((row) => /▌ ✓ agent12/.test(row))).toBe(true);
    harness.mockInput.pressEnter();
    expect(calls).toEqual(["report m12"]);
    harness.renderer.destroy();
  });
});

describe("the report of an ended agent", () => {
  const ended: EndedAgent = {
    id: "g2",
    name: "fix",
    role: "developer",
    task: "Fix the parser.\nThen run the tests.",
    result: "Fixed.\nThe parser took a tab for a space.",
    costUsd: 1.5,
    endedAt: NOW - 5 * 60_000,
  };
  function api(agent: EndedAgent) {
    const calls: [string, string, unknown][] = [];
    const wizard: WizardApi = {
      roles: [],
      profiles: [],
      call: async <T>(method: string, path: string, body?: unknown) => {
        calls.push([method, path, body]);
        return (path.startsWith("/agents/ended") ? agent : {}) as T;
      },
    };
    return { wizard, calls };
  }
  const texts = (rows: Row[]) =>
    rows.map((row) => ("text" in row ? row.text : "label" in row ? `[${row.label}]` : ""));

  test("shows the task and the whole report, and can take the agent out of the history", async () => {
    const { wizard, calls } = api(ended);
    const screen = await endedScreen(wizard, "g2", NOW);
    expect(calls).toEqual([["GET", "/agents/ended?id=g2", undefined]]);
    expect(screen.title).toBe("Ended agent");
    expect(texts(screen.rows)).toEqual([
      "fix",
      "developer · $1.50 · ended 5 min ago",
      "",
      "Task",
      "Fix the parser.\nThen run the tests.",
      "",
      "Report",
      "Fixed.\nThe parser took a tab for a space.",
      "",
      "[Hide from the history]",
      "[Close]",
    ]);
    const [hide, close] = screen.rows.filter((row) => row.kind === "button");
    expect(await close?.run({})).toEqual({ close: true });
    expect(calls).toHaveLength(1);
    expect(await hide?.run({})).toEqual({ close: true });
    expect(calls.at(-1)).toEqual(["POST", "/agents/history/hide", { id: "g2" }]);
  });

  test("says what is missing: no task, no report, no cost, a role equal to the name", async () => {
    const bare = { ...ended, id: "a b&c", role: "fix", task: null, result: null, costUsd: null };
    const { wizard, calls } = api(bare);
    const shown = texts((await endedScreen(wizard, "a b&c", NOW)).rows);
    // The id goes into the address whole.
    expect(calls[0]?.[1]).toBe("/agents/ended?id=a%20b%26c");
    expect(shown[1]).toBe("ended 5 min ago");
    expect(shown[4]).toBe("(no task: started to wait for one)");
    expect(shown[7]).toBe("It was stopped without a report.");
    // An agent the daemon does not have among the ended ones: its refusal is the wizard's to show.
    const refusing: WizardApi = {
      roles: [],
      profiles: [],
      call: async () => {
        throw new Error("That agent is not among the ended ones.");
      },
    };
    expect(endedScreen(refusing, "nobody", NOW)).rejects.toThrow("not among the ended ones");
  });
});

describe("what the side panes want and what they draw", () => {
  const step = {
    attempt: 1,
    dependsOn: [],
    agent: null,
    result: null,
    error: null,
    needsAttention: false,
  };
  const run = (id: number, state: WorkflowRunInfo["state"], steps: string[]): WorkflowRunInfo => ({
    id,
    name: "feature",
    input: "",
    state,
    startedBy: "user",
    createdAt: NOW,
    finishedAt: null,
    costUsd: 1,
    steps: steps.map((name) => ({ ...step, id: name, state: "done" as const })),
  });
  const gone = (id: string, result: string | null) => ({
    id,
    name: id,
    role: "developer",
    result,
    costUsd: 0.5,
    endedAt: 1,
  });
  const quietState: WorkspaceState = { ...workspace([]), costs: { totalUsd: 0 } };
  const busy: WorkspaceState = {
    ...workspace(
      [
        agent("dev", { activity: "needs_user", detail: "permission: Bash", open: true }),
        agent("rev", { activity: "needs_user" }),
        agent("doc", { activity: "working", detail: "Edit" }),
      ],
      { telemetry, activity: "needs_user", detail: "permission: Write" },
    ),
    costs: { totalUsd: 2, limits: [5, 10], crossed: null },
    workflows: [
      run(7, "running", ["explore", "build", "review"]),
      run(6, "running", []),
      run(5, "done", ["explore", "build"]),
      run(4, "failed", ["explore"]),
      run(3, "cancelled", []),
    ],
    history: [
      gone("g3", "Fixed the parser, which took a tab for a space in three places of the file."),
      gone("g2", null),
      gone("g1", "Done."),
    ],
  };
  const states: [string, WorkspaceState][] = [
    ["nothing to show", quietState],
    ["a lot to show", busy],
    ["one run with steps", { ...quietState, workflows: [run(2, "running", ["a", "b"])] }],
    ["one ended run", { ...quietState, workflows: [run(2, "done", ["a", "b"])] }],
    ["a limit that was passed", { ...quietState, costs: { totalUsd: 7, limits: [5], crossed: 5 } }],
    [
      "one waiting without a word",
      { ...quietState, agents: [agent("rev", { activity: "needs_user" })] },
    ],
    ["one ended agent", { ...quietState, history: [gone("g1", null)] }],
  ];

  /** The rows a pane draws for a state in a pane with room to spare: up to its last text. */
  async function drawnRows(
    create: (renderer: Parameters<typeof createStatusView>[0]) => {
      update(state: WorkspaceState, nowMs: number): void;
    },
    state: WorkspaceState,
    width = 30,
  ): Promise<number> {
    const harness = await createTestRenderer({ width, height: 60 });
    create(harness.renderer).update(state, NOW);
    await harness.renderOnce();
    const rows = harness.captureCharFrame().trimEnd().split("\n");
    harness.renderer.destroy();
    return rows.length;
  }

  test("the numbers are what the state has to show", () => {
    expect(sideWants(quietState)).toEqual({
      status: 5,
      usage: 7,
      runs: 1,
      runsDone: 1,
      history: 1,
    });
    expect(sideWants(busy)).toEqual({
      // Five of the subject, an empty row, the title, two with a word and one without.
      status: 5 + 2 + 2 + 1 + 2,
      usage: 9,
      // A line a run and one a step.
      runs: 4 + 1,
      // The title and a line a run: their steps are in the designer.
      runsDone: 1 + 3,
      history: 1 + 3 + HISTORY_FOOT,
    });
    // A workspace that is down wants what an empty one wants.
    expect(sideWants({ ...quietState, up: false, main: null })).toEqual(sideWants(quietState));
    expect(sideWants(busy)).not.toEqual(sideWants(quietState));
    // What changes nothing a pane has to show changes no want.
    const other = structuredClone(busy);
    (other.agents[2] as AgentInfo).detail = "Bash";
    other.costs = { totalUsd: 3, limits: [5, 10], crossed: null };
    expect(sideWants(other)).toEqual(sideWants(busy));
  });

  test("the status, usage and runs panes draw exactly the rows they ask for", async () => {
    for (const [name, state] of states) {
      const wants = sideWants(state);
      for (const width of [24, 30, 42]) {
        const drawn = {
          status: await drawnRows((renderer) => createStatusView(renderer), state, width),
          usage: await drawnRows((renderer) => createUsageView(renderer), state, width),
          runs: await drawnRows(
            (renderer) => createRunsView(renderer, { ...noRuns, ended: false }),
            state,
            width,
          ),
          runsDone: await drawnRows(
            (renderer) => createRunsView(renderer, { ...noRuns, ended: true }),
            state,
            width,
          ),
        };
        expect([name, width, drawn]).toEqual([
          name,
          width,
          { status: wants.status, usage: wants.usage, runs: wants.runs, runsDone: wants.runsDone },
        ]);
      }
    }
  });

  test("the history pane fits the rows it asks for: title, list and the chosen one's rows", async () => {
    for (const [name, state] of states) {
      const want = sideWants(state).history;
      const count = state.history?.length ?? 0;
      for (const width of [24, 34, 48]) {
        const harness = await createTestRenderer({ width, height: want });
        const view = createHistoryView(harness.renderer, noHistory);
        view.update(state, NOW);
        const frame = async () => {
          await harness.renderOnce();
          return harness.captureCharFrame().split("\n").slice(0, want);
        };
        let rows = await frame();
        if (count === 0) {
          expect([name, rows.join("").trim()]).toEqual([name, "no ended agents"]);
        } else {
          expect(rows[0]).toMatch(new RegExp(`^ ${count} ended\\s+clear $`));
          // Every agent has its line, whichever is chosen, and the keys are there whole.
          for (let chosen = 0; chosen < count; chosen++) {
            rows = await frame();
            const list = rows.slice(1, 1 + count);
            expect(list.map((row) => row.slice(3).trim().split(" ")[1])).toEqual(
              (state.history ?? []).map((entry) => entry.name),
            );
            expect(list.findIndex((row) => row.startsWith(" ▌"))).toBe(chosen);
            const foot = rows
              .slice(1 + count)
              .map((row) => row.trim())
              .filter(Boolean);
            expect(foot.length).toBeGreaterThanOrEqual(2);
            expect(foot.length).toBeLessThanOrEqual(HISTORY_FOOT);
            expect(foot.join(" ")).toContain("enter: report · h: hide · c: clear");
            harness.mockInput.pressKey("j");
          }
          // The question of clearing fits the same rows.
          harness.mockInput.pressKey("c");
          rows = await frame();
          expect(rows.slice(1, 1 + count).join("")).toContain(state.history?.[0]?.name ?? "");
          const asked = rows.join(" ").replace(/\s+/g, " ");
          expect(asked).toContain("Clear the history of ended agents? y: yes · any other key");
          // Its answer line is one row and is cut where the pane is narrower than it.
          if (width >= 28) expect(asked).toContain("y: yes · any other key: no");
        }
        harness.renderer.destroy();
      }
    }
  });

  test("with room in the column every pane has the rows it draws", () => {
    for (const [, state] of states) {
      const wants = sideWants(state);
      const made = sideHeights(60, wants);
      expect(made?.left.slice(0, 4)).toEqual([
        wants.status,
        wants.usage,
        wants.runs,
        wants.runsDone,
      ]);
      expect(made?.right[1]).toBe(wants.history);
    }
  });

  test("a status pane that knows no cost has a row less: model and cost share one", async () => {
    const state = workspace([]);
    expect(await drawnRows((renderer) => createStatusView(renderer), state)).toBe(4);
    expect(sideWants(state).status).toBe(4);
  });

  /** A pane of `width` by `height` with one of the column views in it. */
  async function column(width: number, height: number) {
    const harness = await createTestRenderer({ width, height });
    const calls: string[] = [];
    const lines = async () => {
      await harness.renderOnce();
      return harness.captureCharFrame().split("\n").slice(0, height);
    };
    return { harness, calls, lines };
  }
  /** The rows that are the title of a part. */
  const titleRows = (rows: string[]) =>
    rows.filter((row) => /^ (usage|workflows|runs done|dwa) ─+$/.test(row));
  const leftOptions = (calls: string[]) => ({
    runs: { open: (id: number) => calls.push(`run ${id}`), clear: () => calls.push("clear runs") },
    logo: { version: "1.2.3", settings: () => calls.push("logo") },
  });
  const rightOptions = (calls: string[]) => ({
    agents: { ...quiet, toggle: (id: string) => calls.push(`toggle ${id}`) },
    history: {
      report: (id: string) => calls.push(`report ${id}`),
      hide: (id: string) => calls.push(`hide ${id}`),
      clear: () => calls.push("clear"),
    },
  });

  test("the left column is one pane: every part under its title, at the rows it asks for", async () => {
    for (const [name, state] of states) {
      for (const height of [47, 30, 14]) {
        const { harness, calls, lines } = await column(30, height);
        const view = createLeftView(harness.renderer, leftOptions(calls));
        view.update(state, NOW);
        const rows = await lines();
        const parts = sideHeights(height, sideWants(state))?.left ?? [];
        expect(parts).toHaveLength(5);
        // The status has the pane's own title; each part after it a row of its own for one.
        let at = parts[0] ?? 0;
        const titles = ["usage", "workflows", "runs done", APP_NAME];
        titles.forEach((title, index) => {
          expect([name, height, rows[at]]).toEqual([
            name,
            height,
            ` ${title} ${"─".repeat(30 - title.length - 2)}`,
          ]);
          at += 1 + (parts[index + 1] ?? 0);
        });
        expect(at).toBe(height);
        expect(titleRows(rows)).toHaveLength(4);
        expect(rows[0]?.trim()).toMatch(/^[A-Z]+$/);
        // A message stops the logo, whose timer would outlive the pane here.
        view.showMessage("");
        harness.renderer.destroy();
      }
    }
  });

  test("the parts of the left column are what their panes were, clicks included", async () => {
    const { harness, calls, lines } = await column(30, 47);
    const view = createLeftView(harness.renderer, leftOptions(calls));
    view.update(busy, NOW);
    const rows = await lines();
    const text = rows.join("\n");
    expect(text).toContain("NEEDS YOU");
    expect(text).toContain("context");
    expect(text).toContain("3 ended");
    expect(rows.at(-1)).toContain(`${APP_NAME} 1.2.3`);
    // A run in progress and an ended one open at a click, each in its own list.
    const running = rows.findIndex((row) => row.startsWith(" workflows ")) + 1;
    const ended = rows.findIndex((row) => row.startsWith(" runs done ")) + 1;
    await harness.mockMouse.click(4, running);
    await harness.mockMouse.click(4, ended + 1);
    expect(calls).toEqual(["run 7", "run 5"]);
    // The title of the ended runs clears them, and the logo opens its settings.
    await harness.mockMouse.click(28, ended);
    await harness.mockMouse.click(4, 45);
    expect(calls.slice(2)).toEqual(["clear runs", "logo"]);
    view.showMessage("");
    harness.renderer.destroy();
  });

  test("a left column too short for its parts has the status alone, and a message hides the rest", async () => {
    const short = await column(30, 8);
    createLeftView(short.harness.renderer, leftOptions(short.calls)).update(quietState, NOW);
    const rows = await short.lines();
    expect(rows[0]?.trim()).toBe("MAIN");
    expect(rows.join("")).not.toContain("─");
    short.harness.renderer.destroy();

    const { harness, calls, lines } = await column(30, 47);
    const view = createLeftView(harness.renderer, leftOptions(calls));
    view.update(busy, NOW);
    view.showMessage("The daemon does not answer.");
    const told = (await lines()).join("\n");
    expect(told).toContain("The daemon does not answer.");
    expect(titleRows(told.split("\n"))).toEqual([]);
    // The next state brings every part back.
    view.update(quietState, NOW);
    expect(titleRows(await lines())).toHaveLength(4);
    view.showMessage("");
    harness.renderer.destroy();
  });

  test("the right column is one pane: the agents, then the history under its title", async () => {
    for (const [name, state] of states) {
      const { harness, calls, lines } = await column(34, 47);
      createRightView(harness.renderer, rightOptions(calls)).update(state, NOW);
      const rows = await lines();
      const [agentRows, historyRows] = sideHeights(47, sideWants(state))?.right ?? [0, 0];
      const count = state.history?.length ?? 0;
      // The key that gives the history the keyboard is named while there is something in it.
      expect([name, rows[agentRows]]).toEqual([
        name,
        count > 0 ? ` history ${"─".repeat(20)} tab ` : ` history ${"─".repeat(25)}`,
      ]);
      expect(agentRows + 1 + historyRows).toBe(47);
      expect(rows[agentRows + 1]?.trim()).toMatch(
        count > 0 ? new RegExp(`^${count} ended\\s+clear$`) : /^no ended agents$/,
      );
      expect(rows[0]?.trim().startsWith("AGENTS")).toBe(true);
      harness.renderer.destroy();
    }
  });

  test("one list of the right column has the keyboard: tab or a click gives it to the other", async () => {
    const { harness, calls, lines } = await column(34, 47);
    const view = createRightView(harness.renderer, rightOptions(calls));
    const state = { ...busy, agents: [agent("dev"), agent("rev")] };
    view.update(state, NOW);
    const marks = async () => {
      const rows = await lines();
      const title = rows.findIndex((row) => row.startsWith(" history "));
      const mark = (list: string[]) =>
        list.map((row) => row[1]).find((char) => char === "▌" || char === "│");
      return [mark(rows.slice(0, title)), mark(rows.slice(title + 1))];
    };
    // The agents have it first: h is no key of theirs, and the history's cursor is thin.
    expect(await marks()).toEqual(["▌", "│"]);
    harness.mockInput.pressKey("h");
    expect(calls).toEqual([]);

    harness.mockInput.pressTab();
    expect(await marks()).toEqual(["│", "▌"]);
    harness.mockInput.pressKey("j");
    harness.mockInput.pressKey("h");
    expect(calls).toEqual(["hide g2"]);
    // The agents' keys do nothing meanwhile: enter is the history's.
    harness.mockInput.pressEnter();
    expect(calls).toEqual(["hide g2", "report g2"]);

    harness.mockInput.pressTab();
    expect(await marks()).toEqual(["▌", "│"]);
    harness.mockInput.pressEnter();
    expect(calls.at(-1)).toBe("toggle id-dev");

    // A click on an ended agent opens its report and gives the history the keyboard.
    const rows = await lines();
    const title = rows.findIndex((row) => row.startsWith(" history "));
    await harness.mockMouse.click(6, title + 2);
    expect(calls.at(-1)).toBe("report g3");
    expect(await marks()).toEqual(["│", "▌"]);
    // And a click on an agent gives it back.
    const dev = rows.findIndex((row) => row.includes("dev"));
    await harness.mockMouse.click(6, dev);
    expect(await marks()).toEqual(["▌", "│"]);
    harness.renderer.destroy();
  });

  test("an empty history never has the keyboard", async () => {
    const { harness, calls, lines } = await column(34, 30);
    const view = createRightView(harness.renderer, rightOptions(calls));
    const state = { ...quietState, agents: [agent("dev")], history: [gone("g1", "Done.")] };
    view.update(state, NOW);
    harness.mockInput.pressTab();
    harness.mockInput.pressKey("h");
    expect(calls).toEqual(["hide g1"]);
    // The last ended agent is hidden: the keys are the agents' again.
    view.update({ ...state, history: undefined }, NOW);
    expect((await lines()).join("\n")).not.toContain("tab");
    harness.mockInput.pressTab();
    harness.mockInput.pressEnter();
    expect(calls).toEqual(["hide g1", "toggle id-dev"]);
    harness.renderer.destroy();
  });
});
