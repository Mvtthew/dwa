import { BoxRenderable, bold, type CliRenderer, dim } from "@opentui/core";
import { APP_LOGO, APP_NAME, DEFAULT_LOGO } from "../shared/constants.ts";
import type { WorkspaceState } from "../shared/protocol.ts";
import { LOGO_LEVELS, type LogoLevel, logoFrame, logoLevel, sparkRow } from "./logo-model.ts";
import type { Seg } from "./model.ts";
import { paneSlot, type Slot } from "./slot.ts";
import { createText, type Part, styled } from "./text.ts";
import { tone } from "./theme.ts";

export interface LogoOptions {
  version: string;
  /** Open the settings of the logo's effects. */
  settings(): void;
}

export interface LogoView {
  update(state: WorkspaceState, nowMs: number): void;
  showMessage(message: string): void;
  /** The level the logo is drawn at now. */
  level(): LogoLevel;
  /** Draws the next step of the animation; the pane's own timer calls it. */
  tick(): void;
}

function part(seg: Seg): Part {
  const text = seg.bold ? bold(seg.text) : seg.dim ? dim(seg.text) : seg.text;
  return seg.tone ? tone(seg.tone, text) : text;
}

/**
 * The logo, the last part of the left column: the name drawn large on its last rows and the
 * version under it. While sessions work the logo moves, the more the faster the
 * workspace spends (`logoLevel`); it is still when nothing works. A part too short or too narrow
 * for the logo has the version alone and nothing moves. A click opens the settings of the effects.
 */
export function createLogoView(
  renderer: CliRenderer,
  options: LogoOptions,
  slot: Slot = paneSlot(renderer),
): LogoView {
  const root = new BoxRenderable(renderer, {
    id: "logo-root",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    paddingX: 1,
    overflow: "hidden",
    onMouseDown: () => options.settings(),
  });
  root.add(new BoxRenderable(renderer, { id: "logo-gap", flexGrow: 1, flexShrink: 1 }));
  // Not selectable, as the logo is not either: a press on them opens the settings.
  const sparks = createText(renderer, "logo-sparks", 1, false);
  root.add(sparks);
  const logo = createText(renderer, "logo-art", APP_LOGO.length, false);
  root.add(logo);
  const version = createText(renderer, "logo-version", 1, false);
  version.content = styled([[dim(`${APP_NAME} ${options.version}`)]]);
  root.add(version);
  slot.add(root);

  const width = Math.max(...APP_LOGO.map((row) => row.length));
  let level: LogoLevel = 0;
  let step = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const draw = () => {
    const wide = width <= slot.width() - 2;
    logo.visible = wide && slot.height() >= APP_LOGO.length + 1;
    sparks.visible = logo.visible && slot.height() >= APP_LOGO.length + 2;
    if (!logo.visible) return;
    logo.content = styled(logoFrame(level, step, APP_LOGO).map((row) => row.map(part)));
    sparks.content = styled([sparkRow(level, step, width).map(part)]);
  };

  const tick = () => {
    step++;
    draw();
  };

  /** One timer at the level's speed; none while the logo is still. */
  const pace = (next: LogoLevel) => {
    if (next === level && (timer !== null) === next > 0) return;
    if (timer) clearInterval(timer);
    timer = null;
    level = next;
    step = 0;
    const fps = LOGO_LEVELS[next]?.fps ?? 0;
    if (fps > 0) timer = setInterval(tick, Math.round(1000 / fps));
  };

  draw();
  return {
    update(state) {
      const everyone = [...(state.main ? [state.main] : []), ...state.agents];
      const working = everyone.some((agent) => agent.activity === "working");
      const settings = state.logo ?? DEFAULT_LOGO;
      // A logo that is not shown has nothing to move.
      const shown = width <= slot.width() - 2 && slot.height() >= APP_LOGO.length + 1;
      pace(shown ? logoLevel(state.costs?.perMinute ?? 0, working, settings) : 0);
      draw();
    },
    showMessage() {
      pace(0);
      draw();
    },
    level: () => level,
    tick,
  };
}
