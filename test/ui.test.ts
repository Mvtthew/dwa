import { afterEach, describe, expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { contextText } from "../src/shared/context.ts";
import type { AgentInfo, WorkflowRunInfo, WorkspaceState } from "../src/shared/protocol.ts";
import { createAgentsView } from "../src/ui/agents.ts";
import {
  agentsRange,
  agentsSummary,
  bar,
  formatKey,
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
import { createStatusView } from "../src/ui/status.ts";
import { createTopbarView } from "../src/ui/topbar.ts";

const noActions = { run() {}, clearHistory() {}, version: "1.2.3" };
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
  clearHistory() {},
};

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

describe("workflows in the status pane", () => {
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

  test("the pane draws them, and has no section without runs", async () => {
    const harness = await createTestRenderer({ width: 30, height: 40 });
    const view = createStatusView(harness.renderer, noActions);
    view.update({ ...workspace([]), workflows: [run, { ...run, id: 2, state: "done" }] }, NOW);
    await harness.renderOnce();
    const frame = harness.captureCharFrame();
    expect(frame).toContain("WORKFLOWS");
    expect(frame).toMatch(/#3 feature\s+running/);
    expect(frame).toContain("  ✓ explore");
    expect(frame).toContain("  ◆ build needs you");
    expect(frame).toContain("  ○ review");
    expect(frame).toMatch(/HISTORY 1\s+clear/);
    expect(frame).toMatch(/#2 feature\s+done/);

    view.update(workspace([]), NOW);
    await harness.renderOnce();
    expect(harness.captureCharFrame()).not.toContain("WORKFLOWS");
    harness.renderer.destroy();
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
    const pressed: [string, string | undefined][] = [];
    const view = createStatusView(harness.renderer, {
      run: (action, subject) => pressed.push([action, subject]),
      clearHistory() {},
      version: "1.2.3",
    });
    view.update(workspace([], { detail: "I have started a reviewer agent on this branch." }), NOW);
    await harness.renderOnce();
    const lines = harness.captureCharFrame().split("\n");
    expect(lines[1]?.trim()).toBe("○ idle");
    expect(lines[2]).toContain("model N/A");
    await harness.mockMouse.click(4, 1);
    expect(pressed).toEqual([]);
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

  test("the name is drawn large over the version where the pane has room for it", async () => {
    const draw = async (width: number, height: number) => {
      const harness = await setup(width, height);
      createStatusView(harness.renderer, noActions).update(workspace([]), NOW);
      await harness.renderOnce();
      const rows = harness.captureCharFrame().trimEnd().split("\n");
      await dispose?.();
      dispose = undefined;
      return rows.map((row) => row.trimEnd());
    };
    const roomy = await draw(30, 50);
    expect(roomy.slice(-2)).toEqual([" │____╱  ╲_╱╲_╱_╱   ╲_╲", " dwa 1.2.3"]);
    expect(roomy.at(-6)).toBe("  ______        ___");
    // Too narrow or too short: the version alone, and the text above stays.
    for (const rows of [await draw(20, 50), await draw(30, 18)]) {
      expect(rows.at(-1)).toBe(" dwa 1.2.3");
      expect(rows.join("\n")).not.toContain("╲_╲");
      expect(rows.join("\n")).toContain("USAGE");
    }
  });

  test("the status pane has no shortcut buttons: they are in the top bar", async () => {
    const harness = await setup(30, 42);
    const view = createStatusView(harness.renderer, noActions);
    view.update(workspace([agent("dev")]), NOW);
    await harness.renderOnce();
    const frame = harness.captureCharFrame();
    for (const gone of ["▸ Workflows  w", "▸ Detach  d", "shortcuts  ctrl+q, then"]) {
      expect(frame).not.toContain(gone);
    }
    expect(frame).toContain("dwa 1.2.3");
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

describe("clicking lines of the status pane", () => {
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
    const pressed: [string, string | undefined][] = [];
    const view = createStatusView(harness.renderer, {
      run: (action, subject) => pressed.push([action, subject]),
      clearHistory() {},
      version: "1.2.3",
    });
    view.update(
      {
        ...workspace([agent("dev")]),
        workflows: [run],
        questions: [question],
        inbox: [{ id: 1, from: "dev", body: "The fix is ready for review.", createdAt: NOW }],
      },
      NOW,
    );
    await harness.renderOnce();
    const lines = harness.captureCharFrame().split("\n");
    const click = async (part: string) => {
      const row = lines.findIndex((line) => line.includes(part));
      expect(row).toBeGreaterThan(-1);
      await harness.mockMouse.click(4, row);
      await harness.renderOnce();
    };
    await click("#3 feature");
    await click("● build");
    await click("USAGE");
    harness.renderer.destroy();
    expect(pressed).toEqual([
      ["design", "run:3"],
      ["design", "run:3"],
    ]);
  });

  test("after a message replaced the text nothing is clickable", async () => {
    const harness = await createTestRenderer({ width: 30, height: 50 });
    const pressed: string[] = [];
    const view = createStatusView(harness.renderer, {
      run: (action) => pressed.push(action),
      clearHistory() {},
      version: "1.2.3",
    });
    view.update({ ...workspace([agent("dev")]), workflows: [run], questions: [question] }, NOW);
    await harness.renderOnce();
    const row = harness
      .captureCharFrame()
      .split("\n")
      .findIndex((line) => line.includes("#3 feature"));
    view.showMessage("The daemon is not running.");
    await harness.renderOnce();
    await harness.mockMouse.click(4, row);
    harness.renderer.destroy();
    expect(pressed).toEqual([]);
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
    const segments = topbarModel(busy(), 140);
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
      "? 2",
      "✉ 1",
      "Ctrl+Q then key · Alt+key",
      "│",
      "Detach",
      "Stop",
    ]);
    // The buttons that leave the workspace end at the right edge.
    const stop = segments.at(-1);
    expect([(stop?.x ?? 0) + (stop?.text.length ?? 0), stop?.action]).toEqual([
      140,
      { workspace: "stop" },
    ]);
    expect(topbarHit(segments, 140 - " Detach  Stop ".length)?.action).toEqual({
      workspace: "detach",
    });
    expect(segments.find((segment) => segment.text === " Shell ")?.on).toBe(true);
    // A question to the user makes the count stand out.
    expect(segments.find((segment) => segment.text === " ? 2 ")?.tone).toBe("attention");
    expect(topbarHit(segments, 1)?.action).toEqual({ menu: "Workflows" });
    expect(topbarHit(segments, " Workflows ".length)?.action).toEqual({ menu: "Agents" });
    const separator = segments.find((segment) => segment.quiet);
    expect(topbarHit(segments, separator?.x ?? -1)).toBeUndefined();
  });

  test("a narrow bar leaves out from the right, and nothing waiting shows no counts", () => {
    const quietBar = topbarModel(workspace([]), 120).map((segment) => segment.text.trim());
    expect(quietBar).not.toContain("? 0");
    const narrow = topbarModel(busy(), 40).map((segment) => segment.text.trim());
    expect(narrow).toContain("Workspace");
    expect(narrow).not.toContain("✉ 1");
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
      "Workflows  Agents  Panes  Workspace  │  Shell  Feed  │  Report  Cost  │  ? 2  ✉ 1",
    );
    expect(line.endsWith(" Detach  Stop ")).toBe(true);
    for (const label of ["Agents", "Shell", "Feed", "Report", "? 2", "✉ 1", "Detach", "Stop"]) {
      await harness.mockMouse.click(line.indexOf(label), 0);
    }
    harness.renderer.destroy();
    expect(pressed).toEqual([
      [{ menu: "Agents" }, line.indexOf("Agents") - 1],
      [{ toggle: "shell" }, line.indexOf("Shell") - 1],
      [{ toggle: "feed" }, line.indexOf("Feed") - 1],
      [{ popup: "fixes", subject: "report" }, line.indexOf("Report") - 1],
      [{ popup: "questions" }, line.indexOf("? 2") - 1],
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
  const history = [
    {
      id: "g2",
      name: "fix",
      role: "developer",
      result: "Fixed the parser.",
      costUsd: 1.5,
      endedAt: 2,
    },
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

  test("the ended agents come under the tree with what each cost", () => {
    const rows = tree({ ...workspace([agent("a")]), history });
    const past = rows.filter((row) => row.kind === "history" || row.kind === "history-head");
    expect(past.map((row) => row.key)).toEqual(["history", "gone:g2", "gone:g1"]);
    expect(past.map((row) => drawn(row, 26))).toEqual([
      ["", "HISTORY 2            clear"],
      ["✓ fix  developer     $1.50"],
      ["– scout"],
    ]);
    // They are not counted among the agents.
    expect(agentsRange(rows, 0, 40)).toBe("AGENTS 1");
    expect(tree(workspace([agent("a")])).some((row) => row.kind === "history-head")).toBe(false);
  });

  test("the pane clears the history after asking, and opens the tools at a click", async () => {
    const harness = await createTestRenderer({ width: 34, height: 30 });
    let cleared = 0;
    const tooled: string[] = [];
    const view = createAgentsView(harness.renderer, {
      ...quiet,
      clearHistory: () => cleared++,
      tools: (id) => tooled.push(id),
    });
    view.update(
      { ...workspace([agent("a", { capabilities: summary, toolsUsed: ["Read"] })]), history },
      NOW,
    );
    await harness.renderOnce();
    let lines = harness.captureCharFrame().split("\n");
    expect(lines.some((line) => line.includes("HISTORY 2") && line.includes("clear"))).toBe(true);
    expect(lines.some((line) => line.includes("✓ fix") && line.includes("$1.50"))).toBe(true);

    const button = lines.findIndex((line) => line.includes("tools (1/2)"));
    expect(button).toBeGreaterThan(-1);
    await harness.mockMouse.click(4, button);
    expect(tooled).toEqual(["id-a"]);

    harness.mockInput.pressKey("c");
    await harness.renderOnce();
    expect(harness.captureCharFrame()).toContain("Clear the history");
    harness.mockInput.pressKey("n");
    expect(cleared).toBe(0);
    // A click on the title asks the same.
    await harness.mockMouse.click(
      4,
      lines.findIndex((line) => line.includes("HISTORY 2")),
    );
    harness.mockInput.pressKey("y");
    expect(cleared).toBe(1);

    // An ended agent's report is shown under the list when it is chosen.
    await harness.mockMouse.click(
      4,
      lines.findIndex((line) => line.includes("✓ fix")),
    );
    await harness.renderOnce();
    lines = harness.captureCharFrame().split("\n");
    expect(lines.some((line) => line.includes("Fixed the parser."))).toBe(true);
    harness.renderer.destroy();
  });

  test("the status pane lists the ended runs with their cost, each a line that opens into its steps", async () => {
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
    expect(statusModel(state, NOW, new Set([3])).history.map((line) => line.steps.length)).toEqual([
      0, 1,
    ]);

    const harness = await createTestRenderer({ width: 30, height: 50 });
    let cleared = 0;
    const opened: (string | undefined)[] = [];
    const view = createStatusView(harness.renderer, {
      ...noActions,
      run: (_action, subject) => opened.push(subject),
      clearHistory: () => cleared++,
    });
    view.update(state, NOW);
    const frame = async () => {
      await harness.renderOnce();
      return harness.captureCharFrame().split("\n");
    };
    let lines = await frame();
    expect(lines.some((line) => /#5 feature\s+\$0\.50 running/.test(line))).toBe(true);
    expect(lines.some((line) => /● build\s+\$0\.50/.test(line))).toBe(true);
    expect(lines.some((line) => /▸ #4 feature\s+\$2\.25 done/.test(line))).toBe(true);
    expect(lines.some((line) => /✓ build/.test(line))).toBe(false);
    expect(lines.some((line) => /▸ #3 feature\s+\$2\.25 failed/.test(line))).toBe(true);

    // A click on an ended run shows its steps and opens nothing; a step opens the run.
    await harness.mockMouse.click(
      4,
      lines.findIndex((line) => line.includes("#4 feature")),
    );
    lines = await frame();
    expect(lines.some((line) => /▾ #4 feature/.test(line))).toBe(true);
    expect(lines.some((line) => /▸ #3 feature/.test(line))).toBe(true);
    const stepLine = lines.findIndex((line) => /✓ build\s+\$2\.25/.test(line));
    expect(stepLine).toBeGreaterThan(-1);
    expect(opened).toEqual([]);
    await harness.mockMouse.click(4, stepLine);
    expect(opened).toEqual(["run:4"]);
    // It stays open when the state comes again, and closes at the next click.
    view.update(structuredClone(state), NOW + 1000);
    lines = await frame();
    expect(lines.some((line) => /▾ #4 feature/.test(line))).toBe(true);
    await harness.mockMouse.click(
      4,
      lines.findIndex((line) => line.includes("#4 feature")),
    );
    lines = await frame();
    expect(lines.some((line) => /▸ #4 feature/.test(line))).toBe(true);
    expect(lines.some((line) => /✓ build/.test(line))).toBe(false);
    // A run in progress opens at a click on its name, as before.
    await harness.mockMouse.click(
      4,
      lines.findIndex((line) => line.includes("#5 feature")),
    );
    expect(opened).toEqual(["run:4", "run:5"]);
    const title = lines.findIndex((line) => line.includes("HISTORY 2"));
    // Only the word at the right clears.
    await harness.mockMouse.click(3, title);
    expect(cleared).toBe(0);
    await harness.mockMouse.click(lines[title]?.indexOf("clear") ?? 0, title);
    expect(cleared).toBe(1);
    harness.renderer.destroy();
  });
});
