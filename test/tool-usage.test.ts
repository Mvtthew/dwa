import { describe, expect, test } from "bun:test";
import {
  figures,
  neverUsed,
  type RoleUsage,
  serverFigures,
  sinceLine,
  usageHint,
  usageKey,
} from "../src/shared/tool-usage.ts";

const MINUTE = 60_000;
const now = 1_000 * MINUTE;
const row = (
  kind: "tool" | "skill",
  name: string,
  runs: number,
  lastRun: number | null,
  refused = 0,
  lastRefused: number | null = null,
) => ({ kind, name, runs, lastRun, refused, lastRefused });

const usage: RoleUsage = {
  role: "reviewer",
  source: "project",
  since: Date.UTC(2026, 11, 2),
  rows: [
    row("tool", "Bash", 412, now - 180 * MINUTE),
    row("tool", "Write", 0, null, 3, now - 2 * 1440 * MINUTE),
    row("tool", "mcp__github__list_issues", 30, now - 90 * MINUTE),
    row("tool", "mcp__github__create_issue", 7, now - 60 * MINUTE, 1, now - 5 * MINUTE),
    row("tool", "mcp__githubber__x", 99, now),
    row("skill", "code-review", 4, now - 10 * MINUTE),
    row("skill", "ship", 1, now - 20 * MINUTE, 2, now - 30 * MINUTE),
  ],
};

describe("what a call is counted under", () => {
  test("a tool by its name, a skill by the skill's, the subagent tool as one", () => {
    expect(usageKey("Bash", { command: "ls" })).toEqual({ kind: "tool", name: "Bash" });
    expect(usageKey("Skill", { skill: "/ship" })).toEqual({ kind: "skill", name: "ship" });
    expect(usageKey("Skill", { skill: "dwa:plan" })).toEqual({ kind: "skill", name: "dwa:plan" });
    expect(usageKey("Skill", {})).toEqual({ kind: "tool", name: "Skill" });
    expect(usageKey("Skill", undefined)).toEqual({ kind: "tool", name: "Skill" });
    expect(usageKey("Task", {})).toEqual({ kind: "tool", name: "Agent" });
    expect(usageKey("mcp__dwa__ask", {})).toEqual({ kind: "tool", name: "mcp__dwa__ask" });
  });
});

describe("figures", () => {
  test("one tool's, zeros for one never counted, and none without a record", () => {
    expect(figures(usage, "tool", "Bash")).toMatchObject({ runs: 412, refused: 0 });
    expect(figures(usage, "tool", "Read")).toEqual({
      runs: 0,
      lastRun: null,
      refused: 0,
      lastRefused: null,
    });
    expect(figures(undefined, "tool", "Bash").runs).toBe(0);
    // A skill and a tool of one name are two things.
    expect(figures(usage, "tool", "ship").runs).toBe(0);
  });

  test("the Skill tool is the sum of the skills", () => {
    expect(figures(usage, "tool", "Skill")).toEqual({
      runs: 5,
      lastRun: now - 10 * MINUTE,
      refused: 2,
      lastRefused: now - 30 * MINUTE,
    });
  });

  test("a server is the sum and the latest of its own tools", () => {
    expect(serverFigures(usage, "github")).toEqual({
      runs: 37,
      lastRun: now - 60 * MINUTE,
      refused: 1,
      lastRefused: now - 5 * MINUTE,
    });
    expect(serverFigures(usage, "notes").runs).toBe(0);
  });
});

describe("what a row says", () => {
  test("count and last use, never, and refusals apart", () => {
    expect(usageHint(figures(usage, "tool", "Bash"), now)).toBe("412x · 3 h ago");
    expect(usageHint(figures(usage, "tool", "Read"), now)).toBe("never");
    expect(usageHint(figures(usage, "tool", "Write"), now)).toBe("never · refused 3x, 2 d ago");
    expect(usageHint(figures(usage, "skill", "ship"), now)).toBe(
      "1x · 20 min ago · refused 2x, 30 min ago",
    );
  });

  test("how far the figures go back", () => {
    expect(sinceLine(usage)).toBe("Use by reviewer agents, recorded since 2026-12-02.");
    expect(sinceLine({ ...usage, source: "user" })).toBe(
      "Use by reviewer agents, in every project, recorded since 2026-12-02.",
    );
    expect(sinceLine({ ...usage, since: null, rows: [] })).toBe(
      "No use recorded yet for the role reviewer.",
    );
    expect(sinceLine(undefined)).toBeNull();
  });

  test("switched-on names nobody ran, only once something was recorded", () => {
    expect(neverUsed(usage, "tool", ["Bash", "Read", "Write"])).toEqual(["Read", "Write"]);
    expect(neverUsed({ ...usage, since: null, rows: [] }, "tool", ["Bash"])).toEqual([]);
    expect(neverUsed(undefined, "tool", ["Bash"])).toEqual([]);
  });
});
