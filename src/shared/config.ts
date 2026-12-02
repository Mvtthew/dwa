import { dirname, resolve } from "node:path";
import { z } from "zod";
import {
  type Capabilities,
  ConfigError,
  capabilityFields,
  EffortSchema,
  formatIssues,
  layerCapabilities,
  ModelSchema,
  NAME_PATTERN,
  refuseBothToolLists,
} from "./capabilities.ts";
import { APP_NAME, CLAUDE_COMMAND_ENV, DEFAULT_CLAUDE_COMMAND } from "./constants.ts";
import {
  NOTIFY_CHANNELS,
  NOTIFY_KINDS,
  type NotificationsTable,
  soundProblem,
  TURN_SECONDS_RANGE,
  USAGE_PERCENT_RANGE,
} from "./notify.ts";
import { expandPath, projectConfigPath, userConfigPath } from "./paths.ts";

export { ConfigError, EffortSchema, ModelSchema };

type Env = Record<string, string | undefined>;

const ProfileSchema = z.strictObject({
  /** Executable that starts Claude Code, e.g. "claude" or "~/claude_work". */
  command: z.string().min(1),
  /** Extra arguments placed before the ones dwa adds. */
  args: z.array(z.string()).default([]),
  /** Extra environment variables for sessions using this profile. */
  env: z.record(z.string(), z.string()).default({}),
  /**
   * The Claude config directory this command uses, when it is not `~/.claude` and dwa cannot
   * tell (a wrapper that sets `CLAUDE_CONFIG_DIR` in a way it cannot read). Only used to keep
   * the personal `CLAUDE.md` in it out of sessions; nothing is written there.
   */
  config_dir: z.string().min(1).optional(),
  /**
   * Starts the sessions of this profile in the Claude command's experimental Code Mode: the
   * model writes scripts that call its tools instead of calling them one by one. It belongs to
   * a profile, not a role, because it is a way of starting the command that may change or go
   * with any release of it. See docs/spikes.md (S24).
   */
  code_mode: z.boolean().optional(),
  /**
   * With `code_mode`: whether the agents of the profile run in the `auto` permission mode
   * whatever their role says. On unless this says false. See `codeModeAuto` in roles.ts.
   */
  code_mode_auto: z.boolean().optional(),
});

const KeysSchema = z.strictObject({
  /**
   * Key pressed before a dwa shortcut, in tmux notation ("C-q" is Ctrl+Q). A prefix is the
   * default because Alt/Option shortcuts do not reach the terminal on keyboard layouts where
   * Option types characters (macOS with Polish, German, ...).
   */
  prefix: z
    .string()
    .regex(/^[\w-]+$/, "use tmux key notation such as C-q")
    .optional(),
});

/**
 * What every session gets unless its role says otherwise: the lowest layer under the role files
 * in `.dwa/roles/`. The main session is a role too, so these apply to it as well.
 */
const DefaultsSchema = z.strictObject(capabilityFields).superRefine(refuseBothToolLists);

/** How many `[main] cost_limits` there may be. */
export const MAX_COST_LIMITS = 8;

/**
 * The main session. It runs as a role (`.dwa/roles/main.toml` unless another is named here);
 * a model or effort given here wins over the role's.
 */
const MainSchema = z.strictObject({
  role: z.string().regex(NAME_PATTERN).optional(),
  model: ModelSchema.optional(),
  effort: EffortSchema.optional(),
  /**
   * Whether the main session leads: it is told to hand work to agents and is given the roles
   * and workflows to do it with. On unless this is false.
   */
  leader: z.boolean().optional(),
  /**
   * How the commands that run this project's checks start ("bun test", "make lint"). A main
   * session that leads is reminded of the runner when it runs one itself. Without the key the
   * usual test, build and lint commands count; an empty list turns that reminder off.
   */
  check_commands: z.array(z.string().min(1)).optional(),
  /**
   * How many sessions that lead a part (a role with `lead`) the main session may have running
   * at a time, and how many agents any leading session, the main one included, may have
   * running of its own. A start beyond either is refused. Read at every start, so a change
   * holds from the next one.
   */
  max_subleaders: z.number().int().min(1).max(20).optional(),
  max_workers: z.number().int().min(1).max(20).optional(),
  /**
   * Amounts in dollars at which the workspace says that the main session and its agents have
   * spent that much since the main session began. A warning only: nothing is stopped.
   */
  cost_limits: z.array(z.number().positive().max(100000)).max(MAX_COST_LIMITS).optional(),
  /**
   * The sessions of the workspace run in the Claude command's experimental Code Mode, and
   * whether its agents then run in the `auto` permission mode (on unless false). For every
   * profile that does not say so itself (`[profiles.X] code_mode`, `code_mode_auto`). This is
   * what the switch in the settings writes.
   */
  code_mode: z.boolean().optional(),
  code_mode_auto: z.boolean().optional(),
});

/**
 * What tells a program outside dwa that the workspace changed. Only the personal config is
 * read for it: a project's file must not make dwa run a command.
 */
const MonitorSchema = z.strictObject({
  /**
   * A shell command run when something a monitor would show changed (an agent started, asks,
   * reports, ends, ...), at most about once a second. It gets `DWA_PROJECT`, `DWA_SOCKET` and
   * `DWA_EVENT` and reads the state itself (`GET /state` on the socket).
   */
  command: z.string().min(1).optional(),
});

/**
 * Which of the workspace's own notifications are sent and how (src/shared/notify.ts): a switch
 * per channel and per event, and two numbers. A key that is absent means the default. Only the
 * personal config is read for it: how one is told is the user's, not the project's.
 */
const NotificationsSchema = z.strictObject({
  ...Object.fromEntries(
    [...NOTIFY_CHANNELS, ...NOTIFY_KINDS].map(({ key }) => [key, z.boolean().optional()]),
  ),
  hide_text: z.boolean().optional(),
  turn_seconds: z.number().int().min(TURN_SECONDS_RANGE[0]).max(TURN_SECONDS_RANGE[1]).optional(),
  usage_percent: z
    .number()
    .int()
    .min(USAGE_PERCENT_RANGE[0])
    .max(USAGE_PERCENT_RANGE[1])
    .optional(),
  /** What the sound channel plays: a system sound's name or the path of a sound file. */
  sound_name: z
    .string()
    .refine((value) => soundProblem(value) === null, "not a system sound's name or a path")
    .optional(),
});

/** An MCP server roles can list by name. The fields are those of Claude Code's MCP config. */
const McpServerSchema = z.union([
  z.strictObject({
    type: z.literal("stdio").optional(),
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
  }),
  z.strictObject({
    type: z.enum(["http", "sse"]),
    url: z.string().min(1),
    headers: z.record(z.string(), z.string()).default({}),
  }),
]);

/** A plugin roles can list by name: a directory, relative to the project (or to the personal config directory). */
const PluginSchema = z.strictObject({
  path: z.string().min(1),
});

const catalogue = <T extends z.ZodType>(entry: T) =>
  z.record(z.string().regex(NAME_PATTERN, "use letters, digits, '.', '_' and '-' only"), entry);

/** An agent started together with the workspace. */
const AgentSchema = z
  .strictObject({
    name: z.string().min(1),
    /** Role to run as (a `.dwa/roles/<role>.toml` file). */
    role: z.string().optional(),
    profile: z.string().optional(),
    /** First prompt for the session. */
    task: z.string().optional(),
    /** Anything set here replaces what the role says, for this agent only. */
    ...capabilityFields,
  })
  .superRefine(refuseBothToolLists);

const LayoutSchema = z.strictObject({
  /** Width of the status pane in columns, in a window of 200 columns or fewer. */
  status_width: z.number().int().min(16).max(80).optional(),
  /** Width of the agents pane in columns. */
  agents_width: z.number().int().min(16).max(80).optional(),
  /** Width of the event feed on the right, in columns. */
  feed_width: z.number().int().min(16).max(80).optional(),
  /** Height of the agent pane opened under main, in percent of the centre column. */
  agent_height: z.number().int().min(10).max(90).optional(),
  /** The narrowest main gets, in columns, while agents are shown right of it. */
  main_min_width: z.number().int().min(60).max(200).optional(),
  /** The narrowest a column of agents right of main gets, in columns. */
  agent_min_width: z.number().int().min(40).max(200).optional(),
  /** How far the side columns grow in a wide window, in percent of their width. 100: not at all. */
  side_scale_max: z.number().int().min(100).max(200).optional(),
  /** Whether an agent another session started is shown by itself. On unless this says false. */
  auto_open: z.boolean().optional(),
  /** Whether the logo moves while sessions work. On unless this says false. */
  logo_animation: z.boolean().optional(),
  /**
   * The rates of spending, in dollars a minute, at which the logo's sweep, hot sweep and blaze
   * begin, lowest first (`DEFAULT_LOGO`).
   */
  logo_rates: z
    .array(z.number().positive().max(1000))
    .length(3)
    .refine(
      (rates) => rates.every((rate, index) => index === 0 || rate > (rates[index - 1] ?? 0)),
      {
        message: "give three rates, each higher than the one before",
      },
    )
    .optional(),
});

const ConfigSchema = z.strictObject({
  default_profile: z.string().optional(),
  profiles: z.record(z.string(), ProfileSchema).default({}),
  keys: KeysSchema.default({}),
  agents: z.array(AgentSchema).default([]),
  layout: LayoutSchema.default({}),
  defaults: DefaultsSchema.default({}),
  main: MainSchema.default({}),
  mcp: catalogue(McpServerSchema)
    .refine((servers) => !(APP_NAME in servers), `"${APP_NAME}" is the workspace's own server`)
    .default({}),
  plugins: catalogue(PluginSchema).default({}),
  monitor: MonitorSchema.optional(),
  notifications: NotificationsSchema.optional(),
});

export type Profile = z.infer<typeof ProfileSchema>;
export type Config = Omit<z.infer<typeof ConfigSchema>, "notifications"> & {
  /** `[notifications]` of the personal config; the schema's keys are made from the lists. */
  notifications?: NotificationsTable;
  /**
   * `[defaults]` of the personal config alone, kept when the two files are merged so a value
   * can be traced to the file it is written in. Not a key of either file.
   */
  userDefaults?: Capabilities;
  /** `[defaults]` of the project's config alone, for the same reason. */
  projectDefaults?: Capabilities;
  /** The project's config has a `[monitor] command`, which is not used. Not a key of either file. */
  projectMonitor?: true;
  /** The project's config has a `[notifications]` table, which is not used. Not a key of either file. */
  projectNotifications?: true;
};
export type AgentConfig = z.infer<typeof AgentSchema>;
export type LayoutConfig = z.infer<typeof LayoutSchema>;
export type McpServerConfig = z.infer<typeof McpServerSchema>;
export type PluginConfig = z.infer<typeof PluginSchema>;

export interface ResolvedProfile {
  /** Profile name, or "env" / "default" when no named profile was used. */
  name: string;
  /** Command with `~` and variables expanded. */
  command: string;
  args: string[];
  env: Record<string, string>;
  /** The profile's `config_dir`, expanded; absent when it is not set. */
  configDir?: string;
  /** The profile's `code_mode`, or `[main]`'s for a profile that has none; present only when it is on. */
  codeMode?: true;
  /** The profile's `code_mode_auto = false`: its agents keep their roles' permission modes. Present only then. */
  keepModes?: true;
}

export const EMPTY_CONFIG: Config = {
  profiles: {},
  keys: {},
  agents: [],
  layout: {},
  defaults: {},
  main: {},
  mcp: {},
  plugins: {},
};

/**
 * Parses one config file. With `base` (the directory relative paths in this file start from),
 * plugin paths come back absolute, so they still mean the same after the two files are merged.
 */
export function parseConfig(text: string, source: string, base?: string): Config {
  let raw: unknown;
  try {
    raw = Bun.TOML.parse(text);
  } catch (error) {
    throw new ConfigError(`${source}: invalid TOML: ${(error as Error).message}`);
  }
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) throw new ConfigError(`${source}: ${formatIssues(result.error)}`);
  const config = result.data;
  if (base === undefined) return config;
  const plugins = Object.fromEntries(
    Object.entries(config.plugins).map(([name, plugin]) => [
      name,
      { ...plugin, path: resolve(base, expandPath(plugin.path)) },
    ]),
  );
  return { ...config, plugins };
}

/**
 * Project settings override personal ones. Profiles, keys, layout and the two catalogues are
 * merged entry by entry; the list of agents to start is the project's when it has one, otherwise
 * the personal one. `[monitor]` and `[notifications]` are the personal file's alone.
 */
export function mergeConfig(user: Config, project: Config): Config {
  return {
    default_profile: project.default_profile ?? user.default_profile,
    profiles: { ...user.profiles, ...project.profiles },
    keys: { ...user.keys, ...project.keys },
    agents: project.agents.length > 0 ? project.agents : user.agents,
    layout: { ...user.layout, ...project.layout },
    // Layered like roles are, so one file's allow list and the other's deny list of tools
    // do not both survive.
    defaults: layerCapabilities(user.defaults, project.defaults),
    userDefaults: user.defaults,
    projectDefaults: project.defaults,
    main: { ...user.main, ...project.main },
    mcp: { ...user.mcp, ...project.mcp },
    plugins: { ...user.plugins, ...project.plugins },
    // The personal file's alone: see `MonitorSchema`.
    ...(user.monitor ? { monitor: user.monitor } : {}),
    ...(project.monitor?.command !== undefined ? { projectMonitor: true as const } : {}),
    // The personal file's alone as well: see `NotificationsSchema`.
    ...(user.notifications ? { notifications: user.notifications as NotificationsTable } : {}),
    ...(project.notifications !== undefined ? { projectNotifications: true as const } : {}),
  };
}

async function readConfig(path: string, base: string): Promise<Config> {
  const file = Bun.file(path);
  if (!(await file.exists())) return EMPTY_CONFIG;
  return parseConfig(await file.text(), path, base);
}

export async function loadConfig(projectRoot: string, env: Env = process.env): Promise<Config> {
  const [user, project] = await Promise.all([
    readConfig(userConfigPath(env), dirname(userConfigPath(env))),
    readConfig(projectConfigPath(projectRoot), projectRoot),
  ]);
  return mergeConfig(user, project);
}

export interface ProfileSelection {
  /** Profile set for one agent (`dwa agent spawn --profile`). Highest priority. */
  agentProfile?: string;
  /** Profile chosen for the workspace (`dwa up --profile`). */
  workspaceProfile?: string;
}

/**
 * Picks the Claude command: agent profile, then workspace profile, then `$DWA_CLAUDE_COMMAND`,
 * then `default_profile`, then plain `claude`.
 */
export function resolveProfile(
  config: Config,
  selection: ProfileSelection = {},
  env: Env = process.env,
): ResolvedProfile {
  // What a profile says about Code Mode itself wins over `[main]`, which is for all of them.
  const codeMode = (own: { code_mode?: boolean; code_mode_auto?: boolean } = {}) => ({
    ...((own.code_mode ?? config.main.code_mode) ? { codeMode: true as const } : {}),
    ...((own.code_mode_auto ?? config.main.code_mode_auto) === false
      ? { keepModes: true as const }
      : {}),
  });
  const named = (name: string): ResolvedProfile => {
    const profile = config.profiles[name];
    if (!profile) {
      const known = Object.keys(config.profiles).join(", ") || "none defined";
      throw new ConfigError(`Unknown profile "${name}" (available: ${known})`);
    }
    return {
      name,
      command: expandPath(profile.command, env),
      args: profile.args,
      env: profile.env,
      configDir: profile.config_dir ? expandPath(profile.config_dir, env) : undefined,
      ...codeMode(profile),
    };
  };

  if (selection.agentProfile) return named(selection.agentProfile);
  if (selection.workspaceProfile) return named(selection.workspaceProfile);
  const override = env[CLAUDE_COMMAND_ENV];
  if (override) {
    return { name: "env", command: expandPath(override, env), args: [], env: {}, ...codeMode() };
  }
  if (config.default_profile) return named(config.default_profile);
  return { name: "default", command: DEFAULT_CLAUDE_COMMAND, args: [], env: {}, ...codeMode() };
}

/** Every distinct command a workspace might launch, for `dwa doctor`. */
export function allProfiles(config: Config, env: Env = process.env): ResolvedProfile[] {
  const names = Object.keys(config.profiles);
  if (names.length === 0) return [resolveProfile(config, {}, env)];
  return names.map((name) => resolveProfile(config, { agentProfile: name }, env));
}
