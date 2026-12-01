// Spike S20/S21: writes a session's settings file. Usage: bun settings.ts <out-dir> <tag>
// Env: S20_NOTIF (value of preferredNotifChannel, absent when empty), S20_IDLE_MS
// (messageIdleNotifThresholdMs), S20_WAKE=1 (the asyncRewake stand-in on SessionStart and Stop).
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
const wake = {
  type: "command",
  command: `${join(import.meta.dir, "wake.sh")} ${join(out, `${tag}.wake`)}`,
  asyncRewake: true,
  timeout: 3600,
};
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
          ...(process.env.S20_WAKE && ["SessionStart", "Stop"].includes(event) ? [wake] : []),
        ],
      },
    ],
  ]),
);
const settings = {
  hooks,
  spinnerTipsEnabled: false,
  ...(process.env.S20_NOTIF ? { preferredNotifChannel: process.env.S20_NOTIF } : {}),
  ...(process.env.S20_IDLE_MS
    ? { messageIdleNotifThresholdMs: Number(process.env.S20_IDLE_MS) }
    : {}),
  claudeMdExcludes: [`${process.env.HOME}/.claude/CLAUDE.md`],
  autoMemoryEnabled: false,
  permissions: { allow: ["Read", "Bash(ls *)", "Bash(python3 *)"] },
};
await Bun.write(join(out, `${tag}.settings.json`), `${JSON.stringify(settings, null, 2)}\n`);
