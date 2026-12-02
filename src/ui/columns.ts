import { BoxRenderable, type CliRenderer, dim, type KeyEvent, reverse } from "@opentui/core";
import { APP_NAME } from "../shared/constants.ts";
import type { WorkspaceState } from "../shared/protocol.ts";
import { sideHeights, sideWants } from "../shared/side.ts";
import { type AgentsActions, createAgentsView } from "./agents.ts";
import { createHistoryView, type HistoryActions } from "./history.ts";
import { createLogoView, type LogoOptions } from "./logo.ts";
import { createRunsView, type RunsOptions } from "./runs.ts";
import type { Slot } from "./slot.ts";
import { createStatusView } from "./status.ts";
import { createText, type Part, styled } from "./text.ts";
import { createUsageView } from "./usage.ts";

/**
 * The two side columns of the workspace window. Each is one pane, and so one process, that draws
 * all of its parts: every pane of its own costs the memory of a whole runtime. A part is a view
 * in a box as tall as what it shows (`sideHeights`, from `sideWants`), under a title row drawn
 * like the border tmux draws over a pane.
 */

export interface ColumnView {
  update(state: WorkspaceState, nowMs: number): void;
  showMessage(message: string): void;
}

/** A view of a column with the rows it has now. */
interface Section {
  box: BoxRenderable;
  slot: Slot;
  /** The title row over the part; none over the first, which has the pane's own border. */
  rule: ReturnType<typeof createText> | null;
  title: string;
  resize(rows: number): void;
  show(visible: boolean): void;
  /** Hands a key press to the part's view. */
  key(key: KeyEvent): void;
}

function section(
  renderer: CliRenderer,
  root: BoxRenderable,
  id: string,
  /** Null for the first part of a column. */
  title: string | null,
  active: () => boolean = () => false,
): Section {
  let rows = 1;
  const handlers: ((key: KeyEvent) => void)[] = [];
  // Not selectable: a press on a title is not the start of a selection.
  const rule = title === null ? null : createText(renderer, `${id}-rule`, 1, false);
  const box = new BoxRenderable(renderer, {
    id: `${id}-part`,
    width: "100%",
    height: rows,
    flexShrink: 0,
    overflow: "hidden",
  });
  if (rule) root.add(rule);
  root.add(box);
  return {
    box,
    rule,
    title: title ?? "",
    slot: {
      add: (view) => {
        box.add(view);
      },
      width: () => renderer.width,
      height: () => rows,
      onKey: (handler) => {
        handlers.push(handler);
      },
      active,
    },
    resize(next) {
      rows = next;
      box.height = next;
    },
    show(visible) {
      box.visible = visible;
      if (rule) rule.visible = visible;
    },
    key(key) {
      for (const handler of handlers) handler(key);
    },
  };
}

/** A title row: the title, then a line to the pane's edge, with a note at its end. */
export function ruleLine(title: Part, titleWidth: number, width: number, note = ""): Part[] {
  const end = note && titleWidth + note.length + 5 <= width ? ` ${note} ` : "";
  const line = "─".repeat(Math.max(0, width - titleWidth - 2 - end.length));
  return [" ", title, " ", dim(line), dim(end)];
}

function column(renderer: CliRenderer, id: string): BoxRenderable {
  const root = new BoxRenderable(renderer, {
    id,
    flexDirection: "column",
    width: "100%",
    height: "100%",
    overflow: "hidden",
  });
  renderer.root.add(root);
  return root;
}

export interface LeftOptions {
  logo: LogoOptions;
  runs: Pick<RunsOptions, "open" | "clear">;
}

/**
 * The left column: the status, the meters, the workflow runs in progress, the ones that have
 * ended, and the logo on the rows nobody else wants. A column too short for all of them has the
 * status alone.
 */
export function createLeftView(renderer: CliRenderer, options: LeftOptions): ColumnView {
  const root = column(renderer, "left-root");
  const parts = [
    section(renderer, root, "status", null),
    section(renderer, root, "usage", "usage"),
    section(renderer, root, "runs", "workflows"),
    section(renderer, root, "runs-done", "runs done"),
    section(renderer, root, "logo", APP_NAME),
  ] as const;
  const [status, usage, runs, runsDone, logo] = parts;
  const views = [
    createStatusView(renderer, status.slot),
    createUsageView(renderer, usage.slot),
    createRunsView(renderer, { ...options.runs, ended: false }, runs.slot),
    createRunsView(renderer, { ...options.runs, ended: true }, runsDone.slot),
    createLogoView(renderer, options.logo, logo.slot),
  ];

  /** Gives every part its rows; false when the column holds the status alone. */
  const arrange = (state: WorkspaceState | null): boolean => {
    const rows = state ? sideHeights(renderer.height, sideWants(state))?.left : undefined;
    parts.forEach((part, index) => {
      part.show(rows !== undefined || index === 0);
      part.resize(rows?.[index] ?? (index === 0 ? renderer.height : 1));
      if (part.rule) {
        part.rule.content = styled([ruleLine(dim(part.title), part.title.length, renderer.width)]);
      }
    });
    return rows !== undefined;
  };

  return {
    update(state, nowMs) {
      const all = arrange(state);
      views.forEach((view, index) => {
        if (all || index === 0) view.update(state, nowMs);
      });
    },
    showMessage(message) {
      arrange(null);
      views.forEach((view, index) => {
        view.showMessage(index === 0 ? message : "");
      });
    },
  };
}

export interface RightOptions {
  agents: AgentsActions;
  history: HistoryActions;
}

/** What the title of the history says about the key that moves the keyboard. */
const TAB = "tab";

/**
 * The right column: who works for whom, and under it the agents that have ended. Both are lists
 * with keys of their own, and one of them has the keyboard: the agents at first, the history
 * after Tab or a click on it, and the agents again the same way. The history's title is in
 * inverse video while the keys are its own, and the list without them has a thin cursor.
 */
export function createRightView(renderer: CliRenderer, options: RightOptions): ColumnView {
  const root = column(renderer, "right-root");
  let keys: "agents" | "history" = "agents";
  let last: { state: WorkspaceState; nowMs: number } | null = null;
  const agents = section(renderer, root, "agents", null, () => keys === "agents");
  const history = section(renderer, root, "history", "history", () => keys === "history");
  const agentsView = createAgentsView(renderer, options.agents, agents.slot);
  const historyView = createHistoryView(renderer, options.history, history.slot);

  const ended = () => (last?.state.history?.length ?? 0) > 0;

  const draw = () => {
    if (!last) return;
    const { state, nowMs } = last;
    // An empty history has nothing to act on.
    if (!ended()) keys = "agents";
    const rows = sideHeights(renderer.height, sideWants(state))?.right;
    history.show(rows !== undefined);
    agents.resize(rows?.[0] ?? renderer.height);
    history.resize(rows?.[1] ?? 1);
    const title = keys === "history" ? reverse(history.title) : dim(history.title);
    if (history.rule) {
      history.rule.content = styled([
        ruleLine(title, history.title.length, renderer.width, ended() ? TAB : ""),
      ]);
    }
    agentsView.update(state, nowMs);
    if (rows) historyView.update(state, nowMs);
  };

  const give = (to: "agents" | "history") => {
    if (keys === to || (to === "history" && !ended())) return;
    keys = to;
    draw();
  };
  // A press on a part gives it the keyboard, after what was pressed has had the press.
  agents.box.onMouseDown = () => give("agents");
  history.box.onMouseDown = () => give("history");
  if (history.rule) history.rule.onMouseDown = () => give("history");

  renderer.keyInput.on("keypress", (key) => {
    if (key.name === "tab") return give(keys === "agents" ? "history" : "agents");
    (keys === "agents" ? agents : history).key(key);
  });

  return {
    update(state, nowMs) {
      last = { state, nowMs };
      draw();
    },
    showMessage(message) {
      last = null;
      keys = "agents";
      history.show(false);
      agents.resize(renderer.height);
      agentsView.showMessage(message);
      historyView.showMessage("");
    },
  };
}
