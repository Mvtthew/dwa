// Spike S17: prints out/hooks.jsonl one line per hook call. Usage: bun events.ts [tag] [skip-lines]
import { join } from "node:path";

const [tag, skip] = process.argv.slice(2);
const lines = (await Bun.file(join(import.meta.dir, "..", "out", "s17", "hooks.jsonl")).text())
  .trim()
  .split("\n");
for (const l of lines.slice(Number(skip ?? 0))) {
  const j = JSON.parse(l);
  if (tag && j.tag !== tag) continue;
  const i = j.input;
  const what = i.tool_input ?? i.message ?? i.reason ?? "";
  const extra = i.tool_response
    ? ` -> ${JSON.stringify(i.tool_response).slice(0, 160)}`
    : i.error
      ? ` !! ${String(i.error).slice(0, 300)}`
      : "";
  console.log(
    j.at.slice(11, 19),
    j.tag,
    i.hook_event_name,
    i.permission_mode ?? "",
    i.tool_name ?? "",
    (i.tool_use_id ?? "").slice(-6),
    JSON.stringify(what).slice(0, 220) + extra,
  );
}
