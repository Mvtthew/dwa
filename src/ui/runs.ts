import { BoxRenderable, bold, type CliRenderer, dim } from "@opentui/core";
import type { WorkspaceState } from "../shared/protocol.ts";
import { fit, statusModel, type WorkflowLine } from "./model.ts";
import { paneSlot, type Slot } from "./slot.ts";
import { createText, type Part, styled } from "./text.ts";
import { tone } from "./theme.ts";

export interface RunsOptions {
  /** Which runs the pane lists: those in progress with their steps, or those that have ended. */
  ended: boolean;
  /** Open a workflow run in the designer. */
  open(runId: number): void;
  /** Take the runs that have ended out of the list. */
  clear(): void;
}

export interface RunsView {
  update(state: WorkspaceState, nowMs: number): void;
  showMessage(message: string): void;
}

/** What is clicked at the right of the title of the ended runs. */
const CLEAR = "clear";

/** A run: its name, what it cost and its state, then its steps with what each cost. */
export function runLines(run: WorkflowLine, width: number): Part[][] {
  const right = [run.cost, run.state].filter((item) => item !== null).join(" ");
  const name = fit(run.heading, Math.max(0, width - right.length - 1));
  const lines: Part[][] = [
    [
      name,
      " ".repeat(Math.max(1, width - name.length - right.length)),
      ...(run.cost ? [dim(`${run.cost} `)] : []),
      tone(run.tone, run.state),
    ],
  ];
  for (const step of run.steps) {
    const note = step.style.label === "needs you" ? " needs you" : "";
    const cost = step.cost ?? "";
    const label = fit(step.name, Math.max(0, width - 4 - note.length - cost.length - 1));
    lines.push([
      tone(step.style.tone, `  ${step.style.glyph} `),
      label,
      ...(note ? [tone("attention", note)] : []),
      ...(cost
        ? [
            dim(
              " ".repeat(Math.max(1, width - 4 - label.length - note.length - cost.length)) + cost,
            ),
          ]
        : []),
    ]);
  }
  return lines;
}

/**
 * A list of workflow runs: the ones in progress, each with its steps, or (`ended`) the ones that
 * have ended, a line each under a title whose "clear" empties the list. A click on a run or on a
 * step opens that run in the designer.
 */
export function createRunsView(
  renderer: CliRenderer,
  options: RunsOptions,
  slot: Slot = paneSlot(renderer),
): RunsView {
  // Both lists may stand in one pane.
  const id = options.ended ? "runs-done" : "runs";
  const root = new BoxRenderable(renderer, {
    id: `${id}-root`,
    width: "100%",
    height: "100%",
    paddingX: 1,
    overflow: "hidden",
  });
  // Not selectable: its lines are clicked.
  const text = createText(renderer, `${id}-text`, undefined, false);
  /** The run a click on a line opens, by line number. */
  const targets = new Map<number, number>();
  let titled = false;
  text.onMouseDown = (event) => {
    const row = event.y - text.screenY;
    // The text is cut off at the rows it has; a line that is not shown cannot be clicked.
    if (row < 0 || row >= slot.height()) return;
    if (titled && row === 0) {
      if (event.x - text.screenX >= text.width - CLEAR.length) options.clear();
      return;
    }
    const run = targets.get(row);
    if (run !== undefined) options.open(run);
  };
  root.add(text);
  slot.add(root);

  return {
    update(state, nowMs) {
      const model = statusModel(state, nowMs);
      const runs = options.ended ? model.history : model.workflows;
      const width = Math.max(10, slot.width() - 2);
      const lines: Part[][] = [];
      targets.clear();
      titled = options.ended && runs.length > 0;
      if (runs.length === 0) {
        text.content = styled([[dim(options.ended ? "no ended runs" : "no runs")]]);
        return;
      }
      if (titled) {
        const title = `${runs.length} ended`;
        lines.push([
          bold(title),
          " ".repeat(Math.max(1, width - title.length - CLEAR.length)),
          dim(CLEAR),
        ]);
      }
      for (const run of runs) {
        for (const line of runLines(run, width)) {
          targets.set(lines.length, run.id);
          lines.push(line);
        }
      }
      text.content = styled(lines);
    },
    showMessage(message) {
      targets.clear();
      titled = false;
      text.content = styled([[dim(message)]]);
    },
  };
}
