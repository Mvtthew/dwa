import { BoxRenderable, bold, type CliRenderer, dim } from "@opentui/core";
import { APP_LOGO, APP_NAME } from "../shared/constants.ts";
import type { WorkspaceState } from "../shared/protocol.ts";
import { bar, fit, type Meter, percentTone, statusModel } from "./model.ts";
import { createText, type Part, styled } from "./text.ts";
import { accent, tone } from "./theme.ts";

/** What a clicked line of the status pane opens: the designer, at a workflow run. */
export type StatusAction = "design";

export interface StatusOptions {
  /**
   * The subject is what a clicked line is about: `run:<id>` for a workflow run.
   */
  run(action: StatusAction, subject?: string): void;
  /** Takes the workflow runs that have ended out of the history. */
  clearHistory(): void;
  /** Shown at the very bottom. */
  version: string;
}

export interface StatusView {
  update(state: WorkspaceState, nowMs: number): void;
  showMessage(message: string): void;
}

/** What is clicked at the right of the history's title. */
const CLEAR = "clear";
/** Before the name of a run that has ended: its steps are hidden, or shown. */
const CLOSED = "▸ ";
const OPENED = "▾ ";

/** Two rows: the label, its note and the value at the right, and a thin bar under them. */
function meter(entry: Meter, width: number): Part[][] {
  const value = entry.value ?? "N/A";
  // The note goes first when the row is too narrow for all three.
  const room = width - entry.label.length - value.length - 1;
  const note = entry.note && entry.note.length + 2 <= room ? `  ${entry.note}` : "";
  const gap = " ".repeat(Math.max(1, width - entry.label.length - note.length - value.length));
  const [used, rest] = bar(entry.percent ?? 0, width);
  return [
    [entry.label, dim(note), gap, entry.value === null ? dim(value) : value],
    [tone(percentTone(entry.percent ?? 0), used), dim(rest)],
  ];
}

/**
 * The status pane: the selected session, usage limits and workflow runs, and at the bottom the
 * logo and the version. The shortcuts are in the top bar.
 */
export function createStatusView(renderer: CliRenderer, options: StatusOptions): StatusView {
  const root = new BoxRenderable(renderer, {
    id: "status-root",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    paddingX: 1,
  });
  const body = new BoxRenderable(renderer, {
    id: "status-body",
    flexGrow: 1,
    flexShrink: 1,
    overflow: "hidden",
  });
  const text = createText(renderer, "status-text", undefined, false);
  /**
   * What a click on a line of the text does, by line number: it opens a workflow run, or shows
   * and hides the steps of one that has ended.
   */
  const targets = new Map<
    number,
    { action: StatusAction; subject?: string } | { toggle: number }
  >();
  /** The ended runs whose steps are shown. None at first; kept as long as the pane lives. */
  const expanded = new Set<number>();
  /** What was drawn last, to draw it again when a run is opened or closed. */
  let last: { state: WorkspaceState; nowMs: number } | null = null;
  let draw: (state: WorkspaceState, nowMs: number) => void = () => undefined;
  /** The line that is the title of the history of runs; a click on its "clear" clears it. */
  let historyTitle = -1;
  text.onMouseDown = (event) => {
    const row = event.y - text.screenY;
    // The body cuts the text off; a line that is not shown cannot be clicked.
    if (row < 0 || row >= body.height) return;
    if (row === historyTitle) {
      if (event.x - text.screenX >= text.width - CLEAR.length) options.clearHistory();
      return;
    }
    const target = targets.get(row);
    if (!target) return;
    if ("toggle" in target) {
      if (!expanded.delete(target.toggle)) expanded.add(target.toggle);
      if (last) draw(last.state, last.nowMs);
      return;
    }
    options.run(target.action, target.subject);
  };
  body.add(text);
  root.add(body);

  const bottom = new BoxRenderable(renderer, {
    id: "status-bottom",
    flexDirection: "column",
    flexShrink: 0,
  });
  const addLine = (id: string) => {
    const line = createText(renderer, id, 1);
    bottom.add(line);
    return line;
  };
  addLine("status-gap-version");
  /** The name drawn large. The first thing left out when the pane is short, or too narrow for it. */
  const logo = createText(renderer, "status-logo", APP_LOGO.length);
  logo.content = styled(APP_LOGO.map((row) => [accent(row)]));
  bottom.add(logo);
  const version = addLine("status-version");
  version.content = styled([[dim(`${APP_NAME} ${options.version}`)]]);
  /** Rows of the bottom part without the logo: a gap and the version. */
  const bare = 2;
  bottom.height = bare + APP_LOGO.length;
  root.add(bottom);
  renderer.root.add(root);

  draw = (state, nowMs) => {
    last = { state, nowMs };
    // A run that left the history is forgotten.
    for (const id of expanded) {
      if (!state.workflows.some((run) => run.id === id && run.state !== "running")) {
        expanded.delete(id);
      }
    }
    const model = statusModel(state, nowMs, expanded);
    const width = Math.max(10, renderer.width - 2);
    const lines: Part[][] = [];
    targets.clear();
    historyTitle = -1;
    /** Adds a line that opens something when clicked. */
    const link = (line: Part[], action: StatusAction, subject?: string) => {
      targets.set(lines.length, { action, subject });
      lines.push(line);
    };

    const { subject, subjectStyle } = model;
    lines.push([bold((subject?.name ?? "main").toUpperCase())]);
    if (subject && subjectStyle) {
      // The status alone: what the session is doing or last said is in its own pane.
      lines.push([tone(subjectStyle.tone, `${subjectStyle.glyph} ${subjectStyle.label}`)]);
      if (model.total === null) {
        lines.push([dim([model.model ?? "model N/A", model.cost ?? "cost N/A"].join(" · "))]);
      } else {
        // The session's own spend beside that of the whole workspace since main began.
        lines.push([dim(model.model ?? "model N/A")]);
        lines.push([dim(`${model.cost ?? "$?"} own · ${model.total} all agents`)]);
      }
      lines.push([dim(`profile ${subject.profile}`)]);
    } else {
      lines.push([dim("not running")]);
    }
    lines.push([], ...meter(model.context, width));
    if (model.spend) lines.push(...meter(model.spend, width));

    lines.push([], [bold("USAGE")]);
    for (const limit of model.limits) lines.push(...meter(limit, width));

    /** A run: its name, what it cost and its state, then its steps with what each cost. */
    const drawRun = (run: (typeof model.workflows)[number]) => {
      const opens = `run:${run.id}`;
      const right = [run.cost, run.state].filter((item) => item !== null).join(" ");
      // A run that has ended opens and closes at a click; its steps open it in the designer.
      const mark = run.expanded === undefined ? "" : run.expanded ? OPENED : CLOSED;
      const name = fit(run.heading, Math.max(0, width - mark.length - right.length - 1));
      const heading = [
        ...(mark ? [dim(mark)] : []),
        name,
        " ".repeat(Math.max(1, width - mark.length - name.length - right.length)),
        ...(run.cost ? [dim(`${run.cost} `)] : []),
        tone(run.tone, run.state),
      ];
      if (run.expanded === undefined) link(heading, "design", opens);
      else {
        targets.set(lines.length, { toggle: run.id });
        lines.push(heading);
      }
      for (const step of run.steps) {
        const note = step.style.label === "needs you" ? " needs you" : "";
        const cost = step.cost ?? "";
        const label = fit(step.name, Math.max(0, width - 4 - note.length - cost.length - 1));
        link(
          [
            tone(step.style.tone, `  ${step.style.glyph} `),
            label,
            ...(note ? [tone("attention", note)] : []),
            ...(cost
              ? [
                  dim(
                    " ".repeat(Math.max(1, width - 4 - label.length - note.length - cost.length)) +
                      cost,
                  ),
                ]
              : []),
          ],
          "design",
          opens,
        );
      }
    };

    if (model.workflows.length > 0) {
      lines.push([], [bold("WORKFLOWS")]);
      for (const run of model.workflows) drawRun(run);
    }

    if (model.history.length > 0) {
      const title = `HISTORY ${model.history.length}`;
      lines.push([]);
      historyTitle = lines.length;
      lines.push([
        bold(title),
        " ".repeat(Math.max(1, width - title.length - CLEAR.length)),
        dim(CLEAR),
      ]);
      for (const run of model.history) drawRun(run);
    }

    if (model.waiting.length > 0) {
      lines.push([], [tone("attention", bold("NEEDS YOU"))]);
      for (const entry of model.waiting) {
        lines.push([tone("attention", "◆ "), entry.name]);
        if (entry.detail) lines.push([dim(`  ${entry.detail}`)]);
      }
    }

    text.content = styled(lines);
    // What needs the user must not be pushed out of sight by the logo.
    const drawn =
      lines.length + bare + APP_LOGO.length <= renderer.height &&
      APP_LOGO.every((row) => row.length <= width);
    logo.visible = drawn;
    bottom.height = bare + (drawn ? APP_LOGO.length : 0);
  };

  return {
    update: (state, nowMs) => draw(state, nowMs),
    showMessage(message) {
      last = null;
      targets.clear();
      text.content = styled([[bold("STATUS")], [], [dim(message)]]);
    },
  };
}
