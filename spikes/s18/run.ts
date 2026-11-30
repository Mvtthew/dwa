// Spike S18: columns that are stacks of small fixed panes, sized by one layout string.
// Usage: bun spikes/s18/run.ts
import { layoutChecksum } from "../../src/tmux/plan.ts";

const SOCKET = "dwa-spike18";
function tmux(...args: string[]): { ok: boolean; out: string } {
  const p = Bun.spawnSync(["tmux", "-L", SOCKET, "-f", "/dev/null", ...args], {
    env: { HOME: process.env.HOME ?? "", PATH: process.env.PATH ?? "", TERM: "xterm-256color" },
  });
  return { ok: p.exitCode === 0, out: (p.stdout.toString() + p.stderr.toString()).trim() };
}
const must = (...args: string[]) => {
  const result = tmux(...args);
  if (!result.ok) throw new Error(`${args.join(" ")}: ${result.out}`);
  return result.out;
};
const W = "=s:w";
const panes = () =>
  must(
    "list-panes",
    "-t",
    W,
    "-F",
    "#{pane_title} #{pane_width}x#{pane_height}+#{pane_left}+#{pane_top}",
  );

function start(width: number, height: number) {
  tmux("kill-server");
  must(
    "new-session",
    "-d",
    "-s",
    "s",
    "-n",
    "w",
    "-x",
    String(width),
    "-y",
    String(height),
    "sleep 999",
  );
  must("set", "-g", "pane-border-status", "top");
  must("set", "-g", "pane-border-format", " #{pane_title} ");
  must("set", "-g", "remain-on-exit", "on");
}
const title = (pane: string, name: string) => must("select-pane", "-t", pane, "-T", name);
const split = (target: string, ...flags: string[]) =>
  must("split-window", "-d", ...flags, "-t", target, "-P", "-F", "#{pane_id}", "sleep 999");

type Cell = { size: number } | { size: number; dir: "h" | "v"; cells: Cell[] };
function print(cell: Cell, x: number, y: number, w: number, h: number): string {
  const base = `${w}x${h},${x},${y}`;
  if (!("dir" in cell)) return `${base},0`;
  let at = cell.dir === "h" ? x : y;
  const parts = cell.cells.map((child) => {
    const part =
      cell.dir === "h" ? print(child, at, y, child.size, h) : print(child, x, at, w, child.size);
    at += child.size + 1;
    return part;
  });
  return cell.dir === "h" ? `${base}{${parts.join(",")}}` : `${base}[${parts.join(",")}]`;
}
function apply(width: number, height: number, left: number[], right: number[]) {
  const body = height - 3;
  const centre = width - 20 - 20 - 2;
  const window: Cell = {
    size: height,
    dir: "v",
    cells: [
      { size: 2 },
      {
        size: body,
        dir: "h",
        cells: [
          { size: 20, dir: "v", cells: left.map((size) => ({ size })) },
          { size: centre },
          { size: 20, dir: "v", cells: right.map((size) => ({ size })) },
        ],
      },
    ],
  };
  const text = print(window, 0, 0, width, height);
  return tmux("select-layout", "-t", W, `${layoutChecksum(text)},${text}`);
}

// 1. The frame as dwa would build it, in a 200x50 window, then one layout string.
start(200, 50);
const left = must("display-message", "-p", "-t", W, "#{pane_id}");
title(left, "status");
const main = split(left, "-h");
title(main, "main");
const right = split(main, "-h");
title(right, "agents");
// A split puts the new pane right after its target: each one is split from the one before it.
let above = left;
for (const name of ["usage", "workflows", "runs-done", "logo"]) {
  above = split(above, "-v");
  title(above, name);
}
title(split(right, "-v"), "history");
title(split(left, "-f", "-v", "-b", "-l", "1"), "top");
console.log(`built at 200x50:\n${panes()}`);
console.log("layout 200x50:", JSON.stringify(apply(200, 50, [6, 11, 12, 7, 7], [22, 24])));
console.log(panes());

// 2. The smallest window: 60x16 leaves 13 rows, five panes of 3,3,1,1,1 and two of 9,3.
must("resize-window", "-t", W, "-x", "60", "-y", "16");
console.log("layout 60x16:", JSON.stringify(apply(60, 16, [3, 3, 1, 1, 1], [9, 3])));
console.log(panes());
console.log("back to 200x50:", JSON.stringify(apply(200, 50, [3, 3, 1, 1, 1], [9, 3])));
must("resize-window", "-t", W, "-x", "200", "-y", "50");
console.log("layout 200x50 again:", JSON.stringify(apply(200, 50, [6, 11, 2, 2, 22], [43, 3])));
console.log(panes());

// 3. Adding panes to a window that is already small (a workspace from before the change).
start(60, 16);
const l2 = must("display-message", "-p", "-t", W, "#{pane_id}");
const m2 = split(l2, "-h");
split(m2, "-h");
split(l2, "-f", "-v", "-b", "-l", "1");
must(
  "select-layout",
  "-t",
  W,
  (() => {
    const text = "60x16,0,0[60x2,0,0,0,60x13,0,3{20x13,0,3,0,18x13,21,3,0,20x13,40,3,0}]";
    return `${layoutChecksum(text)},${text}`;
  })(),
);
console.log(`old frame at 60x16:\n${panes()}`);
let count = 0;
for (;;) {
  const result = tmux("split-window", "-d", "-v", "-t", l2, "sleep 999");
  if (!result.ok) {
    console.log(`splitting the status pane again and again: ${count} splits, then "${result.out}"`);
    break;
  }
  count++;
}
// The tallest pane each time instead.
start(60, 16);
const l3 = must("display-message", "-p", "-t", W, "#{pane_id}");
const m3 = split(l3, "-h");
split(m3, "-h");
split(l3, "-f", "-v", "-b", "-l", "1");
count = 0;
for (let index = 0; index < 5; index++) {
  const tallest = must("list-panes", "-t", W, "-F", "#{pane_height} #{pane_id}")
    .split("\n")
    .map((line) => line.split(" "))
    .sort((a, b) => Number(b[0]) - Number(a[0]))[0];
  const result = tmux("split-window", "-d", "-v", "-t", tallest?.[1] ?? "", "sleep 999");
  if (!result.ok) {
    console.log(`tallest pane (${tallest?.[0]} rows): "${result.out}"`);
    break;
  }
  count++;
}
console.log(`splitting the tallest pane: ${count} of 5 splits\n${panes()}`);
// A 1-row and a 2-row pane as split targets.
for (const rows of [1, 2, 3]) {
  const target = must("list-panes", "-t", W, "-F", "#{pane_height} #{pane_id}")
    .split("\n")
    .map((line) => line.split(" "))
    .find((pair) => Number(pair[0]) === rows);
  if (!target) continue;
  const result = tmux("split-window", "-d", "-v", "-t", target[1] ?? "", "sleep 999");
  console.log(`split of a ${rows}-row pane: ${result.ok ? "ok" : result.out}`);
}
tmux("kill-server");
