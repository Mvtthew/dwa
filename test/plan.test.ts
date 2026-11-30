import { describe, expect, test } from "bun:test";
import {
  DEFAULT_LAYOUT,
  type LayoutPanes,
  type LayoutPlan,
  LOGO_ROWS,
  layoutChecksum,
  layoutString,
  leftPanes,
  NO_WANTS,
  type PlanInput,
  paneOrder,
  planLayout,
  type SideWants,
  sideHeights,
} from "../src/tmux/plan.ts";

const PANES: LayoutPanes = {
  top: "%4",
  left: "%0",
  usage: "%13",
  runs: "%14",
  runsDone: "%15",
  logo: "%16",
  main: "%1",
  right: "%2",
  history: "%17",
};
const input = (over: Partial<PlanInput>): PlanInput => ({
  width: 200,
  height: 50,
  sizes: DEFAULT_LAYOUT,
  feed: true,
  shell: false,
  agents: [],
  ...over,
});
const plan = (over: Partial<PlanInput>): LayoutPlan => {
  const made = planLayout(input(over));
  if (!made) throw new Error("no plan");
  return made;
};
const panesFor = (over: Partial<PlanInput>): LayoutPanes => ({
  ...PANES,
  ...(over.feed === false ? {} : { feed: "%3" }),
  ...(over.shell ? { shell: "%9" } : {}),
});

interface Parsed {
  width: number;
  height: number;
  x: number;
  y: number;
  dir?: "h" | "v";
  pane?: string;
  cells: Parsed[];
}

/** Reads a layout string back, so a test can check it the way tmux would. */
function parse(text: string): Parsed {
  let at = 0;
  const cell = (): Parsed => {
    const match = /^(\d+)x(\d+),(\d+),(\d+)/.exec(text.slice(at));
    if (!match) throw new Error(`bad cell at ${at}`);
    at += match[0].length;
    const [width, height, x, y] = match.slice(1).map(Number) as [number, number, number, number];
    const open = text[at];
    if (open === "{" || open === "[") {
      at++;
      const cells = [cell()];
      while (text[at] === ",") {
        at++;
        cells.push(cell());
      }
      at++;
      return { width, height, x, y, dir: open === "{" ? "h" : "v", cells };
    }
    const id = /^,(\d+)/.exec(text.slice(at));
    if (!id) throw new Error(`no pane at ${at}`);
    at += id[0].length;
    return { width, height, x, y, pane: `%${id[1]}`, cells: [] };
  };
  const root = cell();
  if (at !== text.length) throw new Error("text after the layout");
  return root;
}

/** Every container is filled exactly by its cells and the border between each two. */
function check(cell: Parsed): string[] {
  if (cell.pane) {
    expect(cell.width).toBeGreaterThanOrEqual(1);
    expect(cell.height).toBeGreaterThanOrEqual(1);
    return [cell.pane];
  }
  let at = cell.dir === "h" ? cell.x : cell.y;
  for (const child of cell.cells) {
    expect(child.dir).not.toBe(cell.dir);
    if (cell.dir === "h") {
      expect([child.x, child.y, child.height]).toEqual([at, cell.y, cell.height]);
      at += child.width + 1;
    } else {
      expect([child.x, child.y, child.width]).toEqual([cell.x, at, cell.width]);
      at += child.height + 1;
    }
  }
  expect(at - 1).toBe(cell.dir === "h" ? cell.x + cell.width : cell.y + cell.height);
  expect(cell.cells.length).toBeGreaterThan(1);
  return cell.cells.flatMap(check);
}

const body = (text: string) => text.slice(text.indexOf(",") + 1);
const sum = (rows: number[]) => rows.reduce((all, row) => all + row, 0);
/** Side panes with a lot to show. */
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

  test("the smallest window still has a plan, with every side pane in it", () => {
    for (const side of [undefined, NO_WANTS, FULL]) {
      const made = plan({ width: 60, height: 16, side });
      expect(made.bodyHeight).toBe(13);
      expect(sum(made.leftRows) + 4).toBe(13);
      expect(sum(made.rightRows) + 1).toBe(13);
      expect(Math.min(...made.leftRows, ...made.rightRows)).toBeGreaterThanOrEqual(1);
      const panes = panesFor({});
      expect(check(parse(body(layoutString(made, panes))))).toEqual(paneOrder(panes, []));
    }
    expect(plan({ width: 60, height: 16 }).leftRows).toEqual([5, 1, 1, 1, 1]);
  });

  test("the plan carries what the side panes want into the layout", () => {
    const made = plan({ side: { ...FULL, history: 12 } });
    expect(made).toMatchObject({ leftRows: [9, 9, 6, 4, 15], rightRows: [34, 12] });
    expect(plan({})).toMatchObject({ leftRows: [5, 7, 1, 1, 29], rightRows: [45, 1] });
    expect(body(layoutString(made, panesFor({})))).toContain(
      "{30x47,0,3[30x9,0,3,0,30x9,0,13,13,30x6,0,23,14,30x4,0,30,15,30x15,0,35,16],",
    );
  });
});

describe("the layout plan", () => {
  test("a 200-column window keeps today's sizes, with one agent under main", () => {
    const made = plan({ agents: ["%5"] });
    expect(made).toMatchObject({
      mode: "narrow",
      status: 30,
      agentsList: 34,
      feed: 40,
      main: 93,
      capacity: 1,
      bodyHeight: 47,
      mainHeight: 27,
      under: [{ pane: "%5", height: 19 }],
    });
  });

  test("the side columns grow with the window, up to their cap", () => {
    expect(plan({ width: 240 })).toMatchObject({ status: 36, agentsList: 41, feed: 48 });
    expect(plan({ width: 280 })).toMatchObject({ status: 42, agentsList: 48, feed: 56 });
    expect(plan({ width: 600 })).toMatchObject({ status: 42, agentsList: 48, feed: 56 });
    const fixed = { ...DEFAULT_LAYOUT, sideScaleMax: 100 };
    expect(plan({ width: 600, sizes: fixed })).toMatchObject({ status: 30, agentsList: 34 });
  });

  test("agents go right of main once a column fits beside it", () => {
    expect(plan({ width: 309, agents: ["%5"] }).mode).toBe("narrow");
    const wide = plan({ width: 310, agents: ["%5"] });
    expect(wide).toMatchObject({ mode: "wide", centre: 161, capacity: 2 });
    expect(wide.columns).toEqual([{ width: 70, panes: ["%5"], heights: [47] }]);
    expect(wide.main).toBe(90);
    // Without the feed there is room sooner.
    expect(plan({ width: 239, feed: false }).mode).toBe("narrow");
    expect(plan({ width: 240, feed: false }).mode).toBe("wide");
  });

  test("main and the columns share the width; main keeps its minimum", () => {
    const one = plan({ width: 400, height: 70, agents: ["%5"] });
    expect([one.main, one.columns.map((column) => column.width)]).toEqual([125, [125]]);
    const two = plan({ width: 400, height: 70, agents: ["%5", "%6", "%7"] });
    expect(two.capacity).toBe(4);
    expect([two.main, two.columns.map((column) => column.width)]).toEqual([91, [79, 79]]);
    expect(two.columns.map((column) => column.panes)).toEqual([["%5", "%6"], ["%7"]]);
    expect(two.columns.map((column) => column.heights)).toEqual([[33, 33], [67]]);
    // Only as many columns as the agents need.
    expect(plan({ width: 500, height: 70, agents: ["%5", "%6"] }).columns).toHaveLength(1);
    expect(plan({ width: 500, height: 70 }).capacity).toBe(6);
  });

  test("a low window shows one agent per column", () => {
    const low = plan({ width: 400, height: 19, agents: ["%5", "%6"] });
    expect(low.capacity).toBe(2);
    expect(low.columns.map((column) => column.panes)).toEqual([["%5"], ["%6"]]);
  });

  test("the shell takes a row under main and the agents", () => {
    const wide = plan({ width: 420, height: 70, shell: true, agents: ["%5", "%6"] });
    expect(wide).toMatchObject({ shellHeight: 15, upperHeight: 51, mainHeight: 51 });
    expect(wide.columns[0]?.heights).toEqual([25, 25]);
    const narrow = plan({ shell: true, agents: ["%5"] });
    expect(narrow).toMatchObject({ shellHeight: 12, upperHeight: 34, mainHeight: 19 });
    expect(narrow.under).toEqual([{ pane: "%5", height: 14 }]);
    expect(plan({ height: 20, shell: true }).shellHeight).toBe(6);
  });

  test("more agents than there is room for are still placed", () => {
    const narrow = plan({ agents: ["%5", "%6"] });
    expect(narrow.capacity).toBe(1);
    expect(narrow.under.map((agent) => agent.pane)).toEqual(["%5", "%6"]);
    const wide = plan({ width: 310, height: 70, agents: ["%5", "%6", "%7"] });
    expect(wide.capacity).toBe(2);
    expect(wide.columns.map((column) => column.panes)).toEqual([["%5", "%6", "%7"]]);
  });

  test("a window too small to plan gets none", () => {
    expect(planLayout(input({ width: 59 }))).toBeNull();
    expect(planLayout(input({ height: 15 }))).toBeNull();
    expect(
      planLayout(input({ width: 60, height: 16, shell: true, agents: ["%5"] })),
    ).not.toBeNull();
  });
});

describe("the layout string", () => {
  test("the checksum is tmux's", () => {
    // Strings tmux 3.8 took in spike S13.
    for (const text of [
      "61ab,100x30,0,0{30x30,0,0,0,69x30,31,0,1}",
      "3067,200x50,0,0[200x2,0,0,4,200x47,0,3{30x47,0,3,0,93x47,31,3[93x20,31,3,1,93x14,31,24,8,93x11,31,39,9],34x47,125,3,2,40x47,160,3,3}]",
    ]) {
      expect(layoutChecksum(body(text))).toBe(text.slice(0, 4));
    }
  });

  test("the wide layout of the spike comes out character for character", () => {
    // The centre is S13's; the side columns are the stacks of S18.
    const sizes = { ...DEFAULT_LAYOUT, mainMinWidth: 100, agentMinWidth: 80 };
    const over = { width: 420, height: 70, sizes, shell: true, agents: ["%5", "%6", "%7", "%8"] };
    expect(layoutString(plan(over), panesFor(over))).toBe(
      "1818,420x70,0,0[420x2,0,0,4,420x67,0,3{42x67,0,3[42x5,0,3,0,42x7,0,9,13,42x1,0,17,14,42x1,0,19,15,42x49,0,21,16],271x67,43,3[271x51,43,3{101x51,43,3,1,84x51,145,3[84x25,145,3,5,84x25,145,29,6],84x51,230,3[84x25,230,3,7,84x25,230,29,8]},271x15,43,55,9],48x67,315,3[48x65,315,3,2,48x1,315,69,17],56x67,364,3,3}]",
    );
  });

  test("without a shell, main and the columns stand straight in the row", () => {
    const over = { width: 400, height: 70, agents: ["%8"] };
    expect(layoutString(plan(over), panesFor(over))).toBe(
      "6928,400x70,0,0[400x2,0,0,4,400x67,0,3{42x67,0,3[42x5,0,3,0,42x7,0,9,13,42x1,0,17,14,42x1,0,19,15,42x49,0,21,16],125x67,43,3,1,125x67,169,3,8,48x67,295,3[48x65,295,3,2,48x1,295,69,17],56x67,344,3,3}]",
    );
  });

  test("main alone is a plain cell", () => {
    const over = { feed: false };
    expect(body(layoutString(plan(over), panesFor(over)))).toBe(
      "200x50,0,0[200x2,0,0,4,200x47,0,3{30x47,0,3[30x5,0,3,0,30x7,0,9,13,30x1,0,17,14,30x1,0,19,15,30x29,0,21,16],134x47,31,3,1,34x47,166,3[34x45,166,3,2,34x1,166,49,17]}]",
    );
  });

  test("every size fills its window, with the panes in the order tmux needs", () => {
    const agents = ["%5", "%6", "%7", "%8", "%10", "%11", "%12"];
    for (let width = 60; width <= 620; width += 7) {
      for (let height = 16; height <= 120; height += 13) {
        for (const feed of [true, false]) {
          for (const shell of [true, false]) {
            for (const count of [0, 1, 2, 4, 7]) {
              // What the side panes want changes with the window too: little, or a lot.
              const side = (width + height) % 2 === 0 ? undefined : FULL;
              const over = { width, height, feed, shell, agents: agents.slice(0, count), side };
              const made = planLayout(input(over));
              if (!made) continue;
              const shown = Math.min(count, made.capacity);
              const fitted = plan({ ...over, agents: agents.slice(0, shown) });
              const panes = panesFor(over);
              const root = parse(body(layoutString(fitted, panes)));
              expect([root.width, root.height]).toEqual([width, height]);
              expect(check(root)).toEqual(paneOrder(panes, agents.slice(0, shown)));
              // The side columns are stacks: five panes at the left, two at the right.
              const columns = root.cells[1]?.cells ?? [];
              const [left, right] = [
                columns[0],
                columns[feed ? columns.length - 2 : columns.length - 1],
              ];
              expect(left?.dir).toBe("v");
              expect(left?.cells.map((cell) => cell.pane)).toEqual(leftPanes(panes));
              expect(left?.cells.map((cell) => cell.height)).toEqual(fitted.leftRows);
              expect(right?.dir).toBe("v");
              expect(right?.cells.map((cell) => cell.pane)).toEqual([panes.right, panes.history]);
              expect(right?.cells.map((cell) => cell.height)).toEqual(fitted.rightRows);
              if (fitted.mode === "wide" && shown > 0) {
                expect(fitted.main).toBeGreaterThanOrEqual(DEFAULT_LAYOUT.mainMinWidth);
                for (const column of fitted.columns) {
                  expect(column.width).toBeGreaterThanOrEqual(DEFAULT_LAYOUT.agentMinWidth);
                }
              }
            }
          }
        }
      }
    }
  });

  test("too many agents still give a layout tmux can take", () => {
    for (const over of [
      { agents: ["%5", "%6", "%7"], shell: true },
      { width: 310, height: 40, agents: ["%5", "%6", "%7", "%8"] },
    ]) {
      const panes = panesFor(over);
      const root = parse(body(layoutString(plan(over), panes)));
      expect(check(root)).toEqual(paneOrder(panes, over.agents));
    }
  });
});
