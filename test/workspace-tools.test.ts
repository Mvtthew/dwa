// The tools dialog's side of the workspace: what it shows, and the three ways a change is
// saved. Role files are real files in a temporary project, since saving writes them.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localVerdict } from "../src/cli/hook.ts";
import { initProject } from "../src/cli/init.ts";
import { Store } from "../src/daemon/db.ts";
import { UsageDb } from "../src/daemon/usage-db.ts";
import { Workspace } from "../src/daemon/workspace.ts";
import { claudeProvider } from "../src/providers/claude/launch.ts";
import { loadConfig } from "../src/shared/config.ts";
import { readHistory } from "../src/shared/history.ts";
import type { AgentInfo, LogoInfo } from "../src/shared/protocol.ts";
import { roleHistory, saveLayout, saveMain } from "../src/shared/role-edit.ts";
import { FakeTmux } from "./fake-tmux.ts";

let dir: string;
let env: Record<string, string>;
let tmux: FakeTmux;
let store: Store;
let workspace: Workspace;
let clock: number;
let personalUsage: UsageDb;
/** Timers for giving a session its task; a test runs them by hand. */
const taskTimers: (() => void)[] = [];

const roleText = (name: string) => readFileSync(join(dir, ".dwa", "roles", `${name}.toml`), "utf8");
const argvOf = (agent: AgentInfo) => tmux.panes.get(agent.paneId)?.argv ?? [];
const flag = (agent: AgentInfo, name: string) => {
  const argv = argvOf(agent);
  return argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined;
};
const respawns = () => tmux.commands("respawn-pane").length;
/** A session reports events as its hooks would. */
const event = (agent: AgentInfo, name: string, input: Record<string, unknown> = {}) =>
  workspace.hook({ agentId: agent.id, event: name, input });
const idle = (agent: AgentInfo) => event(agent, "SessionStart");
const working = (agent: AgentInfo) => event(agent, "UserPromptSubmit");
const block = (name: string) => ({ kind: "tool" as const, name, on: false });
const allow = (name: string) => ({ kind: "tool" as const, name, on: true });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dwa-ws-tools-"));
  env = { XDG_CONFIG_HOME: join(dir, "home"), PATH: process.env.PATH ?? "" };
  initProject(dir, { roles: true });
  appendFileSync(join(dir, ".dwa", "config.toml"), '\n[mcp.github]\ncommand = "sh"\n');
  writeFileSync(
    join(dir, ".mcp.json"),
    JSON.stringify({ mcpServers: { notes: { command: "notes-mcp" } } }),
  );
  tmux = new FakeTmux();
  taskTimers.length = 0;
  store = new Store(":memory:");
  personalUsage = new UsageDb(":memory:");
  clock = 1_000_000;
  let id = 0;
  workspace = new Workspace({
    store,
    personalUsage,
    run: tmux.run,
    provider: claudeProvider,
    projectRoot: dir,
    socketPath: join(dir, "dwa.sock"),
    selfArgv: ["bun", "/dwa/cli.ts"],
    runDir: join(dir, ".dwa", "run"),
    loadConfig: () => loadConfig(dir, env),
    listTools: async (server) => {
      if ((server as { command?: string }).command === "sh") return ["create_issue", "list_issues"];
      throw new Error("not installed");
    },
    wrapperConfigDir: () => null,
    schedule: () => undefined,
    taskTimer: (run) => taskTimers.push(run),
    env,
    newId: () => `id-${++id}`,
    // Every look at the clock is ten seconds later, so nothing is served from a cache.
    now: () => {
      clock += 10_000;
      return clock;
    },
  });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("what the dialog shows", () => {
  test("tools, servers of every kind, where values come from and where they can be saved", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "rev", role: "reviewer" });
    event(agent, "PreToolUse", { tool_name: "mcp__notes__search" });
    const info = await workspace.toolsInfo("rev");
    expect(info.agent).toMatchObject({ name: "rev", role: "reviewer", kind: "agent" });
    expect(info.view.mode).toBe("only");
    expect(info.view.origins.tools).toBe("role explore");
    expect(info.view.tools.filter((tool) => tool.on).map((tool) => tool.name)).toEqual([
      "Bash",
      "Read",
      // Not in the role's list, but a role with skills gets it at launch.
      "Skill",
      "Glob",
      "Grep",
    ]);
    expect(info.view.tools.find((tool) => tool.name === "Skill")?.fixed).toBe(
      "needed for its skills",
    );
    expect(info.view.servers).toEqual([
      { name: "dwa", on: true, fixed: "always on", from: "dwa", tools: null },
      // Not installed here, but one of its tools was seen in use.
      { name: "notes", on: true, from: "project", tools: [{ name: "search", on: true }] },
      {
        name: "github",
        on: false,
        from: "catalogue",
        tools: [
          { name: "create_issue", on: true },
          { name: "list_issues", on: true },
        ],
      },
    ]);
    expect(info.files.map((entry) => entry.file)).toEqual([
      { kind: "role", name: "reviewer", source: "project" },
      { kind: "role", name: "explore", source: "project" },
      { kind: "defaults" },
      { kind: "defaults", source: "user" },
    ]);
    // Every target says which place its file is in.
    expect(info.files.map((entry) => entry.label)).toEqual([
      "Role reviewer  (project)",
      "Role explore  (project; reviewer starts from it; changes both)",
      "[defaults] in the project's config.toml  (every role without its own value)",
      "Personal defaults  (your config.toml, for every project; the project's values win)",
    ]);
    expect(info.outOfDate).toBe(false);
    expect((await workspace.toolsInfo("main")).agent.kind).toBe("main");
  });
});

describe("save for one session", () => {
  test("taking a tool away needs no restart: the hook refuses it from then on", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "ex", role: "explore" });
    working(agent);
    const result = await workspace.saveTools({
      target: "ex",
      changes: [block("Bash"), { kind: "server", name: "notes", on: false }],
      scope: "agent",
    });
    expect(result.applied).toBe("live");
    expect(respawns()).toBe(0);
    // The list is also in the session's folder, where its hook reads it without the daemon.
    expect(localVerdict(dir, agent.id, "Bash")).toContain("Bash was switched off");
    expect(localVerdict(dir, agent.id, "Read")).toBeNull();
    expect(event(agent, "PreToolUse", { tool_name: "Bash" }).deny).toContain("switched off");
    expect(event(agent, "PreToolUse", { tool_name: "mcp__notes__search" }).deny).toBeDefined();
    expect(event(agent, "PreToolUse", { tool_name: "Read" })).toEqual({});

    const state = await workspace.state();
    expect(state.agents[0]?.capabilities?.deny).toEqual(["Bash", "mcp__notes"]);
    expect(state.agents[0]?.outOfDate).toBeUndefined();
    const view = (await workspace.toolsInfo("ex")).view;
    expect(view.tools.find((tool) => tool.name === "Bash")?.on).toBe(false);
    expect(view.origins.tools).toBe("agent");

    // Only this session: the next explore agent has Bash.
    const other = await workspace.spawn({ name: "ex2", role: "explore" });
    expect(flag(other, "--tools")).toBe("Read,Grep,Glob,Bash,WaitForMcpServers");

    // Giving it back is live too, because the session never lost the tool itself.
    const back = await workspace.saveTools({
      target: "ex",
      changes: [allow("Bash")],
      scope: "agent",
    });
    expect(back.applied).toBe("live");
    expect(localVerdict(dir, agent.id, "Bash")).toBeNull();
    expect(event(agent, "PreToolUse", { tool_name: "Bash" })).toEqual({});
    expect(respawns()).toBe(0);
  });

  test("adding a tool restarts an idle session with its conversation, and tells it", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "ex", role: "explore" });
    working(agent);
    event(agent, "Stop");
    const sessionId = flag(agent, "--session-id");
    const result = await workspace.saveTools({
      target: "ex",
      changes: [allow("Edit")],
      scope: "agent",
    });
    expect(result.applied).toBe("restarted");
    expect(respawns()).toBe(1);
    const argv = argvOf(agent);
    expect(argv).not.toContain("--session-id");
    expect(argv.slice(argv.indexOf("--resume"), argv.indexOf("--resume") + 4)).toEqual([
      "--resume",
      sessionId as string,
      "--system-prompt-snapshot",
      "off",
    ]);
    expect(flag(agent, "--tools")).toBe("Read,Grep,Glob,Bash,Edit,WaitForMcpServers");
    // Same pane, same agent.
    const state = await workspace.state();
    expect(state.agents.map((entry) => [entry.id, entry.paneId, entry.activity])).toEqual([
      [agent.id, agent.paneId, "starting"],
    ]);
    expect(state.agents[0]?.capabilities?.tools).toContain("Edit");
    // The note waits until the new process reports in, so the old one cannot swallow it.
    expect(store.pendingMessages(agent.id)).toEqual([]);
    idle(agent);
    const note = store
      .pendingMessages(agent.id)
      .map((message) => message.body)
      .join("\n");
    expect(note).toContain("restarted this session");
    expect(note).toContain("built-in tools: only Read, Grep, Glob, Bash, Edit");
    expect(note).toContain("MCP servers: dwa, notes (the dwa tools work as before)");
  });

  test("a session without a conversation yet is started afresh, not resumed", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "ex", role: "explore" });
    idle(agent);
    const first = flag(agent, "--session-id");
    expect(await workspace.restart("ex")).toBe("restarted");
    expect(argvOf(agent)).not.toContain("--resume");
    const second = flag(agent, "--session-id");
    expect(second).not.toBe(first);
    expect((await workspace.state()).agents[0]?.sessionId).toBe(second as string);
    idle(agent);
    expect(store.pendingMessages(agent.id)).toEqual([]);

    // One that was given a task and restarted before it took it up gets the task again.
    const tasked = await workspace.spawn({ name: "t", role: "explore", task: "count the files" });
    taskTimers.length = 0;
    await workspace.restart("t");
    expect(argvOf(tasked)).not.toContain("count the files");
    taskTimers[0]?.();
    await Bun.sleep(400);
    expect(tmux.loaded.at(-1)).toBe("count the files");
  });

  test("a restart works for a session with a dwa skill, and a failed one leaves nothing saved", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "rev", role: "reviewer" });
    working(agent);
    event(agent, "Stop");
    expect(await workspace.restart("rev")).toBe("restarted");
    expect(await workspace.restart("rev")).toBe("restarted");

    // The role stops resolving: the change cannot be applied, so it is not kept either.
    writeFileSync(join(dir, ".dwa", "roles", "explore.toml"), "tools = 1\n");
    expect(
      workspace.saveTools({ target: "rev", changes: [allow("Edit")], scope: "agent" }),
    ).rejects.toThrow();
    expect(store.getOverrides(agent.id)).toBeNull();
  });

  test("giving a refused tool back tells the session, and a refused server is named", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "ex", role: "explore" });
    idle(agent);
    const off = { kind: "server" as const, name: "notes", on: false };
    await workspace.saveTools({ target: "ex", changes: [block("Bash"), off], scope: "agent" });
    expect(event(agent, "PreToolUse", { tool_name: "mcp__notes__search" }).deny).toContain(
      "The MCP server notes was switched off",
    );
    expect(store.pendingMessages(agent.id)).toEqual([]);
    await workspace.saveTools({ target: "ex", changes: [allow("Bash")], scope: "agent" });
    expect(store.pendingMessages(agent.id).map((message) => message.body)).toEqual([
      "dwa: you can use Bash again in this session. No reply is needed.",
    ]);
  });

  test("saving for the role also reaches a session that has its own value for the list", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "ex", role: "explore" });
    idle(agent);
    await workspace.saveTools({
      target: "ex",
      changes: [allow("Edit")],
      scope: "agent",
      when: "now",
    });
    const result = await workspace.saveTools({
      target: "ex",
      changes: [block("Glob")],
      scope: "run",
    });
    expect(result.applied).toBe("live");
    expect(event(agent, "PreToolUse", { tool_name: "Glob" }).deny).toBeDefined();
    const next = await workspace.spawn({ name: "ex2", role: "explore" });
    expect(flag(next, "--tools")).toBe("Read,Grep,Bash,WaitForMcpServers");
  });

  test("a working session is not interrupted unless told to; it can restart when its turn ends", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "ex", role: "explore" });
    working(agent);
    const request = { target: "ex", changes: [allow("Edit")], scope: "agent" as const };
    expect(await workspace.saveTools(request)).toMatchObject({ applied: "ask", reason: "working" });
    // Nothing was stored by the question.
    expect((await workspace.toolsInfo("ex")).view.tools.find((t) => t.name === "Edit")?.on).toBe(
      false,
    );

    expect((await workspace.saveTools({ ...request, when: "turn-end" })).applied).toBe("pending");
    expect(respawns()).toBe(0);
    expect((await workspace.state()).agents[0]?.pendingRestart).toBe(true);
    event(agent, "Stop");
    const state = await workspace.state();
    expect(respawns()).toBe(1);
    expect(state.agents[0]?.pendingRestart).toBeUndefined();
    expect(flag(agent, "--tools")).toBe("Read,Grep,Glob,Bash,Edit,WaitForMcpServers");

    working(agent);
    const now = await workspace.saveTools({
      target: "ex",
      changes: [{ kind: "rule", list: "deny", rule: "Bash(rm *)", on: true }],
      scope: "agent",
      when: "now",
    });
    expect(now.applied).toBe("restarted");
    expect(respawns()).toBe(2);
  });

  test("the main session asks before it restarts", async () => {
    const state = await workspace.up();
    const main = state.main as AgentInfo;
    idle(main);
    const request = {
      target: "main",
      changes: [{ kind: "server" as const, name: "github", on: true }],
      scope: "agent" as const,
    };
    expect(await workspace.saveTools(request)).toMatchObject({ applied: "ask", reason: "main" });
    expect((await workspace.saveTools({ ...request, when: "now" })).applied).toBe("restarted");
    expect(readFileSync(flag(main, "--mcp-config") as string, "utf8")).toContain('"github"');
    // A live change does not ask.
    expect(
      (await workspace.saveTools({ target: "main", changes: [block("Glob")], scope: "agent" }))
        .applied,
    ).toBe("live");
  });
});

describe("save for the role until the workspace stops", () => {
  test("later agents of the role get it, other roles and the next run do not", async () => {
    await workspace.up();
    const first = await workspace.spawn({ name: "ex", role: "explore" });
    const running = await workspace.spawn({ name: "ex-old", role: "explore" });
    idle(first);
    const result = await workspace.saveTools({
      target: "ex",
      changes: [block("Bash")],
      scope: "run",
    });
    expect(result.applied).toBe("live");
    // The other running explore agent is behind, and said to be.
    expect(result.behind.map((session) => session.name)).toEqual(["ex-old"]);
    expect(event(running, "PreToolUse", { tool_name: "Bash" })).toEqual({});

    const next = await workspace.spawn({ name: "ex-new", role: "explore" });
    expect(flag(next, "--tools")).toBe("Read,Grep,Glob,WaitForMcpServers");
    const reviewer = await workspace.spawn({ name: "rev", role: "reviewer" });
    expect(flag(reviewer, "--tools")).toBe("Read,Grep,Glob,Bash,Skill,WaitForMcpServers");
    expect(roleText("explore")).toContain('tools = ["Read", "Grep", "Glob", "Bash"]');

    await workspace.down();
    await workspace.up();
    const fresh = await workspace.spawn({ name: "ex", role: "explore" });
    expect(flag(fresh, "--tools")).toBe("Read,Grep,Glob,Bash,WaitForMcpServers");

    // The main session has no agents coming after it to save for.
    expect(
      workspace.saveTools({ target: "main", changes: [block("Bash")], scope: "run" }),
    ).rejects.toThrow("no role");
  });
});

describe("save globally", () => {
  test("writes the chosen file, keeps its comments, records a version and leaves sessions alone", async () => {
    await workspace.up();
    const reviewer = await workspace.spawn({ name: "rev", role: "reviewer" });
    const explorer = await workspace.spawn({ name: "ex", role: "explore" });
    const developer = await workspace.spawn({ name: "dev", role: "developer" });
    const before = roleText("explore");
    const result = await workspace.saveTools({
      target: "rev",
      changes: [block("Bash")],
      scope: "file",
      file: { kind: "role", name: "explore" },
    });
    expect(roleText("explore")).toBe(
      before.replace(
        'tools = ["Read", "Grep", "Glob", "Bash"]',
        'tools = ["Read", "Grep", "Glob"]',
      ),
    );
    expect(result.version).toBe(2);
    const history = readHistory(roleHistory("explore", { projectRoot: dir, env }));
    expect(history.versions.map((version) => version.source)).toEqual([
      "first version",
      "tools dialog",
    ]);
    // Both roles that use the value are behind; the developer is not.
    expect(result.behind.map((session) => session.name).sort()).toEqual(["ex", "rev"]);
    expect(result.note).toBeUndefined();
    expect(respawns()).toBe(0);
    expect(event(reviewer, "PreToolUse", { tool_name: "Bash" })).toEqual({});
    const state = await workspace.state();
    expect(state.agents.map((agent) => [agent.name, agent.outOfDate ?? false])).toEqual([
      ["rev", true],
      ["ex", true],
      ["dev", false],
    ]);

    // Bringing the ticked ones up to date: a removed tool needs no restart.
    const refreshed = await workspace.refresh({ targets: [reviewer.id], when: "now" });
    expect(refreshed.results).toEqual([{ name: "rev", applied: "live" }]);
    expect(event(reviewer, "PreToolUse", { tool_name: "Bash" }).deny).toBeDefined();
    expect(event(explorer, "PreToolUse", { tool_name: "Bash" })).toEqual({});
    expect((await workspace.state()).agents.map((agent) => agent.outOfDate ?? false)).toEqual([
      false,
      true,
      false,
    ]);
    void developer;
  });

  test("into the role itself when the value is inherited, and into [defaults]", async () => {
    await workspace.up();
    await workspace.spawn({ name: "rev", role: "reviewer" });
    await workspace.saveTools({
      target: "rev",
      changes: [block("Bash")],
      scope: "file",
      file: { kind: "role", name: "reviewer" },
    });
    expect(roleText("reviewer")).toContain('tools = ["Read", "Grep", "Glob"]\n\nprompt = """');
    expect(roleText("explore")).toContain('"Bash"]');

    const result = await workspace.saveTools({
      target: "rev",
      changes: [block("WebSearch")],
      scope: "file",
      file: { kind: "defaults" },
    });
    const config = readFileSync(join(dir, ".dwa", "config.toml"), "utf8");
    expect(config).toContain('deny_tools = ["WebSearch"]');
    // The reviewer is behind from the save before. Main is not: its role has a list of tools
    // of its own, which what [defaults] takes away does not reach.
    expect(result.behind.map((session) => session.name)).toEqual(["rev"]);
    // The reviewer never had WebSearch, so for it the switch is as asked.
    expect(result.note).toBeUndefined();

    // The developer role has deny rules of its own, so one in the defaults does not reach it.
    await workspace.spawn({ name: "dev", role: "developer" });
    const rule = await workspace.saveTools({
      target: "dev",
      changes: [{ kind: "rule", list: "deny", rule: "Bash(rm *)", on: true }],
      scope: "file",
      file: { kind: "defaults" },
    });
    expect(rule.note).toContain("does not reach dev");
    const again = await workspace.saveTools({
      target: "rev",
      changes: [block("WebSearch")],
      scope: "file",
      file: { kind: "defaults" },
    });
    expect(again.note).toContain("already says so");
  });

  test("a file changed by hand marks its sessions, and a restart brings it along", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "dev", role: "developer" });
    idle(agent);
    expect((await workspace.state()).agents[0]?.outOfDate).toBeUndefined();
    writeFileSync(
      join(dir, ".dwa", "roles", "developer.toml"),
      roleText("developer").replace('model = "opus"', 'model = "sonnet"'),
    );
    expect((await workspace.state()).agents[0]?.outOfDate).toBe(true);
    expect((await workspace.toolsInfo("dev")).outOfDate).toBe(true);
    expect(await workspace.restart("dev")).toBe("restarted");
    expect(flag(agent, "--model")).toBe("sonnet");
    expect((await workspace.state()).agents[0]?.outOfDate).toBeUndefined();
  });
});

describe("a restart asked for by an agent", () => {
  test("is any session but the main one and its own", async () => {
    await workspace.up();
    const main = (await workspace.state()).main as AgentInfo;
    const scout = await workspace.spawn({ name: "scout", role: "explore" });
    idle(scout);
    expect(await workspace.restart("scout", "now", main.id)).toBe("restarted");
    await expect(workspace.restart("main", "now", scout.id)).rejects.toThrow(
      "restarted by the user",
    );
    await expect(workspace.restart("scout", "now", scout.id)).rejects.toThrow(
      "cannot restart itself",
    );
    // The user restarts whichever they like.
    expect(await workspace.restart("main")).toBe("restarted");
  });

  test("only the leader's server is told that it leads, and agents say who started them", async () => {
    await workspace.up();
    const main = (await workspace.state()).main as AgentInfo;
    const scout = await workspace.spawn({
      name: "scout",
      role: "explore",
      task: "Look.",
      from: main.id,
    });
    const mcp = (id: string) =>
      JSON.parse(readFileSync(join(dir, ".dwa", "run", "agents", id, "mcp.json"), "utf8"))
        .mcpServers.dwa.env;
    expect(mcp(main.id).DWA_LEADER).toBe("1");
    expect(mcp(scout.id).DWA_LEADER).toBeUndefined();
    const state = await workspace.state();
    expect(state.agents[0]?.startedBy).toBe("main");
    expect(state.main?.startedBy).toBeUndefined();
  });
});

describe("the Code Mode switch", () => {
  const personal = () => join(dir, "home", "dwa", "config.toml");
  const coded = (agent: AgentInfo) =>
    tmux.panes.get(agent.paneId)?.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE === "1";

  test("writes the personal config, restarts nothing and holds for the agents started after it", async () => {
    await workspace.up();
    const main = (await workspace.state()).main as AgentInfo;
    working(main);
    event(main, "Stop");
    const before = await workspace.spawn({ name: "before", role: "explore" });
    const off = { on: false, auto: true, project: false, main: false };
    expect(await workspace.codeModeInfo()).toEqual(off);

    expect(await workspace.setCodeMode({ on: true })).toEqual({ ...off, on: true });
    expect(readFileSync(personal(), "utf8")).toBe("[main]\ncode_mode = true\n");
    expect(respawns()).toBe(0);
    const after = await workspace.spawn({ name: "after", role: "explore" });
    expect([coded(main), coded(before), coded(after)]).toEqual([false, false, true]);
    expect([flag(before, "--permission-mode"), flag(after, "--permission-mode")]).toEqual([
      "dontAsk",
      "auto",
    ]);

    // A restart that continues the main session's conversation leaves it as it began.
    expect(await workspace.restart("main")).toBe("restarted");
    expect(argvOf(main)).toContain("--resume");
    expect(coded(main)).toBe(false);
    // It takes the mode with a new conversation, which has had no prompt yet.
    await workspace.freshMain();
    expect(argvOf(main)).not.toContain("--resume");
    expect(coded(main)).toBe(true);
    expect((await workspace.codeModeInfo()).main).toBe(true);
    expect(await workspace.restart("main")).toBe("restarted");
    expect(argvOf(main)).not.toContain("--resume");

    // The agents' auto mode has a switch of its own; absent means on.
    expect((await workspace.setCodeMode({ auto: false })).auto).toBe(false);
    expect(readFileSync(personal(), "utf8")).toContain("code_mode_auto = false");
    const kept = await workspace.spawn({ name: "kept", role: "explore" });
    expect([coded(kept), flag(kept, "--permission-mode")]).toEqual([true, "dontAsk"]);
    // Off again: absent means off, so the lines go.
    expect(await workspace.setCodeMode({ on: false, auto: true })).toMatchObject({
      on: false,
      auto: true,
      main: true,
    });
    expect(readFileSync(personal(), "utf8")).not.toContain("code_mode");
  });

  test("is left to the project's config, and to a profile that says so itself", async () => {
    saveMain({ code_mode: true }, "test", "project", { projectRoot: dir, env });
    await workspace.up();
    expect(await workspace.codeModeInfo()).toMatchObject({ on: true, project: true, main: true });
    await expect(workspace.setCodeMode({ on: false })).rejects.toThrow("[main] code_mode");
    expect(existsSync(personal())).toBe(false);

    appendFileSync(
      join(dir, ".dwa", "config.toml"),
      '\n[profiles.plain]\ncommand = "claude"\ncode_mode = false\n',
    );
    await workspace.down();
    await workspace.up({ profile: "plain" });
    expect(await workspace.codeModeInfo()).toMatchObject({ on: false, profile: "plain" });
    await expect(workspace.setCodeMode({ on: true })).rejects.toThrow("[profiles.plain]");
  });
});

describe("the leader mode switch", () => {
  const personal = () => join(dir, "home", "dwa", "config.toml");
  const prompt = () =>
    readFileSync(join(dir, ".dwa", "run", "agents", "id-1", "prompt.md"), "utf8");

  test("asks before it restarts the main session, then writes the personal config", async () => {
    await workspace.up();
    const main = (await workspace.state()).main as AgentInfo;
    idle(main);
    expect(await workspace.leaderInfo()).toEqual({ on: true, project: false });
    expect(prompt()).toContain("# Leading the work");

    // Nothing is written until the caller has said when.
    expect(await workspace.setLeader({ on: false })).toEqual({
      on: true,
      project: false,
      applied: "ask",
      reason: "main",
    });
    expect(existsSync(personal())).toBe(false);
    expect(respawns()).toBe(0);

    expect(await workspace.setLeader({ on: false, when: "now" })).toEqual({
      on: false,
      project: false,
      applied: "restarted",
    });
    expect(readFileSync(personal(), "utf8")).toBe("[main]\nleader = false\n");
    expect(respawns()).toBe(1);
    expect(prompt()).not.toContain("# Leading the work");
    expect((await workspace.state()).main?.outOfDate).toBeUndefined();

    // On again: absent means on, so the line goes.
    expect((await workspace.setLeader({ on: true, when: "now" })).applied).toBe("restarted");
    expect(readFileSync(personal(), "utf8")).not.toContain("leader");
    expect(prompt()).toContain("# Leading the work");
    expect(await workspace.setLeader({ on: true, when: "now" })).toMatchObject({
      applied: "unchanged",
    });
  });

  test("a working main session restarts when its turn ends, if asked so", async () => {
    await workspace.up();
    const main = (await workspace.state()).main as AgentInfo;
    working(main);
    expect(await workspace.setLeader({ on: false })).toMatchObject({
      applied: "ask",
      reason: "working",
    });
    expect(await workspace.setLeader({ on: false, when: "turn-end" })).toMatchObject({
      on: false,
      applied: "pending",
    });
    expect(respawns()).toBe(0);
    expect(readFileSync(personal(), "utf8")).toContain("leader = false");
  });

  test("the limits on agents are written to the personal config and hold at once", async () => {
    await workspace.up();
    expect(await workspace.capsInfo()).toEqual({
      subleaders: 3,
      workers: 4,
      personal: {},
      project: {},
    });
    expect(await workspace.setCaps({ subleaders: 3, workers: 4 })).toMatchObject({ workers: 4 });
    expect(existsSync(personal())).toBe(false);
    await expect(workspace.setCaps({ workers: 0 })).rejects.toThrow("from 1 to 20");
    await expect(workspace.setCaps({ workers: 2.5 })).rejects.toThrow("from 1 to 20");

    expect(await workspace.setCaps({ workers: 1 })).toMatchObject({ subleaders: 3, workers: 1 });
    expect(readFileSync(personal(), "utf8")).toBe("[main]\nmax_workers = 1\n");
    // No session was started again for it, and the next agent is held to the new number.
    expect(respawns()).toBe(0);
    await workspace.spawn({ name: "one", role: "explore", task: "x", from: "id-1" });
    await expect(
      workspace.spawn({ name: "two", role: "explore", task: "x", from: "id-1" }),
    ).rejects.toThrow("1 is the most at a time");

    // The project's file wins, and what it sets is changed there; the personal number is kept.
    saveMain({ max_subleaders: 2 }, "test", "project", { projectRoot: dir, env });
    expect(await workspace.capsInfo()).toMatchObject({
      subleaders: 2,
      personal: { workers: 1 },
      project: { subleaders: 2 },
    });
    expect(
      await workspace.setCaps({ subleaders: 5, workers: 2, project: { subleaders: 6 } }),
    ).toEqual({
      subleaders: 6,
      workers: 2,
      personal: { subleaders: 5, workers: 2 },
      project: { subleaders: 6 },
    });
    expect(readFileSync(join(dir, ".dwa", "config.toml"), "utf8")).toContain(
      "\nmax_subleaders = 6\n",
    );
    expect(readFileSync(personal(), "utf8")).toBe("[main]\nmax_workers = 2\nmax_subleaders = 5\n");
    // A number the project's file does not set is not put there.
    await expect(workspace.setCaps({ project: { workers: 9 } })).rejects.toThrow(
      "does not set [main] max_workers",
    );
  });

  test("the limits on cost are written to the personal config, sorted, and taken away again", async () => {
    await workspace.up();
    expect(await workspace.costLimitsInfo()).toEqual({ limits: [], project: false });
    expect(await workspace.setCostLimits({ limits: [] })).toEqual({ limits: [], project: false });
    expect(existsSync(personal())).toBe(false);
    await expect(workspace.setCostLimits({ limits: [5, 0] })).rejects.toThrow("above 0");
    await expect(workspace.setCostLimits({ limits: [1, 2, 3, 4, 5, 6, 7, 8, 9] })).rejects.toThrow(
      "at most 8",
    );

    expect(await workspace.setCostLimits({ limits: [10, 2.5, 10] })).toEqual({
      limits: [2.5, 10],
      project: false,
    });
    expect(readFileSync(personal(), "utf8")).toBe("[main]\ncost_limits = [2.5, 10]\n");
    expect(respawns()).toBe(0);
    expect(await workspace.setCostLimits({ limits: [5] })).toMatchObject({ limits: [5] });
    expect(readFileSync(personal(), "utf8")).toBe("[main]\ncost_limits = [5]\n");
    expect(await workspace.setCostLimits({ limits: [] })).toMatchObject({ limits: [] });
    expect(readFileSync(personal(), "utf8")).not.toContain("cost_limits");

    // What the project's file sets is changed there.
    saveMain({ cost_limits: [3] }, "test", "project", { projectRoot: dir, env });
    expect(await workspace.costLimitsInfo()).toEqual({ limits: [3], project: true });
    await expect(workspace.setCostLimits({ limits: [4] })).rejects.toThrow("[main] cost_limits");
  });

  test("when the logo moves is written to the personal config, and the built-in settings take the keys away", async () => {
    await workspace.up();
    const defaults: LogoInfo = { animate: true, rates: [0.1, 0.5, 1.5], project: false };
    expect(await workspace.logoInfo()).toEqual(defaults);
    // The state carries the settings with the costs, once something is known of them.
    const main = (await workspace.state()).main as AgentInfo;
    workspace.statusline({ agentId: main.id, data: { cost: { total_cost_usd: 1 } } });
    await Bun.sleep(0);
    expect((await workspace.state()).logo).toEqual({ animate: true, rates: [0.1, 0.5, 1.5] });
    // What is the built-in setting already is not written.
    expect(await workspace.setLogo({})).toEqual(defaults);
    expect(await workspace.setLogo({ animate: true, rates: [0.1, 0.5, 1.5] })).toEqual(defaults);
    expect(existsSync(personal()) ? readFileSync(personal(), "utf8") : "").not.toContain("logo");

    // Three rates, each higher than the one before.
    for (const rates of [
      [0.5, 0.1, 1.5],
      [0.1, 0.5],
      [0.1, 0.5, 0.5],
      [0, 0.5, 1],
      [1, 2, 1001],
    ]) {
      await expect(workspace.setLogo({ rates: rates as [number, number, number] })).rejects.toThrow(
        "three rates in dollars a minute",
      );
    }
    await expect(workspace.setLogo({ animate: "no" as never })).rejects.toThrow(
      "whether the logo moves",
    );
    expect(existsSync(personal()) ? readFileSync(personal(), "utf8") : "").not.toContain("logo");

    expect(await workspace.setLogo({ animate: false })).toEqual({ ...defaults, animate: false });
    expect(readFileSync(personal(), "utf8")).toBe("[layout]\nlogo_animation = false\n");
    // One of the two alone keeps the other as it is.
    expect(await workspace.setLogo({ rates: [0.2, 1, 3] })).toEqual({
      animate: false,
      rates: [0.2, 1, 3],
      project: false,
    });
    expect(readFileSync(personal(), "utf8")).toBe(
      "[layout]\nlogo_animation = false\nlogo_rates = [0.2, 1, 3]\n",
    );
    expect((await workspace.state()).logo).toEqual({ animate: false, rates: [0.2, 1, 3] });
    // No session is started again for it.
    expect(respawns()).toBe(0);

    // Back at the built-in settings the keys go, one by one.
    expect(await workspace.setLogo({ animate: true })).toMatchObject({ animate: true });
    expect(readFileSync(personal(), "utf8")).toBe("[layout]\nlogo_rates = [0.2, 1, 3]\n");
    expect(await workspace.setLogo({ rates: [0.1, 0.5, 1.5] })).toEqual(defaults);
    expect(readFileSync(personal(), "utf8")).not.toContain("logo");

    // What the project's file sets is changed there.
    saveLayout({ logo_animation: false }, "test", "project", { projectRoot: dir, env });
    expect(await workspace.logoInfo()).toEqual({ ...defaults, animate: false, project: true });
    await expect(workspace.setLogo({ animate: true })).rejects.toThrow(
      "[layout] logo_animation, logo_rates",
    );
    await expect(workspace.setLogo({ rates: [0.2, 1, 3] })).rejects.toThrow("Change them there");
    expect(readFileSync(personal(), "utf8")).not.toContain("logo");
  });

  test("is refused when the project's config decides", async () => {
    const before = readFileSync(join(dir, ".dwa", "config.toml"), "utf8");
    saveMain({ leader: true }, "test", "project", { projectRoot: dir, env });
    // Only the one line is new; the rest of the file is as it was.
    const after = readFileSync(join(dir, ".dwa", "config.toml"), "utf8");
    expect(after.replace("leader = true\n", "")).toBe(before);
    expect(after).toMatch(/\[main\]\n(?:(?!\[).*\n)*leader = true\n/);
    await workspace.up();
    expect(await workspace.leaderInfo()).toEqual({ on: true, project: true });
    await expect(workspace.setLeader({ on: false, when: "now" })).rejects.toThrow(
      "set in the project's config.toml",
    );
  });
});

describe("what the sessions of a role have used", () => {
  const call = (agent: AgentInfo, name: string, id: string, input: Record<string, unknown> = {}) =>
    event(agent, name, { tool_name: "Bash", tool_use_id: id, tool_input: {}, ...input });
  const rows = (role: string, source: "project" | "user" | "builtin" = "project") =>
    store.roleUsage({ name: role, source }).rows;

  test("a call counts when it has a result, not when it is announced", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "rev", role: "reviewer" });
    call(agent, "PreToolUse", "a");
    expect(rows("reviewer")).toEqual([]);
    call(agent, "PostToolUse", "a");
    call(agent, "PreToolUse", "b");
    call(agent, "PostToolUseFailure", "b");
    const [bash] = rows("reviewer");
    expect(bash).toMatchObject({ kind: "tool", name: "Bash", runs: 2, refused: 0 });
    expect(bash?.lastRun).toBe(clock);
    expect(store.roleUsage({ name: "reviewer", source: "project" }).since).not.toBeNull();
  });

  test("a refused call counts once, as refused, whoever refused it", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "rev", role: "reviewer" });
    // The hook refused it: the end of the turn does not count it again.
    workspace.hook({
      agentId: agent.id,
      event: "PreToolUse",
      input: { tool_name: "Write", tool_use_id: "a", tool_input: {} },
      refused: "not given",
    });
    event(agent, "Stop");
    expect(rows("reviewer")).toMatchObject([{ name: "Write", runs: 0, refused: 1 }]);
    // Announced and never answered: the permissions refused it, or the user did.
    call(agent, "PreToolUse", "b");
    event(agent, "Stop");
    call(agent, "PreToolUse", "c", { tool_name: "Edit" });
    call(agent, "PermissionDenied", "c", { tool_name: "Edit" });
    event(agent, "Stop");
    expect(rows("reviewer")).toMatchObject([
      { name: "Bash", runs: 0, refused: 1 },
      { name: "Edit", runs: 0, refused: 1 },
      { name: "Write", runs: 0, refused: 1 },
    ]);
  });

  test("a skill is counted under its own name, also when its call never ran", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "rev", role: "reviewer" });
    const skill = { tool_name: "Skill", tool_input: { skill: "/code-review" } };
    call(agent, "PreToolUse", "a", skill);
    call(agent, "PostToolUse", "a", skill);
    call(agent, "PreToolUse", "b", skill);
    event(agent, "Stop");
    expect(rows("reviewer")).toMatchObject([
      { kind: "skill", name: "code-review", runs: 1, refused: 1 },
    ]);
  });

  test("a session without a role is not counted", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "plain" });
    call(agent, "PreToolUse", "a");
    call(agent, "PostToolUse", "a");
    const all = store.roleUsage({ name: "", source: "project" });
    expect(all.since).toBeNull();
  });

  test("a personal role is counted in the personal store too, a project role is not", async () => {
    mkdirSync(join(dir, "home", "dwa", "roles"), { recursive: true });
    writeFileSync(join(dir, "home", "dwa", "roles", "mine.toml"), 'description = "mine"\n');
    await workspace.up();
    const mine = await workspace.spawn({ name: "m", role: "mine" });
    const rev = await workspace.spawn({ name: "rev", role: "reviewer" });
    expect(store.getRoleSource(mine.id)).toBe("user");
    expect(store.getRoleSource(rev.id)).toBe("project");
    for (const agent of [mine, rev]) {
      call(agent, "PreToolUse", "a");
      call(agent, "PostToolUse", "a");
    }
    expect(rows("mine", "user")).toMatchObject([{ name: "Bash", runs: 1 }]);
    expect(personalUsage.read({ name: "mine", source: "user" }).rows).toMatchObject([
      { name: "Bash", runs: 1 },
    ]);
    expect(personalUsage.read({ name: "reviewer", source: "project" }).rows).toEqual([]);
    // Another project's daemon counted for the same role: the dialog shows the sum.
    personalUsage.add({ name: "mine", source: "user" }, { kind: "tool", name: "Bash" }, "run", 5);
    expect((await workspace.toolsInfo("m")).usage?.rows).toMatchObject([{ name: "Bash", runs: 2 }]);
    expect((await workspace.toolsInfo("rev")).usage).toMatchObject({
      role: "reviewer",
      source: "project",
      rows: [{ name: "Bash", runs: 1 }],
    });
  });

  test("the role's place is found again at a restart", async () => {
    await workspace.up();
    const agent = await workspace.spawn({ name: "rev", role: "reviewer" });
    store.setRoleSource(agent.id, null);
    expect(await workspace.restart("rev")).toBe("restarted");
    expect(store.getRoleSource(agent.id)).toBe("project");
  });

  test("a personal store that fails takes nothing from the hook", async () => {
    await workspace.up();
    mkdirSync(join(dir, "home", "dwa", "roles"), { recursive: true });
    writeFileSync(join(dir, "home", "dwa", "roles", "mine.toml"), 'description = "mine"\n');
    const mine = await workspace.spawn({ name: "m", role: "mine" });
    personalUsage.add = () => {
      throw new Error("disk full");
    };
    call(mine, "PreToolUse", "a");
    expect(() => call(mine, "PostToolUse", "a")).not.toThrow();
    expect(rows("mine", "user")).toMatchObject([{ name: "Bash", runs: 1 }]);
  });
});
