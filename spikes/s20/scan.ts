// Spike S20: lists what a raw capture holds of notification output: tmux passthrough (DCS
// "tmux;"), other DCS, every OSC by number, and each BEL that does not end an OSC, with the
// byte offset and the time of the chunk it came in. Usage: bun scan.ts <raw> [--all]
// Without --all the OSC numbers of ordinary drawing (0, 1, 2 titles, 8 links, 10-12 colours) are only counted.
import { existsSync, readFileSync } from "node:fs";

const raw = process.argv[2] as string;
const all = process.argv.includes("--all");
const b = readFileSync(raw);
const idx: { at: string; off: number; len: number }[] = existsSync(`${raw}.idx`)
  ? readFileSync(`${raw}.idx`, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
  : [];
const at = (off: number) => idx.findLast((c) => c.off <= off)?.at ?? "?";
const show = (from: number, to: number) =>
  [...b.subarray(from, Math.min(to, from + 160))]
    .map((c) =>
      c === 0x1b
        ? "\\e"
        : c === 7
          ? "\\a"
          : c < 32 || c > 126
            ? `\\x${c.toString(16).padStart(2, "0")}`
            : String.fromCharCode(c),
    )
    .join("");
const ESC = 0x1b;
const counts: Record<string, number> = {};
const quiet = new Set(["0", "1", "2", "8", "10", "11", "12", "110", "111", "112"]);
let i = 0;
while (i < b.length) {
  const c = b[i];
  if (c === ESC && b[i + 1] === 0x5d) {
    // OSC, ended by BEL or ESC \
    let j = i + 2;
    while (j < b.length && b[j] !== 7 && !(b[j] === ESC && b[j + 1] === 0x5c)) j++;
    const num = show(i + 2, j).split(";")[0] ?? "";
    counts[`OSC ${num}`] = (counts[`OSC ${num}`] ?? 0) + 1;
    if (all || !quiet.has(num))
      console.log(`${at(i)} @${i} OSC ${show(i, j + (b[j] === 7 ? 1 : 2))}`);
    i = j + (b[j] === 7 ? 1 : 2);
  } else if (c === ESC && b[i + 1] === 0x50) {
    // DCS; inside "tmux;" an ESC is doubled, so ESC \ ends it only when the ESC stands alone
    let j = i + 2;
    while (j < b.length) {
      if (b[j] === ESC && b[j + 1] === ESC) j += 2;
      else if (b[j] === ESC && b[j + 1] === 0x5c) break;
      else j++;
    }
    const kind = show(i + 2, i + 7) === "tmux;" ? "DCS tmux;" : "DCS other";
    counts[kind] = (counts[kind] ?? 0) + 1;
    if (all || kind === "DCS tmux;") console.log(`${at(i)} @${i} ${kind} ${show(i, j + 2)}`);
    i = j + 2;
  } else if (c === 7) {
    counts["bare BEL"] = (counts["bare BEL"] ?? 0) + 1;
    console.log(`${at(i)} @${i} bare BEL, after: ${show(Math.max(0, i - 24), i)}`);
    i++;
  } else i++;
}
console.log(`${raw}: ${b.length} bytes`, JSON.stringify(counts));
