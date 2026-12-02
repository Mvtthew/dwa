import { BoxRenderable, bold, type CliRenderer, dim } from "@opentui/core";
import type { WorkspaceState } from "../shared/protocol.ts";
import { statusModel } from "./model.ts";
import { paneSlot, type Slot } from "./slot.ts";
import { createText, type Part, styled } from "./text.ts";
import { tone } from "./theme.ts";

export interface StatusView {
  update(state: WorkspaceState, nowMs: number): void;
  showMessage(message: string): void;
}

/**
 * The status, the first part of the left column: the selected session with its state, model,
 * cost and profile, and under them who waits for the user. The meters, the workflow runs and the
 * logo are the parts under this one.
 */
export function createStatusView(
  renderer: CliRenderer,
  slot: Slot = paneSlot(renderer),
): StatusView {
  const root = new BoxRenderable(renderer, {
    id: "status-root",
    width: "100%",
    height: "100%",
    paddingX: 1,
    overflow: "hidden",
  });
  const text = createText(renderer, "status-text");
  root.add(text);
  slot.add(root);

  return {
    update(state, nowMs) {
      const model = statusModel(state, nowMs);
      const lines: Part[][] = [];
      const { subject, subjectStyle } = model;
      lines.push([bold((subject?.name ?? "main").toUpperCase())]);
      if (subject && subjectStyle) {
        // The status alone: what the session is doing or last said is in its own pane.
        lines.push([tone(subjectStyle.tone, `${subjectStyle.glyph} ${subjectStyle.label}`)]);
        if (model.total === null) {
          lines.push([dim([model.model ?? "model N/A", model.cost ?? "cost N/A"].join(" · "))]);
        } else {
          // The session's own spend beside that of the whole workspace since main began.
          lines.push([dim(model.model ?? "model N/A")]);
          lines.push([dim(`${model.cost ?? "$?"} own · ${model.total} all agents`)]);
        }
        lines.push([dim(`profile ${subject.profile}`)]);
      } else {
        lines.push([dim("not running")]);
      }
      if (model.waiting.length > 0) {
        lines.push([], [tone("attention", bold("NEEDS YOU"))]);
        for (const entry of model.waiting) {
          lines.push([tone("attention", "◆ "), entry.name]);
          if (entry.detail) lines.push([dim(`  ${entry.detail}`)]);
        }
      }
      text.content = styled(lines);
    },
    showMessage(message) {
      text.content = styled([[bold("STATUS")], [], [dim(message)]]);
    },
  };
}
