// Where the figures of `src/shared/tool-usage.ts` are kept. A project's store has the table
// `tool_usage` for every role its sessions ran as; the personal store has the same table for
// personal roles alone, written by the daemon of every project, so that a personal role's
// figures are those of all of them. A project's own share of a personal role stays in its
// store as well: it is what a move back to the project takes out of the personal one.
//
// Several daemons write the personal store at once: only single upserts, never a value read
// and written back. Anything that is not a daemon opens a store to read, except `moveUsage`.
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { runDir, userRunDir } from "../shared/paths.ts";
import type { RoleUsage, UsageKey, UsageRole, UsageRow } from "../shared/tool-usage.ts";

type Env = Record<string, string | undefined>;

/** The table, as the project store's migration and the personal store make it. */
export const USAGE_TABLE = `CREATE TABLE IF NOT EXISTS tool_usage (
  role TEXT NOT NULL,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0,
  last_run INTEGER,
  refused INTEGER NOT NULL DEFAULT 0,
  last_refused INTEGER,
  first_at INTEGER NOT NULL,
  PRIMARY KEY (role, source, kind, name)
);`;

export type UsageWhat = "run" | "refused";

/** Failed writes kept for the next try; beyond this the oldest are given up. */
const MAX_PENDING = 500;

const BUSY_MS = 50;

export function projectUsagePath(projectRoot: string): string {
  return join(runDir(projectRoot), "dwa.sqlite");
}

export function personalUsagePath(env: Env = process.env): string {
  return join(userRunDir(env), "usage.sqlite");
}

/** Counts one call. One statement, so two writers never lose each other's count. */
export function addUsage(
  db: Database,
  role: UsageRole,
  key: UsageKey,
  what: UsageWhat,
  at: number,
): void {
  const [count, last] = what === "run" ? ["runs", "last_run"] : ["refused", "last_refused"];
  db.query(
    `INSERT INTO tool_usage (role, source, kind, name, ${count}, ${last}, first_at)
     VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)
     ON CONFLICT (role, source, kind, name) DO UPDATE SET
       ${count} = ${count} + 1,
       ${last} = MAX(COALESCE(${last}, 0), ?5)`,
  ).run(role.name, role.source, key.kind, key.name, at);
}

const ROW_COLUMNS = "kind, name, runs, last_run AS lastRun, refused, last_refused AS lastRefused";

function rowsOf(db: Database, role: UsageRole): UsageRow[] {
  return db
    .query(
      `SELECT ${ROW_COLUMNS} FROM tool_usage WHERE role = ? AND source = ? ORDER BY kind, name`,
    )
    .all(role.name, role.source) as UsageRow[];
}

/** A role's figures, and since when the store has counted at all. */
export function roleUsage(db: Database, role: UsageRole): RoleUsage {
  const { since } = db.query("SELECT MIN(first_at) AS since FROM tool_usage").get() as {
    since: number | null;
  };
  return { role: role.name, source: role.source, since, rows: rowsOf(db, role) };
}

function empty(role: UsageRole): RoleUsage {
  return { role: role.name, source: role.source, since: null, rows: [] };
}

/**
 * The personal store as a daemon uses it. Nothing here throws: a count that could not be
 * written is kept and written with a later one, and a read that fails says nothing was counted.
 */
export class UsageDb {
  private db: Database | null = null;
  private pending: { role: UsageRole; key: UsageKey; what: UsageWhat; at: number }[] = [];

  constructor(
    private readonly path: string,
    private readonly log: (message: string) => void = () => {},
  ) {}

  private open(): Database {
    if (this.db) return this.db;
    if (this.path !== ":memory:") mkdirSync(dirname(this.path), { recursive: true });
    const db = new Database(this.path, { create: true });
    try {
      if (this.path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
      db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
      db.exec(USAGE_TABLE);
    } catch (error) {
      db.close();
      throw error;
    }
    this.db = db;
    return db;
  }

  add(role: UsageRole, key: UsageKey, what: UsageWhat, at: number): void {
    this.pending.push({ role, key, what, at });
    try {
      const db = this.open();
      while (this.pending.length > 0) {
        const next = this.pending[0];
        if (!next) break;
        addUsage(db, next.role, next.key, next.what, next.at);
        this.pending.shift();
      }
    } catch (error) {
      if (this.pending.length === 1) {
        this.log(`tool usage: ${this.path}: ${(error as Error).message}`);
      }
      if (this.pending.length > MAX_PENDING) this.pending.splice(0, 1);
    }
  }

  read(role: UsageRole): RoleUsage {
    try {
      return roleUsage(this.open(), role);
    } catch {
      return empty(role);
    }
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }
}

function hasTable(db: Database): boolean {
  return (
    db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tool_usage'").get() !==
    null
  );
}

/** Opens a store that is there and has the table; null otherwise. Never makes or migrates one. */
function openExisting(path: string, readonly: boolean): Database | null {
  if (!existsSync(path)) return null;
  let db: Database | null = null;
  try {
    db = new Database(path, readonly ? { readonly: true } : { readwrite: true });
    db.exec(`PRAGMA busy_timeout = ${readonly ? BUSY_MS : 1000}`);
    if (hasTable(db)) return db;
  } catch {
    // An unreadable store has no figures to give.
  }
  db?.close();
  return null;
}

/** Opens the personal store to write, made as a daemon would make it; null when it cannot be. */
function openOrMake(path: string): Database | null {
  let db: Database | null = null;
  try {
    mkdirSync(dirname(path), { recursive: true });
    db = new Database(path, { create: true });
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 1000");
    db.exec(USAGE_TABLE);
    return db;
  } catch {
    db?.close();
    return null;
  }
}

/**
 * A role's figures read from the files, with or without a daemon: a personal role's from the
 * personal store, any other from the project's. Empty when there is nothing to read.
 */
export function readRoleUsage(
  projectRoot: string,
  env: Env | undefined,
  role: UsageRole,
): RoleUsage {
  const path = role.source === "user" ? personalUsagePath(env) : projectUsagePath(projectRoot);
  const db = openExisting(path, true);
  if (!db) return empty(role);
  try {
    return roleUsage(db, role);
  } catch {
    return empty(role);
  } finally {
    db.close();
  }
}

type MoveRow = UsageRow & { firstAt: number };

function moveRows(db: Database, role: UsageRole): MoveRow[] {
  return db
    .query(
      `SELECT ${ROW_COLUMNS}, first_at AS firstAt FROM tool_usage WHERE role = ? AND source = ?`,
    )
    .all(role.name, role.source) as MoveRow[];
}

/** Adds rows onto a role's own, keeping the later times and the earlier beginning. */
function addRows(db: Database, to: UsageRole, rows: MoveRow[]): void {
  const add = db.query(
    `INSERT INTO tool_usage
       (role, source, kind, name, runs, last_run, refused, last_refused, first_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
     ON CONFLICT (role, source, kind, name) DO UPDATE SET
       runs = runs + ?5,
       last_run = CASE WHEN ?6 IS NULL THEN last_run ELSE MAX(COALESCE(last_run, 0), ?6) END,
       refused = refused + ?7,
       last_refused =
         CASE WHEN ?8 IS NULL THEN last_refused ELSE MAX(COALESCE(last_refused, 0), ?8) END,
       first_at = MIN(first_at, ?9)`,
  );
  for (const row of rows) {
    add.run(
      to.name,
      to.source,
      row.kind,
      row.name,
      row.runs,
      row.lastRun,
      row.refused,
      row.lastRefused,
      row.firstAt,
    );
  }
}

function dropRows(db: Database, role: UsageRole): void {
  db.query("DELETE FROM tool_usage WHERE role = ? AND source = ?").run(role.name, role.source);
}

/** Takes one project's share out of what the personal store has for a role. */
function takeRows(db: Database, from: UsageRole, rows: MoveRow[]): void {
  const take = db.query(
    `UPDATE tool_usage SET runs = MAX(0, runs - ?5), refused = MAX(0, refused - ?6)
     WHERE role = ?1 AND source = ?2 AND kind = ?3 AND name = ?4`,
  );
  for (const row of rows) {
    take.run(from.name, from.source, row.kind, row.name, row.runs, row.refused);
  }
}

/**
 * Makes the figures follow a role that was renamed or moved between the project and the
 * personal folder. The project's rows go under the new name and place. A personal role that
 * was renamed is renamed in the personal store too; one that becomes personal adds the
 * project's share there, and one that becomes the project's takes its share out again.
 * A store that is not there is left alone, and a failure changes nothing of the role itself.
 */
export function moveUsage(
  projectRoot: string,
  env: Env | undefined,
  from: UsageRole,
  to: UsageRole,
): void {
  if (from.name === to.name && from.source === to.source) return;
  let share: MoveRow[] = [];
  const project = openExisting(projectUsagePath(projectRoot), false);
  if (project) {
    try {
      project.transaction(() => {
        share = moveRows(project, from);
        addRows(project, to, share);
        dropRows(project, from);
      })();
    } catch {
      share = [];
    } finally {
      project.close();
    }
  }
  if (from.source !== "user" && to.source !== "user") return;
  // A role that becomes personal brings figures to a store that may not be there yet: no
  // daemon makes it before a personal role has run.
  const personal =
    to.source === "user" && from.source !== "user" && share.length > 0
      ? openOrMake(personalUsagePath(env))
      : openExisting(personalUsagePath(env), false);
  if (!personal) return;
  try {
    personal.transaction(() => {
      if (from.source === "user" && to.source === "user") {
        addRows(personal, to, moveRows(personal, from));
        dropRows(personal, from);
      } else if (to.source === "user") {
        addRows(personal, to, share);
      } else {
        takeRows(personal, from, share);
      }
    })();
  } catch {
    // The figures stay where they were.
  } finally {
    personal.close();
  }
}
