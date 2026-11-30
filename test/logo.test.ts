import { describe, expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { APP_LOGO, DEFAULT_LOGO } from "../src/shared/constants.ts";
import type { AgentInfo, WorkspaceState } from "../src/shared/protocol.ts";
import { createLogoView } from "../src/ui/logo.ts";
import { LOGO_LEVELS, logoFrame, logoLevel, sparkRow } from "../src/ui/logo-model.ts";

const WIDTH = Math.max(...APP_LOGO.map((row) => row.length));
const text = (row: { text: string }[]) => row.map((seg) => seg.text).join("");

describe("the level of the logo", () => {
  test("nothing moves while no session works, whatever was spent", () => {
    expect(logoLevel(5, false, DEFAULT_LOGO)).toBe(0);
  });

  test("a working session moves it, the more the faster it spends", () => {
    expect(logoLevel(0, true, DEFAULT_LOGO)).toBe(1);
    expect(logoLevel(0.09, true, DEFAULT_LOGO)).toBe(1);
    expect(logoLevel(0.1, true, DEFAULT_LOGO)).toBe(2);
    expect(logoLevel(0.5, true, DEFAULT_LOGO)).toBe(3);
    expect(logoLevel(1.5, true, DEFAULT_LOGO)).toBe(4);
  });

  test("the rates are the settings', and off is still", () => {
    expect(logoLevel(0.5, true, { animate: true, rates: [1, 2, 3] })).toBe(1);
    expect(logoLevel(2.5, true, { animate: true, rates: [1, 2, 3] })).toBe(3);
    expect(logoLevel(9, true, { animate: false, rates: [1, 2, 3] })).toBe(0);
  });
});

describe("the frames of the logo", () => {
  test("every frame of every level is the logo's own text", () => {
    for (const level of [0, 1, 2, 3, 4] as const) {
      for (let tick = 0; tick < 80; tick++) {
        expect(logoFrame(level, tick, APP_LOGO).map(text)).toEqual([...APP_LOGO]);
      }
    }
  });

  test("still is bold, and the fade goes from dim to bold and back", () => {
    expect(logoFrame(0, 3, APP_LOGO)[0]).toEqual([{ text: APP_LOGO[0] ?? "", bold: true }]);
    const seen = Array.from({ length: 12 }, (_, tick) => logoFrame(1, tick, APP_LOGO)[0]?.[0]);
    expect(seen.filter((seg) => seg?.dim)).toHaveLength(4);
    expect(seen.filter((seg) => seg?.bold)).toHaveLength(4);
  });

  test("the sweep is a bold band of three columns that moves right, the rest dim", () => {
    const bandAt = (tick: number) => {
      const row = logoFrame(2, tick, APP_LOGO)[0] ?? [];
      const before = row.findIndex((seg) => seg.bold);
      return {
        start: row.slice(0, before).reduce((sum, seg) => sum + seg.text.length, 0),
        width: row[before]?.text.length,
        rest: row.filter((seg) => !seg.bold).every((seg) => seg.dim),
      };
    };
    expect(bandAt(5)).toEqual({ start: 2, width: 3, rest: true });
    expect(bandAt(6).start).toBe(3);
    // It leaves at the right and stays away for a moment.
    expect(logoFrame(2, WIDTH + 5, APP_LOGO)[0]).toEqual([{ text: APP_LOGO[0] ?? "", dim: true }]);
  });

  test("the hot sweep is in colour and leaves a wake", () => {
    const row = logoFrame(3, 8, APP_LOGO)[0] ?? [];
    expect(row.some((seg) => seg.tone === "attention" && seg.bold)).toBe(true);
    expect(row.some((seg) => !seg.tone && !seg.dim && !seg.bold)).toBe(true);
  });

  test("the blaze has two bands with red heads, and sparks above it", () => {
    const row = logoFrame(4, 6, APP_LOGO)[0] ?? [];
    expect(row.filter((seg) => seg.tone === "bad")).toHaveLength(2);
    expect(row.some((seg) => seg.dim)).toBe(false);
    const lit = Array.from({ length: 48 }, (_, tick) => text(sparkRow(4, tick, WIDTH)).trim());
    expect(lit.some((row) => row !== "")).toBe(true);
    expect(lit.join("").replace(/[.*' ]/g, "")).toBe("");
    for (const level of [0, 1, 2, 3] as const) expect(sparkRow(level, 9, WIDTH)).toEqual([]);
  });

  test("every level above still has a speed", () => {
    expect(LOGO_LEVELS.map((level) => level.fps)).toEqual([0, 4, 8, 12, 15]);
  });
});

function state(perMinute: number, working: boolean, logo = DEFAULT_LOGO): WorkspaceState {
  return {
    projectRoot: "/tmp/p",
    keyPrefix: "C-q",
    up: true,
    main: { name: "main", kind: "main", activity: working ? "working" : "idle" } as AgentInfo,
    agents: [],
    costs: { totalUsd: 1, perMinute },
    logo,
    questions: [],
    inbox: [],
    workflows: [],
    shell: null,
    feed: null,
  };
}

describe("the logo's pane", () => {
  async function setup(width: number, height: number) {
    const harness = await createTestRenderer({ width, height });
    const opened: string[] = [];
    const view = createLogoView(harness.renderer, {
      version: "1.2.3",
      settings: () => opened.push("settings"),
    });
    const frame = async () => {
      await harness.renderOnce();
      return harness.captureCharFrame();
    };
    return { harness, view, frame, opened };
  }

  test("the logo is on the last rows with the version under it", async () => {
    const { view, frame, harness } = await setup(30, 12);
    view.update(state(0, false), 0);
    const rows = (await frame()).split("\n");
    expect(rows[11]).toContain("dwa 1.2.3");
    expect(rows[10]).toContain(APP_LOGO[4] ?? "");
    expect(rows[6]).toContain(APP_LOGO[0]?.trim() ?? "");
    expect(view.level()).toBe(0);
    harness.renderer.destroy();
  });

  test("a pane too narrow or too short has the version alone and nothing moves", async () => {
    for (const [width, height] of [
      [20, 8],
      [30, 3],
    ] as const) {
      const { view, frame, harness } = await setup(width, height);
      view.update(state(3, true), 0);
      const drawn = await frame();
      expect(drawn).toContain("dwa 1.2.3");
      expect(drawn).not.toContain("____");
      expect(view.level()).toBe(0);
      harness.renderer.destroy();
    }
  });

  test("it moves with the rate while a session works and is still again after", async () => {
    const { view, frame, harness } = await setup(30, 8);
    view.update(state(0.2, true), 0);
    expect(view.level()).toBe(2);
    view.update(state(2, true), 0);
    expect(view.level()).toBe(4);
    // The text stays the logo's through the steps of the animation.
    for (let step = 0; step < 30; step++) view.tick();
    expect(await frame()).toContain(APP_LOGO[4] ?? "");
    view.update(state(2, true, { animate: false, rates: DEFAULT_LOGO.rates }), 0);
    expect(view.level()).toBe(0);
    view.update(state(2, true), 0);
    view.update(state(2, false), 0);
    expect(view.level()).toBe(0);
    view.showMessage("gone");
    harness.renderer.destroy();
  });

  test("a click opens the settings of the effects", async () => {
    const { view, frame, harness, opened } = await setup(30, 8);
    view.update(state(0, false), 0);
    await frame();
    await harness.mockMouse.click(5, 4);
    expect(opened).toEqual(["settings"]);
    harness.renderer.destroy();
  });
});
