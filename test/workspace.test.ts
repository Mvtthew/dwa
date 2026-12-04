import { beforeEach, describe, expect, test } from "bun:test";
import { Store } from "../src/daemon/db.ts";
import { Workspace, WorkspaceError } from "../src/daemon/workspace.ts";
import { claudeProvider } from "../src/providers/claude/launch.ts";
import { BUILTIN_SKILLS, DEFAULT_TOOLS } from "../src/shared/capabilities.ts";
import type { Config } from "../src/shared/config.ts";
import { APP_NAME } from "../src/shared/constants.ts";
import type { NotifyEvent } from "../src/shared/notify.ts";
import { WORKSPACE_WINDOW } from "../src/tmux/layout.ts";
import { FakeTmux } from "./fake-tmux.ts";
import { testRoleFiles } from "./role-files.ts";

let config: Config;
const baseConfig: Config = {
  keys: {},
  agents: [],
  layout: {},
  defaults: {},
  main: {},
  mcp: {},
  plugins: {},
  default_profile: "me",
  profiles: {
    me: { command: "/bin/claude_me", args: [], env: {} },
    work: { command: "/bin/claude_work", args: ["--verbose"], env: { TEAM: "x" } },
  },
};

let tmux: FakeTmux;
let store: Store;
let workspace: Workspace;
let files: Map<string, string>;
/** Links the workspace made, by path, with what each points at. */
let links: Map<string, string>;
/** Paste-fallback timers the workspace asked for; a test runs them by hand. */
let scheduled: (() => void)[];
/** Timers for giving a session its task, with their delay; a test runs them by hand. */
let taskTimers: { run: () => void; ms: number }[];
/** Timers that wait for the window's size to settle; a test runs them by hand. */
let layoutTimers: (() => void)[];
/** The text of role files; a role not listed here has an empty file. */
let roles: Record<string, string>;
/** Other files the workspace can see, by full path, and the commands on PATH. */
let disk: Record<string, string>;
let commands: string[];
/** What the workspace said had changed, for a monitor outside it. */
let changes: string[];
/** How often the workspace said it had stopped because the main session ended. */
let mainExits: number;
/** What the workspace handed to the notifications. */
let told: NotifyEvent[];

/** The size of a pane's cell in the layout last applied, as "WxH"; null when it has none. */
function cell(pane: string): string | null {
  const found = new RegExp(`(\\d+x\\d+),\\d+,\\d+,${pane.slice(1)}(?!\\d)`).exec(tmux.layout ?? "");
  return found?.[1] ?? null;
}

/** The panes dwa draws, in the order the workspace window has them, by the view each runs. */
const VIEWS = ["topbar", "left", "right", "feed"];
/** The pane that runs a view of dwa's own. */
const viewPane = (view: string) =>
  [...tmux.panes].find(
    ([, entry]) => entry.argv.at(-2) === "ui" && entry.argv.at(-1) === view,
  )?.[0] ?? "";
/** How often a layout has been applied. */
const layouts = () => tmux.commands("select-layout").length;

beforeEach(() => {
  config = structuredClone(baseConfig);
  tmux = new FakeTmux();
  files = new Map();
  tmux.readFile = (path) => files.get(path) ?? "";
  links = new Map();
  scheduled = [];
  taskTimers = [];
  layoutTimers = [];
  roles = {};
  disk = {};
  commands = [];
  changes = [];
  mainExits = 0;
  told = [];
  store = new Store(":memory:");
  let id = 0;
  workspace = new Workspace({
    store,
    run: tmux.run,
    provider: claudeProvider,
    projectRoot: "/project",
    socketPath: "/tmp/dwa.sock",
    selfArgv: ["bun", "/dwa/cli.ts"],
    runDir: "/project/.dwa/run",
    writeFile: (path, content) => files.set(path, content),
    loadConfig: async () => config,
    roleFiles: {
      // Looked up on every call, so a test can add files after the workspace is made.
      read: (path) => testRoleFiles(roles, disk, commands).read(path),
      exists: (path) => testRoleFiles(roles, disk, commands).exists(path),
      list: (path) => testRoleFiles(roles, disk, commands).list(path),
      which: (command) => testRoleFiles(roles, disk, commands).which(command),
    },
    linkDir: (target, path) => links.set(path, target),
    wrapperConfigDir: () => "/home/me/.claude-me",
    schedule: (callback) => scheduled.push(callback),
    taskTimer: (run, ms) => taskTimers.push({ run, ms }),
    layoutTimer: (run) => layoutTimers.push(run),
    env: {},
    newId: () => `id-${++id}`,
    now: () => 1000 + id,
    changed: (reason) => changes.push(reason),
    notify: (event) => told.push(event),
    onMainExit: () => mainExits++,
  });
});

/** `--tools` of a session that has the default list (the launch adds the tool that waits for servers). */
const DEFAULT_TOOL_LIST = [...DEFAULT_TOOLS, "WaitForMcpServers"].join(",");
/** `skillOverrides` of a session that keeps no built-in skill. */
const builtinOff = Object.fromEntries(BUILTIN_SKILLS.map((name) => [name, "off"]));

describe("up", () => {
  test("creates the top bar and three columns with the main session in the middle", async () => {
    const state = await workspace.up();
    expect(state.up).toBe(true);
    expect(state.main?.name).toBe("main");
    expect(state.main?.profile).toBe("me");
    expect(state.agents).toEqual([]);

    const panes = [...tmux.panes.values()];
    expect(panes.map((pane) => pane.window)).toEqual(Array(5).fill(WORKSPACE_WINDOW));
    expect(panes[0]?.argv).toEqual(["bun", "/dwa/cli.ts", "ui", "left"]);
    const mainArgv = panes[1]?.argv ?? [];
    expect(mainArgv).toEqual([
      "/bin/claude_me",
      "--setting-sources",
      "project,local",
      "--tools",
      DEFAULT_TOOL_LIST,
      "--session-id",
      "id-2",
      "--name",
      "main",
      "--settings",
      "/project/.dwa/run/agents/id-1/settings.json",
      "--strict-mcp-config",
      "--mcp-config",
      "/project/.dwa/run/agents/id-1/mcp.json",
      "--append-system-prompt-file",
      "/project/.dwa/run/agents/id-1/prompt.md",
    ]);
    expect(files.get("/project/.dwa/run/agents/id-1/prompt.md")).toContain('You are "main"');
    expect(panes[2]?.argv).toEqual(["bun", "/dwa/cli.ts", "ui", "right"]);
    expect(panes[3]?.argv).toEqual(["bun", "/dwa/cli.ts", "ui", "feed"]);
    // Each side column is one pane that draws all of its parts. The top bar is made last.
    expect(panes.slice(4).map((pane) => pane.argv)).toEqual([
      ["bun", "/dwa/cli.ts", "ui", "topbar"],
    ]);
    expect(panes[1]?.env).toMatchObject({
      DWA_PROJECT: "/project",
      DWA_SOCKET: "/tmp/dwa.sock",
      DWA_AGENT_ID: "id-1",
    });
  });

  test("starts every view once, in the order a layout needs", async () => {
    const { main } = await workspace.up();
    const views = [...tmux.panes.values()]
      .filter((pane) => pane.argv.at(-2) === "ui")
      .map((pane) => pane.argv.at(-1) ?? "");
    expect([...views].sort()).toEqual([...VIEWS].sort());
    // The left column, main, the right column, the feed: tmux gives a layout's cells to the
    // panes in this order.
    expect(tmux.paneOrder(WORKSPACE_WINDOW)).toEqual([
      ...VIEWS.slice(0, 2).map(viewPane),
      main?.paneId ?? "",
      ...VIEWS.slice(2).map(viewPane),
    ]);
    // Every one of them has a cell, the side columns as tall as the body.
    expect(VIEWS.map((view) => cell(viewPane(view)))).toEqual(["200x2", "30x47", "34x47", "40x47"]);
    // Each pane is told what it is, and none is sized by itself.
    const titles = tmux.commands("select-pane").filter((command) => command.includes("-T"));
    expect(titles.map((command) => command.at(-1)).sort()).toEqual(
      [APP_NAME, "agents", "feed", "main", "status"].sort(),
    );
    expect(tmux.commands("resize-pane")).toEqual([]);
    // No part of a side column has a pane of its own.
    expect(tmux.commands("split-window")).toHaveLength(4);
  });

  test("a role that asks for it gets the roles it can hand work to in its prompt", async () => {
    roles = {
      main: 'role_list = true\nin_role_list = false\nprompt = "Lead."',
      explore: 'description = "Reads the code."',
      helper: 'when_to_use = "Odd jobs."',
    };
    await workspace.up();
    const prompt = files.get("/project/.dwa/run/agents/id-1/prompt.md") ?? "";
    expect(prompt).toContain("# Your role: main\n\nLead.\n\n# Roles you can hand work to");
    expect(prompt).toContain("- explore: Reads the code.\n- helper: Odd jobs.");
    expect(prompt).not.toContain("- main");

    const explore = await workspace.spawn({ role: "explore" });
    const other = files.get(`/project/.dwa/run/agents/${explore.id}/prompt.md`) ?? "";
    expect(other).toContain('You are "explore"');
    expect(other).not.toContain("Roles you can hand work to");

    // The list is not part of what the session was started with: another role changing
    // does not make this one out of date.
    roles = { ...roles, helper: 'when_to_use = "Everything."' };
    expect((await workspace.state()).main?.outOfDate).toBeUndefined();
  });

  test("is a no-op when the workspace is already running", async () => {
    await workspace.up();
    await workspace.up();
    expect(tmux.commands("new-session")).toHaveLength(1);
  });

  test("only the panes of sessions are shown darker while they are not the active one", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "dev" });
    await workspace.toggleShell();
    const main = (await workspace.state()).main?.paneId as string;
    const styled = (option: string) =>
      tmux
        .commands("set")
        .filter((command) => command[1] === "-p" && command[4] === option)
        .map((command) => [command[3], command[5]]);
    expect(styled("window-style")).toEqual([
      [main, "dim=30"],
      [agent.paneId, "dim=30"],
    ]);
    expect(styled("window-active-style")).toEqual([
      [main, "dim=0"],
      [agent.paneId, "dim=0"],
    ]);
  });

  test("uses the chosen profile for main and for agents spawned later", async () => {
    await workspace.up({ profile: "work" });
    const agent = await workspace.spawn({ name: "dev" });
    expect(agent.profile).toBe("work");
    const main = [...tmux.panes.values()][1];
    expect(main?.argv.slice(0, 2)).toEqual(["/bin/claude_work", "--verbose"]);
    expect(main?.env.TEAM).toBe("x");
  });

  test("rejects an unknown profile", async () => {
    expect(workspace.up({ profile: "nope" })).rejects.toThrow('Unknown profile "nope"');
  });

  test("starts clean when the main session has exited", async () => {
    const first = await workspace.up();
    const mainPane = tmux.panes.get(first.main?.paneId ?? "");
    if (mainPane) mainPane.dead = true;
    const second = await workspace.up();
    expect(tmux.commands("kill-server")).toHaveLength(1);
    expect(second.main?.sessionId).not.toBe(first.main?.sessionId);
  });

  test("stops when the user leaves the main session", async () => {
    const { main } = await workspace.up();
    await workspace.spawn({ name: "dev" });
    workspace.hook({ agentId: main?.id ?? "", event: "SessionStart", input: {} });
    expect((await workspace.state()).up).toBe(true);
    expect(mainExits).toBe(0);
    const pane = tmux.panes.get(main?.paneId ?? "");
    if (pane) pane.dead = true;
    const after = await workspace.state();
    expect(tmux.commands("kill-server")).toHaveLength(1);
    expect([after.up, after.main, after.agents.length, mainExits]).toEqual([false, null, 0, 1]);
    expect(store.running()).toEqual([]);
    // Once: the next look finds nothing more to stop.
    await workspace.state();
    expect(mainExits).toBe(1);
  });

  test("a main session that could not start keeps its pane, and a new one is not stopped for it", async () => {
    const first = await workspace.up();
    const pane = tmux.panes.get(first.main?.paneId ?? "");
    if (pane) pane.dead = true;
    const failed = await workspace.state();
    expect([failed.up, failed.main, mainExits]).toEqual([true, null, 0]);
    expect(tmux.commands("kill-server")).toHaveLength(0);

    // Left after it ran, and found by `up` itself: the workspace it starts stays.
    const second = await workspace.up();
    workspace.hook({ agentId: second.main?.id ?? "", event: "SessionStart", input: {} });
    const left = tmux.panes.get(second.main?.paneId ?? "");
    if (left) left.dead = true;
    const third = await workspace.up();
    expect((await workspace.state()).main?.id).toBe(third.main?.id ?? "none");
    expect(mainExits).toBe(0);
  });
});

describe("config", () => {
  test("agents listed in the config start with the workspace", async () => {
    config.agents = [
      { name: "explore", role: "explore" },
      { name: "rev", role: "reviewer", profile: "work", task: "review HEAD" },
    ];
    const state = await workspace.up();
    expect(
      state.agents.map((agent) => [agent.name, agent.role, agent.profile, agent.task]),
    ).toEqual([
      ["explore", "explore", "me", null],
      ["rev", "reviewer", "work", "review HEAD"],
    ]);
    // A second `up` does not start them again.
    expect((await workspace.up()).agents).toHaveLength(2);
  });

  test("an agent that cannot be started is reported and the rest still start", async () => {
    config.agents = [{ name: "bad name" }, { name: "x", profile: "nope" }, { name: "ok" }];
    const state = await workspace.up();
    expect(state.agents.map((agent) => agent.name)).toEqual(["ok"]);
    const shown = tmux
      .commands("display-message")
      .filter((command) => !command.includes("-p"))
      .map((command) => command.at(-1));
    expect(shown[0]).toContain('Could not start agent "bad name"');
    expect(shown[1]).toContain('Unknown profile "nope"');
  });

  test("the feed is shown at the start, and hidden and shown again at its width", async () => {
    config.layout = { feed_width: 44 };
    const up = await workspace.up();
    expect(up.feed).toEqual({ open: true });
    const main = up.main?.paneId ?? "";
    const feed = [...tmux.panes].find(([, pane]) => pane.argv.at(-1) === "feed")?.[0] ?? "";
    const right = [...tmux.panes].find(([, pane]) => pane.argv.at(-1) === "right")?.[0] ?? "";
    expect([cell(main), cell(feed)]).toEqual(["89x47", "44x47"]);
    expect(await workspace.toggleFeed()).toEqual({ open: false });
    expect(tmux.commands("break-pane").at(-1)).toEqual([
      "break-pane",
      "-d",
      "-s",
      feed,
      "-n",
      "feed",
    ]);
    // Main takes the feed's columns.
    expect([cell(main), cell(feed)]).toEqual(["134x47", null]);
    expect((await workspace.state()).feed).toEqual({ open: false });
    expect(await workspace.toggleFeed()).toEqual({ open: true });
    expect(tmux.commands("join-pane").at(-1)).toEqual([
      "join-pane",
      "-d",
      "-h",
      "-s",
      feed,
      "-t",
      right,
    ]);
    expect([cell(main), cell(feed)]).toEqual(["89x47", "44x47"]);
    // A feed pane that is gone is started again when it is shown.
    tmux.run(["kill-pane", "-t", feed]);
    expect((await workspace.state()).feed).toBeNull();
    expect(cell(main)).toBe("134x47");
    expect(await workspace.toggleFeed()).toEqual({ open: true });
    expect(tmux.commands("new-window").at(-1)).toEqual(expect.arrayContaining(["ui", "feed"]));
  });

  test("layout sizes from the config are applied", async () => {
    config.layout = { status_width: 24, agents_width: 40, agent_height: 55 };
    const { main } = await workspace.up();
    // One layout sets every pane: no pane is sized by itself.
    expect(tmux.commands("resize-pane")).toEqual([]);
    expect(tmux.layout?.slice(5, 24)).toBe("200x50,0,0[200x2,0,");
    expect(VIEWS.map((view) => cell(viewPane(view)))).toEqual(["200x2", "24x47", "40x47", "40x47"]);
    expect(cell(main?.paneId ?? "")).toBe("93x47");
    // tmux reports a new window size to dwa, from the workspace window only.
    const hook = tmux.commands("set-hook").find((command) => command.includes("-w"));
    expect(hook?.slice(0, 4)).toEqual(["set-hook", "-w", "-t", "=dwa:workspace"]);
    expect(hook?.at(-1)).toContain("key relayout");
    // Full width, above the columns, running the bar.
    const bar = tmux.commands("split-window").find((command) => command.includes("-f"));
    expect(bar).toEqual(expect.arrayContaining(["-v", "-b", "-l", "1", "ui", "topbar"]));
    const a = await workspace.spawn({ name: "a" });
    await workspace.open("a");
    expect([cell(main?.paneId ?? ""), cell(a.paneId)]).toEqual(["93x20", "93x26"]);
  });
});

describe("agents", () => {
  test("spawn starts the agent in the pool, not in the workspace window", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ role: "explore", task: "find the bug" });
    expect(agent.name).toBe("explore");
    expect(agent.open).toBe(false);
    expect(tmux.windowOf(agent.paneId)).toBe("explore");
    const argv = tmux.panes.get(agent.paneId)?.argv ?? [];
    expect(argv.slice(0, 9)).toEqual([
      "/bin/claude_me",
      "--setting-sources",
      "project,local",
      "--tools",
      DEFAULT_TOOL_LIST,
      "--session-id",
      "id-4",
      "--name",
      "explore",
    ]);
    expect(argv[10]).toBe("/project/.dwa/run/agents/id-3/settings.json");
    expect(files.get("/project/.dwa/run/agents/id-3/prompt.md")).toContain('You are "explore"');
    // The task is not a launch argument: it would be taken before the dwa tools are there.
    expect(argv).not.toContain("find the bug");
    expect(agent.task).toBe("find the bug");
  });

  test("only a step of a workflow run is given the tools that end a step", async () => {
    await workspace.up();
    const file = (id: string, name: string) =>
      files.get(`/project/.dwa/run/agents/${id}/${name}`) ?? "";
    const plain = await workspace.spawn({ role: "explore", task: "look" });
    const step = await workspace.spawn({ role: "explore", task: "look" }, undefined, true);
    expect(file(plain.id, "mcp.json")).not.toContain("DWA_STEP");
    expect(file(plain.id, "prompt.md")).not.toContain("complete_step");
    expect(file(step.id, "mcp.json")).toContain('"DWA_STEP": "1"');
    expect(file(step.id, "prompt.md")).toContain("complete_step / fail_step");
  });

  test("a task of any length is typed in: it goes through a file, not an argument", async () => {
    await workspace.up();
    const task = "read the plan and do part 3. ".repeat(1500);
    const agent = await workspace.spawn({ role: "explore", task });
    workspace.ready(agent.id);
    taskTimers[1]?.run();
    await Bun.sleep(400);
    expect(tmux.loaded.at(-1)).toBe(task);
    expect(tmux.commands("load-buffer").at(-1)).not.toContain(task);
  });

  test("a task that cannot be typed in is reported, not lost quietly", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ role: "explore", task: "find the bug" });
    tmux.failLoad = "no room";
    workspace.ready(agent.id);
    taskTimers[1]?.run();
    await Bun.sleep(50);
    const told = workspace.messaging.inbox(5).map((message) => message.body);
    expect(told.some((body) => body.includes(`"${agent.name}"`) && body.includes("no room"))).toBe(
      true,
    );
  });

  test("the task is typed in once the session's dwa tools have connected", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ role: "explore", task: "find the bug" });
    expect(tmux.commands("paste-buffer")).toHaveLength(0);

    workspace.ready(agent.id);
    // The fallback from the start, then the short wait after the connection.
    expect(taskTimers.map((timer) => timer.ms)).toEqual([20_000, 500]);
    taskTimers[1]?.run();
    await Bun.sleep(400);
    expect(tmux.loaded.at(-1)).toBe("find the bug");
    expect(tmux.commands("paste-buffer").at(-1)).toContain(agent.paneId);
    expect(tmux.commands("send-keys").at(-1)).toEqual(["send-keys", "-t", agent.paneId, "Enter"]);

    // Given once: not again by the fallback, nor when the server connects again.
    taskTimers[0]?.run();
    workspace.ready(agent.id);
    await Bun.sleep(400);
    expect(tmux.commands("paste-buffer")).toHaveLength(1);
    expect(taskTimers).toHaveLength(2);
  });

  test("the task is typed in after a while when the dwa tools never report in", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ role: "explore", task: "find the bug" });
    taskTimers[0]?.run();
    await Bun.sleep(400);
    expect(tmux.loaded.at(-1)).toBe("find the bug");

    // A session without a task waits for nothing, and one that is gone gets nothing.
    const idle = await workspace.spawn({ name: "idle" });
    workspace.ready(idle.id);
    const gone = await workspace.spawn({ name: "gone", task: "too late" });
    await workspace.stop(gone.id);
    for (const timer of taskTimers.slice(1)) timer.run();
    await Bun.sleep(400);
    expect(tmux.commands("paste-buffer")).toHaveLength(1);
    expect(agent.task).toBe("find the bug");
  });

  test("a per-agent profile wins over the workspace profile", async () => {
    await workspace.up({ profile: "me" });
    const agent = await workspace.spawn({ name: "dev", profile: "work" });
    expect(agent.profile).toBe("work");
  });

  test("names are made unique and validated", async () => {
    await workspace.up();
    expect((await workspace.spawn({ name: "dev" })).name).toBe("dev");
    expect((await workspace.spawn({ name: "dev" })).name).toBe("dev-2");
    expect((await workspace.spawn()).name).toBe("agent");
    expect(workspace.spawn({ name: "main" })).rejects.toThrow(WorkspaceError);
    expect(workspace.spawn({ name: "has space" })).rejects.toThrow(WorkspaceError);
  });

  test("spawn needs a running workspace", async () => {
    expect(workspace.spawn({ name: "dev" })).rejects.toThrow("not running");
  });

  test("open puts the agent under main, and opening another swaps them", async () => {
    const { main } = await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    const b = await workspace.spawn({ name: "b" });

    await workspace.open("a");
    expect(tmux.windowOf(a.paneId)).toBe(WORKSPACE_WINDOW);
    expect(tmux.commands("join-pane").at(-1)).toEqual([
      "join-pane",
      "-d",
      "-v",
      "-s",
      a.paneId,
      "-t",
      main?.paneId ?? "",
    ]);
    expect([cell(main?.paneId ?? ""), cell(a.paneId)]).toEqual(["93x27", "93x19"]);
    expect((await workspace.state()).focused).toBe(a.id);

    // A window this narrow has room for one: the other takes its place.
    await workspace.open("2");
    expect(tmux.commands("join-pane").at(-1)?.slice(-4)).toEqual(["-s", b.paneId, "-t", a.paneId]);
    expect(cell(b.paneId)).toBe("93x19");
    expect(tmux.windowOf(a.paneId)).toBe("a");
    expect(tmux.windowOf(b.paneId)).toBe(WORKSPACE_WINDOW);
    expect(tmux.windowOf(main?.paneId ?? "")).toBe(WORKSPACE_WINDOW);

    const state = await workspace.state();
    expect(state.agents.map((agent) => [agent.name, agent.open])).toEqual([
      ["a", false],
      ["b", true],
    ]);
    expect(state.focused).toBe(b.id);
  });

  test("a part is shown with the agents that work for it, as far as there is room", async () => {
    tmux.size = { width: 420, height: 70 };
    roles = { lead: "lead = true" };
    // Nothing is shown by itself here: this is about what the user's own opening brings in.
    config.layout.auto_open = false;
    await workspace.up();
    await workspace.spawn({ name: "other" });
    const api = await workspace.spawn({ name: "api", role: "lead", task: "x", from: "id-1" });
    const workers: Awaited<ReturnType<typeof workspace.spawn>>[] = [];
    for (const name of ["w1", "w2", "w3", "w4"]) {
      const worker = await workspace.spawn({ name, role: "explore", task: "x", from: api.id });
      workspace.hook({ agentId: worker.id, event: "UserPromptSubmit", input: {} });
      workers.push(worker);
    }
    // One that is not at work stays where it is.
    workspace.hook({ agentId: workers[1]?.id ?? "", event: "Stop", input: {} });
    await workspace.open("other");
    const shown = async () =>
      (await workspace.state()).agents.filter((agent) => agent.open).map((agent) => agent.name);

    // Four fit: the one shown already, the part, and two of the three at work.
    const opened = await workspace.openGroup("api");
    expect(opened).toMatchObject({ name: "api", open: true });
    expect(await shown()).toEqual(["api", "w1", "w3", "other"]);
    expect((await workspace.state()).focused).toBe(api.id);
    // Only the part itself takes another's place: with the window full, it alone comes in.
    await workspace.close("api");
    await workspace.open("w4");
    await workspace.openGroup("api");
    expect(await shown()).toEqual(["api", "w1", "w3", "w4"]);
  });

  test("a wide window shows several agents right of main, two to a column", async () => {
    tmux.size = { width: 420, height: 70 };
    const { main } = await workspace.up();
    const agents: Awaited<ReturnType<typeof workspace.spawn>>[] = [];
    for (const name of ["a", "b", "c", "d", "e"]) agents.push(await workspace.spawn({ name }));
    const [a, b, c, d, e] = agents.map((agent) => agent.paneId) as [
      string,
      string,
      string,
      string,
      string,
    ];
    const shown = () =>
      tmux
        .paneOrder(WORKSPACE_WINDOW)
        .filter((pane) => agents.some((agent) => agent.paneId === pane));

    await workspace.open("a");
    // One agent: half of the centre each.
    expect([cell(main?.paneId ?? ""), cell(a)]).toEqual(["135x67", "135x67"]);
    for (const name of ["b", "c", "d"]) await workspace.open(name);
    expect(shown()).toEqual([a, b, c, d]);
    expect([main?.paneId ?? "", a, b, c, d].map(cell)).toEqual([
      "91x67",
      "89x33",
      "89x33",
      "89x33",
      "89x33",
    ]);
    // The second column stands right of the first.
    expect(tmux.layout).toContain(`[89x33,135,3,${a.slice(1)},89x33,135,37,${b.slice(1)}]`);
    expect(tmux.layout).toContain(`[89x33,225,3,${c.slice(1)},89x33,225,37,${d.slice(1)}]`);

    // No room for a fifth: it takes the place of the one opened longest ago.
    await workspace.open("e");
    expect(shown()).toEqual([e, b, c, d]);
    expect(tmux.windowOf(a)).toBe("a");
    // Opening a shown agent again makes it the newest, so the next to go is "c".
    await workspace.open("b");
    await workspace.open("a");
    expect(shown()).toEqual([e, b, a, d]);
    expect(tmux.windowOf(c)).toBe("c");
    const state = await workspace.state();
    expect(state.agents.filter((agent) => agent.open).map((agent) => agent.name)).toEqual([
      "a",
      "b",
      "d",
      "e",
    ]);
    expect(state.focused).toBe(agents[0]?.id);

    // Hiding one leaves the others where they are, in less columns when they fit.
    await workspace.toggle("e");
    expect(shown()).toEqual([b, a, d]);
    expect([b, a, d].map(cell)).toEqual(["89x33", "89x33", "89x67"]);
    // The stopped one's place is taken up as well.
    await workspace.stop("d");
    expect([main?.paneId ?? "", b, a].map(cell)).toEqual(["135x67", "135x33", "135x33"]);
  });

  test("the layout follows the window's size, once it has settled", async () => {
    tmux.size = { width: 420, height: 70 };
    const { main } = await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    const b = await workspace.spawn({ name: "b" });
    const c = await workspace.spawn({ name: "c" });
    for (const name of ["a", "b", "c"]) await workspace.open(name);
    const applied = () => tmux.commands("select-layout").length;

    // A terminal's edge being dragged reports many sizes: only the last is acted on.
    const before = applied();
    tmux.size = { width: 300, height: 60 };
    workspace.resized();
    tmux.size = { width: 200, height: 50 };
    workspace.resized();
    workspace.resized();
    expect(layoutTimers).toHaveLength(3);
    for (const timer of layoutTimers) timer();
    await workspace.state();
    expect(applied()).toBe(before + 1);
    // tmux may ask again after each report.
    expect(tmux.commands("set").filter((command) => command.includes("-wu")).length).toBe(4);

    // Narrow: the agent opened last stays, under main; the others are in the pool, running.
    expect([tmux.windowOf(a.paneId), tmux.windowOf(b.paneId)]).toEqual(["a", "b"]);
    expect([cell(main?.paneId ?? ""), cell(c.paneId)]).toEqual(["93x27", "93x19"]);
    expect((await workspace.state()).agents).toHaveLength(3);

    // Wide again: the same agent stands right of main, and nothing comes back by itself.
    tmux.size = { width: 420, height: 70 };
    workspace.resized();
    layoutTimers.at(-1)?.();
    await workspace.state();
    expect([cell(main?.paneId ?? ""), cell(c.paneId)]).toEqual(["135x67", "135x67"]);
    expect(tmux.windowOf(a.paneId)).toBe("a");

    // A window too small to plan is left as tmux has it.
    tmux.size = { width: 50, height: 10 };
    workspace.resized();
    layoutTimers.at(-1)?.();
    await workspace.state();
    expect(applied()).toBe(before + 2);
  });

  test("a shown agent that ends by itself gives its room to the others", async () => {
    tmux.size = { width: 420, height: 70 };
    const { main } = await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    const b = await workspace.spawn({ name: "b" });
    await workspace.open("a");
    await workspace.open("b");
    expect(cell(b.paneId)).toBe("135x33");
    const pane = tmux.panes.get(a.paneId);
    if (pane) pane.dead = true;
    const state = await workspace.state();
    expect(state.agents.map((agent) => agent.name)).toEqual(["b"]);
    expect([cell(main?.paneId ?? ""), cell(a.paneId), cell(b.paneId)]).toEqual([
      "135x67",
      null,
      "135x67",
    ]);
  });

  test("opening the agent that is already open only focuses it", async () => {
    await workspace.up();
    await workspace.spawn({ name: "a" });
    await workspace.open("a");
    await workspace.open("a");
    expect(tmux.commands("join-pane")).toHaveLength(1);
  });

  test("close returns the agent to the pool and keeps it running", async () => {
    await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    await workspace.open("a");
    await workspace.close();
    expect(tmux.windowOf(a.paneId)).toBe("a");
    expect((await workspace.state()).agents).toHaveLength(1);
  });

  test("close hides the agent in focus, the one opened last, or the one named", async () => {
    tmux.size = { width: 420, height: 70 };
    const { main } = await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    const b = await workspace.spawn({ name: "b" });
    const c = await workspace.spawn({ name: "c" });
    for (const name of ["a", "b", "c"]) await workspace.open(name);
    const windows = () => [a, b, c].map((agent) => tmux.windowOf(agent.paneId));

    await workspace.open("a");
    await workspace.close();
    expect(windows()).toEqual(["a", WORKSPACE_WINDOW, WORKSPACE_WINDOW]);
    // The focus is on main now: the one opened last goes.
    expect(tmux.activeOf(WORKSPACE_WINDOW)).toBe(main?.paneId ?? "");
    await workspace.close();
    expect(windows()).toEqual(["a", WORKSPACE_WINDOW, "c"]);
    await workspace.open("a");
    await workspace.focusMain();
    await workspace.close("b");
    expect(windows()).toEqual([WORKSPACE_WINDOW, "b", "c"]);
  });

  test("toggle shows an agent, hides it again, and swaps with another", async () => {
    const { main } = await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    const b = await workspace.spawn({ name: "b" });

    expect((await workspace.toggle("a")).open).toBe(true);
    expect(tmux.windowOf(a.paneId)).toBe(WORKSPACE_WINDOW);
    expect((await workspace.toggle("b")).open).toBe(true);
    expect(tmux.windowOf(a.paneId)).toBe("a");
    expect(tmux.windowOf(b.paneId)).toBe(WORKSPACE_WINDOW);

    expect((await workspace.toggle("b")).open).toBe(false);
    expect(tmux.windowOf(b.paneId)).toBe("b");
    expect(cell(main?.paneId ?? "")).toBe("93x47");
    expect(tmux.commands("select-pane").at(-1)).toEqual(["select-pane", "-t", main?.paneId ?? ""]);
    expect((await workspace.state()).agents.every((agent) => !agent.open)).toBe(true);
  });

  test("stop ends the session and removes it from the list", async () => {
    await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    await workspace.spawn({ name: "b" });
    await workspace.stop("a");
    expect(tmux.panes.has(a.paneId)).toBe(false);
    expect((await workspace.state()).agents.map((agent) => agent.name)).toEqual(["b"]);
  });

  test("an agent whose session exited on its own disappears and its pane is removed", async () => {
    await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    const pane = tmux.panes.get(a.paneId);
    if (pane) pane.dead = true;
    expect((await workspace.state()).agents).toEqual([]);
    expect(tmux.panes.has(a.paneId)).toBe(false);
  });

  test("unknown agent names list the running ones", async () => {
    await workspace.up();
    await workspace.spawn({ name: "a" });
    expect(workspace.open("zzz")).rejects.toThrow('No agent "zzz" (running: a)');
  });
});

describe("the shell pane", () => {
  const shellPane = () => store.getMeta("shell_pane") ?? "";

  test("is started on first use in a row under main, then hidden and shown again without restarting", async () => {
    const { main } = await workspace.up();
    expect((await workspace.state()).shell).toBeNull();

    expect(await workspace.toggleShell()).toEqual({ open: true });
    const pane = shellPane();
    expect(tmux.panes.get(pane)?.argv).toEqual(["/bin/sh"]);
    expect(tmux.windowOf(pane)).toBe(WORKSPACE_WINDOW);
    expect(tmux.commands("join-pane").at(-1)).toEqual([
      "join-pane",
      "-d",
      "-v",
      "-s",
      pane,
      "-t",
      main?.paneId ?? "",
    ]);
    expect([cell(main?.paneId ?? ""), cell(pane)]).toEqual(["93x34", "93x12"]);
    expect(tmux.activeOf(WORKSPACE_WINDOW)).toBe(pane);
    expect((await workspace.state()).shell).toEqual({ open: true });

    expect(await workspace.toggleShell()).toEqual({ open: false });
    expect(tmux.windowOf(pane)).toBe("shell");
    expect((await workspace.state()).shell).toEqual({ open: false });

    await workspace.toggleShell();
    expect(shellPane()).toBe(pane);
    expect(tmux.commands("new-window")).toHaveLength(1);
    // It is not an agent.
    expect((await workspace.state()).agents).toEqual([]);
  });

  test("has a row of its own and takes no agent's place", async () => {
    const { main } = await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    const b = await workspace.spawn({ name: "b" });
    await workspace.open("a");
    await workspace.toggleShell();
    expect(tmux.windowOf(a.paneId)).toBe(WORKSPACE_WINDOW);
    expect(tmux.windowOf(shellPane())).toBe(WORKSPACE_WINDOW);
    // Main, the agent under it, and the shell's row under both.
    expect([main?.paneId ?? "", a.paneId, shellPane()].map(cell)).toEqual([
      "93x19",
      "93x14",
      "93x12",
    ]);

    // Another agent takes the first one's place, above the shell.
    await workspace.open("b");
    expect(tmux.windowOf(shellPane())).toBe(WORKSPACE_WINDOW);
    expect(tmux.paneOrder(WORKSPACE_WINDOW).slice(2, 5)).toEqual([
      main?.paneId ?? "",
      b.paneId,
      shellPane(),
    ]);

    // Close hides what has the focus: the agent, then with the focus on the shell, the shell.
    await workspace.close();
    expect(tmux.windowOf(b.paneId)).toBe("b");
    expect(tmux.windowOf(shellPane())).toBe(WORKSPACE_WINDOW);
    await workspace.close();
    expect(tmux.windowOf(shellPane())).toBe("shell");
    expect((await workspace.state()).shell).toEqual({ open: false });
  });

  test("in a wide window its row lies under main and the agents", async () => {
    tmux.size = { width: 420, height: 70 };
    const { main } = await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    await workspace.toggleShell();
    await workspace.open("a");
    expect(tmux.paneOrder(WORKSPACE_WINDOW).slice(2, 5)).toEqual([
      main?.paneId ?? "",
      a.paneId,
      shellPane(),
    ]);
    expect([main?.paneId ?? "", a.paneId, shellPane()].map(cell)).toEqual([
      "135x51",
      "135x51",
      "271x15",
    ]);
  });

  test("is forgotten when the user exits it, and when the workspace stops", async () => {
    await workspace.up();
    await workspace.toggleShell();
    const first = shellPane();
    const pane = tmux.panes.get(first);
    if (pane) pane.dead = true;
    expect((await workspace.state()).shell).toBeNull();
    expect(tmux.panes.has(first)).toBe(false);

    await workspace.toggleShell();
    expect(shellPane()).not.toBe(first);
    await workspace.down();
    expect(shellPane()).toBe("");
  });
});

describe("wizard popups", () => {
  test("open over the workspace without holding up other requests", async () => {
    await workspace.up();
    workspace.popup("workflows");
    await workspace.state();
    expect(tmux.commands("display-popup")).toEqual([
      [
        "display-popup",
        "-E",
        "-w",
        "90%",
        "-h",
        "90%",
        "-T",
        " Workflows ",
        "DWA_PROJECT='/project' 'bun' '/dwa/cli.ts' wizard workflows",
      ],
    ]);
  });

  test("the tools dialog opens on the session it was asked for", async () => {
    await workspace.up();
    workspace.popup("tools", "id-3");
    workspace.popup("roles");
    await workspace.state();
    const [tools, roles] = tmux.commands("display-popup");
    expect(tools?.slice(-2)).toEqual([
      " Agent tools ",
      "DWA_PROJECT='/project' 'bun' '/dwa/cli.ts' wizard tools 'id-3'",
    ]);
    expect(roles?.at(-1)).toBe("DWA_PROJECT='/project' 'bun' '/dwa/cli.ts' wizard roles");
  });
});

describe("the side columns", () => {
  /** The cells of the two side panes in the layout last applied. */
  const sides = () => ["left", "right"].map((view) => cell(viewPane(view)));

  test("what a column has to show changes no layout: its pane gives its parts their rows", async () => {
    await workspace.up();
    await workspace.state();
    expect(sides()).toEqual(["30x47", "34x47"]);
    const before = layouts();

    // An agent ends and enters the history, and a session needs the user.
    await workspace.spawn({ name: "a" });
    await workspace.stop("a");
    const c = await workspace.spawn({ name: "c" });
    workspace.hook({ agentId: c.id, event: "PermissionRequest", input: { tool_name: "Bash" } });
    const state = await workspace.state();
    expect(state.history?.map((agent) => agent.name)).toEqual(["a"]);
    expect(state.agents.map((agent) => agent.activity)).toEqual(["needs_user"]);
    await workspace.state();
    expect(layouts()).toBe(before);
    expect(sides()).toEqual(["30x47", "34x47"]);
  });

  test("an ended agent the user hides leaves the history, and is not gone", async () => {
    await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    const b = await workspace.spawn({ name: "b" });
    await workspace.stop("a");
    await workspace.stop("b");
    expect((await workspace.state()).history?.map((agent) => agent.name)).toEqual(["b", "a"]);

    expect(workspace.endedAgent(a.id)).toMatchObject({ id: a.id, name: "a", result: null });
    workspace.hideEnded(a.id);
    expect((await workspace.state()).history?.map((agent) => agent.name)).toEqual(["b"]);
    // Hidden from the list, not gone: its report can still be read, and its row is kept.
    expect(workspace.endedAgent(a.id).name).toBe("a");
    workspace.hideEnded(b.id);
    expect((await workspace.state()).history).toBeUndefined();

    // Only an agent that has ended has a report, and only one can be hidden.
    const c = await workspace.spawn({ name: "c" });
    expect(() => workspace.endedAgent(c.id)).toThrow(WorkspaceError);
    expect(() => workspace.endedAgent("nobody")).toThrow("not among the ended ones");
    workspace.hideEnded(c.id);
    await workspace.stop("c");
    expect((await workspace.state()).history?.map((agent) => agent.name)).toEqual(["c"]);
  });

  /** The parts of the side columns that had a pane of their own, with the view each ran. */
  const PARTS = [
    ["usage", "usage"],
    ["runs", "runs"],
    ["runsDone", "runs-done"],
    ["logo", "logo"],
    ["history", "history"],
  ] as const;

  /**
   * Makes the running workspace what an older version left: a pane for every part of the side
   * columns, the two that stay running the views of then, and a frame that says so.
   */
  const stack = async () => {
    const frame = JSON.parse(store.getMeta("frame") ?? "{}") as Record<string, unknown>;
    const { main } = await workspace.state();
    for (const [part, view] of PARTS) {
      frame[part] = await tmux.run([
        "split-window",
        "-d",
        "-t",
        main?.paneId ?? "",
        "--",
        "ui",
        view,
      ]);
    }
    await tmux.run(["respawn-pane", "-k", "-t", String(frame.left), "--", "ui", "status"]);
    await tmux.run(["respawn-pane", "-k", "-t", String(frame.right), "--", "ui", "agents"]);
    delete frame.views;
    store.setMeta("frame", JSON.stringify(frame));
    tmux.calls.length = 0;
    return frame;
  };

  test("a workspace an older version started gets one pane a column", async () => {
    const { main } = await workspace.up();
    const [left, right] = [viewPane("left"), viewPane("right")];
    const old = await stack();
    expect(tmux.paneOrder(WORKSPACE_WINDOW)).toHaveLength(10);

    await workspace.resumeLayout();
    // The panes of the parts are closed, and nothing is split or sized.
    expect(tmux.commands("kill-pane").map((command) => command.at(-1))).toEqual(
      PARTS.map(([part]) => String(old[part])),
    );
    expect(tmux.commands("split-window")).toEqual([]);
    expect(tmux.commands("resize-pane")).toEqual([]);
    // The two panes that stay are started again as what they are now, in place.
    expect(tmux.commands("respawn-pane").map((command) => command.slice(-2))).toEqual([
      ["ui", "left"],
      ["ui", "right"],
    ]);
    expect([viewPane("left"), viewPane("right")]).toEqual([left, right]);

    // The frame has forgotten the parts' panes, and keeps the rest.
    const frame = JSON.parse(store.getMeta("frame") ?? "{}") as Record<string, unknown>;
    expect(Object.keys(frame).sort()).toEqual(["left", "right", "sizes", "top", "views"]);
    expect(frame).toMatchObject({ top: old.top, left, right, sizes: old.sizes });
    // One layout puts each in its place.
    expect(tmux.commands("select-layout")).toHaveLength(1);
    expect(tmux.paneOrder(WORKSPACE_WINDOW)).toEqual([
      ...VIEWS.slice(0, 2).map(viewPane),
      main?.paneId ?? "",
      ...VIEWS.slice(2).map(viewPane),
    ]);
    expect(VIEWS.map((view) => cell(viewPane(view)))).toEqual(["200x2", "30x47", "34x47", "40x47"]);

    // Once: the next layout finds it done.
    await workspace.resumeLayout();
    await workspace.state();
    expect(tmux.commands("kill-pane")).toHaveLength(5);
    expect(tmux.commands("respawn-pane")).toHaveLength(2);
  });

  test("an older workspace with agents shown and the feed hidden is brought over too", async () => {
    tmux.size = { width: 420, height: 70 };
    const { main } = await workspace.up();
    const a = await workspace.spawn({ name: "a" });
    await workspace.open("a");
    await workspace.toggleFeed();
    await workspace.toggleShell();
    await stack();
    // The layout a look at the state finds due does it as well.
    await workspace.stop("a");
    await workspace.state();
    expect(tmux.commands("respawn-pane")).toHaveLength(2);
    expect(tmux.windowOf(a.paneId)).toBeUndefined();
    const order = tmux.paneOrder(WORKSPACE_WINDOW);
    expect(order).toHaveLength(5);
    expect(order.slice(0, 3)).toEqual([...VIEWS.slice(0, 2).map(viewPane), main?.paneId ?? ""]);
    expect(order.at(-1)).toBe(viewPane("right"));
    expect(sides()).toEqual(["42x67", "48x67"]);
  });

  test("an older workspace is left as it is while a pane has the whole window", async () => {
    await workspace.up();
    await stack();
    await workspace.zoom();
    await workspace.resumeLayout();
    await workspace.state();
    expect(tmux.commands("kill-pane")).toEqual([]);
    expect(tmux.commands("respawn-pane")).toEqual([]);
    expect(tmux.zoomed).toBe(true);
    await workspace.zoom();
    expect(tmux.commands("kill-pane")).toHaveLength(5);
    expect(tmux.commands("select-layout")).toHaveLength(1);
    expect(sides()).toEqual(["30x47", "34x47"]);
  });
});

describe("zoom and detach", () => {
  test("a layout that is due during a zoom waits for the zoom to end", async () => {
    await workspace.up();
    await workspace.zoom();
    expect(tmux.commands("resize-pane").at(-1)).toEqual([
      "resize-pane",
      "-Z",
      "-t",
      "=dwa:workspace",
    ]);
    expect(tmux.zoomed).toBe(true);
    const applied = tmux.commands("select-layout").length;
    tmux.size = { width: 300, height: 60 };
    workspace.resized();
    layoutTimers.at(-1)?.();
    await workspace.state();
    // Applying a layout would end the zoom.
    expect([tmux.zoomed, tmux.commands("select-layout").length]).toEqual([true, applied]);
    await workspace.zoom();
    expect(tmux.zoomed).toBe(false);
    expect(tmux.layout).toContain(",300x60,0,0[");
  });

  test("zoom gives main the window and detach lets the terminal go", async () => {
    const { main } = await workspace.up();
    await workspace.zoomMain();
    expect(tmux.commands("resize-pane").at(-1)).toEqual([
      "resize-pane",
      "-Z",
      "-t",
      main?.paneId ?? "",
    ]);
    await workspace.detach();
    expect(tmux.commands("detach-client")).toEqual([["detach-client", "-s", "dwa"]]);
    // Stopping asks first, in a menu under the button or in the middle of the window.
    workspace.confirmStop(100);
    workspace.confirmStop();
    const [under, middle] = tmux.commands("display-menu").slice(-2);
    expect(under?.slice(0, 6)).toEqual(["display-menu", "-M", "-x", "100", "-y", "6"]);
    expect(middle?.slice(2, 6)).toEqual(["-x", "C", "-y", "C"]);
    expect(under?.join(" ")).toContain(" down' -Esc");
    workspace.popup("questions");
    expect(tmux.commands("display-popup").at(-1)?.slice(1, 8)).toEqual([
      "-E",
      "-w",
      "80%",
      "-h",
      "60%",
      "-T",
      " Questions ",
    ]);
  });
});

describe("roles", () => {
  const session = (id: string) => ({
    settings: JSON.parse(files.get(`/project/.dwa/run/agents/${id}/settings.json`) ?? "{}"),
    mcp: JSON.parse(files.get(`/project/.dwa/run/agents/${id}/mcp.json`) ?? "{}").mcpServers,
    prompt: files.get(`/project/.dwa/run/agents/${id}/prompt.md`) ?? "",
  });
  const argvOf = (paneId: string) => tmux.panes.get(paneId)?.argv ?? [];

  beforeEach(() => {
    config.mcp = { github: { command: "gh-mcp", args: ["serve"], env: { TOKEN: "t" } } };
    config.plugins = { lint: { path: "/project/tools/lint" } };
    roles.explore = 'deny_tools = ["Edit", "Write"]\nprompt = "You explore."';
    roles.reviewer = `
extends = "explore"
permission_mode = "plan"
allow = ["Bash(git log *)"]
deny = ["Read(.env)"]
mcp = ["github"]
plugins = ["lint"]
skills = ["review", "house-style"]
`;
    disk = {
      "/project/.claude/skills/review/SKILL.md": "",
      "/project/.claude/skills/deploy/SKILL.md": "",
      "/project/.dwa/skills/house-style/SKILL.md": "",
      "/project/tools/lint/.mcp.json": JSON.stringify({
        mcpServers: { linter: { command: "$" + "{CLAUDE_PLUGIN_ROOT}/server" } },
      }),
      "/project/.mcp.json": JSON.stringify({ mcpServers: { db: { command: "db-mcp" } } }),
    };
    commands = ["gh-mcp"];
  });

  test("a session is started with what its role says and nothing of the user's own setup", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "rev", role: "reviewer", task: "review it" });
    const dir = "/project/.dwa/run/agents/id-3";
    expect(argvOf(agent.paneId)).toEqual([
      "/bin/claude_me",
      "--setting-sources",
      "project,local",
      "--tools",
      "Read,Bash,Glob,Grep,Skill,AskUserQuestion,ExitPlanMode,WaitForMcpServers",
      "--session-id",
      "id-4",
      "--name",
      "rev",
      "--settings",
      `${dir}/settings.json`,
      "--strict-mcp-config",
      "--mcp-config",
      `${dir}/mcp.json`,
      "--append-system-prompt-file",
      `${dir}/prompt.md`,
      "--permission-mode",
      "plan",
      "--plugin-dir",
      "/project/tools/lint",
      "--plugin-dir",
      `${dir}/skills-plugin`,
    ]);

    const { settings, mcp, prompt } = session("id-3");
    expect(settings.permissions).toEqual({
      allow: ["mcp__dwa", "Bash(git log *)"],
      deny: ["Read(.env)"],
    });
    // The project skill the role does not list is switched off; the personal CLAUDE.md of the
    // profile's config directory (and of the default one) is not loaded.
    expect(settings.skillOverrides).toEqual({ ...builtinOff, deploy: "off" });
    expect(JSON.parse(files.get(`${dir}/skills.json`) ?? "")).toEqual([
      "review",
      "dwa:house-style",
      "lint:*",
    ]);
    expect(settings.claudeMdExcludes).toContain("/home/me/.claude-me/CLAUDE.md");
    expect(settings.claudeMdExcludes).toHaveLength(2);

    // The plugin's server, the project's, the role's and dwa's own.
    expect(Object.keys(mcp)).toEqual(["linter", "db", "github", "dwa"]);
    expect(mcp.linter.command).toBe("/project/tools/lint/server");
    expect(mcp.github).toEqual({
      type: "stdio",
      command: "gh-mcp",
      args: ["serve"],
      env: { TOKEN: "t" },
    });

    // The inherited prompt follows the workspace part.
    expect(prompt).toContain('You are "rev"');
    expect(prompt.endsWith("# Your role: reviewer\n\nYou explore.")).toBe(true);

    // The dwa skill reaches the session through a plugin made for it; the project skill needs none.
    expect(
      JSON.parse(files.get(`${dir}/skills-plugin/.claude-plugin/plugin.json`) ?? "{}").name,
    ).toBe("dwa");
    expect([...links]).toEqual([
      [`${dir}/skills-plugin/skills/house-style`, "/project/.dwa/skills/house-style"],
    ]);
  });

  test("a session without dwa skills gets no generated plugin, and every project skill", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "ex", role: "explore" });
    expect(argvOf(agent.paneId)).not.toContain("--plugin-dir");
    // Only the skills built into the Claude command are off.
    expect(session("id-3").settings.skillOverrides).toEqual(builtinOff);
    expect(JSON.parse(files.get("/project/.dwa/run/agents/id-3/skills.json") ?? "")).toEqual([
      "deploy",
      "review",
    ]);
    expect(Object.keys(session("id-3").mcp)).toEqual(["db", "dwa"]);
    expect(links.size).toBe(0);
  });

  test("a skill that asks for a fork is off as a skill and started as an agent", async () => {
    const fork = "---\ndescription: Ships it\ncontext: fork\nagent: explore\n---\nShip.";
    disk["/project/.claude/skills/deploy/SKILL.md"] = fork;
    disk["/project/.dwa/skills/house-style/SKILL.md"] = fork;
    await workspace.up();
    // The role lists house-style: it is not handed over, and the prompt says how to run it.
    const rev = await workspace.spawn({ name: "rev", role: "reviewer" });
    expect(argvOf(rev.paneId)).not.toContain("/project/.dwa/run/agents/id-3/skills-plugin");
    expect(links.size).toBe(0);
    expect(session("id-3").prompt).toContain(
      "# Skills that run as their own agent\n\nThese skills ask for a separate agent",
    );
    expect(session("id-3").prompt.endsWith("- house-style: Ships it")).toBe(true);
    // Without a list of skills the project's forking skill is switched off by name.
    const ex = await workspace.spawn({ name: "ex", role: "explore" });
    expect(session("id-5").settings.skillOverrides).toEqual({ ...builtinOff, deploy: "off" });
    // The Skill tool may not be called with it either.
    expect(JSON.parse(files.get("/project/.dwa/run/agents/id-5/skills.json") ?? "")).toEqual([
      "review",
    ]);
    expect(session("id-5").prompt.endsWith("- deploy: Ships it")).toBe(true);

    // Started with the skill: its file is the task, its `agent` the role, its name the name.
    const run = await workspace.spawn({ skill: "deploy", task: "to staging", from: ex.id });
    expect(run).toMatchObject({ name: "deploy", role: "explore" });
    expect(run.task).toStartWith(
      'Your task is to run the skill "deploy". Read /project/.claude/skills/deploy/SKILL.md now',
    );
    expect(run.task).toContain('\n\nto staging\n\n---\n[dwa] "ex" started you for this task');
    // A role of the request wins over the skill's, and an unknown skill is refused.
    const other = await workspace.spawn({ skill: "house-style", role: "reviewer" });
    expect(other.role).toBe("reviewer");
    expect(workspace.spawn({ skill: "code-review" })).rejects.toThrow(
      /Unknown skill "code-review"/,
    );
    expect(workspace.spawn({ skill: "../x" })).rejects.toThrow(/Unknown skill/);
  });

  test("the main session runs as the main role", async () => {
    roles.main = 'tools = ["Read", "Bash"]\nprompt = "You lead."';
    const { main } = await workspace.up();
    expect(main?.role).toBe("main");
    expect(argvOf(main?.paneId ?? "").slice(3, 5)).toEqual([
      "--tools",
      "Read,Bash,WaitForMcpServers",
    ]);
    expect(session("id-1").prompt).toContain("# Your role: main\n\nYou lead.");
    expect(main?.capabilities?.tools).toEqual(["Read", "Bash"]);
  });

  test("what a session was started with is kept with the agent", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "rev", role: "reviewer", model: "opus" });
    const expected = {
      model: "opus",
      permissionMode: "plan",
      tools: DEFAULT_TOOLS.filter((tool) => tool !== "Edit" && tool !== "Write"),
      denyTools: [],
      allow: ["Bash(git log *)"],
      deny: ["Read(.env)"],
      mcp: ["github"],
      plugins: ["lint"],
      skills: ["review", "house-style"],
      memory: false,
    };
    expect(agent.capabilities).toEqual(expected);
    expect((await workspace.state()).agents[0]?.capabilities).toEqual(expected);
    const stored = JSON.parse(store.getLaunch(agent.id) ?? "{}");
    expect(stored).toMatchObject({ role: "reviewer", model: "opus", hiddenSkills: ["deploy"] });
    expect(stored.mcp.github.command).toBe("gh-mcp");
  });

  test("the user's own spawn can change anything; an agent's can only take away", async () => {
    await workspace.up();
    const wide = await workspace.spawn({
      role: "explore",
      tools: ["Read", "Edit"],
      mcp: ["github"],
    });
    expect(wide.capabilities).toMatchObject({
      tools: ["Read", "Edit"],
      denyTools: [],
      mcp: ["github"],
    });

    const narrow = await workspace.spawn({
      role: "reviewer",
      narrowOnly: true,
      deny_tools: ["Bash"],
      mcp: [],
      skills: ["review"],
    });
    expect(narrow.capabilities).toMatchObject({
      tools: ["Read", "Glob", "Grep", "Skill", "AskUserQuestion", "ExitPlanMode"],
      mcp: [],
      skills: ["review"],
    });
    const refused = (request: object) =>
      expect(workspace.spawn({ role: "explore", narrowOnly: true, ...request })).rejects;
    await refused({ tools: ["Edit"] }).toThrow(
      /an agent can only narrow a role, so it cannot set tools/,
    );
    await refused({ mcp: ["github"] }).toThrow(/MCP server "github" is not part of it/);
    await refused({ permission_mode: "bypassPermissions" }).toThrow(/cannot set permission_mode/);
    await refused({ subagents: true }).toThrow(/cannot turn subagents on/);
    expect((await workspace.state()).agents).toHaveLength(2);
  });

  test("the main session leads unless the config turns that off", async () => {
    roles = { explore: 'description = "Reads the code."', main: 'prompt = "My rules."' };
    await workspace.up();
    const prompt = files.get("/project/.dwa/run/agents/id-1/prompt.md") ?? "";
    // Workspace, leader, the role's own rules, then what there is to hand work to.
    const order = ['You are "main"', "# Leading the work", "# Your role: main", "# Roles you can"];
    const at = order.map((text) => prompt.indexOf(text));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(prompt).toContain("- explore: Reads the code.");
    expect(prompt).not.toContain("Do quick searches and reads yourself.");

    // An agent is not a leader: no leader text, no list, and it does its own quick reads.
    const explore = await workspace.spawn({ role: "explore", task: "Look." });
    const other = files.get(`/project/.dwa/run/agents/${explore.id}/prompt.md`) ?? "";
    expect(other).not.toContain("# Leading the work");
    expect(other).not.toContain("# Roles you can");
    expect(other).toContain("Do quick searches and reads yourself.");
  });

  test("a leading main session is reminded when it does a lot itself, an agent never", async () => {
    roles = { explore: "", runner: "" };
    await workspace.up();
    const call = (agentId: string, tool: string, input: unknown = {}) =>
      workspace.hook({
        agentId,
        event: "PostToolUse",
        input: { tool_name: tool, tool_input: input },
      });
    const reads = (agentId: string, count: number) =>
      Array.from({ length: count }, () => call(agentId, "Read").context);

    const first = reads("id-1", 9);
    expect(first.slice(0, 7).every((context) => context === undefined)).toBe(true);
    expect(first[7]).toContain("an agent (role explore) with spawn_agent");
    expect(first[8]).toBeUndefined();
    expect(call("id-1", "Bash", { command: "bun test" }).context).toContain("role runner");
    // A failed run is a run too.
    workspace.hook({ agentId: "id-1", event: "Stop", input: {} });
    const failed = workspace.hook({
      agentId: "id-1",
      event: "PostToolUseFailure",
      input: { tool_name: "Bash", tool_input: { command: "bun test" } },
    });
    expect(failed.context).toContain("role runner");

    // The next turn starts from nothing, and handing work over ends the reminders for a turn.
    workspace.hook({ agentId: "id-1", event: "UserPromptSubmit", input: {} });
    expect(reads("id-1", 7).every((context) => context === undefined)).toBe(true);
    call("id-1", "mcp__dwa__spawn_agent");
    expect(reads("id-1", 5).every((context) => context === undefined)).toBe(true);

    const explore = await workspace.spawn({ role: "explore" });
    expect(reads(explore.id, 12).every((context) => context === undefined)).toBe(true);
  });

  test("a main leader that starts many agents itself is reminded of the sessions that lead a part", async () => {
    roles = { explore: "", lead: "lead = true" };
    await workspace.up();
    const spawned = (agentId: string) =>
      workspace.hook({
        agentId,
        event: "PostToolUse",
        input: { tool_name: "mcp__dwa__spawn_agent", tool_input: {} },
      }).context;
    /** Starts an agent of the main session, ends it, and gives what the start's hook answers. */
    const start = async (role = "explore") => {
      const agent = await workspace.spawn({ role, task: "Look.", from: "id-1" });
      const context = spawned("id-1");
      await workspace.stop(agent.id);
      return context;
    };
    for (let i = 0; i < 7; i++) expect(await start()).toBeUndefined();
    const eighth = await start();
    expect(eighth).toContain("started 8 agents yourself");
    expect(eighth).toContain("(role lead) with spawn_agent");
    // A start that was refused adds no agent, and the next seven bring nothing.
    expect(spawned("id-1")).toBeUndefined();
    for (let i = 0; i < 7; i++) expect(await start()).toBeUndefined();
    expect(await start()).toContain("started 16 agents yourself");
    // Once it has split the work, it is not told again.
    for (let i = 0; i < 7; i++) await start();
    expect(await start("lead")).toBeUndefined();
  });

  test("no reminder of the parts without a role that leads, and none for a part", async () => {
    roles = { explore: "" };
    await workspace.up();
    for (let i = 0; i < 9; i++) {
      const agent = await workspace.spawn({ role: "explore", task: "Look.", from: "id-1" });
      const answer = workspace.hook({
        agentId: "id-1",
        event: "PostToolUse",
        input: { tool_name: "mcp__dwa__spawn_agent", tool_input: {} },
      });
      expect(answer.context).toBeUndefined();
      await workspace.stop(agent.id);
    }
  });

  test("a session that leads a part gets the instructions, lists, tools and reminders for it", async () => {
    roles = { explore: 'description = "Reads the code."', lead: "lead = true", runner: "" };
    await workspace.up();
    const part = await workspace.spawn({ role: "lead", task: "Do the API.", from: "id-1" });
    const prompt = files.get(`/project/.dwa/run/agents/${part.id}/prompt.md`) ?? "";
    expect(prompt).toContain("# Leading a part of the work");
    expect(prompt).not.toContain("# Leading the work");
    expect(prompt).toContain("# Roles you can hand work to");
    expect(prompt).toContain("- explore: Reads the code.");
    expect(prompt).not.toContain("Do quick searches and reads yourself.");
    const env = (agentId: string) =>
      JSON.parse(files.get(`/project/.dwa/run/agents/${agentId}/mcp.json`) ?? "{}").mcpServers.dwa
        .env;
    expect(env(part.id)).toMatchObject({ DWA_LEAD: "1" });
    expect(env(part.id).DWA_LEADER).toBeUndefined();
    expect(env(part.id).DWA_NO_SPAWN).toBeUndefined();
    const task = (await workspace.state()).agents[0]?.task ?? "";
    expect(task).toContain('"main" started you to lead this part of a larger job');
    expect(task).toContain("You start agents for the part yourself.");
    expect(task).not.toContain("do not start agents of your own");

    // The roles the main leader is given include the one that leads; a part's list does not.
    expect(files.get("/project/.dwa/run/agents/id-1/prompt.md")).toContain("- lead");
    expect(prompt).not.toContain("- lead");

    const worker = await workspace.spawn({ role: "explore", task: "Look.", from: part.id });
    const own = files.get(`/project/.dwa/run/agents/${worker.id}/prompt.md`) ?? "";
    expect(own).not.toContain("# Leading");
    expect(own).not.toContain("spawn_agent");
    expect(env(worker.id)).toMatchObject({ DWA_NO_SPAWN: "1" });
    expect(env(worker.id).DWA_LEAD).toBeUndefined();

    const reads = (agentId: string, count: number) =>
      Array.from(
        { length: count },
        () =>
          workspace.hook({
            agentId,
            event: "PostToolUse",
            input: { tool_name: "Read", tool_input: {} },
          }).context,
      );
    const first = reads(part.id, 8);
    expect(first.slice(0, 7).every((context) => context === undefined)).toBe(true);
    expect(first[7]).toContain("You lead this part of the work:");
    expect(reads(worker.id, 12).every((context) => context === undefined)).toBe(true);
    const mine = await workspace.spawn({ role: "lead" });
    expect(reads(mine.id, 12).every((context) => context === undefined)).toBe(true);
  });

  test("a main session that does not lead is not reminded", async () => {
    config = { ...config, main: { leader: false } };
    await workspace.up();
    for (let i = 0; i < 12; i++) {
      const reply = workspace.hook({
        agentId: "id-1",
        event: "PostToolUse",
        input: { tool_name: "Read", tool_input: {} },
      });
      expect(reply.context).toBeUndefined();
    }
  });

  test("with leader mode off the main session is an ordinary one", async () => {
    config = { ...config, main: { leader: false } };
    roles = { explore: 'description = "Reads the code."', main: 'prompt = "My rules."' };
    await workspace.up();
    const prompt = files.get("/project/.dwa/run/agents/id-1/prompt.md") ?? "";
    expect(prompt).not.toContain("# Leading the work");
    expect(prompt).not.toContain("# Roles you can");
    expect(prompt).toContain("Do quick searches and reads yourself.");
    expect(prompt.endsWith("# Your role: main\n\nMy rules.")).toBe(true);
  });

  test("a role's profile is used unless the spawn names one, and survives a restart", async () => {
    roles = { browser: 'profile = "work"', main: 'profile = "work"' };
    await workspace.up();
    // The main session runs with the workspace's profile, whatever its role names.
    expect(store.getRunning("id-1")?.profile).toBe("me");
    const command = (agent: { paneId: string }) => tmux.panes.get(agent.paneId)?.argv[0];
    const byRole = await workspace.spawn({ role: "browser" });
    expect(byRole.profile).toBe("work");
    expect(command(byRole)).toBe("/bin/claude_work");
    const asked = await workspace.spawn({ role: "browser", profile: "me" });
    expect(command(asked)).toBe("/bin/claude_me");
    expect(await workspace.restart(byRole.name)).toBe("restarted");
    expect(command(byRole)).toBe("/bin/claude_work");
  });

  test("a conversation keeps the mode it began in, and a new one takes its profile's", async () => {
    const codeMode = (me: boolean, work: boolean) => {
      config = {
        ...config,
        profiles: {
          me: { command: "/bin/claude_me", args: [], env: {}, code_mode: me },
          work: { command: "/bin/claude_work", args: [], env: {}, code_mode: work },
        },
      };
    };
    const pane = (agent: { paneId: string }) => tmux.panes.get(agent.paneId);
    const mode = (agent: { paneId: string }) => pane(agent)?.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE;
    const tools = (agent: { paneId: string }) => {
      const argv = pane(agent)?.argv ?? [];
      return argv[argv.indexOf("--tools") + 1]?.split(",") ?? [];
    };
    const turn = (agent: { id: string }) => {
      workspace.hook({ agentId: agent.id, event: "UserPromptSubmit", input: {} });
      workspace.hook({ agentId: agent.id, event: "Stop", input: {} });
    };

    codeMode(false, true);
    await workspace.up();
    const coded = await workspace.spawn({ name: "coded", profile: "work" });
    const plain = await workspace.spawn({ name: "plain" });
    const fresh = await workspace.spawn({ name: "fresh" });
    expect([mode(coded), mode(plain), mode(fresh)]).toEqual(["1", undefined, undefined]);
    expect(tools(coded)).toContain("REPL");
    expect(tools(plain)).not.toContain("REPL");
    // Only a session in Code Mode is told what a script does to a wait.
    const prompt = (agent: { id: string }) =>
      files.get(`/project/.dwa/run/agents/${agent.id}/prompt.md`) ?? "";
    expect(prompt(coded)).toContain("# Waiting in a script");
    // And under which name a script finds the workspace's tools.
    expect(prompt(coded)).toContain('await tools.mcp__dwa__finish_task({ result: "…" })');
    expect(prompt(plain)).not.toContain("tools.mcp__dwa__");
    expect(prompt(plain)).not.toContain("# Waiting in a script");

    // The profiles change places. A conversation is continued as it began: the Claude command
    // refuses to continue one of Code Mode without it.
    turn(coded);
    turn(plain);
    codeMode(true, false);
    for (const agent of [coded, plain, fresh]) {
      expect(await workspace.restart(agent.name)).toBe("restarted");
    }
    expect(pane(coded)?.argv).toContain("--resume");
    expect([mode(coded), mode(plain)]).toEqual(["1", undefined]);
    expect(tools(coded)).toContain("REPL");
    expect(tools(plain)).not.toContain("REPL");
    // One without a conversation starts a new one, in the mode of its profile as it is now,
    // and that is then what it keeps.
    expect(pane(fresh)?.argv).not.toContain("--resume");
    expect(mode(fresh)).toBe("1");
    turn(fresh);
    codeMode(false, false);
    expect(await workspace.restart(fresh.name)).toBe("restarted");
    expect(mode(fresh)).toBe("1");
  });

  test("an agent of a profile in Code Mode runs in auto unless something of its own says otherwise", async () => {
    const profiles = (auto?: boolean) => {
      config = {
        ...config,
        profiles: {
          me: { command: "/bin/claude_me", args: [], env: {} },
          code: { command: "/bin/claude_code", args: [], env: {}, code_mode: true },
          kept: {
            command: "/bin/claude_kept",
            args: [],
            env: {},
            code_mode: true,
            code_mode_auto: auto ?? false,
          },
        },
      };
    };
    roles = {
      main: 'permission_mode = "acceptEdits"',
      reader: 'permission_mode = "dontAsk"\ntools = ["Read", "Bash"]',
      planner: 'permission_mode = "plan"',
    };
    const pane = (agent: { paneId: string }) => tmux.panes.get(agent.paneId);
    const mode = (agent: { paneId: string }) => {
      const argv = pane(agent)?.argv ?? [];
      return argv[argv.indexOf("--permission-mode") + 1];
    };
    const coded = (agent: { paneId: string }) =>
      pane(agent)?.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE === "1";

    profiles();
    await workspace.up({ profile: "code" });
    // The main session has the user to answer it and keeps its own mode.
    const main = store.getRunning("id-1");
    expect(main && [coded(main), mode(main)]).toEqual([true, "acceptEdits"]);
    const reader = await workspace.spawn({ name: "reader", role: "reader" });
    expect([coded(reader), mode(reader)]).toEqual([true, "auto"]);
    // A session that only plans goes on planning.
    expect(mode(await workspace.spawn({ role: "planner" }))).toBe("plan");
    // What a session is given at its start is its own, and so is what its profile says.
    expect(mode(await workspace.spawn({ role: "reader", permission_mode: "dontAsk" }))).toBe(
      "dontAsk",
    );
    const kept = await workspace.spawn({ name: "kept", role: "reader", profile: "kept" });
    expect([coded(kept), mode(kept)]).toEqual([true, "dontAsk"]);
    const plain = await workspace.spawn({ role: "reader", profile: "me" });
    expect([coded(plain), mode(plain)]).toEqual([false, "dontAsk"]);

    // A restart finds it again from the profile as it is now.
    workspace.hook({ agentId: kept.id, event: "UserPromptSubmit", input: {} });
    workspace.hook({ agentId: kept.id, event: "Stop", input: {} });
    profiles(true);
    expect(await workspace.restart(kept.name)).toBe("restarted");
    expect([coded(kept), mode(kept)]).toEqual([true, "auto"]);
    expect(await workspace.restart(reader.name)).toBe("restarted");
    expect(mode(reader)).toBe("auto");
  });

  test("a session that names a Code Mode profile for its agent does not widen the agent's mode", async () => {
    config = {
      ...config,
      profiles: {
        me: { command: "/bin/claude_me", args: [], env: {} },
        code: { command: "/bin/claude_code", args: [], env: {}, code_mode: true },
      },
    };
    roles = {
      reader: 'permission_mode = "dontAsk"\ntools = ["Read", "Bash"]',
      coder: 'permission_mode = "dontAsk"\nprofile = "code"',
    };
    const pane = (agent: { paneId: string }) => tmux.panes.get(agent.paneId);
    const mode = (agent: { paneId: string }) => {
      const argv = pane(agent)?.argv ?? [];
      return argv[argv.indexOf("--permission-mode") + 1];
    };
    await workspace.up();
    const from = { from: "id-1", narrowOnly: true };
    const named = await workspace.spawn({ role: "reader", profile: "code", ...from });
    expect(pane(named)?.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe("1");
    expect(mode(named)).toBe("dontAsk");
    // The role's own profile is not the session's choice, and neither is the user's.
    expect(mode(await workspace.spawn({ role: "coder", ...from }))).toBe("auto");
    expect(mode(await workspace.spawn({ role: "coder", profile: "code", ...from }))).toBe("auto");
    expect(mode(await workspace.spawn({ role: "reader", profile: "code" }))).toBe("auto");
  });

  test("a role whose profile is not defined is not offered", async () => {
    roles = {
      main: "role_list = true\nin_role_list = false",
      explore: 'description = "Reads the code."',
      browser: 'description = "Looks at pages."\nprofile = "chrome"',
    };
    await workspace.up();
    const prompt = files.get("/project/.dwa/run/agents/id-1/prompt.md") ?? "";
    expect(prompt).toContain("- explore: Reads the code.");
    expect(prompt).not.toContain("browser");
    expect(await workspace.roleList("id-1")).toBe(
      [
        '- browser: cannot be started here, it runs with the profile "chrome", which the config does not define ([profiles.chrome])',
        "- explore: Reads the code.",
      ].join("\n"),
    );
    await expect(workspace.spawn({ role: "browser" })).rejects.toThrow('Unknown profile "chrome"');
  });

  test("list_roles gives the roles as they are now, without the asking session's own", async () => {
    roles = { main: "in_role_list = false", explore: 'description = "Reads the code."' };
    await workspace.up();
    const explore = await workspace.spawn({ role: "explore" });
    expect(await workspace.roleList("id-1")).toBe("- explore: Reads the code.");
    roles = { ...roles, helper: 'when_to_use = "Odd jobs."' };
    expect(await workspace.roleList("id-1")).toBe(
      "- explore: Reads the code.\n- helper: Odd jobs.",
    );
    expect(await workspace.roleList(explore.id)).toBe("- helper: Odd jobs.");
  });

  test("an agent that names a role that does not exist is pointed to list_roles", async () => {
    // In these tests every role has a file except "main", so a parent of that name is missing.
    roles = { odd: 'extends = "main"' };
    await workspace.up();
    await expect(workspace.spawn({ role: "odd", narrowOnly: true, from: "id-1" })).rejects.toThrow(
      /Unknown role "main".* Call list_roles to see the roles and what each is for\.$/,
    );
    const mine = await workspace.spawn({ role: "odd" }).catch((error: Error) => error.message);
    expect(mine).toContain('Unknown role "main"');
    expect(mine).not.toContain("list_roles");
  });

  test("a session that would miss something is not started", async () => {
    await workspace.up();
    commands = [];
    await expect(workspace.spawn({ name: "rev", role: "reviewer" })).rejects.toThrow(
      'Cannot start "rev": MCP server "github": command "gh-mcp" was not found.',
    );
    await expect(workspace.spawn({ role: "explore", mcp: ["slack"] })).rejects.toThrow(
      /unknown MCP server "slack"/,
    );
    await expect(workspace.spawn({ role: "explore", skills: ["nope"] })).rejects.toThrow(
      /unknown skill "nope"/,
    );
    await expect(workspace.spawn({ role: "explore", tools: "Read" as never })).rejects.toThrow(
      /Agent settings: tools/,
    );
    expect((await workspace.state()).agents).toEqual([]);
  });

  test("the workspace does not start when the main role is broken", async () => {
    config.main = { role: "lead" };
    roles.lead = 'mcp = ["nowhere"]';
    await expect(workspace.up()).rejects.toThrow(/Role "lead": unknown MCP server "nowhere"/);
    expect(tmux.commands("new-session")).toHaveLength(0);
  });
});

describe("model and effort", () => {
  /** The `--model` and `--effort` arguments of the agent started last. */
  function tuning(): string[] {
    const argv = [...tmux.panes.values()].at(-1)?.argv ?? [];
    const flag = (arg: string | undefined) => arg === "--model" || arg === "--effort";
    return argv.filter((arg, index) => flag(arg) || flag(argv[index - 1]));
  }

  test("nothing is passed when nothing is set", async () => {
    await workspace.up();
    await workspace.spawn({ name: "dev", role: "developer" });
    expect(tuning()).toEqual([]);
  });

  test("the agent's own setting wins, then the role file, then the defaults", async () => {
    config.defaults = { model: "sonnet", effort: "medium" };
    roles.reviewer = 'model = "opus"';
    await workspace.up();

    await workspace.spawn({ name: "plain" });
    expect(tuning()).toEqual(["--model", "sonnet", "--effort", "medium"]);

    // The role file sets a model, so the default model does not apply; effort still does.
    await workspace.spawn({ name: "rev", role: "reviewer" });
    expect(tuning()).toEqual(["--model", "opus", "--effort", "medium"]);

    await workspace.spawn({ name: "rev2", role: "reviewer", model: "haiku", effort: "low" });
    expect(tuning()).toEqual(["--model", "haiku", "--effort", "low"]);
  });

  test("agents from the config carry their settings, and the defaults reach main too", async () => {
    config.defaults = { model: "sonnet" };
    config.agents = [{ name: "rev", effort: "high" }];
    await workspace.up();
    expect(tuning()).toEqual(["--model", "sonnet", "--effort", "high"]);
    // Main is a session like the others: the defaults apply, its own effort is not set.
    const main = [...tmux.panes.values()].find((pane) => pane.argv.includes("main"));
    expect(main?.argv.slice(-2)).toEqual(["--model", "sonnet"]);
  });

  test("the main session takes its own section, after the profile's arguments", async () => {
    config.main = { model: "opus", effort: "medium" };
    config.default_profile = "work";
    await workspace.up();
    const main = [...tmux.panes.values()].find((pane) => pane.argv.includes("main"));
    const argv = main?.argv ?? [];
    expect(argv.slice(-4)).toEqual(["--model", "opus", "--effort", "medium"]);
    expect(argv.indexOf("--verbose")).toBeLessThan(argv.indexOf("--model"));
    // Agents do not inherit it.
    await workspace.spawn({ name: "dev" });
    expect(tuning()).toEqual([]);
  });

  test("an unknown effort level is refused", async () => {
    await workspace.up();
    await expect(workspace.spawn({ name: "dev", effort: "extreme" })).rejects.toThrow(
      /Invalid effort "extreme": use low, medium, high, xhigh, max/,
    );
  });
});

describe("live state", () => {
  test("a new session is starting and has per-session settings pointing at dwa", async () => {
    const { main } = await workspace.up();
    expect(main).toMatchObject({ activity: "starting", detail: null, telemetry: null });
    const settings = JSON.parse(files.get("/project/.dwa/run/agents/id-1/settings.json") ?? "{}");
    expect(settings.hooks.Stop[0].hooks[0].command).toBe("'bun' '/dwa/cli.ts' hook Stop");
    expect(settings.statusLine.command).toBe("'bun' '/dwa/cli.ts' statusline");
    expect(settings.permissions.allow).toEqual(["mcp__dwa"]);
    // The mailbox hook is armed where a session can go idle, and only there.
    expect(settings.hooks.Stop[0].hooks[1]).toMatchObject({
      command: "'bun' '/dwa/cli.ts' mailbox",
      asyncRewake: true,
    });
    expect(settings.hooks.SessionStart[0].hooks).toHaveLength(2);
    expect(settings.hooks.PreToolUse[0].hooks).toHaveLength(1);
    const mcp = JSON.parse(files.get("/project/.dwa/run/agents/id-1/mcp.json") ?? "{}");
    expect(mcp.mcpServers.dwa).toMatchObject({
      command: "bun",
      args: ["/dwa/cli.ts", "mcp"],
      env: { DWA_AGENT_ID: "id-1", DWA_PROJECT: "/project", DWA_SOCKET: "/tmp/dwa.sock" },
    });
  });

  test("hook events move an agent through working, needs_user and idle", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "dev" });
    const activity = async () => {
      const [dev] = (await workspace.state()).agents;
      return [dev?.activity, dev?.detail];
    };
    const send = (event: string, input: unknown = {}) =>
      workspace.hook({ agentId: agent.id, event, input });

    send("SessionStart");
    expect(await activity()).toEqual(["idle", null]);
    send("UserPromptSubmit", { prompt: "fix it" });
    expect(await activity()).toEqual(["working", null]);
    send("PreToolUse", { tool_name: "Bash" });
    expect(await activity()).toEqual(["working", "Bash"]);
    send("PermissionRequest", { tool_name: "Bash" });
    expect(await activity()).toEqual(["needs_user", "permission: Bash"]);
    send("Notification", { notification_type: "permission_prompt" });
    expect(await activity()).toEqual(["needs_user", "permission: Bash"]);
    send("PostToolUse", { tool_name: "Bash" });
    expect(await activity()).toEqual(["working", null]);
    // The hook approves dwa's own tools in plan mode itself, so nobody is waited for.
    send("PermissionRequest", { tool_name: "mcp__dwa__spawn_agent", permission_mode: "plan" });
    expect(await activity()).toEqual(["working", null]);
    send("Stop", { last_assistant_message: "\nAll done.\nDetails follow." });
    expect(await activity()).toEqual(["idle", "All done."]);
    send("StopFailure", { error: "Login expired" });
    expect(await activity()).toEqual(["error", "Login expired"]);

    expect(store.recentEvents(2).map((event) => event.event)).toEqual(["StopFailure", "Stop"]);

    // The turn that ended is counted; a second `Stop` without a prompt before it is not, and
    // neither is a turn that failed.
    const turns = () => store.costRows(0).find((row) => row.id === agent.id)?.turns;
    expect(turns()).toBe(1);
    send("Stop");
    send("UserPromptSubmit");
    send("StopFailure", { error: "Login expired" });
    send("Stop");
    expect(turns()).toBe(1);
    send("UserPromptSubmit");
    send("Stop");
    expect(turns()).toBe(2);
  });

  test("a session that waits for the user or whose turn failed is told of once", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "dev" });
    const send = (event: string, input: unknown = {}) =>
      workspace.hook({ agentId: agent.id, event, input });
    send("UserPromptSubmit");
    send("PermissionRequest", { tool_name: "Bash" });
    // The prompt's own notification follows the request and is not a second event.
    send("Notification", { notification_type: "permission_prompt" });
    send("PostToolUse", { tool_name: "Bash" });
    send("StopFailure", { error: "Login expired" });
    expect(told).toEqual([
      { kind: "input_needed", session: "dev", text: "permission: Bash", key: agent.id },
      { kind: "turn_failed", session: "dev", text: "Login expired", key: agent.id },
    ]);
  });

  test("the main session's turn end is told when the user did not start the turn", async () => {
    const state = await workspace.up();
    const main = state.main?.id ?? "";
    const send = (event: string, input: unknown = {}) =>
      workspace.hook({ agentId: main, event, input });
    const turns = async () => {
      await Bun.sleep(0);
      return told.filter((event) => event.kind === "main_turn").length;
    };
    // A short turn the user typed is being watched.
    send("UserPromptSubmit");
    send("Stop", { last_assistant_message: "Done." });
    expect(await turns()).toBe(0);
    // No prompt: something woke the session.
    send("Stop", { last_assistant_message: "The agent reported." });
    expect(await turns()).toBe(1);
    expect(told.at(-1)).toEqual({
      kind: "main_turn",
      session: "main",
      text: "The agent reported.",
      key: main,
    });
    // A prompt the workspace typed is not the user's.
    await workspace.messaging.prompt(
      { id: main, name: "main", paneId: state.main?.paneId ?? "" },
      "go",
    );
    send("UserPromptSubmit");
    send("Stop", { last_assistant_message: "Went." });
    expect(await turns()).toBe(2);
    // With no length to wait for, every turn is told.
    config.notifications = { turn_seconds: 0 };
    await workspace.notificationSettings();
    send("UserPromptSubmit");
    send("Stop", { last_assistant_message: "Again." });
    expect(await turns()).toBe(3);
    // An agent's turn end is an event of its own, for a switch that is off unless set.
    const agent = await workspace.spawn({ name: "dev" });
    workspace.hook({ agentId: agent.id, event: "Stop", input: {} });
    await Bun.sleep(0);
    expect(told.at(-1)?.kind).toBe("agent_turn");
  });

  test("an agent found gone is told of, one that was stopped or left is not", async () => {
    await workspace.up();
    const died = await workspace.spawn({ name: "died" });
    const left = await workspace.spawn({ name: "left" });
    const stopped = await workspace.spawn({ name: "stopped" });
    await workspace.stop("stopped");
    workspace.hook({
      agentId: left.id,
      event: "SessionEnd",
      input: { reason: "prompt_input_exit" },
    });
    for (const agent of [died, left]) {
      const pane = tmux.panes.get(agent.paneId);
      if (pane) pane.dead = true;
    }
    await workspace.state();
    expect(told.filter((event) => event.kind === "agent_died")).toEqual([
      { kind: "agent_died", session: "died", key: died.id },
    ]);
    expect(stopped.id).not.toBe(died.id);
  });

  test("the use of a window is said once it reaches the percentage, once per window", async () => {
    await workspace.up();
    const report = (percent: number, resetsAt: number) => {
      workspace.statusline({
        agentId: "id-1",
        data: { rate_limits: { five_hour: { used_percentage: percent, resets_at: resetsAt } } },
      });
      return Bun.sleep(0);
    };
    const near = () => told.filter((event) => event.kind === "usage_near");
    await report(80, 5000);
    expect(near()).toHaveLength(0);
    await report(91, 5000);
    await report(95, 5000);
    expect(near()).toEqual([{ kind: "usage_near", text: "5-hour usage at 91% (profile me)" }]);
    await report(92, 90000);
    expect(near()).toHaveLength(2);
  });

  test("events for unknown or stopped agents are ignored", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "dev" });
    await workspace.stop("dev");
    workspace.hook({ agentId: agent.id, event: "Stop", input: {} });
    workspace.hook({ agentId: "nope", event: "Stop", input: null });
    expect(store.recentEvents(10)).toEqual([]);
  });

  test("statusline data becomes telemetry", async () => {
    const { main } = await workspace.up();
    const line = workspace.statusline({
      agentId: main?.id ?? "",
      data: {
        model: { id: "claude-fable-5-2", display_name: "Fable 5.2" },
        context_window: { used_percentage: 41, context_window_size: 1000000 },
        cost: { total_cost_usd: 0.7 },
        rate_limits: {
          five_hour: { used_percentage: 9, resets_at: 1795559400 },
          seven_day: { used_percentage: 12, resets_at: 1795766400 },
        },
      },
    });
    expect((await workspace.state()).main?.telemetry).toMatchObject({
      contextPercent: 41,
      contextSize: 1000000,
      costUsd: 0.7,
      model: "Fable 5.2",
      fiveHour: { usedPercent: 9, resetsAt: 1795559400 },
      sevenDay: { usedPercent: 12, resetsAt: 1795766400 },
    });
    // The session's own status line: the row is there anyway, so it says what is known.
    expect(line).toBe("Fable 5.2 · context 41%/1M · $0.70");
    expect(workspace.statusline({ agentId: "nobody", data: {} })).toBe("");
  });

  test("the usage limits are the freshest any session of the profile reported", async () => {
    await workspace.up();
    const report = (agentId: string, fiveHour: number, resetsAt = 1795559400) =>
      workspace.statusline({
        agentId,
        data: {
          rate_limits: {
            five_hour: { used_percentage: fiveHour, resets_at: resetsAt },
            seven_day: { used_percentage: 12, resets_at: 1795766400 },
          },
        },
      });
    expect((await workspace.state()).usage).toBeUndefined();
    report("id-1", 5);
    const dev = await workspace.spawn({ name: "dev", role: "explore", task: "x", from: "id-1" });
    report(dev.id, 8);
    // The main session waits and repeats what its last answer told it.
    report("id-1", 5);
    expect((await workspace.state()).usage?.fiveHour).toEqual({
      usedPercent: 8,
      resetsAt: 1795559400,
    });
    // What an agent used counts after it has ended, and a report without limits takes nothing.
    await workspace.stop(dev.id);
    workspace.statusline({ agentId: "id-1", data: {} });
    expect((await workspace.state()).usage?.fiveHour?.usedPercent).toBe(8);
    // A new window starts lower, and an old report that comes after it is not believed.
    report("id-1", 1, 1795559400 + 5 * 3600);
    report("id-1", 8);
    expect((await workspace.state()).usage).toEqual({
      fiveHour: { usedPercent: 1, resetsAt: 1795559400 + 5 * 3600 },
      sevenDay: { usedPercent: 12, resetsAt: 1795766400 },
    });
  });

  test("what the sessions spend is kept, summed per part and for the main session's time", async () => {
    roles = { lead: "lead = true" };
    await workspace.up();
    const cost = (agentId: string, usd: number) =>
      workspace.statusline({ agentId, data: { cost: { total_cost_usd: usd } } });
    expect((await workspace.state()).costs).toBeUndefined();
    cost("id-1", 1);
    const api = await workspace.spawn({ name: "api", role: "lead", task: "Do it.", from: "id-1" });
    const dev = await workspace.spawn({ name: "dev", role: "explore", task: "x", from: api.id });
    const own = await workspace.spawn({ name: "own", role: "explore", task: "x", from: "id-1" });
    cost(api.id, 0.5);
    cost(dev.id, 0.25);
    cost(own.id, 0.1);
    let state = await workspace.state();
    expect(state.costs?.totalUsd).toBeCloseTo(1.85);
    const part = () => state.agents.find((agent) => agent.name === "api")?.part;
    expect(part()).toEqual({ done: 0, total: 1, costUsd: 0.75 });

    // An agent that is gone has still spent what it spent.
    await workspace.stop("dev");
    state = await workspace.state();
    expect(state.costs?.totalUsd).toBeCloseTo(1.85);
    expect(part()?.costUsd).toBeCloseTo(0.75);
    expect(state.finished).toEqual([
      { id: dev.id, name: "dev", role: "explore", parentId: api.id, result: null },
    ]);

    // A count that starts again (a restart, a cleared conversation) loses nothing.
    cost(api.id, 0.1);
    cost(api.id, 0.2);
    state = await workspace.state();
    expect(part()?.costUsd).toBeCloseTo(0.95);
    expect(store.spend(api.id)).toEqual({ base: 0.5, last: 0.2 });

    // A cleared main conversation starts the total again: what main and the agents started
    // before it had spent is behind it. (The test's clock moves only when a session is made.)
    await workspace.spawn({ name: "tick" });
    workspace.hook({ agentId: "id-1", event: "SessionStart", input: { source: "clear" } });
    cost("id-1", 1.5);
    const later = await workspace.spawn({ name: "later", role: "explore" });
    cost(later.id, 0.3);
    state = await workspace.state();
    expect(state.costs?.totalUsd).toBeCloseTo(0.8);

    // When the part ends, the agents that had finished for it leave the list with it.
    await workspace.stop("api");
    expect((await workspace.state()).finished).toBeUndefined();
  });

  test("the agents are listed in the order of the tree, which a list position means", async () => {
    roles = { lead: "lead = true" };
    await workspace.up();
    const api = await workspace.spawn({ name: "api", role: "lead", task: "x", from: "id-1" });
    await workspace.spawn({ name: "own", role: "explore", task: "x", from: "id-1" });
    await workspace.spawn({ name: "mine" });
    await workspace.spawn({ name: "api-dev", role: "explore", task: "x", from: api.id });
    const state = await workspace.state();
    expect(state.agents.map((agent) => agent.name)).toEqual(["api", "api-dev", "own", "mine"]);
    expect(state.agents.map((agent) => agent.startedById)).toEqual([
      "id-1",
      api.id,
      "id-1",
      undefined,
    ]);
    expect(state.agents.map((agent) => agent.lead)).toEqual([
      true,
      undefined,
      undefined,
      undefined,
    ]);
    expect((await workspace.open("2")).name).toBe("api-dev");
    // The way a stop is checked finds the same session a stop would end.
    const second = state.agents[1]?.id ?? "";
    expect(await workspace.agentId("2")).toBe(second);
    expect(await workspace.agentId("api-dev")).toBe(second);
    expect(await workspace.agentId("9")).toBeNull();
  });

  test("a limit on cost that is passed is said once, and the state carries it", async () => {
    config.main = { cost_limits: [2, 1, 5] };
    await workspace.up();
    const cost = async (agentId: string, usd: number) => {
      workspace.statusline({ agentId, data: { cost: { total_cost_usd: usd } } });
      // The check reads the config, so it ends a moment later.
      await Bun.sleep(0);
    };
    const told = () =>
      store
        .feedAfter(0, 100, 400, 0)
        .filter((item) => item.title.startsWith("cost passed"))
        .map((item) => item.title);
    await cost("id-1", 0.5);
    expect((await workspace.state()).costs).toEqual({
      totalUsd: 0.5,
      limits: [1, 2, 5],
      crossed: null,
      // One amount says nothing of how fast it grows.
      perMinute: 0,
    });
    expect(told()).toEqual([]);

    // Two limits passed together are said as the higher one.
    const dev = await workspace.spawn({ name: "dev", role: "explore" });
    await cost(dev.id, 1.75);
    expect((await workspace.state()).costs).toMatchObject({ totalUsd: 2.25, crossed: 2 });
    expect(told()).toEqual(["cost passed $2: $2.25 spent since the main session began"]);
    await cost(dev.id, 2);
    expect(told()).toHaveLength(1);
    expect(changes).toContain("lifecycle");

    // A cleared main conversation starts the count again, and the limits with it.
    await workspace.spawn({ name: "tick" });
    workspace.hook({ agentId: "id-1", event: "SessionStart", input: { source: "clear" } });
    const later = await workspace.spawn({ name: "later", role: "explore" });
    await cost(later.id, 1.2);
    expect((await workspace.state()).costs).toMatchObject({ crossed: 1 });
    expect(told()).toHaveLength(2);
  });

  test("without limits the state's costs are the total and how fast it grows", async () => {
    await workspace.up();
    workspace.statusline({ agentId: "id-1", data: { cost: { total_cost_usd: 3 } } });
    await Bun.sleep(0);
    expect((await workspace.state()).costs).toEqual({ totalUsd: 3, perMinute: 0 });
  });

  test("the tally counts the agents started since main began and the ones that are done", async () => {
    await workspace.up();
    expect((await workspace.state()).tally).toBeUndefined();
    await workspace.spawn({ name: "one", role: "explore" });
    await workspace.spawn({ name: "two", role: "explore" });
    expect((await workspace.state()).tally).toEqual({ started: 2, done: 0, recent: [] });
    await workspace.stop("one");
    expect((await workspace.state()).tally).toEqual({
      started: 2,
      done: 1,
      recent: [{ name: "one", role: "explore", result: null }],
    });
  });

  test("a monitor is told when an agent starts, changes what it does, and ends", async () => {
    await workspace.up();
    const dev = await workspace.spawn({ name: "dev", role: "explore" });
    expect(changes).toContain("spawn");
    changes.length = 0;
    workspace.hook({ agentId: dev.id, event: "UserPromptSubmit", input: {} });
    expect(changes).toEqual(["activity"]);
    // More work of the same kind is not news.
    workspace.hook({ agentId: dev.id, event: "PreToolUse", input: { tool_name: "Read" } });
    expect(changes).toEqual(["activity"]);
    workspace.hook({ agentId: dev.id, event: "PermissionRequest", input: { tool_name: "Bash" } });
    expect(changes).toEqual(["activity", "activity"]);
    await workspace.stop("dev");
    expect(changes).toContain("lifecycle");
  });

  test("missing statusline fields are null, not guessed", async () => {
    const { main } = await workspace.up();
    workspace.statusline({ agentId: main?.id ?? "", data: { context_window: {} } });
    expect((await workspace.state()).main?.telemetry).toMatchObject({
      contextPercent: null,
      costUsd: null,
      model: null,
      fiveHour: null,
      sevenDay: null,
    });
  });
});

describe("messaging", () => {
  async function team() {
    const { main } = await workspace.up();
    const dev = await workspace.spawn({ name: "dev" });
    const rev = await workspace.spawn({ name: "rev" });
    // Each has had a prompt and is idle again: only then do messages go through the hook.
    for (const agentId of [main?.id ?? "", dev.id, rev.id]) {
      workspace.hook({ agentId, event: "UserPromptSubmit", input: {} });
      workspace.hook({ agentId, event: "Stop", input: {} });
    }
    return { main: main?.id ?? "", dev: dev.id, rev: rev.id, m: workspace.messaging };
  }

  test("a message reaches the recipient's waiting mailbox hook", async () => {
    const { dev, rev, m } = await team();
    const mailbox = m.waitMailbox(rev);
    expect(m.send(dev, "rev", "tests are green")).toMatchObject({ to: "rev" });
    expect(await mailbox).toEqual(['[dwa] Message from agent "dev":\ntests are green']);
    expect(store.pendingMessages(rev)).toEqual([]);
  });

  test("a message sent while no hook waits is handed to the next one", async () => {
    const { dev, rev, m } = await team();
    m.send("user", "rev", "please stop");
    m.send(dev, "rev", "second");
    expect(await m.waitMailbox(rev)).toEqual([
      "[dwa] Message from the user:\nplease stop",
      '[dwa] Message from agent "dev":\nsecond',
    ]);
  });

  test("a newer mailbox hook replaces the older one", async () => {
    const { rev, m } = await team();
    const first = m.waitMailbox(rev);
    const second = m.waitMailbox(rev);
    expect(await first).toEqual([]);
    m.send("user", "rev", "hi");
    expect(await second).toHaveLength(1);
  });

  test("a hook that disconnects is forgotten, so its messages are not lost", async () => {
    const { rev, m } = await team();
    const abort = new AbortController();
    void m.waitMailbox(rev, abort.signal);
    abort.abort();
    m.send("user", "rev", "hi");
    expect(store.pendingMessages(rev)).toHaveLength(1);
  });

  test("a session that never had a prompt gets its first message pasted, not through the hook", async () => {
    await workspace.up();
    const fresh = await workspace.spawn({ name: "fresh" });
    const m = workspace.messaging;
    workspace.hook({ agentId: fresh.id, event: "SessionStart", input: {} });
    let handed: string[] | null = null;
    void m.waitMailbox(fresh.id).then((messages) => {
      handed = messages;
    });
    m.send("user", "fresh", "hello");
    await Bun.sleep(0);
    // The hook is waiting, and still the message stays for the paste.
    expect(handed).toBeNull();
    expect(store.pendingMessages(fresh.id)).toHaveLength(1);
    scheduled.at(-1)?.();
    await Bun.sleep(400);
    expect(tmux.loaded.at(-1)).toBe("[dwa] Message from the user:\nhello");
    expect(handed).toBeNull();

    // A message that was waiting when the hook connects is pasted too.
    const late = await workspace.spawn({ name: "late" });
    workspace.hook({ agentId: late.id, event: "SessionStart", input: {} });
    m.send("user", "late", "early bird");
    scheduled.length = 0;
    void m.waitMailbox(late.id);
    expect(store.pendingMessages(late.id)).toHaveLength(1);
    scheduled.at(-1)?.();
    await Bun.sleep(400);
    expect(tmux.loaded.at(-1)).toBe("[dwa] Message from the user:\nearly bird");
  });

  test("without a hook, a message is pasted into an idle session and queued for a busy one", async () => {
    const { rev, m } = await team();
    workspace.hook({ agentId: rev, event: "UserPromptSubmit", input: {} });
    m.send("user", "rev", "hello");
    await scheduled.shift()?.();
    await Bun.sleep(0);
    expect(tmux.commands("paste-buffer")).toHaveLength(0);
    expect(store.pendingMessages(rev)).toHaveLength(1);

    workspace.hook({ agentId: rev, event: "Stop", input: {} });
    m.flush(rev);
    scheduled.at(-1)?.();
    await Bun.sleep(400);
    expect(tmux.loaded.at(-1)).toBe("[dwa] Message from the user:\nhello");
    expect(tmux.commands("paste-buffer")).toHaveLength(1);
    expect(tmux.commands("send-keys").at(-1)?.at(-1)).toBe("Enter");
    expect(store.pendingMessages(rev)).toEqual([]);
  });

  test("messages to the user land in the inbox", async () => {
    // A message from an earlier run of the workspace is not shown again.
    store.addMessage({ fromId: "gone", toId: "user", body: "old news", createdAt: 1 });
    const { dev, m } = await team();
    m.send(dev, "user", "done with the fix");
    const state = await workspace.state();
    expect(state.inbox.map((entry) => [entry.from, entry.body])).toEqual([
      ["dev", "done with the fix"],
    ]);
    // Cleared messages are not shown again; later ones are, and nothing is deleted.
    workspace.clearInbox();
    expect((await workspace.state()).inbox).toEqual([]);
    m.send(dev, "user", "and the tests pass");
    expect((await workspace.state()).inbox.map((entry) => entry.body)).toEqual([
      "and the tests pass",
    ]);
    expect(store.recentMessages("user", 10).map((row) => row.body)).toContain("done with the fix");
  });

  test("ask blocks until the addressed agent answers", async () => {
    const { dev, rev, m } = await team();
    const mailbox = m.waitMailbox(rev);
    const question = m.ask(dev, "rev", "merge now?", ["yes", "no"]);
    expect((await mailbox)[0]).toContain(`Question #${question.id}: merge now?`);

    let settled = false;
    const waiting = m.waitQuestion(question.id).then((result) => {
      settled = true;
      return result;
    });
    await Bun.sleep(5);
    expect(settled).toBe(false);
    const state = await workspace.state();
    expect(state.agents.find((agent) => agent.name === "dev")?.waitingOn).toBe("rev");
    expect(state.questions).toMatchObject([{ from: "dev", to: "rev", options: ["yes", "no"] }]);

    m.answer(question.id, rev, "yes");
    expect(await waiting).toMatchObject({ state: "answered", answer: "yes", answeredBy: rev });
    expect((await workspace.state()).questions).toEqual([]);
  });

  test("the user can answer any question; other agents cannot", async () => {
    const { main, dev, m } = await team();
    const question = m.ask(dev, "rev", "merge now?", null);
    expect(() => m.answer(question.id, main, "yes")).toThrow("not addressed to you");
    expect(m.answer(question.id, "user", "no")).toMatchObject({ answer: "no" });
    expect(() => m.answer(question.id, "user", "again")).toThrow("already answered");
  });

  test("a question to the user stays open across waits and is answered later", async () => {
    const { dev, m } = await team();
    const question = m.ask(dev, "user", "which database?", null);
    const interrupted = new AbortController();
    void m.waitQuestion(question.id, interrupted.signal);
    interrupted.abort();
    // The agent's tool call ended, but the question is still there.
    expect((await workspace.state()).questions).toHaveLength(1);
    m.answer(question.id, "user", "postgres");
    // Nobody was waiting on the call any more, so the answer is sent as a message instead.
    expect(await m.waitMailbox(dev)).toEqual([
      '[dwa] Message from the user:\nAnswer to your question #1 ("which database?"): postgres',
    ]);
    expect(await m.waitQuestion(question.id)).toMatchObject({ state: "answered" });
  });

  test("stopping an agent cancels the questions it was part of", async () => {
    const { dev, m } = await team();
    const toRev = m.ask(dev, "rev", "ok?", null);
    const waiting = m.waitQuestion(toRev.id);
    await workspace.stop("rev");
    expect(await waiting).toMatchObject({
      state: "cancelled",
      answer: "rev stopped before answering",
    });
  });

  test("bad requests are refused with a clear message", async () => {
    const { dev, m } = await team();
    expect(() => m.send(dev, "nobody", "x")).toThrow('No running agent "nobody"');
    expect(() => m.send(dev, "dev", "x")).toThrow("yourself");
    expect(() => m.send(dev, "rev", "  ")).toThrow("empty");
    expect(() => m.answer(99, "user", "x")).toThrow("no question #99");
  });

  test("progress notes are stored on the agent", async () => {
    const { dev } = await team();
    workspace.progress(dev, "running the test suite\nmore", 40);
    const state = await workspace.state();
    expect(state.agents.find((agent) => agent.name === "dev")?.progress).toBe(
      "40% running the test suite",
    );
  });
});

describe("notify", () => {
  test("shows a message and does not fail when no terminal is attached", async () => {
    await workspace.up();
    await workspace.notify("No agent at position 1");
    expect(tmux.commands("display-message").at(-1)).toEqual([
      "display-message",
      "-d",
      "3000",
      "No agent at position 1",
    ]);
    const failing = new Workspace({
      store,
      run: async () => {
        throw new Error("no current client");
      },
      provider: claudeProvider,
      projectRoot: "/project",
      socketPath: "/tmp/dwa.sock",
      selfArgv: ["bun"],
      runDir: "/project/.dwa/run",
      loadConfig: async () => config,
      roleFiles: testRoleFiles(),
    });
    await failing.notify("x");
  });
});

describe("down", () => {
  test("kills the server and marks everything stopped", async () => {
    await workspace.up();
    await workspace.spawn({ name: "a" });
    await workspace.down();
    const state = await workspace.state();
    expect(state).toMatchObject({ up: false, main: null, agents: [] });
    expect(store.running()).toEqual([]);
  });

  test("does not fail when nothing is running", async () => {
    await workspace.down();
    expect((await workspace.state()).up).toBe(false);
  });
});
