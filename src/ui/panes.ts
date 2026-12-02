import { type CliRenderer, createCliRenderer } from "@opentui/core";
import pkg from "../../package.json" with { type: "json" };
import { call } from "../cli/client.ts";
import type { FeedList, WorkspaceState } from "../shared/protocol.ts";
import { createLeftView, createRightView } from "./columns.ts";
import { exitWithTerminal } from "./exit.ts";
import { createFeedView } from "./feed.ts";
import { createTopbarView } from "./topbar.ts";

// What a pane of the workspace window runs, apart from the popups' screens (`main.ts`): a pane
// lives as long as the workspace, so nothing is imported here that it does not draw with. The
// schemas of the config and the roles in particular stay out (docs/spikes.md, S23;
// test/pane-imports.test.ts).

/**
 * The panes of the workspace window that dwa draws, by the name the `ui` command takes: the two
 * side columns, each drawn whole by one pane, the top bar and the event feed.
 */
export const UI_VIEWS = ["left", "right", "topbar", "feed"] as const;
export type UiView = (typeof UI_VIEWS)[number];

const POLL_MS = 500;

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
    left: () =>
      createLeftView(renderer, {
        runs: { open: openRun, clear: clearRuns },
        logo: { version: pkg.version, settings: () => post("/popup", { kind: "logo" }) },
      }),
    right: () =>
      createRightView(renderer, {
        agents: {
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
        },
        history: {
          report: (agentId) => post("/popup", { kind: "ended", subject: agentId }),
          hide: (agentId) => post("/agents/history/hide", { id: agentId }),
          clear: () => post("/agents/history/clear"),
        },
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
