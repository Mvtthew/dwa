import { beforeEach, describe, expect, test } from "bun:test";
import { Store } from "../src/daemon/db.ts";
import { Workspace } from "../src/daemon/workspace.ts";
import { claudeProvider } from "../src/providers/claude/launch.ts";
import type { Config } from "../src/shared/config.ts";
import { WORKSPACE_WINDOW } from "../src/tmux/layout.ts";
import { FakeTmux } from "./fake-tmux.ts";
import { testRoleFiles } from "./role-files.ts";

const MAIN = "id-1";
let config: Config;
let tmux: FakeTmux;
let workspace: Workspace;

beforeEach(() => {
  config = {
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
  tmux = new FakeTmux();
  // Room for two agents right of main.
  tmux.size = { width: 310, height: 70 };
  let id = 0;
  workspace = new Workspace({
    store: new Store(":memory:"),
    run: tmux.run,
    provider: claudeProvider,
    projectRoot: "/project",
    socketPath: "/tmp/dwa.sock",
    selfArgv: ["bun", "/dwa/cli.ts"],
    runDir: "/project/.dwa/run",
    writeFile: () => undefined,
    loadConfig: async () => config,
    roleFiles: testRoleFiles({}, {}, []),
    linkDir: () => undefined,
    wrapperConfigDir: () => "/home/me/.claude-me",
    schedule: () => undefined,
    taskTimer: () => undefined,
    layoutTimer: () => undefined,
    env: {},
    newId: () => `id-${++id}`,
    now: () => 1000 + id,
  });
});

/** An agent the main session starts. */
const start = (name: string) => workspace.spawn({ name, task: "x", from: MAIN });
const hook = (agent: { id: string }, event: string) =>
  workspace.hook({ agentId: agent.id, event, input: {} });
/** The session has started and waits: it is idle. */
const rests = (agent: { id: string }) => hook(agent, "SessionStart");
const works = (agent: { id: string }) => hook(agent, "UserPromptSubmit");
/** The names of the agents shown in the workspace window, in the order of their panes. */
async function shown(): Promise<string[]> {
  const { agents } = await workspace.state();
  const order = tmux.paneOrder(WORKSPACE_WINDOW);
  return agents
    .filter((agent) => agent.open)
    .sort((a, b) => order.indexOf(a.paneId) - order.indexOf(b.paneId))
    .map((agent) => agent.name);
}

describe("an agent another session started is shown by itself", () => {
  test("it joins the window and the focus stays on main; the user's own agent stays in the pool", async () => {
    const { main } = await workspace.up();
    const a = await start("a");
    expect(a.open).toBe(true);
    expect(tmux.commands("join-pane").at(-1)).toEqual([
      "join-pane",
      "-d",
      "-v",
      "-s",
      a.paneId,
      "-t",
      main?.paneId ?? "",
    ]);
    expect(tmux.activeOf(WORKSPACE_WINDOW)).toBe(main?.paneId ?? "");
    expect(
      tmux.commands("select-pane").some((call) => !call.includes("-T") && call.includes(a.paneId)),
    ).toBe(false);

    const own = await workspace.spawn({ name: "own" });
    expect(own.open).toBe(false);
    expect(await shown()).toEqual(["a"]);
  });

  test("with no room it takes the place of the idle agent opened longest ago, never of one at work", async () => {
    await workspace.up();
    const a = await start("a");
    const b = await start("b");
    works(a);
    rests(b);
    await start("c");
    expect(await shown()).toEqual(["a", "c"]);

    // Both at work: the next one waits, and gets the place of the first that comes to rest.
    const d = await start("d");
    expect(d.open).toBe(false);
    expect(await shown()).toEqual(["a", "c"]);
    hook(a, "Stop");
    expect(await shown()).toEqual(["d", "c"]);
  });

  test("the pane with the focus is not taken, and a waiting agent gets the room of one that ends", async () => {
    await workspace.up();
    const a = await start("a");
    const b = await start("b");
    rests(a);
    rests(b);
    // The user clicks into a, the one opened longest ago.
    await tmux.run(["select-pane", "-t", a.paneId]);
    await start("c");
    expect(await shown()).toEqual(["a", "c"]);
    expect(tmux.activeOf(WORKSPACE_WINDOW)).toBe(a.paneId);

    await start("d");
    expect(await shown()).toEqual(["a", "c"]);
    await workspace.stop("c");
    expect(await shown()).toEqual(["a", "d"]);
  });

  test("a pane the user hid stays hidden until the user opens it", async () => {
    await workspace.up();
    const a = await start("a");
    await workspace.toggle("a");
    rests(a);
    works(a);
    expect(await shown()).toEqual([]);

    await workspace.open("a");
    await workspace.focusMain();
    hook(a, "Stop");
    const b = await start("b");
    await start("c");
    // Idle and without the focus, a gave its place; it was not hidden by the user.
    expect(await shown()).toEqual(["c", "b"]);
    works(a);
    expect(await shown()).toEqual(["c", "b"]);
    hook(b, "Stop");
    expect(await shown()).toEqual(["c", "a"]);
  });

  test("an agent that works again counts as opened just now", async () => {
    await workspace.up();
    const a = await start("a");
    const b = await start("b");
    rests(a);
    rests(b);
    works(a);
    hook(a, "Stop");
    await start("c");
    expect(await shown()).toEqual(["a", "c"]);
  });

  test("it waits while a pane is zoomed", async () => {
    await workspace.up();
    await workspace.zoom();
    const a = await start("a");
    expect([a.open, tmux.zoomed]).toEqual([false, true]);
    await workspace.zoom();
    expect(await shown()).toEqual(["a"]);
  });

  test("not with auto_open off", async () => {
    config.layout.auto_open = false;
    await workspace.up();
    const a = await start("a");
    expect(a.open).toBe(false);
    works(a);
    expect(await shown()).toEqual([]);
  });
});
