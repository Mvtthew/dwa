import { describe, expect, test } from "bun:test";
import { addSample, perMinute, RATE_WINDOW_MS, type RateSample } from "../src/shared/rate.ts";

/** Samples a second apart from `start`, the total growing by `step` each time. */
function steady(seconds: number, step: number, start = 0): RateSample[] {
  let samples: RateSample[] = [];
  for (let index = 0; index <= seconds; index++) {
    samples = addSample(samples, start + index * 1000, index * step);
  }
  return samples;
}

describe("the rate of spending", () => {
  test("nothing is known from fewer than two samples", () => {
    expect(perMinute([], 1000)).toBe(0);
    expect(perMinute(addSample([], 1000, 5), 1000)).toBe(0);
  });

  test("a steady cent a second is sixty cents a minute", () => {
    const samples = steady(120, 0.01);
    expect(perMinute(samples, 120_000)).toBeCloseTo(0.6, 5);
  });

  test("only one sample from before the window is kept", () => {
    const samples = steady(300, 0.01);
    expect(samples.length).toBeLessThanOrEqual(RATE_WINDOW_MS / 1000 + 1);
    expect(samples[0]?.at).toBe(300_000 - RATE_WINDOW_MS);
  });

  test("a first amount seconds after the start does not read as a high rate", () => {
    const samples = addSample(addSample([], 0, 0), 2000, 0.1);
    // Ten cents over the shortest stretch of twenty seconds, not over two.
    expect(perMinute(samples, 2000)).toBeCloseTo(0.3, 5);
  });

  test("the rate falls to nothing a minute after the last amount", () => {
    let samples = addSample(addSample([], 0, 0), 1000, 0.5);
    expect(perMinute(samples, 30_000)).toBeCloseTo(1, 5);
    samples = addSample(samples, 59_000, 0.5);
    expect(perMinute(samples, 59_000)).toBeCloseTo(0.5 / (59 / 60), 2);
    samples = addSample(samples, 90_000, 0.5);
    expect(perMinute(samples, 90_000)).toBe(0);
  });

  test("samples within a second are one, with the newer total", () => {
    const samples = addSample(addSample(addSample([], 0, 1), 400, 2), 800, 3);
    expect(samples).toEqual([{ at: 0, total: 3 }]);
  });

  test("a total that drops is a count that began again", () => {
    const samples = addSample(steady(30, 0.05), 31_000, 0.02);
    expect(samples).toEqual([{ at: 31_000, total: 0.02 }]);
    expect(perMinute(samples, 31_000)).toBe(0);
  });
});
