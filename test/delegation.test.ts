import { beforeEach, describe, expect, test } from "bun:test";
import { Store } from "../src/daemon/db.ts";
import { Delegation } from "../src/daemon/delegation.ts";
import { MAX_REMINDERS, Workflows } from "../src/daemon/workflows.ts";
import { Workspace } from "../src/daemon/workspace.ts";
import { claudeProvider } from "../src/providers/claude/launch.ts";
import type { Config } from "../src/shared/config.ts";
import type { AgentInfo } from "../src/shared/protocol.ts";
import { parseWorkflow } from "../src/shared/workflow.ts";
import { FakeTmux } from "./fake-tmux.ts";
import { testRoleFiles } from "./role-files.ts";

const config: Config = {
  keys: {},
  agents: [],
  layout: {},
  defaults: {},
  main: {},
  mcp: {},
  plugins: {},
  default_profile: "me",
  profiles: { me: { command: "/bin/claude_me", args: [], env: {} } },
};

/** The main session's id: the first one the workspace makes. */
const MAIN = "id-1";

let tmux: FakeTmux;
let store: Store;
let workspace: Workspace;
let workflows: Workflows;
let delegation: Delegation;
let counter: number;
/** The reports written, as path and text; the session files are left out. */
let written: [string, string][];
/** The text of the role file "lead", which a test may change. */
let lead: string;

beforeEach(async () => {
  config.main = {};
  lead = "lead = true";
  written = [];
  tmux = new FakeTmux();
  store = new Store(":memory:");
  counter = 0;
  workspace = new Workspace({
    store,
    run: tmux.run,
    provider: claudeProvider,
    projectRoot: "/project",
    socketPath: "/tmp/dwa.sock",
    selfArgv: ["bun", "/dwa/cli.ts"],
    runDir: "/project/.dwa/run",
    writeFile: (path, text) => {
      if (/report(-\d+)?\.md$/.test(path)) written.push([path, text]);
    },
    loadConfig: async () => config,
    roleFiles: {
      ...testRoleFiles({ lead: "lead = true" }),
      read: (path) =>
        path === "/project/.dwa/roles/lead.toml"
          ? lead
          : testRoleFiles({ lead: "lead = true" }).read(path),
    },
    schedule: () => undefined,
    env: {},
    newId: () => `id-${++counter}`,
    now: () => 1000 + counter,
  });
  workflows = new Workflows({
    store,
    workspace,
    projectRoot: "/project",
    now: () => 1000 + counter,
    load: (name) => parseWorkflow('[steps.only]\nrole = "explore"\nprompt = "Look"', name),
  });
  delegation = new Delegation({ store, workspace, now: () => 1000 + counter });
  await workspace.up();
});

/** Lets queued work and the stops it asked for finish, then returns the agents. */
async function agents(): Promise<AgentInfo[]> {
  await delegation.settled();
  await workflows.settled();
  const state = await workspace.state();
  await delegation.settled();
  return state.agents;
}

async function names(): Promise<string[]> {
  return (await agents()).map((agent) => agent.name);
}

/** Starts a session the way `spawn_agent` does for the session `from`. */
function handOver(
  name: string,
  from = MAIN,
  more: { keep?: boolean; role?: string } = {},
): Promise<AgentInfo> {
  return workspace.spawn({ name, role: "explore", task: `Do ${name}`, from, ...more });
}

/** Starts a subleader the way the main leader does. */
function part(name: string): Promise<AgentInfo> {
  return handOver(name, MAIN, { role: "lead" });
}

function launchOf(agentId: string): { lead?: true; noSpawn?: true } {
  return JSON.parse(store.getLaunch(agentId) ?? "{}");
}

async function turnEnds(agentId: string): Promise<void> {
  workspace.hook({ agentId, event: "Stop", input: {} });
  await delegation.settled();
}

/** Messages waiting for a session, as text. */
function mail(agentId: string): string[] {
  return store.pendingMessages(agentId).map((message) => message.body);
}

/** How many reminders to report are waiting for a session. */
function reminders(agentId: string): number {
  return store.pendingMessages(agentId).filter((message) => message.fromId === "workspace").length;
}

function inbox(): string[] {
  return store
    .recentMessages("user", 20)
    .map((message) => `${store.getAgentName(message.fromId) ?? message.fromId}: ${message.body}`)
    .reverse();
}

describe("a session another session starts", () => {
  test("is told in its task to report, and who started it is recorded", async () => {
    const dev = await handOver("dev");
    expect(store.handover(dev.id)).toMatchObject({ spawnedBy: MAIN, keep: 0, finishedAt: null });
    const task = store.getRunning(dev.id)?.task ?? "";
    expect(task).toStartWith('Do dev\n\n---\n[dwa] "main" started you for this task');
    // Only the session the user talks to leads: an agent does its task itself.
    expect(task).toContain("Work in this session only");
    expect(task).toContain('call the dwa tool "finish_task"');
    // The result stays in the starter's context: short, with a document in the report file.
    expect(task).toContain("a few lines that stand alone");
    expect(task).toContain('goes into "report"');
    expect(task).toContain("Your session ends after that.");

    const kept = await handOver("kept", MAIN, { keep: true });
    expect(store.handover(kept.id)).toMatchObject({ keep: 1 });
    expect(store.getRunning(kept.id)?.task).toContain(
      "Your session stays open after that; report each later task the same way.",
    );
  });

  test("the user's own agents and workflow steps owe nothing", async () => {
    const mine = await workspace.spawn({ name: "mine", task: "Do it", keep: true });
    expect(store.handover(mine.id)).toBeNull();
    expect(store.getRunning(mine.id)?.task).toBe("Do it");
    // Someone who is not running cannot be owed anything either.
    const orphan = await workspace.spawn({ name: "orphan", task: "Do it", from: "gone" });
    expect(store.handover(orphan.id)).toBeNull();

    await workflows.start("one", "", MAIN);
    const step = (await agents()).find((agent) => agent.name === "only");
    expect(step && store.handover(step.id)).toBeNull();
    await turnEnds(step?.id ?? "");
    await workflows.settled();
    // The engine's reminder and nothing from here.
    expect(mail(step?.id ?? "")).toHaveLength(1);
    expect(mail(step?.id ?? "")[0]).toContain('Step "only" of workflow');
    await expect(delegation.finish(step?.id ?? "", "x")).rejects.toThrow(/"complete_step"/);
    await expect(delegation.finish(mine.id, "x")).rejects.toThrow(
      /Nobody is waiting for a result from this session/,
    );
  });
});

describe("who may start agents", () => {
  test("the main leader starts subleaders and workers, a subleader workers only", async () => {
    const api = await part("api");
    expect(launchOf(api.id)).toMatchObject({ lead: true });
    expect(launchOf(api.id).noSpawn).toBeUndefined();

    const dev = await handOver("dev", api.id);
    expect(launchOf(dev.id)).toMatchObject({ noSpawn: true });
    expect(launchOf(dev.id).lead).toBeUndefined();
    expect(store.handover(dev.id)).toMatchObject({ spawnedBy: api.id });

    await expect(handOver("more", api.id, { role: "lead" })).rejects.toThrow(
      /"lead" is a role that leads a part of the work; only the main session starts one\. Pick a role/,
    );
  });

  test("a session another one started starts nothing, with or without a task", async () => {
    const dev = await handOver("dev");
    expect(launchOf(dev.id)).toMatchObject({ noSpawn: true });
    await expect(handOver("helper", dev.id)).rejects.toThrow(
      /Only the main session and a session that leads a part start agents\. Do the task yourself, and ask "main"/,
    );
    // Without a task it owes no result, and is still the agent of the session that started
    // it: kept, with nothing to report, and one that starts nothing.
    const idle = await workspace.spawn({ name: "idle", role: "explore", from: MAIN });
    expect(store.handover(idle.id)).toMatchObject({ spawnedBy: MAIN, keep: 1 });
    expect(store.handover(idle.id)?.finishedAt).not.toBeNull();
    await turnEnds(idle.id);
    expect(reminders(idle.id)).toBe(0);
    await expect(workspace.spawn({ name: "x", from: idle.id })).rejects.toThrow(
      /ask "main" for what is outside it/,
    );
    expect(await names()).toEqual(["dev", "idle"]);
  });

  test("an agent started without a task is counted, ended with its part and its starter's to end", async () => {
    config.main = { max_workers: 1 };
    const api = await part("api");
    const idle = await workspace.spawn({ name: "idle", role: "explore", from: api.id });
    await expect(handOver("more", api.id)).rejects.toThrow(/1 is the most at a time/);
    expect(() => delegation.mayControl(api.id, idle.id)).not.toThrow();
    await workspace.stop("api");
    expect(await names()).toEqual([]);
  });

  test("a workflow is not a way around: a started session starts none, and a part's steps start nothing", async () => {
    const dev = await handOver("dev");
    await expect(workflows.start("one", "", dev.id)).rejects.toThrow(
      /Only the main session and a session that leads a part start a workflow/,
    );
    const api = await workspace.spawn({
      name: "api",
      role: "lead",
      task: "Do api",
      from: MAIN,
      narrowOnly: true,
      deny_tools: ["Bash"],
    });
    await workflows.start("one", "", api.id);
    const step = (await agents()).find((agent) => agent.name === "only");
    expect(launchOf(step?.id ?? "")).toMatchObject({ noSpawn: true });
    expect(JSON.parse(store.getLaunch(step?.id ?? "") ?? "{}").tools).not.toContain("Bash");
    await expect(handOver("third", step?.id ?? "")).rejects.toThrow(
      /A step of a workflow starts no agents/,
    );
    // A step of a run the main session or the user starts hands nothing on either.
    await workflows.cancel((await workspace.state()).workflows[0]?.id ?? 0, MAIN);
    await agents();
    await workflows.start("one", "", MAIN);
    const own = (await agents()).find((agent) => agent.name === "only");
    expect(launchOf(own?.id ?? "")).toMatchObject({ noSpawn: true });
    await expect(handOver("fourth", own?.id ?? "")).rejects.toThrow(
      /A step of a workflow starts no agents/,
    );
    await expect(workflows.start("one", "", own?.id ?? "")).rejects.toThrow(
      /A step of a workflow starts no workflow/,
    );
  });

  test("what a session is does not change when its role's file does", async () => {
    const api = await part("api");
    const dev = await handOver("dev", api.id);
    lead = "";
    await workspace.restart(api.id);
    expect(launchOf(api.id)).toMatchObject({ lead: true });
    expect(workspace.standing(api.id)).toBe("lead");
    lead = "lead = true";
    await workspace.restart(dev.id);
    expect(workspace.standing(dev.id)).toBe("worker");
  });

  test("a role that leads is an ordinary one for anyone but the main leader", async () => {
    const mine = await workspace.spawn({ name: "mine", role: "lead" });
    expect(launchOf(mine.id).lead).toBeUndefined();
    expect(launchOf(mine.id).noSpawn).toBeUndefined();
    // The user's own agent hands work on as before, but makes no subleader.
    await expect(handOver("sub", mine.id, { role: "lead" })).rejects.toThrow(
      /only the main session starts one, while it leads/,
    );
    const helper = await handOver("helper", mine.id);
    expect(launchOf(helper.id)).toMatchObject({ noSpawn: true });
  });

  test("a restart keeps what the session is", async () => {
    const api = await part("api");
    await workspace.restart(api.id);
    expect(launchOf(api.id)).toMatchObject({ lead: true });
    const dev = await handOver("dev", api.id);
    await workspace.restart(dev.id);
    expect(launchOf(dev.id)).toMatchObject({ noSpawn: true });
  });
});

describe("finish_task", () => {
  test("hands the result to the spawner, without a message to the user, and ends the session", async () => {
    const dev = await handOver("dev");
    expect(await delegation.finish(dev.id, "Fixed the parser.\nTests pass.")).toBe(
      "Result delivered to main. This session ends now.",
    );
    expect(await names()).toEqual([]);
    expect(mail(MAIN)).toEqual([
      'Result of "dev" (its session has ended):\n\nFixed the parser.\nTests pass.',
    ]);
    expect(inbox()).toEqual([]);
    // Ended as any stopped session: the row stays, with what a later reopening needs.
    expect(store.handover(dev.id)).toMatchObject({ state: "stopped", spawnedBy: MAIN });
    expect(store.handover(dev.id)?.finishedAt).not.toBeNull();
    expect(store.getLaunch(dev.id)).not.toBeNull();
    // The spawner is not told that it stopped as well.
    expect(mail(MAIN)).toHaveLength(1);
  });

  test("a kept session stays, can report again and is not reminded afterwards", async () => {
    const dev = await handOver("dev", MAIN, { keep: true });
    expect(await delegation.finish(dev.id, "First.")).toBe(
      "Result delivered to main. This session stays open.",
    );
    expect(await names()).toEqual(["dev"]);
    expect(mail(MAIN)[0]).toStartWith(
      'Result of "dev" (its session stays open; end it with stop_agent when you need it no more):',
    );
    await turnEnds(dev.id);
    expect(mail(dev.id)).toEqual([]);
    await delegation.finish(dev.id, "Second.");
    expect(inbox()).toEqual([]);
    expect(await names()).toEqual(["dev"]);
  });

  test("refuses an empty result, a result that is too long and a second report", async () => {
    const dev = await handOver("dev");
    await expect(delegation.finish(dev.id, "  ")).rejects.toThrow("The result is empty.");
    await expect(delegation.finish(dev.id, "x".repeat(40_000))).rejects.toThrow(/too long/);
    expect(await names()).toEqual(["dev"]);

    // The stop of a reported session is under way but not done: a second call changes nothing.
    store.setFinished(dev.id, 5);
    expect(await delegation.finish(dev.id, "Again.")).toBe(
      "Already reported; this session is ending.",
    );
    expect(mail(MAIN)).toEqual([]);
  });

  test("is refused while a question to the session is unanswered", async () => {
    const dev = await handOver("dev");
    const question = workspace.messaging.ask(MAIN, "dev", "Which branch?", null);
    await expect(delegation.finish(dev.id, "Done.")).rejects.toThrow(
      `Question #${question.id} from main is waiting for your answer; answer it first.`,
    );
    expect(await names()).toEqual(["dev"]);
    workspace.messaging.answer(question.id, dev.id, "main");
    await delegation.finish(dev.id, "Done.");
    expect(await names()).toEqual([]);
  });
});

describe("a session that leads a part", () => {
  test("reports only when its agents have, and only its own result goes up", async () => {
    const api = await part("api");
    const dev = await handOver("dev", api.id);
    const tests = await handOver("tests", api.id);
    await expect(delegation.finish(api.id, "Done.")).rejects.toThrow(
      /Your agents have not reported yet: dev, tests\. Wait for their results/,
    );
    await delegation.finish(dev.id, "Wrote it.");
    await delegation.finish(tests.id, "Tested it.");
    // What its agents found went to it, and the user was not told of each.
    expect(mail(api.id).map((text) => text.split("\n")[0])).toEqual([
      'Result of "dev" (its session has ended):',
      'Result of "tests" (its session has ended):',
    ]);
    expect(inbox()).toEqual([]);
    expect(mail(MAIN)).toEqual([]);

    await delegation.finish(api.id, "The API part is done.");
    expect(mail(MAIN)).toEqual([
      'Result of "api" (its session has ended):\n\nThe API part is done.',
    ]);
    expect(inbox()).toEqual([]);
    expect(await names()).toEqual([]);
  });

  test("hands up a short summary and keeps the detail in a file", async () => {
    const api = await part("api");
    await expect(delegation.finish(api.id, "x".repeat(1501))).rejects.toThrow(
      /The result of a part is a summary of at most 1500 characters \(this one has 1501\).*Put the rest into "report"\./,
    );
    await delegation.finish(api.id, "The API part is done.", "Changed a.ts and b.ts.");
    expect(written).toEqual([
      [`/project/.dwa/run/agents/${api.id}/report.md`, "Changed a.ts and b.ts.\n"],
    ]);
    expect(mail(MAIN)).toEqual([
      `Result of "api" (its session has ended):\n\nThe API part is done.\n\nThe detail is in /project/.dwa/run/agents/${api.id}/report.md. Read it only when this is not enough.`,
    ]);
    // An agent that does a job is held to the usual limit only.
    const dev = await handOver("dev");
    await delegation.finish(dev.id, "y".repeat(2000));
    expect(written).toHaveLength(1);
  });

  test("does not report while a workflow it started runs", async () => {
    const api = await part("api");
    const run = await workflows.start("one", "", api.id);
    await expect(delegation.finish(api.id, "Done.")).rejects.toThrow(
      /Workflow "one" \(run #\d+\) that you started is still running/,
    );
    await workflows.cancel(run.id, api.id);
    await agents();
    expect(await delegation.finish(api.id, "Done.")).toBe(
      "Result delivered to main. This session ends now.",
    );
  });

  test("takes its agents and its workflows with it when it is stopped", async () => {
    const api = await part("api");
    const dev = await handOver("dev", api.id);
    await handOver("tests", api.id);
    await delegation.finish(dev.id, "Wrote it.");
    const other = await part("ui");
    await handOver("ui-dev", other.id);
    const run = await workflows.start("one", "", api.id);

    await workspace.stop("api");
    expect(await names()).toEqual(["ui", "ui-dev"]);
    expect(workflows.status(run.id).state).toBe("cancelled");
    // One message for the whole part, and none about each agent.
    expect(mail(MAIN)).toEqual([
      '"api", which led a part, stopped without reporting a result. Its agents were ended with it: tests. Had reported to it before: dev.',
    ]);
    expect(inbox()).toEqual([]);
  });

  test("the main session that stops it is still told who ended with it", async () => {
    const api = await part("api");
    await handOver("dev", api.id);
    delegation.expectStop(api.id, MAIN);
    await workspace.stop("api");
    expect(await names()).toEqual([]);
    expect(mail(MAIN)).toEqual([
      '"api", which led a part, stopped without reporting a result. Its agents were ended with it: dev.',
    ]);

    // Without agents there is nothing to add to what the one who stopped it knows.
    const ui = await part("ui");
    delegation.expectStop(ui.id, MAIN);
    await workspace.stop("ui");
    await agents();
    expect(mail(MAIN)).toHaveLength(1);
  });

  test("one that reported and kept an agent says nothing more when it ends", async () => {
    const api = await workspace.spawn({
      name: "api",
      role: "lead",
      task: "Do api",
      from: MAIN,
      keep: true,
    });
    const kept = await handOver("kept", api.id, { keep: true });
    await delegation.finish(kept.id, "Here.");
    await delegation.finish(api.id, "The part is done.");
    expect(mail(MAIN)).toHaveLength(1);
    delegation.expectStop(api.id, MAIN);
    await workspace.stop("api");
    expect(await names()).toEqual([]);
    expect(mail(MAIN)).toHaveLength(1);
  });

  test("an agent whose part has ended reports to nobody", async () => {
    const api = await part("api");
    const dev = await handOver("dev", api.id);
    // As if the daemon had gone away between the two stops.
    store.markStopped(api.id, 2000);
    expect(await delegation.finish(dev.id, "Wrote it.")).toBe(
      "The part you worked for has ended, so nobody waits for this result. This session ends now.",
    );
    expect(await names()).toEqual([]);
    expect(mail(MAIN)).toEqual([]);
    expect(inbox()).toEqual([]);
  });

  test("after a daemon restart the agents of a part that is gone are ended", async () => {
    const api = await part("api");
    await handOver("dev", api.id);
    const mine = await workspace.spawn({ name: "mine" });
    await handOver("helper", mine.id);
    store.markStopped(api.id, 2000);
    store.markStopped(mine.id, 2000);
    await delegation.resume();
    // Only a part ends as a whole: the agent of the user's own session carries on.
    expect(await names()).toEqual(["helper"]);
    expect(mail(MAIN)).toEqual([]);
  });

  test("what was taken from it is taken from its agents too, across a restart", async () => {
    const tools = (agentId: string): string[] => JSON.parse(store.getLaunch(agentId) ?? "{}").tools;
    const api = await workspace.spawn({
      name: "api",
      role: "lead",
      task: "Do api",
      from: MAIN,
      narrowOnly: true,
      deny_tools: ["Bash"],
      deny: ["Edit(secret/**)"],
    });
    const dev = await handOver("dev", api.id);
    expect(tools(dev.id)).not.toContain("Bash");
    expect(tools(dev.id)).toContain("Edit");
    expect(JSON.parse(store.getLaunch(dev.id) ?? "{}").deny).toContain("Edit(secret/**)");
    await workspace.restart(dev.id);
    expect(tools(dev.id)).not.toContain("Bash");
    // An agent the main session starts itself has what its role gives.
    expect(tools((await handOver("own")).id)).toContain("Bash");
  });
});

describe("who may end or restart whom", () => {
  test("a leading session its own agents, a started one nobody, the rest as before", async () => {
    const api = await part("api");
    const dev = await handOver("dev", api.id);
    const ui = await part("ui");
    const uiDev = await handOver("ui-dev", ui.id);
    const mine = await workspace.spawn({ name: "mine" });

    expect(() => delegation.mayControl(api.id, dev.id)).not.toThrow();
    expect(() => delegation.mayControl(api.id, uiDev.id)).toThrow(
      /"ui-dev" is not an agent you started: you end and restart only your own/,
    );
    expect(() => delegation.mayControl(api.id, ui.id)).toThrow(/not an agent you started/);
    expect(() => delegation.mayControl(api.id, mine.id)).toThrow(/not an agent you started/);
    expect(() => delegation.mayControl(dev.id, api.id)).toThrow(
      /Only the session that started an agent ends or restarts it/,
    );
    expect(() => delegation.mayControl(dev.id, uiDev.id)).toThrow(/Only the session that started/);
    for (const target of [api.id, dev.id, uiDev.id, mine.id]) {
      expect(() => delegation.mayControl(MAIN, target)).not.toThrow();
      expect(() => delegation.mayControl("user", target)).not.toThrow();
    }
    expect(() => delegation.mayControl(mine.id, dev.id)).not.toThrow();
  });

  test("a workflow run is stopped by the one that started it, the main session or the user", async () => {
    const api = await part("api");
    const dev = await handOver("dev", api.id);
    const ui = await part("ui");
    const run = await workflows.start("one", "", api.id);
    await expect(workflows.cancel(run.id, ui.id)).rejects.toThrow(/not one you started/);
    await expect(workflows.cancel(run.id, dev.id)).rejects.toThrow(
      /Only the session that started a workflow run, the main session or the user stops it/,
    );
    expect((await workflows.cancel(run.id, MAIN)).state).toBe("cancelled");
  });
});

describe("how many agents run at a time", () => {
  test("a leading session has no more of its own than the config allows", async () => {
    const api = await part("api");
    for (const name of ["a", "b", "c", "d"]) await handOver(name, api.id);
    await expect(handOver("e", api.id)).rejects.toThrow(
      /You have 4 agents of your own running \(a, b, c, d\), and 4 is the most at a time\. Wait for one to finish, or end one you need no more with stop_agent\./,
    );
    // The main session's own agents are counted the same way, apart from its parts.
    for (const name of ["m1", "m2", "m3"]) await handOver(name);
    await handOver("m4");
    await expect(handOver("m5")).rejects.toThrow(
      /You have 4 agents of your own running \(m1, m2, m3, m4\).*give the whole part to a session that leads it/,
    );
    // The user's own agents and the steps of a workflow are not counted.
    await workspace.spawn({ name: "mine" });
    await workflows.start("one", "", api.id);
    // A change holds from the next start.
    config.main = { max_workers: 5 };
    expect((await handOver("e", api.id)).name).toBe("e");
    await expect(handOver("f", api.id)).rejects.toThrow(/5 is the most at a time/);
  });

  test("the main session has no more parts than the config allows", async () => {
    for (const name of ["api", "ui", "docs"]) await part(name);
    await expect(part("more")).rejects.toThrow(
      /3 sessions that lead a part are running \(api, ui, docs\), and 3 is the most at a time/,
    );
    await workspace.stop("docs");
    await agents();
    expect((await part("more")).name).toBe("more");
    config.main = { max_subleaders: 1 };
    await expect(part("again")).rejects.toThrow(/1 is the most at a time/);
  });
});

describe("who gets the result", () => {
  test("with nobody left up the chain the user gets the whole result, once", async () => {
    const mine = await workspace.spawn({ name: "mine" });
    const helper = await handOver("helper", mine.id);
    await workspace.stop("mine");
    await delegation.settled();
    expect(await delegation.finish(helper.id, "Helped.\nIn detail.")).toBe(
      "Result delivered to the user. This session ends now.",
    );
    expect(inbox()).toEqual([
      'helper: Result of "helper" (its session has ended):\nIt was started by "mine", which has ended, so its result comes to you.\n\nHelped.\nIn detail.',
    ]);
  });
});

describe("a turn that ends without a report", () => {
  test("earns reminders, then one message to the spawner, and never ends the session", async () => {
    const dev = await handOver("dev");
    store.setActivity(dev.id, "idle", "I think that is all.", 1);
    for (let turn = 1; turn <= MAX_REMINDERS + 3; turn++) await turnEnds(dev.id);
    expect(mail(dev.id)).toHaveLength(MAX_REMINDERS);
    expect(mail(dev.id)[0]).toStartWith('The task "main" started you for is still open.');
    expect(mail(MAIN)).toHaveLength(1);
    expect(mail(MAIN)[0]).toContain('Agent "dev" is idle and has not reported a result');
    expect(await names()).toEqual(["dev"]);
    expect(inbox()).toEqual([]);
  });

  test("the count starts again once someone has spoken to the session", async () => {
    const dev = await handOver("dev");
    for (let turn = 1; turn <= MAX_REMINDERS + 2; turn++) await turnEnds(dev.id);
    expect(mail(dev.id)).toHaveLength(MAX_REMINDERS);
    workspace.messaging.send(MAIN, "dev", "Please report.");
    await turnEnds(dev.id);
    expect(mail(dev.id)).toHaveLength(MAX_REMINDERS + 2);
    expect(store.handover(dev.id)?.reminders).toBe(1);
  });

  test("is not idleness while the session waits for an answer or for its own agents", async () => {
    const lead = await part("lead");
    const question = workspace.messaging.ask(lead.id, "user", "Which one?", null);
    await turnEnds(lead.id);
    expect(reminders(lead.id)).toBe(0);
    workspace.messaging.answer(question.id, "user", "The first.");

    const helper = await handOver("helper", lead.id);
    await turnEnds(lead.id);
    expect(reminders(lead.id)).toBe(0);
    await delegation.finish(helper.id, "Helped.");
    await agents();
    // Now that nothing is awaited, a turn that ends is reminded.
    await turnEnds(lead.id);
    expect(reminders(lead.id)).toBe(1);
  });
});

describe("a session that stops without a report", () => {
  test("the one who waits is told, unless it stopped the session itself", async () => {
    await handOver("dev");
    await workspace.stop("dev");
    await delegation.settled();
    expect(mail(MAIN)).toEqual(['Agent "dev" stopped without reporting a result.']);

    const other = await handOver("other");
    delegation.expectStop(other.id, MAIN);
    await workspace.stop("other");
    await delegation.settled();
    expect(mail(MAIN)).toHaveLength(1);
    expect(inbox()).toEqual([]);
  });

  test("stopping the workspace tells the user nothing", async () => {
    const mine = await workspace.spawn({ name: "mine" });
    await handOver("helper", mine.id);
    await handOver("dev");
    await workspace.down();
    await delegation.settled();
    expect(inbox()).toEqual([]);
  });
});

describe("what became of a session someone waits for", () => {
  test("a result that has not been read yet is handed over, once", async () => {
    const dev = await handOver("dev");
    await delegation.finish(dev.id, "Fixed.");
    await agents();
    expect(delegation.outcome("dev", MAIN)).toBe(
      'Result of "dev" (its session has ended):\n\nFixed.',
    );
    expect(mail(MAIN)).toEqual([]);
    expect(delegation.outcome(dev.id, MAIN)).toBe(
      "dev finished and its session ended. Its result was sent to you as a message.",
    );
  });

  test("says so when it stopped without one, and knows only the caller's own agents", async () => {
    const dev = await handOver("dev");
    await workspace.stop("dev");
    await delegation.settled();
    expect(delegation.outcome("dev", MAIN)).toBe("dev stopped without a result.");
    expect(delegation.outcome("dev", dev.id)).toBe("dev is not running.");
    expect(delegation.outcome("ghost", MAIN)).toBe("ghost is not running.");
  });

  test("a session that is still being reminded is marked as owing its report", async () => {
    const dev = await handOver("dev");
    const due = async () => (await agents()).find((agent) => agent.id === dev.id)?.reportDue;
    expect(await due()).toBe(true);
    for (let turn = 1; turn <= MAX_REMINDERS + 1; turn++) await turnEnds(dev.id);
    expect(await due()).toBeUndefined();
  });
});

test("after a daemon restart a session that had reported is ended", async () => {
  const dev = await handOver("dev");
  const kept = await handOver("kept", MAIN, { keep: true });
  const open = await handOver("open");
  store.setFinished(dev.id, 5);
  store.setFinished(kept.id, 5);
  await new Delegation({ store, workspace }).resume();
  expect(await names()).toEqual([kept.name, open.name]);
});
