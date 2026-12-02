// By itself, so that a pane of the workspace window gets it without the capability schemas
// (docs/spikes.md, S23).

/** "just now", "5 min ago", "2 h ago", "3 d ago". */
export function ago(thenMs: number, nowMs: number): string {
  const minutes = Math.floor((nowMs - thenMs) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
}
