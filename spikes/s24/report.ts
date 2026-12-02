// Spike S24: reads the runs of the measurement and prints one row per run and the medians per
// task and mode. Usage: bun report.ts <out-dir> <bench-dir>
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [out, bench] = process.argv.slice(2) as [string, string];
const jsonl = (file: string) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

interface Run {
  tag: string;
  mode: string;
  task: string;
  ended: boolean;
  ok: boolean;
  seconds: number;
  usd: number;
  apiSeconds: number;
  requests: number;
  tokensIn: number;
  tokensOut: number;
  peak: number;
  calls: number;
  scripts: number;
  tools: string;
}

function correct(tag: string, task: string, answer: string): boolean {
  const dir = join(bench, tag);
  const test = () =>
    Bun.spawnSync(["bun", "test"], { cwd: dir, stdout: "ignore", stderr: "ignore" }).exitCode === 0;
  // The tests as the fixture wrote them are kept beside the copy (bench.sh).
  const unchanged = (path: string) =>
    Bun.spawnSync(["diff", "-rq", `${dir}.tests`, join(dir, path)], { stdout: "ignore" })
      .exitCode === 0;
  if (task === "1") {
    const expected = JSON.parse(readFileSync(`${dir}.expected.json`, "utf8")) as string[];
    const said = [...new Set(answer.match(/mod\d\d\.ts/g) ?? [])].sort();
    return JSON.stringify(said) === JSON.stringify(expected);
  }
  if (task === "2") {
    const left = Bun.spawnSync(["grep", "-rl", "formatLabel", "src", "test"], { cwd: dir });
    return left.stdout.toString().trim() === "" && test();
  }
  return unchanged("test") && test();
}

const runs: Run[] = [];
for (const file of readdirSync(out)
  .filter((name) => /^b-.*\.hooks\.jsonl$/.test(name))
  .sort()) {
  const tag = file.replace(".hooks.jsonl", "");
  const [, mode, task] = tag.match(/^b-(on|off)-t(\d)-r\d+$/) ?? [];
  if (!mode || !task) continue;
  const events = jsonl(join(out, file));
  const start = events.find((event) => event.event === "UserPromptSubmit");
  const stop = events.findLast((event) => event.event === "Stop");
  const status = jsonl(join(out, `${tag}.status.jsonl`));
  const last = status.at(-1)?.input ?? {};
  const done = events.filter(
    (event) => event.event === "PostToolUse" || event.event === "PostToolUseFailure",
  );
  const names = new Map<string, number>();
  for (const event of done) {
    const name = String(event.input.tool_name);
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  runs.push({
    tag,
    mode,
    task,
    ended: Boolean(stop),
    ok: stop ? correct(tag, task, String(stop.input.last_assistant_message ?? "")) : false,
    seconds: start && stop ? (Date.parse(stop.at) - Date.parse(start.at)) / 1000 : Number.NaN,
    usd: last.cost?.total_cost_usd ?? Number.NaN,
    apiSeconds: (last.cost?.total_api_duration_ms ?? Number.NaN) / 1000,
    requests: last.prompt_cache?.requests ?? Number.NaN,
    tokensIn: last.context_window?.total_input_tokens ?? Number.NaN,
    tokensOut: last.context_window?.total_output_tokens ?? Number.NaN,
    peak: Math.max(
      0,
      ...status.map((entry) => entry.input?.context_window?.total_input_tokens ?? 0),
    ),
    calls: done.filter((event) => event.input.tool_name !== "REPL").length,
    scripts: names.get("REPL") ?? 0,
    tools: [...names].map(([name, count]) => `${name}:${count}`).join(" "),
  });
}
const cell = (value: number, digits: number) => (Number.isNaN(value) ? "-" : value.toFixed(digits));
console.log(
  "run | ended | right | turn s | api s | requests | cost $ | tokens in | out | tool calls | scripts | tools",
);
for (const run of runs) {
  console.log(
    [
      run.tag,
      run.ended ? "yes" : "NO",
      run.ok ? "yes" : "NO",
      cell(run.seconds, 1),
      cell(run.apiSeconds, 1),
      cell(run.requests, 0),
      cell(run.usd, 4),
      cell(run.tokensIn, 0),
      cell(run.tokensOut, 0),
      run.calls,
      run.scripts,
      run.tools,
    ].join(" | "),
  );
}
console.log(
  "\nmedians: task mode | runs (right) | turn s | api s | requests | cost $ | tokens in | out | tool calls | scripts",
);
for (const task of ["1", "2", "3"]) {
  for (const mode of ["off", "on"]) {
    const group = runs.filter((run) => run.task === task && run.mode === mode && run.ended);
    if (group.length === 0) continue;
    const of = (pick: (run: Run) => number, digits: number) =>
      cell(median(group.map(pick)) ?? Number.NaN, digits);
    console.log(
      [
        `t${task} ${mode}`,
        `${group.length} (${group.filter((run) => run.ok).length})`,
        of((run) => run.seconds, 1),
        of((run) => run.apiSeconds, 1),
        of((run) => run.requests, 0),
        of((run) => run.usd, 4),
        of((run) => run.tokensIn, 0),
        of((run) => run.tokensOut, 0),
        of((run) => run.calls, 0),
        of((run) => run.scripts, 0),
      ].join(" | "),
    );
  }
}
