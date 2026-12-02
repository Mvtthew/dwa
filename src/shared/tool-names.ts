// Kept apart from `tools.ts`, which needs the capability schemas: a pane of the workspace window
// reads this list and must not load them (docs/spikes.md, S23).

/**
 * Built-in tools of the Claude command (2.1.332; see docs/spikes.md, S6 and S17), for a list to pick
 * from. A role that allows "all" has whatever the command ships; a name missing here can still
 * be typed, and one the command does not know is ignored by it.
 */
export const BUILTIN_TOOLS: readonly string[] = [
  // In every session.
  "Agent",
  "AskUserQuestion",
  "Bash",
  "Edit",
  "Read",
  "Skill",
  "ToolSearch",
  "Write",
  // There when named in an allow list (or when Bash is denied).
  "Glob",
  "Grep",
  "WaitForMcpServers",
  // Without a list the command gives its `web-fetch` subagent in its place (S17).
  "WebFetch",
  // Loaded when first needed.
  "NotebookEdit",
  "WebSearch",
  "EnterPlanMode",
  "ExitPlanMode",
  "EnterWorktree",
  "ExitWorktree",
  "Monitor",
  "TaskStop",
  "TaskCreate",
  "TaskGet",
  "TaskList",
  "TaskUpdate",
  "CronCreate",
  "CronDelete",
  "CronList",
  "ScheduleWakeup",
  "Workflow",
  "Artifact",
  "ArtifactComments",
  "ArtifactData",
  "ListAgents",
  "SendMessage",
  "PushNotification",
  "RemoteTrigger",
  "ReportFindings",
];
