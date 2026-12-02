import { BoxRenderable, type CliRenderer, dim } from "@opentui/core";
import type { WorkspaceState } from "../shared/protocol.ts";
import { bar, type Meter, percentTone, statusModel } from "./model.ts";
import { paneSlot, type Slot } from "./slot.ts";
import { createText, type Part, styled } from "./text.ts";
import { tone } from "./theme.ts";

export interface UsageView {
  update(state: WorkspaceState, nowMs: number): void;
  showMessage(message: string): void;
}

/** Two rows: the label, its note and the value at the right, and a thin bar under them. */
export function meter(entry: Meter, width: number): Part[][] {
  const value = entry.value ?? "N/A";
  // The note goes first when the row is too narrow for all three.
  const room = width - entry.label.length - value.length - 1;
  const note = entry.note && entry.note.length + 2 <= room ? `  ${entry.note}` : "";
  const gap = " ".repeat(Math.max(1, width - entry.label.length - note.length - value.length));
  const [used, rest] = bar(entry.percent ?? 0, width);
  return [
    [entry.label, dim(note), gap, entry.value === null ? dim(value) : value],
    [tone(percentTone(entry.percent ?? 0), used), dim(rest)],
  ];
}

/**
 * The meters: how full the main session's context is, what was spent against the next limit
 * on it, and the account's limits of five hours and seven days.
 */
export function createUsageView(renderer: CliRenderer, slot: Slot = paneSlot(renderer)): UsageView {
  const root = new BoxRenderable(renderer, {
    id: "usage-root",
    width: "100%",
    height: "100%",
    paddingX: 1,
    overflow: "hidden",
  });
  const text = createText(renderer, "usage-text");
  root.add(text);
  slot.add(root);
  return {
    update(state, nowMs) {
      const model = statusModel(state, nowMs);
      const width = Math.max(10, slot.width() - 2);
      text.content = styled([
        ...meter(model.context, width),
        ...(model.spend ? meter(model.spend, width) : []),
        [],
        ...model.limits.flatMap((limit) => meter(limit, width)),
      ]);
    },
    showMessage(message) {
      text.content = styled([[dim(message)]]);
    },
  };
}
