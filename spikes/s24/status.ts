// Spike S24: the status line command. Appends the JSON it is given to <log> and prints a line.
// Usage (from the settings file): bun status.ts <log-file>
import { appendFileSync } from "node:fs";

const log = process.argv[2] as string;
const text = await Bun.stdin.text();
let input: unknown = text;
try {
  input = JSON.parse(text);
} catch {}
appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), input })}\n`);
console.log("spike s24");
