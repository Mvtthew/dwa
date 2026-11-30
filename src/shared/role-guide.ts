import {
  findRoleIn,
  listRoles,
  type RoleContext,
  roleLeads,
  roleProfile,
  roleSetting,
} from "./roles.ts";

/** One role as a session that hands work over sees it. */
export interface GuideEntry {
  name: string;
  /** The role's `when_to_use`, or its `description` without one; empty when it has neither. */
  guidance: string;
  /** The model and effort a session of it runs with, from the role or `[defaults]`, when known. */
  model?: string;
  effort?: string;
  /** Why the role cannot be used: its file does not parse. */
  broken?: string;
  /** Why no session of it can be started here: it names a profile the config does not define. */
  unavailable?: string;
}

/** What is said of a role whose profile the config does not define. */
export function missingProfile(profile: string): string {
  return `it runs with the profile "${profile}", which the config does not define ([profiles.${profile}])`;
}

/**
 * The roles a session can hand work to: every role of the project and the personal ones it
 * does not hide, without the session's own role (`except`) and without those that keep
 * themselves out with `in_role_list = false`. With `profiles` (the names the config defines) a
 * role that needs another one is marked: it cannot be started here. A role that leads a part
 * (`lead`) is listed only with `leads`: the main leader alone can start one as such.
 */
export function guideEntries(
  ctx: RoleContext,
  options: {
    except?: string;
    profiles?: string[];
    leads?: boolean;
    /** `[defaults]` of the config: what a role that names no model or effort runs with. */
    defaults?: { model?: string; effort?: string };
  } = {},
): GuideEntry[] {
  const entries: GuideEntry[] = [];
  for (const entry of listRoles(ctx)) {
    if (entry.name === options.except) continue;
    try {
      const role = findRoleIn(entry, ctx)?.role;
      if (!role || role.in_role_list === false) continue;
      if (!options.leads && roleLeads(entry.name, ctx)) continue;
      const guidance = role.when_to_use?.trim() || role.description?.trim() || "";
      const profile = roleProfile(entry.name, ctx);
      const missing =
        profile !== undefined && options.profiles && !options.profiles.includes(profile);
      const model = roleSetting(entry.name, "model", ctx) ?? options.defaults?.model;
      const effort = roleSetting(entry.name, "effort", ctx) ?? options.defaults?.effort;
      entries.push({
        name: entry.name,
        guidance,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(missing ? { unavailable: missingProfile(profile) } : {}),
      });
    } catch (error) {
      entries.push({ name: entry.name, guidance: "", broken: (error as Error).message });
    }
  }
  return entries;
}

function line(entry: GuideEntry): string {
  if (entry.broken)
    return `- ${entry.name}: cannot be used, its file has an error (${entry.broken})`;
  if (entry.unavailable) return `- ${entry.name}: cannot be started here, ${entry.unavailable}`;
  // What a session of the role costs is part of choosing it: the model and effort it runs with.
  const runs = [entry.model, entry.effort].filter(Boolean).join(", ");
  const name = runs ? `${entry.name} (${runs})` : entry.name;
  if (!entry.guidance) return `- ${name}`;
  const lines = entry.guidance.split("\n").map((text) => text.trimEnd());
  if (lines.length === 1) return `- ${name}: ${lines[0]}`;
  return [`- ${name}:`, ...lines.map((text) => (text ? `  ${text}` : ""))].join("\n");
}

/** How long a role's line in a system prompt may be: enough to choose, not the whole text. */
const SHORT_GUIDANCE = 160;

/**
 * A role in one line, for a system prompt: that list is sent with every request of the
 * session, so it carries the first sentence of what the role is for and `list_roles` the rest.
 */
function shortLine(entry: GuideEntry): string {
  const runs = [entry.model, entry.effort].filter(Boolean).join(", ");
  const name = runs ? `${entry.name} (${runs})` : entry.name;
  const text = entry.guidance.replace(/\s+/g, " ").trim();
  if (!text) return `- ${name}`;
  const end = text.search(/[.!?](\s|$)/);
  const first = end === -1 ? text : text.slice(0, end + 1);
  const short =
    first.length > SHORT_GUIDANCE ? `${first.slice(0, SHORT_GUIDANCE - 1).trimEnd()}…` : first;
  return `- ${name}: ${short}`;
}

/**
 * The part of a session's system prompt that lists the roles. Roles whose file is broken or
 * whose profile is not defined are left out, and without any role there is no such part (an
 * empty string).
 */
export function roleGuidePrompt(entries: GuideEntry[]): string {
  const usable = entries.filter((entry) => !entry.broken && !entry.unavailable);
  if (usable.length === 0) return "";
  return [
    "# Roles you can hand work to",
    "",
    "Start one with spawn_agent (role, task). After a name is the model and effort its sessions run with. This list is from the start of your session and says of each role only the first line; list_roles gives the current one in full.",
    "",
    ...usable.map(shortLine),
  ].join("\n");
}

/** What `list_roles` answers: the same lines, with the roles that cannot be used named as such. */
export function roleGuideList(entries: GuideEntry[]): string {
  if (entries.length === 0) return "No roles to hand work to (.dwa/roles/*.toml).";
  return entries.map(line).join("\n");
}

/**
 * The part of a leader's system prompt that lists the project's workflows. Without a usable
 * workflow there is no such part (an empty string).
 */
export function workflowGuidePrompt(
  workflows: { name: string; description: string | null; error: string | null }[],
): string {
  const usable = workflows.filter((workflow) => !workflow.error);
  if (usable.length === 0) return "";
  return [
    "# Workflows you can start",
    "",
    "Start one with run_workflow (name, input) when it fits the job. This list is from the start of your session; list_workflows gives the current one.",
    "",
    ...usable.map((workflow) =>
      workflow.description ? `- ${workflow.name}: ${workflow.description}` : `- ${workflow.name}`,
    ),
  ].join("\n");
}
