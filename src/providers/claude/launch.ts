import { CODE_MODE_TOOL, OFF_BUILTIN_PLUGINS } from "../../shared/capabilities.ts";
import { APP_NAME } from "../../shared/constants.ts";
import type { ResolvedSession } from "../../shared/roles.ts";
import type {
  Launch,
  LaunchRequest,
  McpServerCommand,
  Provider,
  SessionCommands,
  SessionIsolation,
} from "../provider.ts";
import { sessionPrompt } from "./prompt.ts";

/**
 * The mailbox hook waits for as long as the session lives. Claude Code still enforces a timeout
 * on it, so it is set to 30 days; the paste fallback covers a session that outlives it.
 */
const MAILBOX_TIMEOUT_SECONDS = 30 * 24 * 60 * 60;

/**
 * Keeps a blocking `ask` tool call open: no move to a background task, no idle abort, and the
 * largest wall-clock limit. See docs/spikes.md (S4).
 */
const NO_TOOL_TIMEOUT_ENV = {
  CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: "0",
  CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "0",
  MCP_TOOL_TIMEOUT: "2000000000",
};

/**
 * Switches off what the Claude command shows by itself and a pane of a workspace has no use for:
 * the suggested next prompt, the feedback survey, the feedback command (still listed, but it
 * refuses) and the folder in the header. Nothing takes the rest of the header away. The user's
 * own settings for these do not reach a session (docs/spikes.md, S5), so a profile's `env` is
 * the way to get one back. See docs/spikes.md (S19).
 */
const QUIET_ENV = {
  CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "false",
  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1",
  DISABLE_FEEDBACK_COMMAND: "1",
  CLAUDE_CODE_HIDE_CWD: "1",
};

/**
 * The Claude command's experimental Code Mode, for the sessions of a profile with `code_mode`.
 * It is switched on by the environment alone, and only for a session that has the tool its
 * scripts run in. A restart needs both again, or the command refuses to continue the
 * conversation; it gets them, because a restart resolves the profile anew. See docs/spikes.md
 * (S24).
 */
const CODE_MODE_ENV = { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1" };

/** Hook events dwa listens to. `reduceHook` in src/daemon/activity.ts gives them meaning. */
export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "PermissionDenied",
  "Notification",
  "PreCompact",
  "PostCompact",
  "Stop",
  "StopFailure",
  "SessionEnd",
] as const;

/**
 * Builds the command for a native interactive Claude Code session. The executable comes from the
 * profile and is never assumed to be called `claude`.
 */
export function buildClaudeLaunch(request: LaunchRequest): Launch {
  const { session } = request;
  const argv = [
    request.profile.command,
    ...request.profile.args,
    // Without the "user" source the session does not load the user's own settings, and with
    // them their hooks, status line, plugins, skills, commands and agents. See docs/spikes.md (S5).
    "--setting-sources",
    "project,local",
  ];
  // These two take a list of values, so they come before an option that ends the list.
  const codeMode = request.profile.codeMode === true;
  if (session.tools) argv.push("--tools", allowedTools(session, codeMode).join(","));
  if (session.denyTools.length > 0) argv.push("--disallowedTools", session.denyTools.join(","));
  // A restart continues the conversation. The session id cannot be given next to it, and
  // without the snapshot switch the system prompt of the first start would be used again,
  // so a changed role prompt would not arrive. See docs/spikes.md (S6).
  if (request.resume) argv.push("--resume", request.sessionId, "--system-prompt-snapshot", "off");
  else argv.push("--session-id", request.sessionId);
  argv.push("--name", request.name);
  if (request.settingsPath) argv.push("--settings", request.settingsPath);
  // Strict: only the servers in the generated file, so none of the user's own and no claude.ai
  // connectors. The project's servers are written into that file.
  if (request.mcpConfigPath)
    argv.push("--strict-mcp-config", "--mcp-config", request.mcpConfigPath);
  if (request.systemPromptPath) argv.push("--append-system-prompt-file", request.systemPromptPath);
  if (session.permissionMode) argv.push("--permission-mode", session.permissionMode);
  for (const plugin of session.plugins) argv.push("--plugin-dir", plugin.path);
  if (request.skillPluginPath) argv.push("--plugin-dir", request.skillPluginPath);
  // After the profile's own arguments, so these win over a model set there.
  if (session.model) argv.push("--model", session.model);
  if (session.effort) argv.push("--effort", session.effort);
  // No first prompt here: one given as an argument is taken before the MCP servers have
  // connected, and the session then starts without the dwa tools (docs/spikes.md, S8). The
  // workspace types the task in once the tools are there (`Workspace.ready`).
  return {
    argv,
    env: {
      ...NO_TOOL_TIMEOUT_ENV,
      ...QUIET_ENV,
      ...(codeMode ? CODE_MODE_ENV : {}),
      ...request.profile.env,
    },
  };
}

/** Waits for MCP servers that are still connecting; a session with a tool list has it only when named. */
const WAIT_TOOL = "WaitForMcpServers";

/**
 * The role's allow list, plus the Skill tool when the role lists skills, which need it, and the
 * tool that waits for MCP servers: a server of the role can connect after the first prompt, and
 * without `ToolSearch` this is the only way to get its tools in the same turn (docs/spikes.md, S8).
 * In Code Mode also the tool the scripts run in: without it in the list the command starts the
 * session as an ordinary one. It is added here and is no tool of a role, so a profile without
 * Code Mode sends nothing for it.
 */
function allowedTools(session: ResolvedSession, codeMode: boolean): string[] {
  const tools = session.tools ?? [];
  const needsSkill = (session.skills?.length ?? 0) > 0 && !tools.includes("Skill");
  const extra = [
    ...(needsSkill ? ["Skill"] : []),
    ...(tools.includes(WAIT_TOOL) ? [] : [WAIT_TOOL]),
    ...(codeMode && !tools.includes(CODE_MODE_TOOL) ? [CODE_MODE_TOOL] : []),
  ];
  return [...tools, ...extra];
}

/** Events after which a session may sit idle, so the mailbox hook is (re)armed on them. */
const MAILBOX_EVENTS: readonly string[] = ["SessionStart", "Stop"];

/**
 * Settings passed with `--settings`: hooks for state, the mailbox hook for incoming messages
 * (an `asyncRewake` hook, which wakes even an idle session; see docs/spikes.md, S3), a
 * statusline command for telemetry (it prints one line about the session: the row is there anyway),
 * no spinner tips, the role's permission rules with the dwa tools always allowed, and the two things the launch
 * flags cannot keep out: the user's personal instructions and project skills the role does not list.
 */
export function buildClaudeSettings(
  commands: SessionCommands,
  session: ResolvedSession,
  isolation: SessionIsolation,
) {
  const mailbox = {
    type: "command",
    command: commands.mailbox,
    asyncRewake: true,
    timeout: MAILBOX_TIMEOUT_SECONDS,
  };
  const hooks = Object.fromEntries(
    HOOK_EVENTS.map((event) => [
      event,
      [
        {
          hooks: [
            { type: "command", command: `${commands.hook} ${event}`, timeout: 10 },
            ...(MAILBOX_EVENTS.includes(event) ? [mailbox] : []),
          ],
        },
      ],
    ]),
  );
  // A project skill that is started as an agent is loaded by Claude Code all the same, so it
  // is switched off like a hidden one; the others are simply not handed to the session.
  const agentSkills = (session.agentSkills ?? [])
    .filter((skill) => skill.source === "project")
    .map((skill) => skill.name);
  const offSkills = [...new Set([...session.hiddenSkills, ...agentSkills, ...session.offSkills])];
  return {
    hooks,
    statusLine: { type: "command", command: commands.statusline },
    // No tips under the spinner: they are about the Claude command, not the workspace.
    spinnerTipsEnabled: false,
    // The Claude command's own notifications (idle, input needed) are off in every session:
    // the user's setting for them does not reach a session (docs/spikes.md, S5), and the
    // workspace sends its own (src/daemon/notify.ts). See docs/spikes.md (S20).
    preferredNotifChannel: "notifications_disabled",
    // Less animation in every session: a workspace shows many of them at once, and each
    // frame of a spinner is a redraw of a pane. The user's own setting does not reach a
    // session (docs/spikes.md, S5).
    prefersReducedMotion: true,
    permissions: {
      allow: [`mcp__${APP_NAME}`, ...session.allow],
      ...(session.deny.length > 0 ? { deny: session.deny } : {}),
    },
    ...(isolation.personalMemory.length > 0 ? { claudeMdExcludes: isolation.personalMemory } : {}),
    ...(offSkills.length > 0
      ? { skillOverrides: Object.fromEntries(offSkills.map((name) => [name, "off"])) }
      : {}),
    // Besides what the role switches off: the plugins the Claude command has on by itself
    // that bring tools, sent whole with every request (docs/spikes.md, S15).
    enabledPlugins: Object.fromEntries(
      [...OFF_BUILTIN_PLUGINS, ...session.offPlugins].map((id) => [id, false]),
    ),
    // The Claude command's own memory lives in the user's config, so it is theirs, not the
    // project's: a session has it only when its role asks for it.
    ...(session.memory ? {} : { autoMemoryEnabled: false }),
  };
}

/**
 * The only MCP servers the session gets (it is started with `--strict-mcp-config`): the ones
 * the project and the role's plugins define, the role's own from the catalogue, and dwa's. On a
 * name used twice the later of these wins, and nothing can take the place of dwa's.
 */
export function buildClaudeMcpConfig(
  server: McpServerCommand,
  session: ResolvedSession,
  projectServers: Record<string, unknown>,
) {
  const catalogue = Object.fromEntries(
    Object.entries(session.mcp).map(([name, entry]) => [
      name,
      "command" in entry ? { ...entry, type: "stdio" } : entry,
    ]),
  );
  return {
    mcpServers: { ...projectServers, ...catalogue, [APP_NAME]: { type: "stdio", ...server } },
  };
}

export const claudeProvider: Provider = {
  id: "claude",
  buildLaunch: buildClaudeLaunch,
  buildSettings: buildClaudeSettings,
  buildMcpConfig: buildClaudeMcpConfig,
  systemPrompt: sessionPrompt,
};
