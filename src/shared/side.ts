import type { WorkspaceState } from "./protocol.ts";

/** Rows under the list of ended agents: two of what the chosen one reported, two of its keys. */
export const HISTORY_FOOT = 4;

/** The parts of the left column, top to bottom, and how many rows each wants. */
export interface SideWants {
  /** The selected session and who waits for the user. */
  status: number;
  /** The meters: context, cost, the account's limits. */
  usage: number;
  /** The workflow runs in progress. */
  runs: number;
  /** The workflow runs that have ended. */
  runsDone: number;
  /** The agents that have ended, under the list of agents. */
  history: number;
}

/** What the parts of the side columns want when nothing is known of their content. */
export const NO_WANTS: SideWants = { status: 5, usage: 7, runs: 1, runsDone: 1, history: 1 };

/** Rows of the logo's part: a row for what rises from it, the logo, the version. */
export const LOGO_ROWS = 7;
/** Parts of the left column, with a title row between each two of them. */
const LEFT_PARTS = 5;
/**
 * Where the rows come from when the left column is too short for what its parts want, in this
 * order: the part (by its place in the column) and how few rows it is left with.
 */
const GIVE_WAY: ReadonlyArray<readonly [part: number, floor: number]> = [
  [3, 2],
  [4, 1],
  [2, 2],
  [3, 1],
  [2, 1],
  [1, 1],
  [0, 1],
];

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/**
 * The rows of the parts of both side columns in a pane of `bodyHeight` rows. Each column is one
 * pane that draws its parts itself (`src/ui/columns.ts`), with a title row between two parts.
 * Left: status, usage, runs, ended runs, logo. Each gets what it wants; rows nobody wants go to
 * the logo's part, which draws the logo at its bottom, and when there are too few the parts give
 * way in the order of `GIVE_WAY`, none below one row. Right: the history has what it wants up to
 * half of the column, the agents the rest. Null when a column cannot hold its parts.
 */
export function sideHeights(
  bodyHeight: number,
  wants: SideWants,
): { left: number[]; right: [agents: number, history: number] } | null {
  const room = bodyHeight - (LEFT_PARTS - 1);
  if (room < LEFT_PARTS || bodyHeight < 3) return null;
  const left = [wants.status, wants.usage, wants.runs, wants.runsDone, LOGO_ROWS].map((rows) =>
    Math.max(1, Math.round(rows)),
  );
  let over = left.reduce((sum, rows) => sum + rows, 0) - room;
  for (const [part, floor] of GIVE_WAY) {
    if (over <= 0) break;
    const taken = clamp((left[part] ?? 1) - floor, 0, over);
    left[part] = (left[part] ?? 1) - taken;
    over -= taken;
  }
  if (over < 0) left[LEFT_PARTS - 1] = (left[LEFT_PARTS - 1] ?? 1) - over;
  const rightRoom = bodyHeight - 1;
  const history = clamp(Math.round(wants.history), 1, Math.max(1, Math.floor(rightRoom / 2)));
  return { left, right: [rightRoom - history, history] };
}

/**
 * How many rows each part of the side columns has to show for this state. A column gives a part
 * what it wants where it can (`sideHeights`), so a part with nothing to show is small. The views
 * draw exactly these rows; keep the two in step.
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
