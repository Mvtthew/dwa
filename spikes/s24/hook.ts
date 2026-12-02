// Spike S24: a hook that appends its event, the time and its stdin JSON to a log file, and
// answers as `dwa hook` would when <log>.rules.json says so:
//   { "deny": ["Grep"], "context": { "Read": "text" } }
// `deny` refuses a PreToolUse of that tool with dwa's refusal; `context` hands the text to the
// model as additionalContext after a PostToolUse of that tool.
// Usage (from the settings file): bun hook.ts <log-file> <event>
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const [log, event] = process.argv.slice(2) as [string, string];
const text = await Bun.stdin.text();
let input: Record<string, unknown> = {};
try {
  input = JSON.parse(text);
} catch {}
let said: unknown = null;
const rulesFile = log.replace(/\.hooks\.jsonl$/, ".rules.json");
if (existsSync(rulesFile)) {
  const rules = JSON.parse(readFileSync(rulesFile, "utf8")) as {
    deny?: string[];
    context?: Record<string, string>;
  };
  const tool = String(input.tool_name ?? "");
  if (event === "PreToolUse" && rules.deny?.includes(tool)) {
    said = {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `${tool} is switched off for this session (spike S24).`,
      },
    };
  }
  if (event === "PostToolUse" && rules.context?.[tool]) {
    said = { hookSpecificOutput: { hookEventName: event, additionalContext: rules.context[tool] } };
  }
}
appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), event, said, input })}\n`);
if (said) console.log(JSON.stringify(said));
