// `dwa role` and `dwa config check`: what the roles are, what a session of each ends up with,
// and whether everything the configuration refers to exists. They read files only; the
// workspace does not have to be running.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { moveUsage, readRoleUsage } from "../daemon/usage-db.ts";
import { claudeProvider } from "../providers/claude/launch.ts";
import { BUILTIN_SKILLS, type Capabilities, ConfigError } from "../shared/capabilities.ts";
import { type Config, loadConfig, resolveProfile } from "../shared/config.ts";
import { APP_NAME } from "../shared/constants.ts";
import { switchTo, versionText } from "../shared/history.ts";
import { runDir } from "../shared/paths.ts";
import type { WorkspaceState } from "../shared/protocol.ts";
import {
  adoptRole,
  createRole,
  deleteRole,
  duplicateRole,
  moveRole,
  noticeEdits,
  renameRole,
  requireRole,
  roleHistory,
  roleTemplate,
  saveValues,
  scopeWarnings,
} from "../shared/role-edit.ts";
import { guideEntries } from "../shared/role-guide.ts";
import {
  capabilityLines,
  checkSessions,
  findRole,
  findRoleIn,
  listAllRoles,
  listRoles,
  parseRole,
  type ResolvedSession,
  type RoleContext,
  type RoleEntry,
  type RoleSource,
  resolveLayers,
  resolveSession,
  scopeNotes,
  sourceLabel,
  summarizeSession,
} from "../shared/roles.ts";
import { parseRef, type Scope } from "../shared/scope.ts";
import { enabledTools, usageHint, usageReport } from "../shared/tool-usage.ts";
import { listWorkflows, loadWorkflow } from "../shared/workflow.ts";
import { call } from "./client.ts";
import { openEditor } from "./editor.ts";
import { printDiff, printHistory, versionNumber } from "./versions.ts";

const ROLE_USAGE = `Usage:
  ${APP_NAME} role list [--json]            Roles of this project, your personal ones and the built-in ones
  ${APP_NAME} role show <role> [--json]     What a session of this role is started with
  ${APP_NAME} role show --main [--json]     The same for the main session
  ${APP_NAME} role new <name> [--description <text>] [--personal]
  ${APP_NAME} role copy <role> <new name> [--to personal|project]
  ${APP_NAME} role adopt <role> [--personal]  Make a file of a built-in role, to change it
  ${APP_NAME} role move <role> --to personal|project   With its history; the name stays
  ${APP_NAME} role rename <role> <new name> Also changes every file that names the role
  ${APP_NAME} role delete <role>            Refused while something uses the role
  ${APP_NAME} role edit-prompt <role>       The role's prompt in $EDITOR
  ${APP_NAME} role edit-when-to-use <role>  What to hand to the role, in $EDITOR
  ${APP_NAME} role usage <role> [--json]    What its sessions have used, how often and when last
  ${APP_NAME} role history <role> [--json]  Versions of the role file
  ${APP_NAME} role diff <role> [vA] [vB]    What changed (the current version against the one before)
  ${APP_NAME} role switch <role> <vN>       Give the file the content of that version

A role name means the role sessions here use: the project's before a personal one of the same
name, and either before a role built into ${APP_NAME}. --personal or --project (or personal:<role>,
project:<role>) names one file exactly.`;

/** "personal" or "project" as a place; undefined for anything else. */
function placeOf(text: string | undefined): Scope | undefined {
  return text === "personal" ? "user" : text === "project" ? "project" : undefined;
}

function printWarnings(lines: string[]): void {
  for (const line of lines) console.log(`Note: ${line}`);
}

/** The commands that change role files or look at their history. Null when it is none of them. */
async function roleFileCommand(
  action: string | undefined,
  words: string[],
  values: {
    json?: boolean;
    personal?: boolean;
    project?: boolean;
    description?: string;
    to?: string;
  },
  ctx: RoleContext,
): Promise<number | null> {
  const [word, second, third] = words;
  if (action === "new" && word) {
    const name = word;
    const entry = createRole(name, roleTemplate(values.description ?? ""), "role new", ctx, {
      personal: values.personal,
    });
    console.log(`Created ${entry.path}`);
    return 0;
  }
  if (action === "adopt" && word) {
    const entry = adoptRole(word, ctx, { personal: values.personal });
    console.log(`Created ${entry.path}`);
    return 0;
  }
  // A built-in role has no file to name by place: it is copied by its bare name.
  const fileless =
    word !== undefined &&
    !values.personal &&
    !values.project &&
    !parseRef(word).source &&
    !listAllRoles(ctx).some((role) => role.name === word);
  if (action === "copy" && word && second && fileless) {
    const to = placeOf(values.to);
    if (values.to !== undefined && !to) {
      console.error(ROLE_USAGE);
      return 1;
    }
    const copy = duplicateRole(word, second, ctx, to ? { personal: to === "user" } : {});
    console.log(`Created ${copy.path}`);
    return 0;
  }
  const FILE_ACTIONS = [
    "copy",
    "move",
    "rename",
    "delete",
    "edit-prompt",
    "edit-when-to-use",
    "history",
    "diff",
    "switch",
  ];
  if (!word || !action || !FILE_ACTIONS.includes(action)) return null;
  // One file exactly when a place is given, otherwise the role that is used.
  const named = parseRef(word);
  const role = requireRole(
    {
      name: named.name,
      source: values.personal ? "user" : values.project ? "project" : named.source,
    },
    ctx,
  );
  const { name } = role;
  if (action === "copy" && second) {
    const to = placeOf(values.to);
    if (values.to !== undefined && !to) {
      console.error(ROLE_USAGE);
      return 1;
    }
    const copy = duplicateRole(role, second, ctx, to ? { personal: to === "user" } : {});
    console.log(`Created ${copy.path}`);
    return 0;
  }
  if (action === "move") {
    const to = placeOf(values.to);
    if (!to) {
      console.error(ROLE_USAGE);
      return 1;
    }
    const warnings = scopeWarnings("move", role, ctx);
    console.log(`Moved to ${moveRole(role, to, ctx).path}`);
    // What the role's sessions used is told under its place: the figures go with it.
    moveUsage(ctx.projectRoot, ctx.env, role, { name, source: to });
    printWarnings(warnings);
    return 0;
  }
  if ((action === "rename" || action === "delete") && !role.hidden) {
    // A running session is started again by its role's name, so that name has to stay.
    const state = await call<WorkspaceState>(ctx.projectRoot, "GET", "/state").catch(() => null);
    const running = [...(state?.main ? [state.main] : []), ...(state?.agents ?? [])]
      .filter((agent) => agent.role === name)
      .map((agent) => agent.name);
    if (running.length > 0) {
      console.error(`Stop the running sessions of role ${name} first: ${running.join(", ")}.`);
      return 1;
    }
  }
  if (action === "rename" && second) {
    const warnings = scopeWarnings("rename", role, ctx);
    console.log(`Renamed to ${renameRole(role, second, ctx).path}`);
    moveUsage(ctx.projectRoot, ctx.env, role, { name: second, source: role.source });
    printWarnings(warnings);
    return 0;
  }
  if (action === "delete") {
    const warnings = scopeWarnings("delete", role, ctx);
    deleteRole(role, ctx);
    console.log(`Deleted role ${name}. Its history is kept.`);
    printWarnings(warnings);
    return 0;
  }
  if (action === "edit-prompt" || action === "edit-when-to-use") {
    // The two longer texts of a role file, each edited as a file of its own.
    const [field, what] =
      action === "edit-prompt"
        ? (["prompt", "the prompt"] as const)
        : (["when_to_use", "when to use"] as const);
    const loaded = findRoleIn(role, ctx);
    if (!loaded) throw new ConfigError(`Unknown role "${name}".`);
    mkdirSync(runDir(ctx.projectRoot), { recursive: true });
    const path = join(runDir(ctx.projectRoot), `role-${name}-${field.replaceAll("_", "-")}.md`);
    const before = loaded.role[field] ?? "";
    writeFileSync(path, before);
    if (!(await openEditor(path))) {
      console.error("The editor did not exit cleanly; nothing was changed.");
      return 1;
    }
    const after = readFileSync(path, "utf8");
    if (after === before) {
      console.log("No changes.");
      return 0;
    }
    // The text always ends its last line, so the closing quotes stand on their own. Emptied,
    // "when to use" is taken out of the file and the description speaks for the role again.
    const text = after === "" || after.endsWith("\n") ? after : `${after}\n`;
    const version = saveValues(
      { kind: "role", name, source: role.source },
      field === "when_to_use" && text.trim() === "" ? { when_to_use: null } : { [field]: text },
      field === "prompt" ? "prompt edited" : "when to use edited",
      ctx,
    );
    console.log(`Saved ${what} of role ${name} (v${version.n}).`);
    return 0;
  }
  if (action === "history") {
    printHistory(roleHistory(role, ctx), values.json);
    return 0;
  }
  if (action === "diff") {
    if (!printDiff(roleHistory(role, ctx), second, third)) {
      console.error(ROLE_USAGE);
      return 1;
    }
    return 0;
  }
  if (action === "switch") {
    const n = versionNumber(second);
    if (n === undefined) {
      console.error(ROLE_USAGE);
      return 1;
    }
    const tracked = roleHistory(role, ctx);
    const text = versionText(tracked, n);
    parseRole(text, `v${n}`);
    switchTo(tracked, n);
    console.log(`Role ${name} is now at v${n}. Running sessions keep what they were started with.`);
    return 0;
  }
  return null;
}

/** The command line a session of this kind is started with, without the long prompt texts. */
export function launchPreview(config: Config, session: ResolvedSession): string[] {
  const launch = claudeProvider.buildLaunch({
    profile: resolveProfile(config),
    sessionId: "<session-id>",
    name: session.role ?? "agent",
    session,
    settingsPath: "<settings.json>",
    mcpConfigPath: "<mcp.json>",
    systemPromptPath: "<prompt.md>",
    skillPluginPath: session.skills?.some((skill) => skill.source !== "project")
      ? "<skills plugin>"
      : undefined,
  });
  return launch.argv;
}

function showSession(title: string, config: Config, session: ResolvedSession): void {
  console.log(title);
  const lines = capabilityLines(summarizeSession(session));
  // The summary names skills only; where each comes from matters when reading a role.
  const skills = session.skills
    ?.map(
      (skill) =>
        `${skill.name} (${skill.source === "project" ? ".claude/skills" : skill.source === "dwa" ? `.${APP_NAME}/skills` : "personal"})`,
    )
    .join(", ");
  for (const [label, text] of lines) {
    console.log(`  ${label.padEnd(12)}${label === "skills" && skills ? skills : text}`);
  }
  if (session.hiddenSkills.length > 0) {
    console.log(
      `  ${"hidden".padEnd(12)}${session.hiddenSkills.join(", ")} (project skills not listed)`,
    );
  }
  if (session.agentSkills) {
    const names = session.agentSkills.map((skill) => skill.name).join(", ");
    console.log(`  ${"as agents".padEnd(12)}${names} (skills started with spawn_agent)`);
  }
  // Every built-in skill is off unless kept, so the kept ones are what is worth a line.
  const kept = BUILTIN_SKILLS.filter((name) => !session.offSkills.includes(name));
  if (kept.length > 0) console.log(`  ${"built-ins".padEnd(12)}on: ${kept.join(", ")}`);
  const off = [
    ...session.offPlugins,
    ...session.offSkills.filter((name) => !BUILTIN_SKILLS.includes(name)),
  ];
  if (off.length > 0) console.log(`  ${"built-ins".padEnd(12)}off: ${off.join(", ")}`);
  const promptLines = session.prompt?.trim().split("\n").length ?? 0;
  console.log(`  ${"prompt".padEnd(12)}${promptLines > 0 ? `${promptLines} lines` : "none"}`);
  if (session.roleList) console.log(`  ${"role list".padEnd(12)}on`);
  console.log(`\n  ${launchPreview(config, session).join(" ")}`);
}

/**
 * `role usage`: the figures of one role, read from the stores' files, so it answers with or
 * without a daemon. A name alone means the role a session of that name would run as.
 */
async function usageCommand(
  word: string,
  values: { json?: boolean; personal?: boolean; project?: boolean },
  ctx: RoleContext,
): Promise<number> {
  const named = parseRef(word);
  let source: RoleSource | undefined = values.personal
    ? "user"
    : values.project
      ? "project"
      : named.source;
  let caps: Capabilities | null = null;
  try {
    source ??= findRole(named.name, ctx)?.source;
    const config = await loadConfig(ctx.projectRoot, ctx.env);
    caps = resolveLayers({ config, role: named.name }, ctx).caps;
  } catch {
    // A role whose file cannot be read still has figures; only what is switched on is unknown.
  }
  if (!source) {
    console.error(`Unknown role "${named.name}".`);
    return 1;
  }
  const usage = readRoleUsage(ctx.projectRoot, ctx.env, { name: named.name, source });
  if (values.json) {
    console.log(JSON.stringify(usage, null, 2));
    return 0;
  }
  const now = Date.now();
  console.log(`Role ${named.name} (${sourceLabel(source)})`);
  for (const line of usageReport(usage, caps ? enabledTools(caps) : null, now)) console.log(line);
  if (usage.rows.length === 0) return 0;
  console.log("");
  const width = Math.max(...usage.rows.map((row) => row.name.length)) + 8;
  for (const row of [...usage.rows].sort((a, b) => b.runs - a.runs || b.refused - a.refused)) {
    const label = row.kind === "skill" ? `skill ${row.name}` : row.name;
    console.log(`  ${label.padEnd(width)}${usageHint(row, now)}`);
  }
  return 0;
}

export async function roleCommand(projectRoot: string, args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      main: { type: "boolean" },
      personal: { type: "boolean" },
      project: { type: "boolean" },
      to: { type: "string" },
      description: { type: "string" },
    },
  });
  const [action, name] = positionals;
  const ctx: RoleContext = { projectRoot };
  // Whatever was changed in an editor since the last look gets its version first.
  noticeEdits(ctx);
  try {
    const done = await roleFileCommand(action, positionals.slice(1), values, ctx);
    if (done !== null) return done;
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }

  if (action === "usage" && name) return usageCommand(name, values, ctx);

  if (action === "list") {
    // Every file, and the built-in roles no file stands in for: sessions use those as they are.
    const entries: (RoleEntry & { hidden: boolean })[] = [
      ...listAllRoles(ctx),
      ...listRoles(ctx)
        .filter((role) => role.source === "builtin")
        .map((role) => ({ ...role, hidden: false })),
    ];
    const roles = entries.map((entry) => {
      try {
        const role = findRoleIn(entry, ctx)?.role;
        return {
          ...entry,
          description: role?.description ?? null,
          extends: role?.extends ?? null,
          when_to_use: role?.when_to_use ?? null,
          role_list: role?.role_list ?? null,
          in_role_list: role?.in_role_list ?? null,
          lead: role?.lead ?? null,
          error: null,
        };
      } catch (error) {
        return {
          ...entry,
          description: null,
          extends: null,
          when_to_use: null,
          role_list: null,
          in_role_list: null,
          lead: null,
          error: (error as Error).message,
        };
      }
    });
    if (values.json) {
      console.log(JSON.stringify(roles, null, 2));
      return 0;
    }
    if (roles.length === 0) {
      console.log(`No roles. Add example roles with: ${APP_NAME} init --roles`);
      return 0;
    }
    const width = Math.max(...roles.map((role) => role.name.length));
    for (const role of roles) {
      const where = role.hidden
        ? "personal, hidden by the project's role"
        : sourceLabel(role.source);
      const text = role.error ? `BROKEN: ${role.error}` : (role.description ?? "");
      console.log(`${role.name.padEnd(width)}  ${where.padEnd(8)}  ${text}`.trimEnd());
    }
    return 0;
  }

  if (action === "show" && (name || values.main)) {
    const config = await loadConfig(projectRoot);
    const session = values.main
      ? resolveSession({ config, main: true }, ctx)
      : resolveSession({ config, role: name }, ctx);
    if (values.json) {
      console.log(JSON.stringify(session, null, 2));
      return 0;
    }
    const loaded = session.role ? findRole(session.role, ctx) : null;
    const file = loaded ? relative(projectRoot, loaded.path) : "no role file, defaults only";
    const parent = loaded?.role.extends ? `, extends ${loaded.role.extends}` : "";
    const title = values.main ? `main session: ${session.role ?? "no role"}` : (session.role ?? "");
    showSession(`${title} (${file}${parent})`, config, session);
    return 0;
  }

  console.error(ROLE_USAGE);
  return 1;
}

/** Problems with the workflow files: one that does not parse, or a step with an unknown role. */
function checkWorkflows(projectRoot: string, ctx: RoleContext): string[] {
  const problems: string[] = [];
  for (const workflow of listWorkflows(projectRoot)) {
    if (workflow.error) {
      problems.push(`Workflow "${workflow.name}": ${workflow.error}`);
      continue;
    }
    for (const [id, step] of Object.entries(loadWorkflow(projectRoot, workflow.name).steps)) {
      if (step.role && !findRole(step.role, ctx)) {
        problems.push(`Workflow "${workflow.name}", step "${id}": unknown role "${step.role}"`);
      }
    }
  }
  return problems;
}

/** Every problem `dwa config check` reports; `dwa doctor` shows the same list. */
export async function configProblems(projectRoot: string): Promise<string[]> {
  const ctx: RoleContext = { projectRoot };
  let config: Config;
  try {
    config = await loadConfig(projectRoot);
  } catch (error) {
    // Nothing else can be judged without a config that parses.
    return [(error as Error).message];
  }
  const monitor = config.projectMonitor
    ? [
        "The project's config.toml has a [monitor] command, which is not used: only your personal config may name a command to run.",
      ]
    : [];
  const notifications = config.projectNotifications
    ? [
        "The project's config.toml has a [notifications] table, which is not used: which notifications are sent is set in your personal config.",
      ]
    : [];
  return [
    ...monitor,
    ...notifications,
    ...checkSessions(config, ctx),
    ...checkWorkflows(projectRoot, ctx),
  ];
}

/** Roles that name a profile the config does not define: they are not offered for handing work to. */
async function profileNotes(projectRoot: string): Promise<string[]> {
  const ctx: RoleContext = { projectRoot };
  const config = await loadConfig(projectRoot).catch(() => null);
  if (!config) return [];
  const profiles = Object.keys(config.profiles);
  return guideEntries(ctx, { profiles, leads: true })
    .filter((entry) => entry.unavailable)
    .map(
      (entry) => `Role "${entry.name}" is not offered for handing work to: ${entry.unavailable}.`,
    );
}

export async function configCommand(projectRoot: string, args: string[]): Promise<number> {
  if (args[0] !== "check") {
    console.error(`Usage: ${APP_NAME} config check`);
    return 1;
  }
  const problems = await configProblems(projectRoot);
  // Worth knowing, but nothing is broken by them: they never change the result.
  const notes = [...scopeNotes({ projectRoot }), ...(await profileNotes(projectRoot))];
  if (problems.length === 0) {
    const count = listRoles({ projectRoot }).length;
    console.log(`Configuration is fine: ${count} role${count === 1 ? "" : "s"} checked.`);
  }
  for (const problem of problems) console.error(problem);
  if (notes.length > 0) console.log(`\nNotes:\n${notes.map((note) => `  ${note}`).join("\n")}`);
  return problems.length === 0 ? 0 : 1;
}
