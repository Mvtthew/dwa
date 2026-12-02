// Spike S24: one line per hook event of a log: time, event, tool, the call's id and what the
// hook answered. Usage: bun events.ts <tag>.hooks.jsonl [from-line]
const [file, from] = process.argv.slice(2) as [string, string | undefined];
const lines = (await Bun.file(file).text())
  .trim()
  .split("\n")
  .slice(Number(from ?? 0));
for (const line of lines) {
  const { at, event, said, input } = JSON.parse(line);
  const keys = Object.keys(input).filter(
    (key) => !["session_id", "transcript_path", "cwd", "hook_event_name"].includes(key),
  );
  console.log(
    [
      at.slice(11, 23),
      event.padEnd(18),
      String(input.tool_name ?? "").padEnd(14),
      String(input.tool_use_id ?? "").padEnd(34),
      said ? "ANSWERED" : "",
      keys.join(","),
    ].join(" "),
  );
}
