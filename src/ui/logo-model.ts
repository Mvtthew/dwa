import type { LogoSettings } from "../shared/protocol.ts";
import type { Seg } from "./model.ts";

/**
 * How the logo moves, from how fast the workspace is spending: still, a slow fade, a band
 * crossing it, a faster band in colour, two bands crossing with sparks above them.
 */
export type LogoLevel = 0 | 1 | 2 | 3 | 4;

export const LOGO_LEVELS: readonly { name: string; fps: number }[] = [
  { name: "still", fps: 0 },
  { name: "breathe", fps: 4 },
  { name: "sweep", fps: 8 },
  { name: "hot sweep", fps: 12 },
  { name: "blaze", fps: 15 },
];

/**
 * The level for a rate in dollars a minute. Nothing moves while no session is working, whatever
 * was spent in the last minute, nor when the animation is switched off; a working session below
 * the first rate is the slow fade.
 */
export function logoLevel(perMinute: number, working: boolean, settings: LogoSettings): LogoLevel {
  if (!working || !settings.animate) return 0;
  const [sweep = Infinity, hot = Infinity, blaze = Infinity] = settings.rates;
  if (perMinute >= blaze) return 4;
  if (perMinute >= hot) return 3;
  if (perMinute >= sweep) return 2;
  return 1;
}

/** How a column of the logo is drawn at one moment. */
type Look = "dim" | "plain" | "bold" | "hot" | "head";

const SEG: Record<Look, Omit<Seg, "text">> = {
  dim: { dim: true },
  plain: {},
  bold: { bold: true },
  hot: { tone: "attention", bold: true },
  head: { tone: "bad", bold: true },
};

/** The slow fade, a tick each: dim, then plain, then bold, and back. Three seconds at its speed. */
const BREATH: readonly Look[] = [
  "dim",
  "dim",
  "dim",
  "dim",
  "plain",
  "plain",
  "bold",
  "bold",
  "bold",
  "bold",
  "plain",
  "plain",
];

/** Columns of a band, and ticks it stays away after it has crossed. */
const BAND = 3;
const PAUSE = 8;
/** Columns behind the hot band that have not gone dim again yet. */
const WAKE = 4;
const SPARKS = [".", "*", "'"] as const;

/** A number from two others that looks random and is the same every time. */
function mix(a: number, b: number): number {
  let x = (a * 374761393 + b * 668265263) | 0;
  x = (x ^ (x >>> 13)) * 1274126177;
  return (x ^ (x >>> 16)) >>> 0;
}

/** The look of each column of a logo `width` columns wide, at a tick of a level. */
function looks(level: LogoLevel, tick: number, width: number): Look[] {
  const all = (look: Look) => Array<Look>(width).fill(look);
  if (level === 0) return all("bold");
  if (level === 1) return all(BREATH[tick % BREATH.length] ?? "plain");
  const span = width + BAND + PAUSE;
  if (level === 2) {
    const head = (tick % span) - 1;
    return all("dim").map((look, col) => (col <= head && col > head - BAND ? "bold" : look));
  }
  if (level === 3) {
    // Half as many ticks for a crossing, at a higher speed of ticks.
    const head = (Math.floor(tick * 1.5) % span) - 1;
    return all("dim").map((look, col) =>
      col <= head && col > head - BAND
        ? "hot"
        : col <= head - BAND && col > head - BAND - WAKE
          ? "plain"
          : look,
    );
  }
  // Two bands, one from each side, each with its first column in red.
  const cross = width + BAND;
  const right = (tick % cross) - 1;
  const left = width - 1 - right;
  return all("plain").map((look, col) => {
    if (col === right || col === left) return "head";
    if ((col < right && col > right - BAND) || (col > left && col < left + BAND)) return "hot";
    return look;
  });
}

/** Joins neighbouring columns of the same look into pieces. */
function pieces(text: string, by: Look[]): Seg[] {
  const segs: Seg[] = [];
  let from = 0;
  for (let col = 1; col <= text.length; col++) {
    if (col < text.length && by[col] === by[from]) continue;
    segs.push({ text: text.slice(from, col), ...SEG[by[from] ?? "plain"] });
    from = col;
  }
  return segs;
}

/**
 * The row above the logo: empty, except at the highest level, where sparks rise from it. Each
 * spark stays three ticks, as a dot, a star and a tick mark.
 */
export function sparkRow(level: LogoLevel, tick: number, width: number): Seg[] {
  if (level < 4) return [];
  const segs: Seg[] = [];
  let gap = "";
  for (let col = 0; col < width; col++) {
    // A spark is born in a column about once in twenty-four ticks, at a tick of its own.
    const born = (mix(col, 7) % 24) + 24 * Math.floor(tick / 24);
    const age = tick - born;
    const lit = age >= 0 && age < SPARKS.length && mix(col, Math.floor(tick / 24)) % 3 === 0;
    if (!lit) {
      gap += " ";
      continue;
    }
    if (gap) segs.push({ text: gap });
    gap = "";
    segs.push({ text: SPARKS[age] ?? ".", tone: age === 0 ? "bad" : "attention" });
  }
  return segs;
}

/** The logo's rows at a tick of a level, as pieces with how each is shown. */
export function logoFrame(level: LogoLevel, tick: number, logo: readonly string[]): Seg[][] {
  const width = Math.max(0, ...logo.map((row) => row.length));
  const by = looks(level, tick, width);
  return logo.map((row) => pieces(row, by));
}
