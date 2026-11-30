import type { SideWants } from "../tmux/plan.ts";
import type { WorkspaceState } from "./protocol.ts";

/** Rows under the list of ended agents: two of what the chosen one reported, two of its keys. */
export const HISTORY_FOOT = 4;

/**
 * How many rows each pane of the side columns has to show for this state. The layout gives a
 * pane what it wants where it can (`sideHeights`), so a pane with nothing to show is small. The
 * panes draw exactly these rows; keep the two in step.
 */
export function sideWants(state: WorkspaceState): SideWants {
  const everyone = [...(state.main ? [state.main] : []), ...state.agents];
  const waiting = everyone.filter((agent) => agent.activity === "needs_user");
  const running = state.workflows.filter((run) => run.state === "running");
  const ended = state.workflows.length - running.length;
  const gone = state.history?.length ?? 0;
  return {
    // Name, state, model, cost, profile, with model and cost on one row while no total is
    // known; then who needs the user, under an empty row and a title.
    status:
      (state.costs ? 5 : 4) +
      (waiting.length > 0
        ? 2 + waiting.reduce((rows, agent) => rows + (agent.detail ? 2 : 1), 0)
        : 0),
    // Two rows a meter: the context, the cost against its limit, an empty row, the two limits.
    usage: 7 + (state.costs?.limits?.length ? 2 : 0),
    runs: Math.max(
      1,
      running.reduce((rows, run) => rows + 1 + run.steps.length, 0),
    ),
    runsDone: ended === 0 ? 1 : 1 + ended,
    history: gone === 0 ? 1 : 1 + gone + HISTORY_FOOT,
  };
}

/** Two sets of wants as one text, to tell whether the layout has to follow. */
export const wantsKey = (wants: SideWants): string =>
  [wants.status, wants.usage, wants.runs, wants.runsDone, wants.history].join();
