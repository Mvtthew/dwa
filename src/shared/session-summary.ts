// The short form of a session and its text. Kept apart from `roles.ts`, which needs the schemas:
// a pane of the workspace window reads these and must not load them (docs/spikes.md, S23).

/** The short form of a resolved session for lists and panes: names only, no definitions. */
export interface SessionSummary {
  model?: string;
  effort?: string;
  permissionMode?: string;
  tools?: string[];
  denyTools: string[];
  allow: string[];
  deny: string[];
  mcp: string[];
  plugins: string[];
  skills?: string[];
  memory: boolean;
}

/** A session's capabilities as label and text pairs, for `dwa role show` and the panes. */
export function capabilityLines(summary: SessionSummary): [string, string][] {
  const list = (items: string[]) => items.join(", ") || "none";
  const lines: [string, string][] = [];
  if (summary.model) lines.push(["model", summary.model]);
  if (summary.effort) lines.push(["effort", summary.effort]);
  if (summary.permissionMode) lines.push(["permissions", summary.permissionMode]);
  if (summary.tools) lines.push(["tools", `only ${list(summary.tools)}`]);
  else if (summary.denyTools.length > 0)
    lines.push(["tools", `all except ${list(summary.denyTools)}`]);
  else lines.push(["tools", "all"]);
  if (summary.allow.length > 0) lines.push(["allow", list(summary.allow)]);
  if (summary.deny.length > 0) lines.push(["deny", list(summary.deny)]);
  lines.push(["mcp", list(summary.mcp)]);
  lines.push(["plugins", list(summary.plugins)]);
  lines.push(["skills", summary.skills ? list(summary.skills) : "all project skills"]);
  if (summary.memory) lines.push(["memory", "on"]);
  return lines;
}
