import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/daemon/db.ts";
import {
  moveUsage,
  personalUsagePath,
  projectUsagePath,
  readRoleUsage,
  UsageDb,
} from "../src/daemon/usage-db.ts";
import type { UsageRole } from "../src/shared/tool-usage.ts";

let dir: string;
let env: Record<string, string>;
const bash = { kind: "tool" as const, name: "Bash" };
const read = { kind: "tool" as const, name: "Read" };
const mine: UsageRole = { name: "mine", source: "user" };
const rev: UsageRole = { name: "reviewer", source: "project" };

/** A project's store with counts in it, closed again as a daemon that stopped leaves it. */
function project(root: string, fill: (store: Store) => void): void {
  mkdirSync(join(root, ".dwa", "run"), { recursive: true });
  const store = new Store(projectUsagePath(root));
  fill(store);
  store.close();
}

function personal(fill: (db: UsageDb) => void): void {
  const db = new UsageDb(personalUsagePath(env));
  fill(db);
  db.close();
}

const runs = (root: string, role: UsageRole) =>
  Object.fromEntries(readRoleUsage(root, env, role).rows.map((row) => [row.name, row.runs]));
/** What this project's own store has, whatever the role's place. */
const share = (root: string, role: UsageRole) => {
  const store = new Store(projectUsagePath(root));
  const rows = store.roleUsage(role).rows;
  store.close();
  return Object.fromEntries(rows.map((row) => [row.name, row.runs]));
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dwa-usage-"));
  env = { XDG_CONFIG_HOME: join(dir, "home") };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the personal store", () => {
  test("two daemons count into one file", () => {
    const one = new UsageDb(personalUsagePath(env));
    const two = new UsageDb(personalUsagePath(env));
    one.add(mine, bash, "run", 100);
    two.add(mine, bash, "run", 300);
    one.add(mine, bash, "refused", 200);
    expect(two.read(mine)).toEqual({
      role: "mine",
      source: "user",
      since: 100,
      rows: [{ kind: "tool", name: "Bash", runs: 2, lastRun: 300, refused: 1, lastRefused: 200 }],
    });
    one.close();
    two.close();
  });

  test("a write that fails is made with the next one, and nothing throws", () => {
    const blocked = join(dir, "file");
    Bun.write(blocked, "not a folder");
    const logged: string[] = [];
    const db = new UsageDb(join(blocked, "usage.sqlite"), (message) => logged.push(message));
    expect(() => db.add(mine, bash, "run", 1)).not.toThrow();
    expect(db.read(mine).rows).toEqual([]);
    expect(logged).toHaveLength(1);
    db.add(mine, bash, "run", 2);
    expect(logged).toHaveLength(1);
  });
});

describe("reading without a daemon", () => {
  test("nothing to read is no figures", () => {
    expect(readRoleUsage(dir, env, rev)).toEqual({
      role: "reviewer",
      source: "project",
      since: null,
      rows: [],
    });
    expect(readRoleUsage(dir, env, mine).rows).toEqual([]);
  });

  test("a project role from the project's store, a personal one from the personal store", () => {
    project(dir, (store) => {
      store.addUsage(rev, bash, "run", 10);
      store.addUsage(mine, bash, "run", 10);
    });
    personal((db) => {
      db.add(mine, bash, "run", 10);
      db.add(mine, bash, "run", 20);
    });
    expect(runs(dir, rev)).toEqual({ Bash: 1 });
    expect(runs(dir, mine)).toEqual({ Bash: 2 });
  });
});

describe("figures follow a role", () => {
  test("a rename in the project, onto what the new name already has", () => {
    project(dir, (store) => {
      store.addUsage(rev, bash, "run", 10);
      store.addUsage(rev, read, "refused", 30);
      store.addUsage({ name: "critic", source: "project" }, bash, "run", 20);
    });
    moveUsage(dir, env, rev, { name: "critic", source: "project" });
    expect(readRoleUsage(dir, env, rev).rows).toEqual([]);
    expect(readRoleUsage(dir, env, { name: "critic", source: "project" }).rows).toEqual([
      { kind: "tool", name: "Bash", runs: 2, lastRun: 20, refused: 0, lastRefused: null },
      { kind: "tool", name: "Read", runs: 0, lastRun: null, refused: 1, lastRefused: 30 },
    ]);
  });

  test("a personal role's rename takes every project's figures along", () => {
    project(dir, (store) => store.addUsage(mine, bash, "run", 10));
    personal((db) => {
      db.add(mine, bash, "run", 10);
      db.add(mine, bash, "run", 20);
    });
    const renamed: UsageRole = { name: "ours", source: "user" };
    moveUsage(dir, env, mine, renamed);
    expect(runs(dir, renamed)).toEqual({ Bash: 2 });
    expect(runs(dir, mine)).toEqual({});
    expect(share(dir, renamed)).toEqual({ Bash: 1 });
  });

  test("to the personal folder and back: the project's share is added, then taken out", () => {
    project(dir, (store) => {
      store.addUsage(rev, bash, "run", 10);
      store.addUsage(rev, bash, "run", 20);
    });
    const moved: UsageRole = { name: "reviewer", source: "user" };
    // Another project already ran a personal role of this name.
    personal((db) => db.add(moved, bash, "run", 5));
    moveUsage(dir, env, rev, moved);
    expect(runs(dir, moved)).toEqual({ Bash: 3 });
    expect(share(dir, moved)).toEqual({ Bash: 2 });
    moveUsage(dir, env, moved, rev);
    expect(runs(dir, rev)).toEqual({ Bash: 2 });
    expect(runs(dir, moved)).toEqual({ Bash: 1 });
  });

  test("the first personal role of all makes the personal store", () => {
    project(dir, (store) => store.addUsage(rev, bash, "run", 10));
    const moved: UsageRole = { name: "reviewer", source: "user" };
    moveUsage(dir, env, rev, moved);
    expect(runs(dir, moved)).toEqual({ Bash: 1 });
    expect(readRoleUsage(dir, env, moved).since).toBe(10);
  });

  test("no store is no error", () => {
    expect(() => moveUsage(dir, env, rev, { name: "x", source: "user" })).not.toThrow();
  });
});
