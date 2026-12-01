// Spike S20: the pipe-pane sink. Appends the pane's raw output to <raw> and one line per chunk
// ({at, off, len}) to <raw>.idx, so a byte offset can be given a time.
import { appendFileSync } from "node:fs";

const raw = process.argv[2] as string;
let off = 0;
for await (const chunk of Bun.stdin.stream()) {
  appendFileSync(raw, chunk);
  appendFileSync(
    `${raw}.idx`,
    `${JSON.stringify({ at: new Date().toISOString(), off, len: chunk.length })}\n`,
  );
  off += chunk.length;
}
