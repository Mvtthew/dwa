import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CliRenderer, createCliRenderer } from "@opentui/core";
import pkg from "../../package.json" with { type: "json" };
import { call } from "../cli/client.ts";
import { openEditor } from "../cli/editor.ts";
import { projectRoles } from "../cli/palette.ts";
import { readRoleUsage } from "../daemon/usage-db.ts";
import { loadConfig } from "../shared/config.ts";
import { runDir } from "../shared/paths.ts";
import type { FeedList, WizardKind, WorkspaceState } from "../shared/protocol.ts";
import { capabilityLines, findRole, resolveSession, summarizeSession } from "../shared/roles.ts";
import { parseRef } from "../shared/scope.ts";
import { createAgentsView } from "./agents.ts";
import { createDesigner } from "./designer.ts";
import { createFeedView } from "./feed.ts";
import { fixesScreen, fixScreen, reportScreen } from "./fix-screens.ts";
import { createHistoryView } from "./history.ts";
import { createLogoView } from "./logo.ts";
import { REPORT_SUBJECT } from "./model.ts";
import { roleScreen, rolesScreen } from "./role-screens.ts";
import { diskRoleStore } from "./role-store.ts";
import { openRun } from "./run-screens.ts";
import { createRunsView } from "./runs.ts";
import { settingsScreen } from "./settings-screens.ts";
import { createStatusView } from "./status.ts";
import {
  leaderScreen,
  limitsScreen,
  logoScreen,
  toolsPickScreen,
  toolsScreen,
} from "./tool-screens.ts";
import { createTopbarView } from "./topbar.ts";
import { createUsageView } from "./usage.ts";
import { createWizard, type Outcome, type Screen } from "./wizard.ts";
import {
  agentScreen,
  endedScreen,
  feedScreen,
  menuScreen,
  messagesScreen,
  questionsScreen,
  type WizardApi,
  workflowsScreen,
} from "./wizards.ts";
import { type DesignDeps, designListScreen, openDesign } from "./workflow-screens.ts";
import { diskWorkflowStore } from "./workflow-store.ts";

/** The panes of the workspace window that dwa draws, by the name the `ui` command takes. */
export const UI_VIEWS = [
  "status",
  "usage",
  "runs",
  "runs-done",
  "logo",
  "agents",
  "history",
  "topbar",
  "feed",
] as const;
export type UiView = (typeof UI_VIEWS)[number];

const POLL_MS = 500;

/** How often a pane or a dialog checks that the terminal it was started in is still there. */
const ORPHAN_CHECK_MS = 2000;

/**
 * Ends the process when its terminal is gone: the workspace was stopped or the popup's
 * server went away. The hangup signal is not enough by itself, because the renderer keeps
 * the process alive and reads no end of input; a process whose parent is gone is adopted
 * by process 1, which is what the timer looks for.
 */
function exitWithTerminal(cleanup: () => void): void {
  const leave = () => {
    try {
      cleanup();
    } catch {
      // The terminal is gone; there is nothing left to restore.
    }
    process.exit(0);
  };
  process.on("SIGHUP", leave);
  process.on("SIGTERM", leave);
  process.stdin.on("end", leave);
  process.stdin.on("close", leave);
  const timer = setInterval(() => {
    if (process.ppid === 1) leave();
  }, ORPHAN_CHECK_MS);
  // The check alone must not keep a finished wizard running.
  timer.unref();
}

/** What every pane is to the loop that feeds it. */
interface Pane {
  update(state: WorkspaceState, nowMs: number): void;
  showMessage(message: string): void;
}

/** Runs one dashboard pane until its tmux pane is closed. */
export async function runUi(view: UiView, projectRoot: string): Promise<never> {
  const renderer = await createCliRenderer({
    // The pane must survive a stray Ctrl+C; it ends when tmux closes it.
    exitOnCtrlC: false,
    enableMouseMovement: false,
    targetFps: 15,
  });
  exitWithTerminal(() => renderer.destroy());

  const post = (path: string, body?: unknown) => {
    call(projectRoot, "POST", path, body).catch((error: Error) => {
      call(projectRoot, "POST", "/notify", { message: error.message }).catch(() => undefined);
    });
  };

  if (view === "feed") return runFeed(renderer, projectRoot, post);

  const openRun = (runId: number) => post("/popup", { kind: "design", subject: `run:${runId}` });
  const clearRuns = () => post("/workflows/history/clear");
  const panes: Record<Exclude<UiView, "feed">, () => Pane> = {
    agents: () =>
      createAgentsView(renderer, {
        toggle: (agentId) => post("/agents/toggle", { target: agentId }),
        openGroup: (agentId) => post("/agents/open-group", { target: agentId }),
        close: () => post("/agents/close"),
        tools: (agentId) => post("/popup", { kind: "tools", subject: agentId }),
        // The user's own doing: no session is named as the one that asks.
        stop: (agentId) => post("/agents/stop", { target: agentId }),
        restart: (agentId) => post("/agents/restart", { target: agentId }),
        questions: () => post("/popup", { kind: "questions" }),
        run: openRun,
        main: () => post("/focus"),
      }),
    history: () =>
      createHistoryView(renderer, {
        report: (agentId) => post("/popup", { kind: "ended", subject: agentId }),
        hide: (agentId) => post("/agents/history/hide", { id: agentId }),
        clear: () => post("/agents/history/clear"),
      }),
    topbar: () =>
      createTopbarView(renderer, (action, x) => {
        if ("menu" in action) return post("/menu", { category: action.menu, x });
        if ("toggle" in action) return post(`/${action.toggle}/toggle`);
        if ("workspace" in action) {
          return action.workspace === "detach" ? post("/detach") : post("/down/confirm", { x });
        }
        return post("/popup", { kind: action.popup, subject: action.subject });
      }),
    status: () => createStatusView(renderer),
    usage: () => createUsageView(renderer),
    runs: () => createRunsView(renderer, { ended: false, open: openRun, clear: clearRuns }),
    "runs-done": () => createRunsView(renderer, { ended: true, open: openRun, clear: clearRuns }),
    logo: () =>
      createLogoView(renderer, {
        version: pkg.version,
        settings: () => post("/popup", { kind: "logo" }),
      }),
  };
  const pane = panes[view]();

  while (true) {
    try {
      pane.update(await call<WorkspaceState>(projectRoot, "GET", "/state"), Date.now());
    } catch (error) {
      pane.showMessage((error as Error).message);
    }
    await Bun.sleep(POLL_MS);
  }
}

/** The feed pane: the workspace state for its switches, and the items that are new since the last poll. */
async function runFeed(
  renderer: CliRenderer,
  projectRoot: string,
  post: (path: string, body?: unknown) => void,
): Promise<never> {
  const pane = createFeedView(renderer, {
    open: (itemId) => post("/popup", { kind: "feed", subject: String(itemId) }),
    clear: (scope) => post("/feed/clear", { scope }),
  });
  let last = 0;
  let cleared = 0;
  while (true) {
    try {
      const feed = await call<FeedList>(
        projectRoot,
        "GET",
        `/feed?after=${last}&limit=${last === 0 ? 300 : 200}`,
      );
      // A clear made anywhere (here, the menu, the CLI, a new workspace) shows within one poll.
      if (feed.cleared > cleared) {
        cleared = feed.cleared;
        pane.clear(cleared);
      }
      pane.add(feed.items);
      last = feed.items.at(-1)?.id ?? last;
      pane.update(await call<WorkspaceState>(projectRoot, "GET", "/state"), Date.now());
    } catch (error) {
      pane.showMessage((error as Error).message);
    }
    await Bun.sleep(POLL_MS);
  }
}

/**
 * Runs a wizard in the terminal it was started in (a tmux popup). When the wizard ends with a
 * dwa command, such as editing a run in `$EDITOR`, that command runs here afterwards.
 */
export async function runWizard(
  kind: WizardKind | "menu",
  projectRoot: string,
  selfArgv: string[],
  /** What the wizard is about: the session for the tools dialog, the role for its settings. */
  subject?: string,
): Promise<number> {
  const config = await loadConfig(projectRoot).catch(() => null);
  const described = new Map<string, string>();
  const describe = (role: string): string => {
    if (!config) return "The configuration cannot be read; see `config check`.";
    try {
      const session = resolveSession({ config, role: role || undefined }, { projectRoot });
      return capabilityLines(summarizeSession(session))
        .filter(([label]) => ["tools", "mcp", "plugins", "skills"].includes(label))
        .map(([label, text]) => `${label.padEnd(8)}${text}`)
        .join("\n");
    } catch (error) {
      return (error as Error).message;
    }
  };
  const api: WizardApi = {
    call: (method, path, body) => call(projectRoot, method, path, body),
    roles: projectRoles(projectRoot),
    // Asked again on every repaint of the form, so each role is worked out once.
    describeRole: (role) => {
      const known = described.get(role);
      if (known !== undefined) return known;
      const text = describe(role);
      described.set(role, text);
      return text;
    },
    profiles: Object.keys(config?.profiles ?? {}),
    // From the stores' files: the role settings are there without a daemon too.
    usage: (role) => {
      try {
        const source = role.source ?? findRole(role.name, { projectRoot })?.source;
        return source
          ? readRoleUsage(projectRoot, process.env, { name: role.name, source })
          : undefined;
      } catch {
        return undefined;
      }
    },
  };
  // The designer suspends the screen for the user's editor, so it needs the renderer, which
  // exists only once the first screen could be built.
  let screen: CliRenderer | null = null;
  const design: DesignDeps = {
    api,
    store: diskWorkflowStore(projectRoot, config),
    start: (session, live) =>
      createDesigner(
        {
          ...design,
          editText: async (text, label) => {
            if (!screen) return null;
            mkdirSync(runDir(projectRoot), { recursive: true });
            const path = join(runDir(projectRoot), label);
            writeFileSync(path, text);
            await screen.suspend();
            try {
              return (await openEditor(path)) ? readFileSync(path, "utf8") : null;
            } finally {
              await screen.resume();
            }
          },
        },
        session,
        live,
      ).view,
    // Closing the designer goes back to the list the popup is for.
    home: () => (kind === "workflows" ? workflowsScreen(api, design) : designListScreen(design)),
  };
  let first: Screen;
  let then: Outcome | undefined;
  try {
    const store = () => diskRoleStore(projectRoot, config);
    if (kind === "design") {
      first = designListScreen(design);
      const run = /^run:(\d+)$/.exec(subject ?? "");
      if (run) {
        then = await openRun(design, Number(run[1]));
      } else if (subject) {
        // One workflow straight away; the list is what closing the designer returns to.
        const named = parseRef(subject);
        const found = design.store
          .list()
          .find(
            (entry) =>
              entry.name === named.name &&
              (named.source ? entry.source === named.source : !entry.hidden),
          );
        if (!found) throw new Error(`Unknown workflow "${subject}".`);
        then = openDesign(design, { kind: "file", name: found.name, source: found.source });
      }
    } else {
      first =
        kind === "agent"
          ? agentScreen(api)
          : kind === "menu"
            ? await menuScreen(api, store(), design)
            : kind === "messages"
              ? await messagesScreen(api)
              : kind === "feed"
                ? await feedScreen(api, subject ?? "")
                : kind === "leader"
                  ? await leaderScreen(api)
                  : kind === "limits"
                    ? await limitsScreen(api)
                    : kind === "questions"
                      ? await questionsScreen(api)
                      : kind === "ended"
                        ? await endedScreen(api, subject ?? "")
                        : kind === "logo"
                          ? await logoScreen(api)
                          : kind === "settings"
                            ? settingsScreen(api)
                            : kind === "fixes"
                              ? subject === REPORT_SUBJECT
                                ? await reportScreen(api)
                                : subject
                                  ? await fixScreen(api, Number(subject))
                                  : await fixesScreen(api)
                              : kind === "tools"
                                ? subject
                                  ? await toolsScreen(api, subject)
                                  : await toolsPickScreen(api)
                                : kind === "roles"
                                  ? subject
                                    ? roleScreen(api, store(), parseRef(subject))
                                    : rolesScreen(api, store())
                                  : await workflowsScreen(api, design);
    }
  } catch (error) {
    console.error((error as Error).message);
    await Bun.sleep(2000);
    return 1;
  }
  const renderer = await createCliRenderer({
    exitOnCtrlC: true,
    enableMouseMovement: false,
    // The wizard decides which row has the keyboard.
    autoFocus: false,
  });
  exitWithTerminal(() => renderer.destroy());
  screen = renderer;
  const exec = await createWizard(renderer, first, then);
  renderer.destroy();
  if (!exec) return 0;
  const child = Bun.spawn([...selfArgv, ...exec], {
    env: { ...process.env, DWA_PROJECT: projectRoot },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  await child.exited;
  // The popup closes with this process; leave time to read what the command printed.
  prompt("Press Enter to close.");
  return 0;
}
