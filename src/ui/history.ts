import {
  BoxRenderable,
  bold,
  type CliRenderer,
  dim,
  ScrollBoxRenderable,
  type TextRenderable,
} from "@opentui/core";
import type { WorkspaceState } from "../shared/protocol.ts";
import { fit, type HistoryEntry, historyEntries, historyLine, moveCursor, wrap } from "./model.ts";
import { paneSlot, type Slot } from "./slot.ts";
import { createText, type Part, styled } from "./text.ts";
import { accent, tone } from "./theme.ts";

export interface HistoryActions {
  /** Open everything this agent reported. */
  report(agentId: string): void;
  /** Take this one agent out of the history. */
  hide(agentId: string): void;
  /** Take every agent out of the history. */
  clear(): void;
}

export interface HistoryView {
  update(state: WorkspaceState, nowMs: number): void;
  showMessage(message: string): void;
}

/** What is clicked at the right of the title. */
const CLEAR = "clear";

/**
 * The history, under the list of agents: the agents that have ended, the newest first, each
 * with what it cost. The last rows are the chosen one's: the start of what it reported and the
 * keys that act on it. Enter or a click opens the whole report, h takes the one out of the list,
 * c clears the list after asking.
 */
export function createHistoryView(
  renderer: CliRenderer,
  actions: HistoryActions,
  slot: Slot = paneSlot(renderer),
): HistoryView {
  const root = new BoxRenderable(renderer, {
    id: "history-root",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    paddingX: 1,
  });
  // Not selectable: its "clear" is clicked.
  const header = createText(renderer, "history-header", 1, false);
  const list = new ScrollBoxRenderable(renderer, {
    id: "history-list",
    height: 0,
    flexGrow: 0,
    flexShrink: 1,
    verticalScrollbarOptions: { visible: false },
    horizontalScrollbarOptions: { visible: false },
  });
  const footer = createText(renderer, "history-footer");
  root.add(header);
  root.add(list);
  root.add(new BoxRenderable(renderer, { id: "history-gap", flexGrow: 1, flexShrink: 1 }));
  root.add(footer);
  slot.add(root);

  let current: HistoryEntry[] = [];
  let nodes: { box: BoxRenderable; text: TextRenderable }[] = [];
  let cursor = 0;
  /** The user was asked whether to clear the list; y does it. */
  let asking = false;
  const width = () => slot.width() - 2;

  header.onMouseDown = (event) => {
    if (current.length === 0 || event.x - header.screenX < width() - CLEAR.length) return;
    asking = true;
    paint();
  };

  const footerLines = (): Part[][] => {
    const entry = current[cursor];
    if (!entry) return [];
    if (asking) {
      return [
        ...wrap("Clear the history of ended agents?", width(), 3).map((line) => [
          tone("attention", line),
        ]),
        ...wrap("y: yes · any other key: no", width(), 2).map((line) => [dim(line)]),
      ];
    }
    return [
      ...wrap(entry.detail ?? "stopped without a report", width(), 2).map((line) => [dim(line)]),
      ...wrap("enter: report · h: hide · c: clear", width(), 2).map((line) => [dim(line)]),
    ];
  };

  const paint = () => {
    if (current.length === 0) {
      header.content = styled([[dim("no ended agents")]]);
      footer.content = styled([]);
      return;
    }
    const title = `${current.length} ended`;
    header.content = styled([
      [
        bold(fit(title, Math.max(0, width() - CLEAR.length - 1))),
        " ".repeat(Math.max(1, width() - title.length - CLEAR.length)),
        dim(CLEAR),
      ],
    ]);
    current.forEach((entry, index) => {
      const node = nodes[index];
      if (!node) return;
      node.text.content = styled([
        [
          index !== cursor ? " " : slot.active() ? accent("▌") : dim("│"),
          " ",
          ...historyLine(entry, Math.max(0, width() - 2)).map((seg) =>
            seg.dim ? dim(seg.text) : seg.text,
          ),
        ],
      ]);
    });
    const foot = footerLines();
    // The list has the rows the title and the chosen one's rows leave, and scrolls in them.
    list.height = Math.max(1, Math.min(current.length, slot.height() - 1 - foot.length));
    footer.content = styled(foot);
    const chosen = nodes[cursor];
    if (chosen) list.scrollChildIntoView(chosen.box);
  };

  const rebuild = () => {
    for (const node of nodes) {
      list.remove(node.box);
      node.box.destroyRecursively();
    }
    list.height = current.length;
    nodes = current.map((entry, index) => {
      const box = new BoxRenderable(renderer, {
        id: `gone-${entry.id}`,
        height: 1,
        flexShrink: 0,
        onMouseDown: () => {
          cursor = index;
          asking = false;
          paint();
          actions.report(entry.id);
        },
      });
      const text = createText(renderer, `gone-text-${entry.id}`, 1);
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

  slot.onKey((key) => {
    const entry = current[cursor];
    if (asking) {
      asking = false;
      if (key.name === "y") actions.clear();
      return paint();
    }
    if (!entry) return;
    if (key.name === "j" || key.name === "down") return select(cursor + 1);
    if (key.name === "k" || key.name === "up") return select(cursor - 1);
    if (key.name === "h") return actions.hide(entry.id);
    if (key.name === "c") {
      asking = true;
      return paint();
    }
    if (key.name === "return" || key.name === "enter" || key.name === "linefeed") {
      actions.report(entry.id);
    }
  });

  return {
    update(state) {
      const next = historyEntries(state);
      const same =
        next.length === current.length && next.every((entry, i) => entry.id === current[i]?.id);
      // Keep the cursor on the same agent when others come and go.
      const selected = current[cursor]?.id;
      current = next;
      if (!same) {
        rebuild();
        const kept = next.findIndex((entry) => entry.id === selected);
        cursor = kept === -1 ? moveCursor(cursor, 0, next.length) : kept;
        if (next.length === 0) asking = false;
      }
      paint();
    },
    showMessage(message) {
      current = [];
      asking = false;
      rebuild();
      header.content = styled([[dim(message)]]);
      footer.content = styled([]);
    },
  };
}
