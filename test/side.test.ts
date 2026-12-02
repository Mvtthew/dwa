import { describe, expect, test } from "bun:test";
import { LOGO_ROWS, NO_WANTS, type SideWants, sideHeights } from "../src/shared/side.ts";

const sum = (rows: number[]) => rows.reduce((all, row) => all + row, 0);
/** Side columns with a lot to show. */
const FULL: SideWants = { status: 9, usage: 9, runs: 6, runsDone: 4, history: 30 };
const heights = (bodyHeight: number, wants: SideWants) => {
  const made = sideHeights(bodyHeight, wants);
  if (!made) throw new Error(`no heights for ${bodyHeight} rows`);
  return made;
};

describe("the rows of the side columns", () => {
  test("every pane gets what it wants and the logo's pane the rows nobody wants", () => {
    expect(heights(47, NO_WANTS)).toEqual({ left: [5, 7, 1, 1, 29], right: [45, 1] });
    expect(heights(47, { ...FULL, history: 12 })).toEqual({
      left: [9, 9, 6, 4, 15],
      right: [34, 12],
    });
    // Exactly enough: the logo's pane has its own rows and no more.
    const exact = sum([9, 9, 6, 4, LOGO_ROWS]) + 4;
    expect(heights(exact, FULL).left).toEqual([9, 9, 6, 4, LOGO_ROWS]);
    expect(heights(exact + 3, FULL).left).toEqual([9, 9, 6, 4, LOGO_ROWS + 3]);
  });

  test("the rows of a column and its borders are the body's, whatever is wanted", () => {
    const wants: SideWants[] = [
      NO_WANTS,
      FULL,
      { status: 5, usage: 7, runs: 40, runsDone: 1, history: 1 },
      { status: 30, usage: 9, runs: 1, runsDone: 25, history: 200 },
      { status: 0, usage: 0, runs: 0, runsDone: 0, history: 0 },
      { status: 5.4, usage: 7.5, runs: 2.2, runsDone: 1, history: 3.6 },
    ];
    for (let bodyHeight = 9; bodyHeight <= 130; bodyHeight++) {
      for (const want of wants) {
        const { left, right } = heights(bodyHeight, want);
        expect(left).toHaveLength(5);
        expect(sum(left) + 4).toBe(bodyHeight);
        expect(sum(right) + 1).toBe(bodyHeight);
        for (const rows of [...left, ...right]) {
          expect(Number.isInteger(rows)).toBe(true);
          expect(rows).toBeGreaterThanOrEqual(1);
        }
        // No pane has more than it asked for, the logo's apart.
        const asked = [want.status, want.usage, want.runs, want.runsDone];
        left.slice(0, 4).forEach((rows, index) => {
          expect(rows).toBeLessThanOrEqual(Math.max(1, Math.round(asked[index] ?? 1)));
        });
      }
    }
  });

  test("a short column takes the rows in order: ended runs, logo, runs, usage, status", () => {
    const want: SideWants = { status: 6, usage: 8, runs: 5, runsDone: 4, history: 1 };
    const full = sum([6, 8, 5, 4, LOGO_ROWS]) + 4;
    const left = (short: number) => heights(full - short, want).left;
    expect(left(0)).toEqual([6, 8, 5, 4, 7]);
    // The ended runs first, down to their title and one run.
    expect(left(1)).toEqual([6, 8, 5, 3, 7]);
    expect(left(2)).toEqual([6, 8, 5, 2, 7]);
    // Then the logo's pane, down to one row.
    expect(left(3)).toEqual([6, 8, 5, 2, 6]);
    expect(left(8)).toEqual([6, 8, 5, 2, 1]);
    // Then the runs down to two rows, the ended runs to one, the runs to one.
    expect(left(9)).toEqual([6, 8, 4, 2, 1]);
    expect(left(11)).toEqual([6, 8, 2, 2, 1]);
    expect(left(12)).toEqual([6, 8, 2, 1, 1]);
    expect(left(13)).toEqual([6, 8, 1, 1, 1]);
    // Then the meters, and the status pane last.
    expect(left(14)).toEqual([6, 7, 1, 1, 1]);
    expect(left(20)).toEqual([6, 1, 1, 1, 1]);
    expect(left(21)).toEqual([5, 1, 1, 1, 1]);
    expect(left(25)).toEqual([1, 1, 1, 1, 1]);
    expect(sideHeights(full - 26, want)).toBeNull();
  });

  test("the history has at most half of its column", () => {
    expect(heights(47, { ...NO_WANTS, history: 10 }).right).toEqual([36, 10]);
    expect(heights(47, { ...NO_WANTS, history: 23 }).right).toEqual([23, 23]);
    expect(heights(47, { ...NO_WANTS, history: 24 }).right).toEqual([23, 23]);
    expect(heights(47, { ...NO_WANTS, history: 500 }).right).toEqual([23, 23]);
    expect(heights(48, { ...NO_WANTS, history: 500 }).right).toEqual([24, 23]);
    for (let bodyHeight = 9; bodyHeight <= 130; bodyHeight++) {
      const [agents, history] = heights(bodyHeight, FULL).right;
      expect(history).toBeLessThanOrEqual(agents);
    }
  });

  test("a body too low for five panes and their borders has none", () => {
    expect(sideHeights(8, NO_WANTS)).toBeNull();
    expect(sideHeights(9, NO_WANTS)).toEqual({ left: [1, 1, 1, 1, 1], right: [7, 1] });
  });
});
