// `dwa cost`: what the sessions of this project have spent, per role, model, effort, profile
// or task.
// It reads what the daemon stored from each session's status line; no model call is made.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { APP_NAME } from "../shared/constants.ts";
import {
  COST_GROUPINGS,
  type CostGrouping,
  type CostRow,
  formatCosts,
  summarizeCosts,
} from "../shared/cost.ts";
import { runDir } from "../shared/paths.ts";
import { call, DaemonUnreachable } from "./client.ts";

const USAGE = `Usage: ${APP_NAME} cost [--by role|model|effort|profile|task] [--since <date>] [--json]`;

/** The rows from the daemon, or from the store itself while no daemon runs for the project. */
async function costRows(projectRoot: string, since: number): Promise<CostRow[]> {
  try {
    return (await call<{ rows: CostRow[] }>(projectRoot, "GET", `/costs?since=${since}`)).rows;
  } catch (error) {
    if (!(error instanceof DaemonUnreachable)) throw error;
    const path = join(runDir(projectRoot), "dwa.sqlite");
    if (!existsSync(path)) return [];
    const store = new (await import("../daemon/db.ts")).Store(path);
    try {
      return store.costRows(since);
    } finally {
      store.close();
    }
  }
}

export async function costCommand(projectRoot: string, args: string[]): Promise<number> {
  let values: { by?: string; since?: string; json?: boolean };
  try {
    ({ values } = parseArgs({
      args,
      options: { by: { type: "string" }, since: { type: "string" }, json: { type: "boolean" } },
    }));
  } catch {
    console.error(USAGE);
    return 1;
  }
  const by = (values.by ?? "role") as CostGrouping;
  const since = values.since === undefined ? 0 : Date.parse(values.since);
  if (!COST_GROUPINGS.includes(by) || Number.isNaN(since)) {
    console.error(USAGE);
    return 1;
  }
  const summary = summarizeCosts(await costRows(projectRoot, since), by, Date.now());
  console.log(values.json ? JSON.stringify(summary, null, 2) : formatCosts(summary));
  return 0;
}
