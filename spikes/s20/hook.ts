// Spike S20/S21: a hook that appends its event, the time and its stdin JSON to a log file.
// Usage (from the settings file): bun hook.ts <log-file> <event>
import { appendFileSync } from "node:fs";

const [log, event] = process.argv.slice(2);
const text = await Bun.stdin.text();
let input: unknown = text;
try {
  input = JSON.parse(text);
} catch {}
appendFileSync(
  log as string,
  `${JSON.stringify({ at: new Date().toISOString(), event, input })}\n`,
);
