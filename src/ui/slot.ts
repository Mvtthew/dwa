import type { CliRenderer, KeyEvent, Renderable } from "@opentui/core";

/**
 * Where a view draws: a whole pane, or a part of a pane that several views share
 * (`src/ui/columns.ts`). A view takes its size and its key presses from here, never from the
 * renderer, so that it works the same in both.
 */
export interface Slot {
  /** The view's root is added here. */
  add(root: Renderable): void;
  /** Columns and rows the view has, its own padding included. */
  width(): number;
  height(): number;
  /** Key presses that are this view's: all of them in a pane of its own. */
  onKey(handler: (key: KeyEvent) => void): void;
  /** Whether key presses reach this view now. */
  active(): boolean;
}

/** A pane that one view has to itself. */
export function paneSlot(renderer: CliRenderer): Slot {
  return {
    add: (root) => {
      renderer.root.add(root);
    },
    width: () => renderer.width,
    height: () => renderer.height,
    onKey: (handler) => {
      renderer.keyInput.on("keypress", handler);
    },
    active: () => true,
  };
}
