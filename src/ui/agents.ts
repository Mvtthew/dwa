import {
  BoxRenderable,
  bold,
  type CliRenderer,
  dim,
  ScrollBoxRenderable,
  type TextRenderable,
} from "@opentui/core";
import { MAX_VISIBLE_AGENTS } from "../shared/constants.ts";
import type { WorkspaceState } from "../shared/protocol.ts";
import {
  agentsRange,
  agentsSummary,
  fit,
  linesBefore,
  moveCursor,
  type Seg,
  type TreeRow,
  tree,
  treeLines,
  wrap,
} from "./model.ts";
import { createText, type Part, styled } from "./text.ts";
import { accent, tone } from "./theme.ts";

/** The most lines the list takes before it scrolls: what twelve tiles of three lines took. */
const MAX_LINES = MAX_VISIBLE_AGENTS * 3;

export interface AgentsActions {
  /** Show this agent's session beside main, or hide it when it is shown. */
  toggle(agentId: string): void;
  /** Show a session that leads a part together with its working agents. */
  openGroup(agentId: string): void;
  /** Hide the open agent. */
  close(): void;
  /** Open the tools dialog for this agent. */
  tools(agentId: string): void;
  /** End this agent's session; one that leads a part takes its agents with it. */
  stop(agentId: string): void;
  /** Start this agent's session again with its conversation. */
  restart(agentId: string): void;
  /** Open the questions that wait for the user. */
  questions(): void;
  /** Open a workflow run. */
  run(runId: number): void;
  /** Put the focus on the main session. */
  main(): void;
  /** Take the agents that have ended out of the history. */
  clearHistory(): void;
}

export interface AgentsView {
  update(state: WorkspaceState, nowMs: number): void;
  showMessage(message: string): void;
}

interface RowNodes {
  box: BoxRenderable;
  text: TextRenderable;
}

/** What the user is asked to confirm with y before it is done. */
interface Pending {
  key: string;
  action: "stop" | "restart" | "clear";
}

function part(seg: Seg): Part {
  if (seg.tone) return tone(seg.tone, seg.text);
  if (seg.bold) return bold(seg.text);
  if (seg.dim) return dim(seg.text);
  return seg.text;
}

/**
 * The agents pane: how many agents are doing what, then who works for whom as a tree. The main
 * session is its root, with the sessions that lead a part and its own agents under it, each
 * part with its agents; what the user started stands beside it. A part and a workflow run take
 * two lines, every other row one, and the list scrolls when it is longer than the pane. Click a
 * row or press Enter on it to show that agent beside the main session, and again to hide it.
 * Under the tree is the history: the agents that have ended, with what each cost; Enter on its
 * title, or c, clears it. Questions and messages to the user are in the top bar and the event feed.
 */
export function createAgentsView(renderer: CliRenderer, actions: AgentsActions): AgentsView {
  const root = new BoxRenderable(renderer, {
    id: "agents-root",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    paddingX: 1,
  });
  const header = createText(renderer, "agents-header", 2);
  let summary = "";
  const list = new ScrollBoxRenderable(renderer, {
    id: "agents-list",
    // As tall as its rows and no taller, so the footer is not pushed up by an empty list.
    height: 0,
    flexGrow: 0,
    flexShrink: 1,
    verticalScrollbarOptions: { visible: false },
    horizontalScrollbarOptions: { visible: false },
  });
  // Not selectable: its line with the tools is clicked.
  const footer = createText(renderer, "agents-footer", undefined, false);
  /** The line of the footer that opens the tools of the chosen session; -1 when there is none. */
  let toolsLine = -1;
  footer.onMouseDown = (event) => {
    const row = current[cursor];
    if (toolsLine !== -1 && event.y - footer.screenY === toolsLine && row?.agentId) {
      actions.tools(row.agentId);
    }
  };
  root.add(header);
  root.add(list);
  // Takes the rows the list leaves, which keeps the footer on the last rows of the pane.
  root.add(new BoxRenderable(renderer, { id: "agents-gap", flexGrow: 1, flexShrink: 1 }));
  root.add(footer);
  renderer.root.add(root);

  let current: TreeRow[] = [];
  let nodes: RowNodes[] = [];
  let cursor = 0;
  let pending: Pending | null = null;
  /** Whether the cursor has been put on the first agent yet: it starts there, not on main. */
  let placed = false;

  /** The text area: the pane less its side padding. */
  const width = () => renderer.width - 2;

  const paintRow = (row: TreeRow, node: RowNodes, selected: boolean) => {
    // Two columns of marks: the cursor, and whether the session is shown.
    const lines = treeLines(row, Math.max(0, width() - 2));
    // The title of the history stands under an empty line: the cursor is beside the title.
    const marked = row.kind === "history-head" ? lines.length - 1 : 0;
    node.text.content = styled(
      lines.map((line, index) => [
        index === marked && selected ? accent("▌") : " ",
        index === 0 && row.open && row.kind !== "main" ? "▸" : " ",
        ...line.map(part),
      ]),
    );
  };

  const hint = (row: TreeRow | undefined): string => {
    if (!row || row.kind === "finished") return "";
    if (row.kind === "history-head") return "enter: clear the history";
    if (row.kind === "history") return "c: clear the history";
    if (row.kind === "main")
      return row.tools ? "enter: go to main · t: tools" : "enter: go to main";
    if (row.kind === "workflow") return "enter: open the run";
    const keys = ["enter: show / hide", "t: tools", "s: stop", "r: restart"];
    if (row.questionId !== undefined) keys.push("q: answer");
    return keys.join(" · ");
  };

  const footerLines = (): Part[][] => {
    const row = current[cursor];
    toolsLine = -1;
    const past = (item: TreeRow | undefined) =>
      item?.kind === "history" || item?.kind === "history-head";
    if (!past(row) && !current.some((item) => item.kind !== "main" && !past(item))) {
      return [[dim("No agents running.")], [dim("dwa agent spawn <name>")]];
    }
    if (pending?.action === "clear" && row && row.key === pending.key) {
      return [
        ...wrap("Clear the history of ended agents?", width(), 4).map((line) => [
          tone("attention", line),
        ]),
        [dim("y: yes · any other key: no")],
      ];
    }
    if (pending && row && row.key === pending.key) {
      const with_ =
        pending.action === "stop" && row.workers.length > 0
          ? ` and ${row.workers.length === 1 ? "its agent" : `its ${row.workers.length} agents`} (${row.workers.join(", ")})`
          : "";
      const ask = `${pending.action === "stop" ? "Stop" : "Restart"} ${row.name}${with_}?`;
      return [
        ...wrap(ask, width(), 4).map((line) => [tone("attention", line)]),
        [dim("y: yes · any other key: no")],
      ];
    }
    const top: Part[][] = [
      ...(row?.notices ?? []).map((line) => [tone("attention", fit(`↻ ${line}`, width()))]),
      // An agent that has ended: the start of what it reported, on more than its one line.
      ...((row?.kind === "finished" || row?.kind === "history") && row.detail
        ? wrap(row.detail, width(), 3).map((line) => [dim(line)])
        : []),
    ];
    // The tools as a count of those it has called among those it has: a click opens them.
    if (row?.tools && row.agentId) {
      toolsLine = top.length;
      top.push([bold(fit(`tools (${row.tools.used}/${row.tools.total})`, width()))]);
    }
    return [
      ...top,
      // What else the selected agent may use, so the list stays short.
      ...(row?.capabilities ?? []).flatMap((line) =>
        wrap(line, width()).map((text) => [dim(text)]),
      ),
      ...wrap(hint(row), width(), 3)
        .filter((line) => line !== "")
        .map((line) => [dim(line)]),
    ];
  };

  const paint = () => {
    // The counts under the title, then a blank row before the rows.
    header.height = summary ? 3 : 2;
    header.content = styled([
      [bold(agentsRange(current, list.scrollTop, Number(list.height) || 0))],
      ...(summary ? [[dim(fit(summary, width()))]] : []),
    ]);
    current.forEach((row, index) => {
      const node = nodes[index];
      if (node) paintRow(row, node, index === cursor);
    });
    footer.content = styled(footerLines());
  };

  /** What a click or Enter on a row does. */
  const activate = (row: TreeRow) => {
    if (row.kind === "main") return actions.main();
    if (row.kind === "workflow" && row.runId !== undefined) return actions.run(row.runId);
    if (row.kind === "history-head") {
      pending = { key: row.key, action: "clear" };
      return paint();
    }
    if (!row.agentId) return;
    // A part is shown with the agents that work for it; shown already, it alone is hidden.
    if (row.kind === "lead" && !row.open) return actions.openGroup(row.agentId);
    actions.toggle(row.agentId);
  };

  const rebuild = () => {
    for (const node of nodes) {
      list.remove(node.box);
      node.box.destroyRecursively();
    }
    list.height = Math.min(linesBefore(current, current.length), MAX_LINES);
    nodes = current.map((row, index) => {
      const box = new BoxRenderable(renderer, {
        id: `row-${row.key}`,
        height: row.height,
        flexShrink: 0,
        onMouseDown: () => {
          cursor = index;
          pending = null;
          paint();
          activate(row);
        },
      });
      const text = createText(renderer, `row-text-${row.key}`, row.height);
      box.add(text);
      list.add(box);
      return { box, text };
    });
  };

  const select = (index: number) => {
    cursor = moveCursor(index, 0, current.length);
    const node = nodes[cursor];
    if (node) list.scrollChildIntoView(node.box);
    paint();
  };

  renderer.keyInput.on("keypress", (key) => {
    const row = current[cursor];
    if (pending) {
      const { action, key: asked } = pending;
      pending = null;
      if (key.name === "y" && row?.key === asked) {
        if (action === "clear") actions.clearHistory();
        else if (!row.agentId) return paint();
        else if (action === "stop") actions.stop(row.agentId);
        else actions.restart(row.agentId);
      }
      return paint();
    }
    if (key.name === "c") {
      if (!row || !current.some((item) => item.kind === "history-head")) return;
      pending = { key: row.key, action: "clear" };
      return paint();
    }
    if (key.name === "j" || key.name === "down") return select(cursor + 1);
    if (key.name === "k" || key.name === "up") return select(cursor - 1);
    if (key.name === "x") return actions.close();
    const agent = row && (row.kind === "agent" || row.kind === "lead") ? row : undefined;
    if (key.name === "t") {
      if (row?.agentId && (agent || row.tools)) actions.tools(row.agentId);
      return;
    }
    if (key.name === "s" || key.name === "r") {
      if (!agent) return;
      pending = { key: agent.key, action: key.name === "s" ? "stop" : "restart" };
      return paint();
    }
    if (key.name === "q") {
      if (row?.questionId !== undefined) actions.questions();
      return;
    }
    if (key.name === "return" || key.name === "enter" || key.name === "linefeed") {
      if (row) activate(row);
      return;
    }
    if (/^[1-9]$/.test(key.name)) {
      const index = current.findIndex((item) => item.position === Number(key.name));
      const found = current[index];
      if (!found?.agentId) return;
      select(index);
      actions.toggle(found.agentId);
    }
  });

  return {
    update(state) {
      summary = agentsSummary(state);
      const next = tree(state);
      const sameList =
        next.length === current.length &&
        next.every((row, i) => row.key === current[i]?.key && row.height === current[i]?.height);
      // Keep the cursor on the same row when others come and go.
      const selected = current[cursor]?.key;
      current = next;
      if (!sameList) {
        rebuild();
        const kept = next.findIndex((row) => row.key === selected);
        cursor = kept === -1 ? moveCursor(cursor, 0, next.length) : kept;
        if (pending && !next.some((row) => row.key === pending?.key)) pending = null;
      }
      if (!placed) {
        const first = next.findIndex((row) => row.position !== undefined);
        if (first !== -1) {
          cursor = first;
          placed = true;
        }
      }
      paint();
    },
    showMessage(message) {
      current = [];
      pending = null;
      rebuild();
      header.height = 2;
      header.content = styled([[bold("AGENTS")]]);
      footer.content = styled([[dim(message)]]);
    },
  };
}
