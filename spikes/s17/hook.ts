// Spike S17: a hook command that records its input in out/hooks.jsonl and prints nothing.
// Usage (from the generated settings): bun hook.ts <tag>
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const input = JSON.parse(await Bun.stdin.text());
appendFileSync(
  join(import.meta.dir, "..", "out", "s17", "hooks.jsonl"),
  `${JSON.stringify({ at: new Date().toISOString(), tag: process.argv[2] ?? "", input })}\n`,
);
