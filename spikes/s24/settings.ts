// Spike S24: writes a session's settings file, shaped like `buildClaudeSettings`.
// Usage: bun settings.ts <out-dir> <tag>
// Env: S24_ALLOW (permission allow rules, separated by "|"), S24_DENY (deny rules, the same).
import { join } from "node:path";

const EVENTS = [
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
];
const [out, tag] = process.argv.slice(2) as [string, string];
const log = join(out, `${tag}.hooks.jsonl`);
const list = (value: string | undefined) => (value ? value.split("|") : []);
const hooks = Object.fromEntries(
  EVENTS.map((event) => [
    event,
    [
      {
        hooks: [
          {
            type: "command",
            command: `${process.execPath} ${join(import.meta.dir, "hook.ts")} ${log} ${event}`,
            timeout: 10,
          },
        ],
      },
    ],
  ]),
);
const deny = list(process.env.S24_DENY);
const settings = {
  hooks,
  statusLine: {
    type: "command",
    command: `${process.execPath} ${join(import.meta.dir, "status.ts")} ${join(out, `${tag}.status.jsonl`)}`,
  },
  spinnerTipsEnabled: false,
  preferredNotifChannel: "notifications_disabled",
  prefersReducedMotion: true,
  // The personal file, and this repository's: the scratch project lives under `spikes/out/`,
  // inside the repository, so that the folder is one the user already trusts.
  claudeMdExcludes: [
    `${process.env.HOME}/.claude/CLAUDE.md`,
    join(import.meta.dir, "..", "..", "CLAUDE.md"),
  ],
  autoMemoryEnabled: false,
  permissions: {
    allow: ["mcp__spike", ...list(process.env.S24_ALLOW)],
    ...(deny.length > 0 ? { deny } : {}),
  },
};
await Bun.write(join(out, `${tag}.settings.json`), `${JSON.stringify(settings, null, 2)}\n`);
