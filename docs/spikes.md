# Spike results

Experiments run on 2026-11-24 with Claude Code 2.1.331, tmux 3.8, Bun 1.4.3 on macOS, using real interactive sessions in a private tmux server (`tmux -L dwa-spike`). Scripts are in `spikes/`; raw output goes to `spikes/out/` (not committed).

## Summary

| Spike | Question                                                                                          | Result                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| S1    | Does Claude Code run well in the private tmux server, and can an agent pane be opened under main? | Yes for everything that can be checked from a script. Real-keyboard checks still to do by hand.                       |
| S2    | Can agent state come from hooks and the statusline alone?                                         | Yes.                                                                                                                  |
| S3    | Can a message be delivered to a running session, including an idle one?                           | Yes, three ways. The raw inbox socket is not usable.                                                                  |
| S4    | Can an `ask` tool call block with no timeout?                                                     | Yes for the 35 minutes tested, past both default limits. The longest possible wait is still unmeasured.               |
| S5    | Can a session be cut off from the user-level Claude setup and given only chosen capabilities?     | Yes, with flags plus four keys in the generated settings. Built-in skills and plugins need a decision.                |
| S6    | Can what a running session may use be changed, live or by restarting it with its conversation?    | Live only through the PreToolUse hook. Everything else by a resume restart, with one extra flag.                      |
| S7    | Does a program in a dwa popup get mouse presses, drags and the wheel?                             | Yes, with popup-relative coordinates. A release outside the popup is lost.                                            |
| S8    | When do the tools of an MCP server that connects after the first request reach the session?       | Only with a prompt from the prompt box or a tool result, never on a turn started by a hook.                           |
| S9    | What does a short list of built-in tools save, and can built-in skills be kept out for good?      | About 16k tokens per session. All 20 skills switch off by id; the hook sees the name of any other.                    |
| S11   | Can a hook hand the model a reminder without refusing the tool call?                              | Yes: `additionalContext` after a tool call, also a failed one. Nothing is shown on screen.                            |
| S12   | Does the Claude command's browser integration work under dwa's isolation flags?                   | Yes, with `--chrome` alone. Tools that only look run without an allow rule; tools that act need one in `dontAsk`.     |
| S13   | Can one generated layout string set every pane of the workspace window at once?                   | Yes, with `select-layout` and the old string format. Cells go by pane order. A resize hook fires once per size.       |
| S15   | What reaches an isolated session that is in neither its `--tools` list nor its MCP config?        | A built-in plugin's chart tool (1k tokens, removable by id) and, on the larger models, `EndConversation` (1k tokens). |
| S23   | What does a pane of dwa's own cost in memory?                                                     | About 40 MB each, 14 of them OpenTUI. The count of processes is the cost: one pane a side column.                     |

## S1. tmux composition

Config: `spikes/tmux.conf` (`allow-passthrough on`, `focus-events on`, `extended-keys always`, `extended-keys-format csi-u`, `mouse on`, `escape-time 0`, `remain-on-exit on`).

- Layout built from a script: left column 30 wide, right column 34 wide, centre 134 wide in a 200x50 window. `join-pane -d -v -l 40%` puts an agent's pane under main (main 134x29, agent 134x20). `break-pane -d` sends it back to its own window and a second `join-pane` brings it back. Both sessions redrew correctly at the new size each time.
- `send-keys S-Enter` inserts a newline in the Claude Code prompt instead of submitting, so the tmux to Claude Code half of Shift+Enter works with these settings.
- `#{pane_current_command}` reports `2.1.331` for a Claude Code pane (its process title), so it cannot be used to recognise agent panes. Track pane ids in the daemon.
- Not yet checked, needs a person at a real terminal: Shift+Enter from the outer terminal, paste of multi-line text, mouse wheel scrolling, flicker during long output, and the smallest usable pane height.

## S2. State from hooks and statusline

Per-session settings passed with `--settings <file>` work for hooks and for `statusLine`; nothing was written to user or project settings.

Observed sequence for a prompt that needs a permission:

```
SessionStart
UserPromptSubmit            -> working
PreToolUse (Bash)
PermissionRequest (Bash)    -> needs user (fires at once)
Notification permission_prompt   (about 6 s later, so PermissionRequest is the better signal)
PostToolUse (Bash)          -> working
Stop                        -> idle, with last_assistant_message
```

- Statusline JSON delivered `context_window.used_percentage`, `cost.total_cost_usd` and `rate_limits.five_hour` / `seven_day` with `used_percentage` and `resets_at`. It is re-run every few seconds, so it doubles as a heartbeat.
- `claude agents --json` does list interactive sessions running in tmux, with `status` (`idle`, `waiting`) and `waitingFor: "permission prompt"`. Useful as a cross-check and for recovering state after a daemon restart. It must be run with the same `CLAUDE_CONFIG_DIR` as the sessions.
- `CLAUDE_CODE_MESSAGING_SOCKET` and `CLAUDE_CODE_MESSAGING_TOKEN` are present in the `SessionStart` hook environment.
- A fresh session costs about 3 to 5% of the context window before any work.

Problems found:

- **Inherited environment.** A tmux server started from inside a Claude Code session inherits its `CLAUDE*` variables. The daemon must start tmux and agents with a cleaned environment.
- **The command matters for login.** Plain `claude` and a wrapper that sets `CLAUDE_CONFIG_DIR` are different logins even when they point at the same directory. Plain `claude` was logged out here while `~/claude_me` was logged in. This is what profiles are for, and `dwa doctor` should check login, not only the version.
- **Dialogs before the session starts.** With a config that has not trusted the folder, the session stops at the trust prompt and no hook fires. A logged-out session accepts a prompt, fires `UserPromptSubmit`, and then never fires `Stop`. The daemon needs a start-up timeout that falls back to `claude agents --json` and shows "needs attention". Whether `StopFailure` fires in the logged-out case is not yet checked.

## S3. Delivering a message

| Mechanism                                 | Idle session                              | How it appears to the agent                                                    | Verdict                                                                                                                                         |
| ----------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `asyncRewake` hook used as a mailbox      | Woke and answered within about 2 s        | A turn starting with "Stop hook feedback" and the message in a system reminder | **Primary.** Works for daemon-to-agent messages.                                                                                                |
| Native `SendMessage` between sessions     | Woke and answered                         | `Message from @dwa-spike-b: ...` and a `<cross-session-message>` block         | Works with no permission prompt. Visible to hooks on both sides (`PreToolUse SendMessage` for the sender, `UserPromptSubmit` for the receiver). |
| `load-buffer` + `paste-buffer -p` + Enter | Submitted a two-line message intact       | Ordinary user input                                                            | **Fallback.** Only when hooks say the session is idle.                                                                                          |
| Writing to the inbox socket from outside  | Nothing delivered, no reply on the socket | n/a                                                                            | **Dropped.** The payload format is undocumented; guessing it is not a base to build on.                                                         |

How the mailbox works (`spikes/wait-mail.ts`): a `command` hook with `asyncRewake: true` and a long `timeout` is registered on `SessionStart` and `Stop`. It waits for a message, prints it to stderr and exits with code 2, which wakes the session. The `Stop` after that turn starts the next waiter. A pid file keeps it to one waiter per agent. Two messages in a row were delivered this way.

Later checks with the real implementation (M3): a message woke an idle agent, which replied to the user; `dwa ask` got an answer back from an agent; an agent's blocking `ask` to the user was answered from the CLI and the agent then messaged a second agent, which woke and read it. Not yet tested: a message arriving while the agent is in the middle of a long tool call.

Open points noted at spike time: the waiter should block on the daemon socket instead of polling files; the text is framed as a "Stop hook blocking error", so each message needs a clear header saying who sent it; delivery to a busy session waits for the end of the turn, which is acceptable but should be shown as "queued" in the dashboard.

## S4. Blocking `ask` with no timeout

Documented limits ([mcp](https://code.claude.com/docs/en/mcp.md), [env vars](https://code.claude.com/docs/en/env-vars.md)):

- `MCP_TOOL_TIMEOUT`: wall-clock limit per call, default 100000000 ms (about 28 hours). Maximum not documented.
- `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`: aborts a call with no response and no progress notification; default 30 minutes for stdio servers; `0` disables it.
- `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS`: after 2 minutes a running call is moved to a background task; `0` disables it.

Test (`spikes/ask-mcp.ts`): session started with `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0`, `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT=0`, `MCP_TOOL_TIMEOUT=2000000000`, and an `ask` tool that sends no progress notifications. The answer is supplied after 35 minutes, past both default limits.

Result: the call stayed open for 2,114 seconds (35 minutes) with no abort and no move to the background. `PreToolUse mcp__dwa__ask` fired at 18:08:09, `PostToolUse` at 18:43:23, and the session then answered "blue" and stopped normally. During the wait the session showed as working ("Calling dwa"), and the `PreToolUse` event is enough for the daemon to mark the agent as waiting on a question.

Not measured: waits of many hours, and whether `MCP_TOOL_TIMEOUT=2000000000` is honoured or silently capped.

Design consequence either way: there is still a wall-clock limit somewhere (28 hours by default, about 23 days with the value above if it is honoured). So the question lives in the daemon, not in the tool call. If a call ever ends before the answer, the tool returns "still waiting", the agent calls `wait_for(question_id)` again, and the answer is also sent through the mailbox.

## S5. Isolation and capabilities

Run on 2026-11-24 and 25 with Claude Code 2.1.331, real interactive sessions (`~/claude_me`, Haiku) in a private tmux server (`tmux -L dwa-spike5`). Scripts are in `spikes/s5/`: `setup.sh` builds a scratch project (its own `CLAUDE.md`, `.claude/settings.json`, two project skills, a `.mcp.json` server) and the per-variant files, `variants.sh` lists every variant that was run, `probe.sh` and `cap.sh` save the screens of `/context all`, `/mcp`, `/skills`, `/hooks`, `/permissions`, `/plugin` and `/status`. Every result is a difference against a baseline session with no extra flags. A model turn was used only where the screens could not tell (which tools exist, which instructions were loaded).

The user-level setup tested against: a status line command, seven hooks, four personal agents, seven personal skills and commands, ten skills synced from claude.ai, three claude.ai connectors, a personal `CLAUDE.md`, auto-memory, and `enabledPlugins` (one installed plugin, built-in plugins switched off).

### What each mechanism does

| Mechanism                                                      | Effect seen                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--setting-sources project,local`                              | Still logged in on the subscription. Gone: user hooks, user status line, personal agents, personal skills and commands, skills synced from claude.ai, the user's installed plugin. Kept: project settings, project skills, project `CLAUDE.md`. **Not** gone: the personal `CLAUDE.md`, auto-memory, claude.ai connectors.                                               |
| `--setting-sources project`                                    | As above, but approvals stored in `.claude/settings.local.json` are ignored, so the project MCP server dialog comes back at every start.                                                                                                                                                                                                                                 |
| `--setting-sources ""`                                         | Accepted. Also drops project settings and project skills. Not what dwa wants.                                                                                                                                                                                                                                                                                            |
| `claudeMdExcludes: ["<config dir>/CLAUDE.md"]` in `--settings` | The personal `CLAUDE.md` is no longer loaded; project `CLAUDE.md` files stay.                                                                                                                                                                                                                                                                                            |
| `autoMemoryEnabled: false` in `--settings`                     | The auto-memory `MEMORY.md` is no longer loaded.                                                                                                                                                                                                                                                                                                                         |
| `--mcp-config <file>` alone                                    | Adds the server next to the project servers and the claude.ai connectors.                                                                                                                                                                                                                                                                                                |
| `--strict-mcp-config --mcp-config <file>`                      | Only the servers in the file. claude.ai connectors are gone, and so are the project `.mcp.json` servers and the MCP servers of plugins. No approval dialog for project servers, also in a project that never approved them.                                                                                                                                              |
| `--tools "Read,Grep,Glob"`                                     | The session has exactly those built-in tools plus the MCP tools (`mcp__dwa__ping` was listed and callable).                                                                                                                                                                                                                                                              |
| `--disallowedTools "Edit,Write"`                               | Those two are gone; everything else stays, MCP tools included.                                                                                                                                                                                                                                                                                                           |
| `permissions` in `--settings`                                  | `allow: ["mcp__dwa"]` suppresses the prompt in `manual` mode (without it the prompt appears). `deny` rules and `defaultMode` apply.                                                                                                                                                                                                                                      |
| `--permission-mode <mode>`                                     | `manual`, `acceptEdits`, `auto`, `dontAsk` and `plan` start directly. `bypassPermissions` stops at a confirmation dialog whose default is "No, exit".                                                                                                                                                                                                                    |
| `--plugin-dir <dir>` (repeatable)                              | Loads with user settings skipped. Skills appear as `<plugin>:<skill>` and are "locked by plugin". The plugin's own MCP server loads only without `--strict-mcp-config`.                                                                                                                                                                                                  |
| A generated plugin directory                                   | A folder with `.claude-plugin/plugin.json` and `skills/<name>` as a symlink to a skill folder elsewhere delivers that skill to one session (`dwa:dwaskill`).                                                                                                                                                                                                             |
| `Skill(<name>)` deny rule                                      | The skill cannot be run ("blocked by permission rules") but is still listed to the model and still costs context.                                                                                                                                                                                                                                                        |
| `skillOverrides: {"<name>": "off"}` in `--settings`            | The skill is gone from the session and from the context ("locked by flag"). Works for project skills and for built-in skills. Other values: `name-only`, `user-invocable-only`.                                                                                                                                                                                          |
| `--agents '<json>' --agent <name>`                             | Works interactively with the JSON as one argument (8 KB tested). The role text, `--append-system-prompt` and the project `CLAUDE.md` were all in effect together. A file path in place of the JSON is refused outside `--print`.                                                                                                                                         |
| `--append-system-prompt-file <file>`                           | Works interactively.                                                                                                                                                                                                                                                                                                                                                     |
| `statusLine` command that prints nothing                       | No status row at all when first tested. With Claude Code 2.1.332 (2026-11-26) an empty row stays under the prompt box, also with `padding: 0` and with a command that exits non-zero; only leaving `statusLine` out removes it, and with it the figures. So `dwa statusline` prints one line. The user's own status line is already gone once user settings are skipped. |

### Problems found

- **Built-in plugins and skills come back.** With user settings skipped, the user's `enabledPlugins` no longer applies, so built-in plugins the user had switched off are on again (one of them brought its own MCP server and tool), and about 20 built-in skills (3.2k tokens) are always present. `enabledPlugins: {"<id>": false}` and `skillOverrides` in `--settings` switch them off one by one, but the ids are Claude Code's and can change between versions. `--disable-slash-commands` removes all skills at once, the wanted ones too.
- **A built-in skill can start a subagent without the `Agent` tool.** Seen on 2026-11-26 in a workspace session with `Agent` and `Workflow` removed: asked for a review, the session called `Skill(code-review)` and the screen showed "Running in the background". Not run as an experiment; read from the 2.1.332 executable: a skill runs as a fork when its `SKILL.md` says `context: fork`, and `code-review` is the one built-in skill that chooses a fork by itself. `skillOverrides` is what takes it away. A project skill with `context: fork` forks the same way; dwa takes such a skill out of the session and starts it as an agent of the workspace (`agentSkills`). A plugin's skill with `context: fork` is not handled.
- **Project MCP servers need merging.** `--strict-mcp-config` is the only thing that removes the claude.ai connectors, and it removes the project's `.mcp.json` servers as well. To keep "project files stay loaded", the generated MCP file must include them.
- **Plugin MCP servers** do not load under `--strict-mcp-config` either. A plugin that needs its server must have it copied into the generated MCP file.
- **An allow list hides `Skill`.** With `--tools`, a role that lists skills also needs `Skill` in the list.
- **tmux command length.** One tmux command carries between 16 and 20 KB. A larger role prompt cannot be passed as an argument through tmux directly. Starting the pane with `sh -c 'exec <command> ... --agents "$(cat <file>)"'` worked with 100 KB and still runs the unmodified command.
- **The status line is not a heartbeat when idle.** An idle session did not re-run the command (one call in 30 s across eight sessions, and that was a session starting). With `"refreshInterval": 5` in the `statusLine` entry it ran every 5 s. This corrects the S2 note that it is re-run every few seconds.
- **Start-up dialogs.** A new folder stops at the trust prompt and then, without `--strict-mcp-config`, at a second dialog per unapproved project MCP server; both default to the negative answer. A notice about auto mode being the default is shown once more when user settings are skipped; it does not block.
- **Temp directories behave differently.** In a project under `/private/tmp` no project `CLAUDE.md` was loaded even in the baseline, and the personal one disappeared with `--setting-sources project,local`. In a normal directory both loaded. Do not test memory loading in a temp directory.
- **Parent directories.** A project `CLAUDE.md` above the project's git root was still loaded (the scratch repository sat inside this repository).

### Recommended launch for an isolated session

```
<profile command> --setting-sources project,local
  --settings <generated.json> --strict-mcp-config --mcp-config <generated.json>
  [--tools <list> | --disallowedTools <list>] [--permission-mode <mode>]
  [--plugin-dir <catalogue plugin>]... [--plugin-dir <generated skills plugin>]
  [--agents '<json>' --agent <role>] --append-system-prompt-file <file>
```

Generated settings: hooks, `statusLine` (silent command, with `refreshInterval` if a heartbeat is wanted), `permissions` (`allow` with `mcp__dwa`, the role's `allow` and `deny`), `claudeMdExcludes` with the personal `CLAUDE.md` of the profile's config directory, `skillOverrides` set to `off` for project skills the role does not list. Hooks from the generated settings fired with user settings skipped (`SessionStart`, `UserPromptSubmit`). Generated MCP file: `dwa`, the role's catalogue servers, and the servers from the project's `.mcp.json`.

Not tested: `asyncRewake` hooks under these flags (the mailbox), `--plugin-url`, HTTP MCP servers in the generated file, whether the role text passed with `--agents` replaces or extends the default system prompt (the session still opened with the Claude Code identity line and the token count did not settle it), user permission rules (the test profile has none), and managed (policy) settings.

## S6. Changing a running session

Run on 2026-11-25 with Claude Code 2.1.332, real interactive sessions (`~/claude_me`, Haiku unless noted) in a private tmux server (`tmux -L dwa-spike6`), in the S5 scratch project with the S5 isolation flags and `--permission-mode manual`. Scripts are in `spikes/s6/`: `run.sh` starts a session in a window, `say.sh` types a line and prints the screen, `settings.ts` writes a session settings file whose hooks call `hook-log.ts` (it records every hook call in `spikes/out/s6/hooks.jsonl`), `list-tools.ts` and `http-mcp.ts` are for the MCP part. What a session can do was checked by making it call the tool, not by asking: after a restart a model repeats the tool list it remembers from the conversation.

### What was tried

| Question                                                 | What was done                                                                                                                                                                                                  | Result                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Is the `--settings` file re-read while the session runs? | Added to the file of a running session, one after another: an allow rule (`Bash(touch *)`), deny rules (`Read(./file.txt)`, `Edit`, `mcp__extra__ping`), a `UserPromptSubmit` hook, `skillOverrides`.          | No. None of them took effect in later turns: the command still asked, the file was read, the MCP tool still asked, the hook never ran, the skill stayed listed.                                                                                                                  |
| Can anything change live?                                | The `PreToolUse` hook command already in the settings read a file on every call and answered with `hookSpecificOutput.permissionDecision`.                                                                     | Yes. `deny` refused the call (built-in and MCP tools alike) and the model was given the reason text. `allow` ran a command that otherwise asks in manual mode. The file was changed while the session ran and applied to the next call. The tool stays in the model's tool list. |
| Bare names in `permissions.deny`, at launch              | `["Edit", "Bash", "mcp__extra__ping"]` in one session, `["mcp__extra"]` in another.                                                                                                                            | The tools are removed from the session, the same as `--disallowedTools`: not listed, and "No such tool" on a call. A server name removes all of its tools, `mcp__<server>__<tool>` removes one.                                                                                  |
| Restart with `--resume <session-id>`                     | Left the session with `/exit`, then started the command again with `--resume`, a different `--tools`, a different `--settings` file, a different `--mcp-config` and a different `--append-system-prompt-file`. | The conversation continued (a word given before was recalled). Tools, settings (hooks, deny rules) and MCP servers of the new launch applied. The new appended prompt did not.                                                                                                   |
| Appended prompt on resume                                | Resumed with a new prompt file, with inline `--append-system-prompt`, with `--fork-session`, and with `--system-prompt-snapshot off`.                                                                          | The system prompt is recorded on the first request and reused on every resume, whatever the new launch passes (`--help` says so under `--system-prompt-snapshot`). Only `--system-prompt-snapshot off` on the resuming launch made the new prompt apply.                         |
| Session id                                               | Hook records of the resumed session.                                                                                                                                                                           | Same `session_id` and the same transcript file; `SessionStart` reports `source: "resume"`. `--session-id` together with `--resume` exits with status 1 unless `--fork-session` is added, which gives the new id and `source: "fork"`.                                            |
| Stopping the old process                                 | `/exit`, and killing the tmux window (idle, with a background shell running, and in the middle of a response).                                                                                                 | Both fire `SessionEnd` and leave a transcript that resumes. After a kill in the middle of a turn the resumed session knows the turn was cut off and waits for input; it does not continue by itself. A background shell is reported as not finished.                             |
| Under isolation                                          | All of the above ran with `--setting-sources project,local` and `autoMemoryEnabled: false`.                                                                                                                    | No difference.                                                                                                                                                                                                                                                                   |

### Built-in tools

Asked of a session with no tool restrictions (Fable 5.2 and Haiku 5.5 gave the same list, except that only Fable has `EndConversation`).

- Loaded at start: `Agent`, `Artifact`, `AskUserQuestion`, `Bash`, `Edit`, `ListAgents`, `Read`, `ReportFindings`, `ScheduleWakeup`, `Skill`, `ToolSearch`, `Workflow`, `Write`
- Deferred (loaded through `ToolSearch`): `ArtifactComments`, `ArtifactData`, `CronCreate`, `CronDelete`, `CronList`, `DesignSync`, `EndConversation`, `EnterPlanMode`, `EnterWorktree`, `ExitPlanMode`, `ExitWorktree`, `McpTaskCheck`, `Monitor`, `NotebookEdit`, `PushNotification`, `RemoteTrigger`, `SendMessage`, `SendToProject`, `SendToProjectContext`, `TaskStop`, `WebSearch`
- Only when named in `--tools`: `Glob`, `Grep`, `TaskCreate`, `TaskGet`, `TaskList`, `TaskUpdate`. `Glob` and `Grep` also appear by themselves when `Bash` is denied.
- Names that gave nothing in `--tools`: `TodoWrite`, `LS`, `MultiEdit`, `BashOutput`, `KillShell`, `TaskOutput`, `LSP`. `Task` gives `Agent`. An unknown name is ignored without an error. `WebFetch` was on this list by mistake: it works when named (S17).
- With `--tools` nothing is deferred and there is no `ToolSearch` unless it is named. Denying `Bash` also removes `Monitor`.
- The built-in `easel` plugin adds `mcp__easel__chart` in every session.

- **Without the subagent tools, in plan mode** (2026-11-25, Haiku, a scratch project made with `dwa init --roles`, the main role with `permission_mode = "plan"`). The session is started with `--disallowedTools Agent,Workflow`. Asked to delegate an exploration, it called `list_agents` and then `spawn_agent` with the `explore` role, and the agent started. Plan mode asks before every dwa tool call (`list_agents`, `spawn_agent`, `wait_for`) although `mcp__dwa` is in `permissions.allow`: the allow rule does not count there. A hook's `permissionDecision: "allow"` on `PreToolUse` changes nothing either (the input has `permission_mode: "plan"`, the dialog still comes). What works is the `PermissionRequest` hook answering `{"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {"behavior": "allow"}}}`: the call runs with "Allowed by PermissionRequest hook" and no dialog. `dwa hook` does that for `mcp__dwa__*` in plan mode. A tool named in `permissions.deny` (`mcp__dwa__report_progress`) is not in the session at all, so the approval cannot bring it back.

### Listing an MCP server's tools from dwa

`spikes/s6/list-tools.ts` uses the client of the MCP SDK already in `package.json` (1.32.2): `new Client(...)`, `client.connect(transport, { timeout })`, `client.listTools(undefined, { timeout })`, `client.close()`, with `StdioClientTransport` (`command`, `args`, `env`, `stderr: "ignore"`), `StreamableHTTPClientTransport` or `SSEClientTransport` (`requestInit.headers`).

| Case                                                         | Result                                                                | Time         |
| ------------------------------------------------------------ | --------------------------------------------------------------------- | ------------ |
| stdio server (`spikes/s5/echo-mcp.ts`)                       | tools listed                                                          | 62 ms        |
| HTTP server with a required header (`spikes/s6/http-mcp.ts`) | tools listed                                                          | 25 ms        |
| command not installed                                        | error `Executable not found in $PATH`                                 | 5 ms         |
| process that never answers                                   | `Request timed out` at the given timeout; `close()` ended the process | 2 s (as set) |
| process that exits at once                                   | `Connection closed`                                                   | 0.3 s        |
| HTTP without the header, or nothing listening                | error with the server's answer, or `ECONNREFUSED`                     | 4 ms         |

### What this means for dwa

- **Live, without a restart:** only decisions made by the `PreToolUse` hook. dwa already runs that hook in every session, so blocking a tool (built-in, MCP server or single MCP tool) or letting a call through can apply from the next tool call if the hook asks the daemon. The tool stays visible to the model and costs context; it is refused on use with the reason dwa gives.
- **Needs a restart:** removing a tool from the session or adding one (`--tools`, `--disallowedTools`, deny rules), permission rules in the settings file, the permission mode, MCP servers, plugins, skills, hooks, and the role prompt.
- **Restart command:** the normal launch with `--resume <session-id>` in place of `--session-id <id>` and, so that a changed role prompt applies, `--system-prompt-snapshot off`:

  ```
  <profile command> --setting-sources project,local [--tools <list> | --disallowedTools <list>]
    --resume <session-id> --system-prompt-snapshot off --name <name>
    --settings <generated.json> --strict-mcp-config --mcp-config <generated.json>
    --append-system-prompt-file <file> [--permission-mode <mode>] [--plugin-dir <dir>]...
  ```

  The session id, and with it the agent's row and its hook records, stays the same. Never add `--session-id` to it.

- **Stopping the old process:** killing the pane is enough, also in the middle of a turn.
- **After a restart the session must be told what changed.** It waits for input and still believes it has the tools it had before, so dwa should send it a message such as "You were restarted; you no longer have Write" and, after a turn that was cut off, ask it to carry on.
- **Tool list for dwa:** the three groups above. `Glob`, `Grep` and the `Task*` tools exist only for an allow list, so the dialog should offer them only for roles that use `tools`.

Not tested: whether a hook `allow` wins over a deny rule in the settings (expected not to); a hook decision of `ask`; what later resumes do after one launch with `--system-prompt-snapshot off` when the flag is left out again; the prompt after the conversation was compacted; `--continue`; resume with `--plugin-dir` changes or changed skills; resume across a Claude Code update; a restart of a session that is waiting at a permission prompt or inside a blocking dwa `ask`; listing the tools of an HTTP server that needs OAuth.

## S7. Mouse in a popup

Run on 2026-11-25 with tmux 3.8 and `@opentui/core` 0.9.9. The question: does a program in a `display-popup` of the dwa server get mouse presses, drags and the wheel, so that the workflow designer can be used with the mouse? Scripts are in `spikes/s7/`. `run.sh` starts two private tmux servers, neither the user's: `dwa-s7-outer` plays the terminal (120 by 40) and runs a client of `dwa-s7-inner`, which has the config dwa generates (`conf.ts` prints it). Mouse input is typed into the outer pane as SGR mouse sequences, as a terminal sends them. `log-mouse.ts` is an OpenTUI program that records every mouse event it receives.

| Question                                   | What was done                                                            | Result                                                                                                                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Press, drag, release                       | Press at one cell of the popup, two moves with the button held, release. | All delivered: `down`, `drag`, `drag`, `dragEnd`, `up`, without `enableMouseMovement`.                                                                                            |
| Coordinates                                | Compared the cell typed with the cell received.                          | Relative to the popup's content: the program sees its own top left cell as 0,0.                                                                                                   |
| Wheel                                      | Wheel up and down over the popup.                                        | Delivered as scroll events with the direction. tmux does not enter copy mode.                                                                                                     |
| Drag out of the popup, release outside     | Press inside, move across the border, release over the pane behind.      | Events stop at the border: the program gets the moves inside and then nothing, not even the release. Its next press arrives normally.                                             |
| Press outside the popup                    | Press and release on the pane behind.                                    | Nothing reaches the program or the pane, and the popup stays open.                                                                                                                |
| Drag on the popup's border                 | Press on the border, move, release.                                      | The popup does not move or resize. The press is not delivered; the moves and the release inside are.                                                                              |
| A second `display-popup` while one is open | Ran `display-popup` with another command and size.                       | Returns at once with status 0 and starts nothing. The open popup keeps its program and size, but its title is replaced by the new request's (here: none).                         |
| The designer itself                        | `dwa wizard design` in the popup on a scratch project; dragged a step.   | The places to put the step appear while it is carried; releasing on one moves the step, the picture is redrawn and the draft is written. `u` takes it back and removes the draft. |

What this means for dwa:

- **Drag works** in the popup with the config as generated; no extra tmux setting is needed.
- **A release outside the popup is lost.** The designer stays in "a step is picked up" with the places still marked, which is the keyboard's move mode: a click on a place, or esc, ends it. Nothing is changed by the lost release.
- **A popup request while a popup is open does nothing.** So a workflow saved by an agent is announced with a message as well as a popup, and the popup is only asked for when the workflow is new. The title of the open popup may change to the new request's.

Not tested: other terminals than the outer tmux that played one here (a real terminal may send drags at a different rate), the wheel over a picture larger than the popup with a real mouse, and a client attached over SSH.

## S8. MCP tools that connect after the first request

Run on 2026-11-26 with Claude Code 2.1.332, 77 real interactive sessions (`~/claude_me`, Haiku) in a private tmux server (`tmux -L dwa-spike8`), in the S5 scratch project with the S5 isolation flags, `--permission-mode dontAsk` and `mcp__probe` allowed. The question: when a session's first request goes out before its MCP server has connected, when do that server's tools reach the model? Scripts are in `spikes/s8/`: `probe-mcp.ts` is the S5 echo server with a delay before it connects (0 ms, which connected 0.15 to 0.9 s after launch like dwa's own server, and 4000 ms), `run.sh` starts a session in a window, `settings.ts` writes its settings and MCP config, `hook.ts` records hook calls and blocks a stop when told to, `say.sh` types or pastes a line, `paste-at.ts` pastes a prompt a set time after the server connected, `report.ts` prints a session's timeline. Nothing was judged from the screen: `report.ts` reads the transcript (every API request with its tool list, the `deferred_tools_delta` attachments, the tool calls) and the connection time from Claude Code's MCP log. That log is written 0.8 to 1.0 s after the moment it records, so where timing mattered the probe server wrote the time of the `initialized` notification to a file itself; the two times agreed within about 30 ms. Every case ran with `--tools Read,Bash` (no `ToolSearch`, MCP tools given in full) and most also without `--tools` (`ToolSearch` present, MCP tools deferred).

How a late tool arrives: not through the request's `tools`. Claude Code works out what changed since the last announcement and records a `deferred_tools_delta` attachment; the request then carries a "The following tools just became available" block with the definition (`--tools`) or the name for `ToolSearch` (default set). A request made before that attachment has no trace of the tool, and its attachment lists the server as pending. So "has the tool" below means: the attachment naming `mcp__probe__ping` came before the request. Only a server connected before the first prompt has its tools in `tools` itself.

| Case                                          | What was done                                                                                                                                                                                                                                                                                                                             | Result                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Task as launch argument                    | The task to call `ping` or answer NO TOOL, as the last argument. Delay 0 (9 sessions) and 4000.                                                                                                                                                                                                                                           | Never has the tool, with either delay and either tool set. With delay 0 the tool list was taken 0.05 to 0.45 s before the server connected, and the request left 0.01 to 0.36 s after it connected, still without the tool. With `--tools` the model answered NO TOOL (or said the server was still connecting). With `ToolSearch` it answered NO TOOL in 2 of 13 sessions and searched in the others (see the `ToolSearch` row). |
| 2. Stop blocked by a `Stop` hook              | After the NO TOOL turn the hook exited 2 with the instruction on stderr, twice, the second 5 s after the first. With delay 4000 the first block came 6 s after the connection.                                                                                                                                                            | No. The continued turns (1 to 11 s after the connection) got no attachment and no tool, and the model answered NO TOOL each time with `--tools`. With `ToolSearch` there was no announcement either, but the model searched anyway in 2 of 3 such turns, found the tool and called it.                                                                                                                                            |
| 3. Woken by an `asyncRewake` hook             | Session idle after NO TOOL; the S3 mailbox waiter (armed on `SessionStart` and `Stop`) delivered the instruction 18 to 23 s after the connection, and with delay 0 again 40 s later. `--tools` only.                                                                                                                                      | No. No attachment, no tool, NO TOOL again, each time and with both delays.                                                                                                                                                                                                                                                                                                                                                        |
| 4. Typed prompt                               | Session idle after NO TOOL; the instruction typed with `send-keys`, and in other sessions pasted with `paste-buffer -p`, 9 to 56 s after the connection.                                                                                                                                                                                  | Yes, every time. The attachment is written with the prompt and the model called `ping` (through `ToolSearch` in the default set).                                                                                                                                                                                                                                                                                                 |
| After 4                                       | In the case 3 session with delay 4000: one typed prompt, then another wake through the `asyncRewake` hook.                                                                                                                                                                                                                                | The wake now had the tool. Once announced it stays.                                                                                                                                                                                                                                                                                                                                                                               |
| 5. A built-in tool call first                 | Task as launch argument: run `echo hi` with Bash, then call `ping`. `--tools` only.                                                                                                                                                                                                                                                       | Delay 0: yes. The attachment came with the Bash result and the next request, 1.4 s after the connection, had the tool. Delay 4000: the Bash result came 2.5 s before the connection, its attachment still listed the server as pending, and the model answered NO TOOL.                                                                                                                                                           |
| 6. No task argument, task typed later         | Typed 1.0 s after the MCP log reported the connection (3 sessions) and 14 to 19 s after it (4 sessions); delays 0 and 4000, both tool sets.                                                                                                                                                                                               | Yes. With `--tools` the tool is in the first request's `tools`; in the default set it is in the first list of deferred tools.                                                                                                                                                                                                                                                                                                     |
| 6. Task typed before the connection           | Delay 4000, typed as soon as the prompt box appeared (3 s before the connection).                                                                                                                                                                                                                                                         | No, the same as case 1. A prompt typed 44 s later brought the tool (case 4).                                                                                                                                                                                                                                                                                                                                                      |
| 6. Pasted right after the connection          | No task argument, `--tools`. The task pasted with `paste-buffer -p` 0, 250 and 500 ms after the server's handshake and Enter 300 ms later, so the prompt was submitted 0.4, 0.6 and 0.9 s after the connection. Delays 0 and 4000; the 0 ms gap 5 times, the others twice.                                                                | Yes in all 9 sessions: the tool was in the first request's `tools`. The shortest was a paste 22 ms and Enter 363 ms after the connection. Watching the MCP log instead gave a paste 0.8 to 1.0 s after the connection (12 sessions, all with the tool).                                                                                                                                                                           |
| First turn started by the mailbox             | No task argument, never prompted, waiter armed on `SessionStart`; the instruction delivered 5 to 10 s after the connection. Delays 0 and 4000.                                                                                                                                                                                            | With `--tools`: yes, the tool was in the first request's `tools` and was called (2 sessions). Default set: the request carried no list of deferred tools at all, neither `mcp__probe__ping` nor the built-in ones; the model searched anyway, found the tool, and the list came with that result (2 sessions).                                                                                                                    |
| Two servers, one still pending                | `probe` with delay 0 and `probe2` with delay 4000, `--tools`. The task to call `ping` of `probe2` pasted 1 s after `probe` connected, 2.5 s before `probe2` did.                                                                                                                                                                          | The first request had `mcp__probe__ping` in `tools` and not `mcp__probe2__ping`; the attachment listed `pendingMcpServers: ["probe2"]`. The model answered that `probe2` was still connecting and ended the turn.                                                                                                                                                                                                                 |
| Two servers, with `WaitForMcpServers`         | The same with `--tools Read,Bash,WaitForMcpServers`, 2 sessions.                                                                                                                                                                                                                                                                          | Both times the model called `WaitForMcpServers {"servers":["probe2"]}`, which returned 0.04 s after `probe2` connected; the attachment with that result added `mcp__probe2__ping` and the model called it in the same turn.                                                                                                                                                                                                       |
| `ToolSearch` on a pending server              | Seen in 7 sessions of the default set with delay 4000 where the model searched before the connection.                                                                                                                                                                                                                                     | The `ToolSearch` call did not return until the server had connected (under 0.1 s after), then returned the tool, and the model called it. The documentation describes this wait.                                                                                                                                                                                                                                                  |
| 7. `WaitForMcpServers`                        | The documentation names this tool for sessions without tool search. It is not in a `--tools Read,Bash` session; `--tools Read,Bash,WaitForMcpServers` gives it. Delay 0 and 4000, task as launch argument.                                                                                                                                | The model called `WaitForMcpServers {"servers":["probe"]}` by itself in both sessions; the call returned when the server was connected, the attachment came with its result and `ping` was called in the same turn. With `ENABLE_TOOL_SEARCH=false` and no `--tools` the tool is present too, but the model answered NO TOOL without calling it (2 sessions).                                                                     |
| 7. Settings documented as making startup wait | `MCP_CONNECTION_NONBLOCKING=0` in the environment (once as `false`, once in the settings file's `env`), also with `MCP_CONNECT_TIMEOUT_MS=15000`; `alwaysLoad: true` on the server; both together; `CLAUDE_CODE_MCP_STARTUP_WAIT_MS=10000` (documented for non-interactive sessions only). Task as launch argument, delays 0, 4000, 8000. | None made the session wait: in all 14 sessions the first request left as before and had no tool. The variable was in the process environment (checked with `ps`). `alwaysLoad` did change how the tool was given once it arrived (in full, not deferred). `--help` and `mcp --help` list no option for this.                                                                                                                      |

### What this means for dwa

- **A task passed as the launch argument never has the dwa tools in its first request.** A fast server does not help: the tool list is taken when the prompt is submitted, before the connection, even when the request itself leaves after it.
- **Tools that connected late are announced at two moments only:** when a prompt is submitted from the prompt box (typed or pasted), and with a tool result inside a turn. A turn started by a blocked `Stop` or by the `asyncRewake` mailbox announces nothing, however long after the connection.
- **The first request of a session takes the servers connected at that moment,** whatever starts it. With `--tools` a mailbox message as the very first turn has the tools. In the default set that turn gets no list of deferred tools, so the model has the dwa tools only if it searches for them unasked.
- **This explains both real sessions.** One made a built-in tool call first and had the tools on the next request. The other ended its first turn without a tool call and was then fed only by hooks, so the tools never arrived.
- **What worked here to give the first turn its tools:** start the session with no task and submit the task through the prompt box once the server has connected. A paste right after the server's handshake with Enter 300 ms later was enough in 5 of 5 sessions, and nothing shorter was tried. The signal has to come from dwa's own MCP server (the `initialized` notification here): Claude Code's MCP log is about a second late.
- **What worked but depends on the model:** `WaitForMcpServers` in the tool list of a session that uses `--tools`, and `ToolSearch` in the default set. Both wait for a pending server and bring the tools in the same turn, if the model calls them. Haiku called `WaitForMcpServers` in 4 of 4 sessions that had it through `--tools`, and did not always search.
- **The mailbox cannot repair a session that lacks the tools.** A message delivered by the hook leaves it as it is; one pasted prompt, or any tool call the model makes, fixes it for the rest of the session.
- **The documented startup-wait settings did nothing for an interactive session in this version**, so they are not a fix by themselves.

Not tested: Enter sooner than 300 ms after the paste, or a paste before the handshake has finished; the paste gaps in the default set; `--resume` (the documentation describes a 10 s hold for a tool call from the saved conversation); a server that fails to connect or connects after `MCP_TIMEOUT`; a server that changes its tools later (`list_changed`); more than two servers; other models than Haiku; whether a `UserPromptSubmit` or `SessionStart` hook can hold the first prompt until the server is connected; a native `SendMessage` from another session as the waking event.

## S9. A short tool list and built-in skills

Run on 2026-11-26 with Claude Code 2.1.332, five real interactive sessions (`~/claude_me`, Haiku) in a private tmux server (`tmux -L dwa-spike9`), in the S5 scratch project with `--setting-sources project,local --strict-mcp-config` and one MCP server. Scripts are in `spikes/s9/`: `start.sh` starts a variant and accepts the trust prompt, `probe.sh` saves the screen of a slash command, `hook-log.sh` is a `PreToolUse` hook that saves what it is given. The numbers are those of `/context all` in a session that has not been prompted yet.

| Variant                                                                     | Total | System tools | MCP tools | Skills |
| --------------------------------------------------------------------------- | ----- | ------------ | --------- | ------ |
| No tool flags                                                               | 28.5k | 21.3k        | on demand | 3.2k   |
| `--disallowedTools Agent,Workflow`, all 20 built-in skills `off`            | 24.8k | 20.8k        | on demand | 48     |
| `--tools Read,Edit,Write,Bash,Glob,Grep,Skill,AskUserQuestion,ExitPlanMode` | 12.7k | 4.8k         | 1.3k      | 3.2k   |
| The same `--tools`, all 20 built-in skills `off`                            | 12.7k | 8k           | 1.3k      | 48     |

The last row's total and its parts do not add up (the screen showed the same total as the row above and a larger tools figure); the parts of the other rows do. The sizes are the screen's estimates.

- **A list of nine tools costs under 5k tokens, no list costs 21k.** Without `--tools` the definitions of the tools loaded at the start are sent whole and the rest are named for `ToolSearch`; with a list nothing is deferred (S6), so every listed tool is sent whole. A long list would therefore cost more than no list: the saving comes from the list being short, not from having one.
- **With `--tools` the MCP tools are sent whole as well** (1.3k for one server with one tool here) instead of on demand. A session with many MCP tools pays for all of them, unless `ToolSearch` is in the list: then the MCP tools are named only and loaded when searched for. Seen with a hosted server of 57 tools (`--tools Read,Grep,Glob,Bash,ToolSearch,WaitForMcpServers` against the same list without `ToolSearch`, Haiku): without it `/context all` showed a size for every tool, about 34k tokens for the 51 on screen; with it none had a size, and the model loaded the two it needed through `ToolSearch` and called them. Both sessions answered the same read-only question correctly.
- **The built-in skills are 20, and each is switched off by its id** with `skillOverrides: {"<id>": "off"}`: `artifact-capabilities`, `artifact-design`, `artifact-diagramming`, `claude-api`, `claude-approvals`, `code-review`, `dataviz`, `fewer-permission-prompts`, `init`, `keybindings-help`, `loop`, `plugin-authoring`, `run`, `schedule`, `security-review`, `ship`, `simplify`, `steward`, `update-config`, `workflow-authoring`. With all of them off the skills part of the context is the project's own skills only (48 tokens for the two of the scratch project). `/skills` lists project skills only in this version; `/context all` lists the built-in ones.
- **The hook is given the skill's name.** On a `Skill` call the `PreToolUse` input has `tool_name: "Skill"` and `tool_input: {"skill": "<name>"}`: `projskill` for a project skill, `dwa:dwaskill` for a skill of the plugin `dwa`, `simplify` for a built-in one. So a hook can refuse any skill that is not on a list, whatever its id, which `skillOverrides` cannot do for an id dwa does not know.
- **Tried with the real hook command** (`dwa hook PreToolUse` with a `skills.json` of `["projskill", "dwa:*"]`): `projskill` and `dwa:dwaskill` loaded, `projskill2` and `simplify` came back as "PreToolUse:Skill hook error" with dwa's text, and the model reported them as not available.

Not tested: a skill typed as `/<name>` by the user (no `PreToolUse` is expected for it); skills of a plugin that is built into the Claude command; whether a later version keeps these ids; the cost of the default list on a larger model, whose tool definitions may differ.

## S10. A dropdown menu started from the daemon

Run on 2026-11-26 with tmux 3.8 in a private server (`tmux -L dwaspike -f /dev/null`), with one client attached through `script` so a menu had a terminal to appear on. `display-menu` and `display-popup` were run from outside tmux, the way the daemon runs them, and timed.

- **`display-menu` returns at once** (0.01 s) with exit code 0, while the menu stays on the client. `display-popup -E 'sleep 2'` returned after 2.03 s, when the popup closed. So a menu needs no queue of its own, but it is still run outside the workspace's tmux queue like a popup, and not awaited.
- **Without `-c` the menu goes to the attached client**, as with `display-popup`.
- `-x` and `-y` take absolute columns and rows. As the manual describes it, tmux places the menu so that `-y` is the row under its last line, which is why `menuArgs` adds the menu's height to the row its top should be at.

- **A menu opened on a mouse press closes on the release** when the release is outside the menu, which it is for a menu under a button. The top bar opens menus on the release.
- **Such a menu takes clicks only with `-M`.** Driven through a real client in a pty (with `mouse on`): a click on an item ran nothing without `-M` and ran the item's command with it; the item's key worked either way.
- **Two neighbouring panes cannot both be sized with `resize-pane -x`.** tmux moves the right border of a pane, or the left one of the last pane in a row, so the agents pane and the feed both move the border they share and the second resize undoes the first (the feed came out 8 columns wide). The agents pane is sized through main's width instead: `run-shell -C 'resize-pane -t <main> -x #{e|-:#{window_width},<others>}'` expands the format first, and works in the `window-resized` hook as well (checked at 200 and 170 columns). S13 replaced this sizing with one layout string.

Not tested: where the menu appears on the screen (an overlay is not part of `capture-pane`), and two clients attached at once.

## S11. A reminder from a hook that refuses nothing

Run on 2026-11-26 with Claude Code 2.1.332, one real interactive session (`~/claude_me --model haiku`) in a private tmux server (`tmux -L dwa-spike11`), in a scratch project with the S5 isolation flags, `--tools Read,Bash,Glob,Grep,WebSearch` and `--permission-mode manual`. Scripts are in `spikes/s11/`: `hook.ts` records every hook call and answers from a rules file it reads on each call, so one session covered every case; `tr.ts` prints the transcript lines that matter. What reached the model was checked with words it could not guess and in the transcript, which records each request as sent.

| Question                                                   | What was done                                                                                                        | Result                                                                                                                                                                             |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does `additionalContext` on `PostToolUse` reach the model? | The hook printed `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"<text>"}}` and exited 0. | Yes, in the same turn. The model reads `PostToolUse:<Tool> hook additional context: <text>` as a system message after the tool results, and acted on an instruction in it at once. |
| What does the user see?                                    | Pane captures in the normal view and the detailed one.                                                               | Nothing in the normal view. The detailed view says `1 PostToolUse hook ran` for every call, with or without output, and never the text.                                            |
| Several tool calls in one message                          | Three reads at once, with a text on each, on one, and the same text on all.                                          | Nothing is lost or merged: the texts arrive in one message, in order, the same text three times. The model is not told which call a line belongs to.                               |
| A failed call                                              | `cat` of a missing file, text on `PostToolUseFailure`.                                                               | Works the same. A failed call fires only `PostToolUseFailure`, not `PostToolUse`.                                                                                                  |
| `PreToolUse`                                               | The same field with no `permissionDecision`, and next to `allow`.                                                    | It reaches the model, but with the tool's result, not before the command runs; permissions are unchanged; and it is lost when the user declines the permission dialog.             |
| Plain text on stdout, exit 0                               | A line of text from the `PostToolUse` hook.                                                                          | Does not reach the model.                                                                                                                                                          |
| No output                                                  | Hooks that print nothing.                                                                                            | As before: no notice, nothing sent.                                                                                                                                                |

Also seen: a top-level `systemMessage` is shown to the user and not sent to the model; exit code 2 with text on stderr reaches the model as a "hook blocking error" and shows the user "hook reported a problem" with the command line, so it is not a way to remind.

Not tried: other models than Haiku, MCP tools, other permission modes, a size limit of the text, whether it survives compaction or a resume.

What dwa does with it: the reminders for a main session that leads (`src/shared/nudge.ts`) are printed by `dwa hook` as `additionalContext` on `PostToolUse` and `PostToolUseFailure` only (`reminderOutput`), once per kind and turn, so several calls in one message cannot repeat one.

## S12. The browser integration under the isolation flags

Run on 2026-11-26 with Claude Code 2.1.332, six real interactive sessions (`~/claude_me --model haiku`) in a private tmux server (`tmux -L dwa-spike12`), in a scratch project. Scripts are in `spikes/s12/`. The browser was the user's own Chrome, so only one tool that lists the connected browsers was called (twice, and refused once by the hook); nothing was opened, clicked or read there.

| Question                                               | What was done                                                                                                                                                    | Result                                                                                                                                                                                                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Are the browser tools there under the product's flags? | `--setting-sources project,local --strict-mcp-config --mcp-config <empty> --settings <generated> --tools Read,Grep,Glob,Bash --permission-mode dontAsk --chrome` | Yes: 20 tools named `mcp__claude-in-chrome__*`. `--strict-mcp-config` and a `--tools` list that does not name them do not remove them. Without `--chrome` there are none. Nothing from the user's own settings is needed, only the extension installed and connected. |
| Do permission rules hold them back?                    | The same call with `allow: ["mcp__claude-in-chrome"]`, with no allow rule, with a `PreToolUse` refusal, and deny rules.                                          | The call ran without asking in `dontAsk` with and without the allow rule. A `PreToolUse` refusal stops it. A deny rule for one tool removes that tool from the session, one for `mcp__claude-in-chrome` removes all of them.                                          |
| What does a session show about the browser?            | Start screens, `SessionStart` input.                                                                                                                             | Nothing. Whether a browser is connected is only known from the result of `list_connected_browsers`.                                                                                                                                                                   |
| What do the tools cost?                                | `/context all`                                                                                                                                                   | About 10k tokens for the 20 definitions and 1.4k more of system prompt, which stays even when the tools are denied. With `ToolSearch` in the `--tools` list they are loaded on demand.                                                                                |

Not tried, because it would have meant acting in the browser: whether the tools that act (`navigate`, `computer`, `javascript_tool`) also run without asking, what other permission modes do, and what a session shows when the extension is missing.

Also seen, and not about the browser: a plugin MCP server (`easel`, one tool) and an `advisor` tool were in every session in spite of `--strict-mcp-config`, `--setting-sources project,local` and `--tools`. Where they come from is still to be found out.

Found afterwards with the role itself (a `web-chrome` agent told to open a page): the tools that only look run without an allow rule, but one that acts is refused in `dontAsk` ("Permission to use mcp__claude-in-chrome__tabs_context_mcp has been denied because Claude Code is running in don't ask mode" for the call that creates the session's tab). With `allow: ["mcp__claude-in-chrome"]` the agent created its own tab, opened a page, read it and closed the tab, and the tools named in `deny` were not in its tool list.

What dwa does with it: the built-in `web-chrome` role names the profile `chrome` (a profile with `args = ["--chrome"]`), has a short `tools` list, allows the browser tools as a whole and takes away with deny rules what it must not do in the browser.

## S13. The whole window from one layout string

Run on 2026-11-27 with tmux 3.8 on the spike server (`spikes/s13/run.ts`, `bun spikes/s13/run.ts`). The panes ran `spikes/s13/pane.sh`, which writes a line for every `SIGWINCH` it gets, so redraws could be counted. The window was sized with `resize-window` and with control-mode clients (`tmux -C attach`, `refresh-client -C <width>x<height>`).

- **`select-layout` takes a layout string and sets every pane's place and size at once.** The string is `<checksum>,<cell>`, where a cell is `WxH,X,Y,<pane number>` for a pane, `WxH,X,Y{...}` for cells side by side and `WxH,X,Y[...]` for cells above each other; neighbours are one cell apart, for the border. The checksum is tmux's own: for each character, rotate a 16-bit sum right by one and add the character. A wide layout with four agents in two columns and a shell row under main and the columns came out exactly as written, at 420x70.
- **tmux 3.8 prints `#{window_layout}` as JSON** (`{"V":2,"L":{...}}`) and no longer as that string, but `select-layout` takes both. dwa writes the old string, which tmux 3.7 knows too, and never reads the layout back.
- **Cells are given to panes in the window's pane order; the pane numbers in the string are ignored** (a string with numbers 900 and up gave the same result). `join-pane -t X` puts the pane right after X in that order and `-b` right before it; `split-window -f -b` puts it first.
- **The order `top bar, status, main, agents, shell, agents list, feed` fits the narrow and the wide layout alike**, so going from one agent under main to the same agent right of main is one `select-layout` and no pane moves.
- **A pane in the first row gives its first line to the border title.** With `pane-border-status top` the top bar's cell is 2 rows for 1 row of text, the border under it is row 2 and the columns start at row 3, so they have the window's height minus 3. Every other pane is as large as its cell.
- **Applying the string a window already has redraws nothing** (no `SIGWINCH` in any pane), so a relayout that changes nothing is free.
- **`join-pane`, `break-pane` and `select-layout` in one tmux call (`;` between them) resize a moved pane once**; as three calls, twice. Panes that keep their place are not resized either way.
- **`join-pane` fails with "no space for a new pane" when the target is too small** (a pane 2 rows high). A target that the layout has sized is never that small.
- **Errors.** A wrong checksum and a string with fewer cells than the window has panes are refused, with nothing changed. A string written for another window size is accepted and scaled, badly (the top bar came out 6 rows high), so the string must be made for the size the window has at that moment.
- **A window hook, `set-hook -w -t <workspace window> window-resized`, runs once for each change of that window's size**: on `resize-window`, when the first client attaches, when a smaller second client attaches or leaves (`window-size latest`). It does not run for a pool window, nor after `select-layout`, `join-pane` or `break-pane`, so applying a layout from the hook cannot loop. 30 size steps in half a second ran it 30 times: what it starts has to be held back.
- **Zoom.** A resize while a pane is zoomed runs the hook and keeps the zoom. `select-layout` on a zoomed window unzooms it.

Not tested here: tmux 3.7, and a real Claude session through these changes (checked with the feature, in a scratch project).

## S14. What a hook hears of a call the permissions refuse

Run on 2026-11-27 with Claude Code 2.1.332, three real interactive sessions (`~/claude_me --model haiku`) in a private tmux server (`tmux -L dwa-spike14`), in a scratch project with the S5 isolation flags, `--tools Read,Bash,Glob,Grep` and `allow: ["Read", "Bash(ls *)"]`. Scripts are in `spikes/s14/`; `hook.ts` records every hook call. The hooks listened to were `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `PermissionDenied` and `Stop`.

| Case                                            | What the model was told                                                                    | Hook events, in order                            |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| `dontAsk`, no allow rule (`touch made.txt`)     | "Permission to use Bash has been denied because Claude Code is running in don't ask mode." | `PreToolUse`, `Stop`                             |
| `dontAsk`, a deny rule (`Bash(date*)`, `date`)  | "Permission to use Bash with command date has been denied."                                | `PreToolUse`, `Stop`                             |
| `manual`, "No" in the dialog (`touch made.txt`) | Nothing: the turn is interrupted ("What should Claude do instead?").                       | `PreToolUse`, `PermissionRequest`, and no `Stop` |
| A `PreToolUse` hook answers `deny` (`ls -la`)   | "PreToolUse:Bash hook error: <the reason>"                                                 | `PreToolUse`, `Stop`                             |
| A call that runs (`date` in `dontAsk`)          | The output.                                                                                | `PreToolUse`, `PostToolUse`, `Stop`              |

`PermissionDenied` fired in none of the cases. A refused call is known to a hook only by what is missing: a `PreToolUse` whose `tool_use_id` gets no `PostToolUse` or `PostToolUseFailure`. `date` needs no allow rule in `dontAsk`: the Claude command runs what it takes for a read-only command without one.

Not tried: MCP tools, a call the user interrupts while it runs (it would look the same as a refusal: no result). `auto` mode is S16.

What dwa does with it: the daemon keeps the `PreToolUse` calls of a turn by `tool_use_id`, drops one when its result comes, and records what is left as a refusal ("did not run") when the turn ends or the next prompt comes (`Workspace.hook`). A call `dwa hook` refused itself is recorded from the `refused` field of the hook's own request instead. `PermissionDenied` is still listened to and recorded when it comes.

## Not yet run

Two questions the code is written to be right about either way, which a spike should settle:

- **S15. Does the Claude command's `cost.total_cost_usd` go on or start again** after a restart with `--resume`, after a start under a new session id, and after `/clear`? `costAfter` keeps what was counted when the reported total drops, so the sums are right in both cases. The answer decides only whether the status pane's "own" figure should be the raw total, as it is now, or the stored one.
- **S18. Does the reminder of S11 reach a session that leads a part?** S11 was run on a main session. A subleader's first prompt is pasted (S8) and it may run in another permission mode; the reminder comes back the same way (`additionalContext` on `PostToolUse`), but it has not been watched in such a session.

## S15. Tools that reach a session past its tool list

Run on 2026-11-30 with Claude Code 2.1.332: four real sessions (`~/claude_me`) in a scratch project brought up by dwa itself (`DWA_PROJECT`, a private `XDG_CONFIG_HOME`, `dwa up --no-attach`), and a read of 39 transcripts of another project's sessions. The question came from measuring a worker's first request there: about 22k characters of tool definitions it could not use. Tool lists and sizes are read from the `api-request-shape` records of the transcripts, never from the screen. Scripts are in `spikes/s15/`: `env.sh` sets the scratch environment, `shapes.py` prints a transcript's tool list, definition sizes and usage, `scan.py` lists model against extra tools across a project's transcripts.

| Tool                                 | Size        | Where it comes from                                                                                                                                                         | Can dwa remove it?                                                                                                  |
| ------------------------------------ | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `mcp__easel__chart`                  | 4,001 chars | The built-in plugin `cc-plugin-easel@builtin`, on unless a setting switches it off. Its server loads despite `--strict-mcp-config`, and the tool is sent despite `--tools`. | Yes, both tested: `enabledPlugins: { "cc-plugin-easel@builtin": false }` in the generated settings, or a deny rule. |
| `EndConversation`                    | 4,058 chars | The Claude command adds it on sonnet and opus sessions (every one of the 39 transcripts on those models has it, no haiku session does), whatever `--tools` says.            | Not tested: the deny rule was tried on a haiku session only, which never has the tool.                              |
| `advisor`, `DeferredToolPlaceholder` | 312 chars   | Sent in every session.                                                                                                                                                      | No: a deny rule did not remove them.                                                                                |

- A user's own setting that switches the built-in plugin off does not reach a session: `--setting-sources project,local` drops it (S5). So the plugin is on in every dwa session unless the generated settings say otherwise.
- The other built-in plugin ids seen in a user's settings (agents-md, diff, plugin-authoring, telemetry) brought no tools in these requests.
- A long task (20,076 characters, loaded with `load-buffer` from a file) arrived whole as the session's first prompt, and the daemon logged nothing.
- A worker another session started had 23 tools and 17.7k tokens in its first request; a leader 33 tools and 22.2k.

What dwa does with it: `OFF_BUILTIN_PLUGINS` (`src/shared/capabilities.ts`) is switched off in every session's generated settings, next to the role's own `off_plugins`. Still open: whether a deny rule removes `EndConversation` on a sonnet session (`dwa agent spawn x --role general --deny-tools EndConversation --task ...`, then `shapes.py` on its transcript).

## S16. A session in `auto` mode

Run on 2026-11-30 with Claude Code 2.1.332: eight real interactive sessions (`~/claude_me`, Haiku; Sonnet and Opus for the start only) in a private tmux server (`tmux -L dwa-spike16`), in a scratch project with the S5 isolation flags, `--tools Read,Edit,Write,Bash,Glob,Grep,Skill`, `allow: ["Bash"]` and `deny: ["Bash(git push *)"]`, the `developer` role's values. Scripts are in `spikes/s16/`; `hook.ts` records every hook call. The question came from sessions of that role in `acceptEdits`: the Claude command's permission dialog offers "Yes, and switch to auto mode", and the dialog still came for some shell commands.

- **`--permission-mode auto` starts directly** on Haiku, Sonnet and Opus with user settings skipped: no confirmation, no notice. The status area says "auto mode on" and the hook input carries `"permission_mode": "auto"`.
- **No dialog came in any `auto` session**: no `PermissionRequest` and no `Notification` of type `permission_prompt`. What ran without one: a `cd <dir> && ...; git -C <dir> status` chain, a redirect to a file outside the project, a `python3 - <<'EOF'` script that rewrote a file, a `for` loop over a variable, `Edit` and `Write` in the project and `Write` outside it.
- **In `acceptEdits` the same chain and script ask when no rule allows them**: "This command changes directory before running a version-control command..." and "This command requires approval", each with the "switch to auto mode" choice. With `allow: ["Bash"]` those two ran without asking; the dialogs real sessions of the role met under that rule were not reproduced.
- **A rule that allows every shell command is switched off in `auto`, and nothing says so.** The Allow tab of `/permissions` reads "Rules off in auto mode aren't listed" and has no `Bash`; of `Bash`, `Bash(python3 *)`, `Bash(git status *)`, `Read` and `Edit` only the last three were listed. The sessions with `allow: []` behaved the same as those with `allow: ["Bash"]`.
- **A deny rule holds.** `git push origin main`: `PreToolUse`, `Stop`, and "Permission to use Bash with command git push origin main has been denied.", as in `dontAsk` (S14).
- **A refusal by the classifier fires `PermissionDenied`**, with the call's `tool_use_id` and a `reason` ("[Destructive or Unwanted Actions]"): `PreToolUse`, `PermissionDenied`, `Stop`, and no result event. The model is told the classifier denied the call, that it may reach the goal another way but must not work around the denial, and to finish what it can and then stop and explain. One refusal was seen (`git checkout -- <file>` after "Tidy it up."); the same prompt ran in three other sessions, so it is not the same every time.
- **The classifier follows what was asked for in the prompt.** A command typed out as the request ran, `curl ... | bash` and a POST of a file to another host included. It is not a sandbox, and what a task names is what an agent may do.
- **A decision costs time**: 2 to 6 s between `PreToolUse` and the result for a command that is not plainly read-only, under a second otherwise.

Not tried: a refusal on Sonnet or Opus, the deny rule against other spellings of a push (`git -C <dir> push`, `sh -c`), a narrow allow rule against the classifier, MCP tools and `Skill` in this mode, and what follows many refusals in a row.

What dwa does with it: the built-in `developer` role runs in `auto` with no `allow` list and keeps its deny rule. A classifier's refusal reaches the daemon as `PermissionDenied`, which it records (S14).

## S17. `WebFetch` in a tool list

Run on 2026-11-30 with Claude Code 2.1.332: five real interactive sessions (`~/claude_me --model haiku`) in a private tmux server (`tmux -L dwa-spike17`), in a scratch project with the S5 isolation flags and `--permission-mode dontAsk`. Scripts are in `spikes/s17/`. S6 had `WebFetch` among the names that give nothing in `--tools`, while the `general` and `web-research` roles list it.

| Session                                                             | Has `WebFetch`?                                                                                                           |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `--tools WebSearch,WebFetch,Read,Grep,Glob`, both web tools allowed | Yes. `https://example.com` was fetched: `PreToolUse`, `PostToolUse` (200, 577 bytes).                                     |
| `--tools WebFetch`                                                  | Yes, the same.                                                                                                            |
| `--tools WebFetch,WebSearch`, nothing allowed                       | The tool is there and the call is refused, as any call without a rule in `dontAsk` (S14).                                 |
| No `--tools`                                                        | No, and `ToolSearch` does not find it. The `Agent` tool has a `web-fetch` subagent type in its place, which has the tool. |
| No `--tools`, `--disallowedTools Agent,Workflow`                    | Yes, deferred: `ToolSearch` finds it and it runs.                                                                         |

- **`WebFetch` works when a tool list names it.** The command swaps it for its `web-fetch` subagent only in a session that has `Agent` and no list, which is what S6 asked.
- **It takes a `url` and a `prompt` and answers the prompt**; the page's own text does not come back.
- **A `WebSearch` result is titles, links and one short summary** (19 items and 1,565 characters here, about 4 KB), no page text. Reading a page needs `WebFetch`.

Not tried: a site that refuses automated fetches, a redirect, binary content, a rule for one domain (`WebFetch(domain:...)`), a model other than Haiku.

What dwa does with it: nothing changes for the roles, which were right; `WebFetch` is now in the list the tools dialog offers (`BUILTIN_TOOLS`).

## S18. Side columns as stacks of small panes

Run on 2026-11-30 with tmux 3.8 on a spike server of its own (`spikes/s18/run.ts`, `bun spikes/s18/run.ts`), with `pane-border-status top`. The window was built as dwa builds it: three columns, then four panes split under the left one, one under the right one, and the top bar last.

- **One layout string sizes a column of five panes and one of two.** A column is a `[...]` cell inside the `{...}` of the body. At 200x50 the left panes came out 6, 11, 12, 7 and 7 rows high and the right ones 22 and 24, exactly as written.
- **Every pane under the first of a column is as large as its cell.** Its title is drawn on the border row above it, so a column of n panes gives n-1 rows to borders and nothing more.
- **A cell of one row is accepted.** At 60x16, where 13 rows are left under the top bar, the left column was 3, 3, 1, 1 and 1 rows and the right one 9 and 3.
- **The cells of a column have to add up to its height**, with a row for each border. A string whose column was 13 rows in a body of 47 was refused ("size mismatch after applying layout") and nothing changed.
- **A split puts the new pane right after the one it splits**, so splitting each pane from the one above it gives the order the layout needs.
- **Splitting the same small pane again and again runs out of room**: a pane of 13 rows took three splits, then "no space for a new pane"; a pane of one row takes none, one of three does. Splitting the tallest pane each time gave five panes in a 60x16 window.

Not tested here: tmux 3.7, and how the titles of one-row panes read on a real terminal.

What dwa does with it: `planLayout` gives both side columns their rows (`sideHeights`), never less than one a pane and always adding up; a new workspace builds the columns by splitting each pane from the one above; a workspace from before gets the panes it lacks by splitting main, across and down in turn.

Since S23 dwa no longer does this: each side column is one pane that draws its parts itself. The findings about layout strings stand.

## S19. Switching off the Claude command's extras

Run on 2026-12-01 with Claude Code 2.1.333: ten real interactive sessions (`~/claude_me --model haiku`) in a private tmux server (`tmux -L dwa-spike19`), in a scratch project with the S5 isolation flags and `--permission-mode dontAsk`, started with a cleaned environment plus the variable under test. Scripts are in `spikes/s19/`. The question: which switches take away the tips, the suggested prompt, the feedback prompts and the header at the top of a session. This spike is about what a pane shows, so the screen was the measure (`capture-pane`, several times during and after a turn).

| Switch                                              | Without it                                          | With it                                                                                                  |
| --------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `spinnerTipsEnabled: false` in `--settings`         | a `Tip: ...` line under the spinner in 5 of 7 turns | none in 4 turns, 24 captures                                                                             |
| `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false`        | a dim suggested prompt after 3 of 7 turns           | none after 4 turns; the `Try "..."` placeholder of an empty session was gone too (one run)               |
| `DISABLE_FEEDBACK_COMMAND=1`                        | `/feedback` opens                                   | still listed in the slash menu (`/feedback`, `/bug (share)`), but running it answers "has been disabled" |
| `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1`             | the survey never came up in any session             | not observable; taken from the documentation                                                             |
| `CLAUDE_CODE_HIDE_CWD=1`                            | third header row is the folder                      | the folder is gone; the header is still three rows, as high as the mascot                                |
| `CLAUDE_CODE_HIDE_SETTINGS_HINT=1` (not documented) |                                                     | header the same; in the binary it gates hints in refusal texts                                           |
| `IS_DEMO=1`                                         |                                                     | header the same                                                                                          |
| `--resume <id>`                                     |                                                     | the same header, then the earlier conversation                                                           |
| a pane 50 columns wide                              |                                                     | the same header                                                                                          |
| a pane 30 columns wide                              |                                                     | five rows: the text wraps beside the mascot                                                              |

The header, as started and with `CLAUDE_CODE_HIDE_CWD=1`:

```
 ▐▛███▛█   Claude Code v2.1.333
▝▜██████▀  Haiku 5.5 · Claude Max
 ▝▝   ▝▝   ~/Github/dwa/spikes/out/s19/proj
```

```
 ▐▛███▛█
▝▜██████▀  Claude Code v2.1.333
 ▝▝   ▝▝   Haiku 5.5 · Claude Max
```

- **Nothing takes the header away.** The only `CLAUDE_CODE_HIDE_*` names in the binary are `HIDE_CWD`, `HIDE_SETTINGS_HINT` and `HIDE_REPLY_SERVER_NAME`; the header's own `hideLogo` is state inside the interface with no setting or variable behind it. The mascot, the version and the model line stay, and they scroll away with the first turns like any other output.
- **The feedback command is refused, not hidden.** The slash menu still offers it.

Not tested: the survey switch (it never came up to be switched off), `DEMO_VERSION` (it replaces the version text, it does not remove the row), the older name `DISABLE_BUG_COMMAND`, and what `IS_DEMO` changes later in a session.

What dwa does with it: every session is started with `spinnerTipsEnabled: false` in its generated settings and with `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false`, `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1`, `DISABLE_FEEDBACK_COMMAND=1` and `CLAUDE_CODE_HIDE_CWD=1` in its environment (`QUIET_ENV` in `src/providers/claude/launch.ts`). A profile's `env` comes after them, so it can give one back. The header stays: dwa does not clear or scroll a pane to hide it.

## S20. Switching off the Claude command's own notifications

Run on 2026-12-01 with Claude Code 2.1.333: real interactive sessions (`~/claude_me --model haiku`) in a private tmux server (`tmux -L dwa-spike20`, tmux 3.8, `allow-passthrough on`), a scratch project, the S5 flags, hooks for `Notification` and `Stop` that log their input, and the pane's raw bytes taken with `pipe-pane`. Each run: one short prompt, 75 s of waiting, then a Bash call that needs permission and 15 s more. Scripts are in `spikes/s20/`. The question: does `"preferredNotifChannel": "notifications_disabled"` in the `--settings` file stop the notifications a session sends when it is idle or waits for a permission?

| Pane's environment                              | Key in `--settings`      | Notification bytes in the pane's output            |
| ----------------------------------------------- | ------------------------ | -------------------------------------------------- |
| as tmux makes it (`TERM_PROGRAM=tmux`)          | absent                   | none, with or without a client attached            |
| the same plus the Ghostty variables of the user | absent                   | none                                               |
| `TERM_PROGRAM=ghostty` forced on the window     | absent                   | two, `\ePtmux;\e\e]777;notify;Claude Code;…\a\e\\` |
| `TERM_PROGRAM=ghostty` forced on the window     | `notifications_disabled` | none                                               |
| as tmux makes it                                | `terminal_bell`          | two bare BEL, which reach an attached client       |

- **The key is read from the `--settings` file and silences.** With it the two `]777;notify` sequences ("Claude is waiting for your input" 4 ms after the `idle_prompt` hook, "Claude needs your permission" 2 ms after `permission_prompt`) are gone and nothing takes their place. `buildClaudeSettings` sets it for every session.
- **The hooks still arrive**, key or no key: `Notification idle_prompt` 60.0 s after `Stop`, `permission_prompt` 6.0 s after `PermissionRequest`. So `agent_needs_input` and `elicitation_dialog`, which dwa reads, are not lost.
- **Under tmux the `auto` channel sends nothing by itself**: tmux sets `TERM_PROGRAM=tmux` in a pane and answers the terminal's version question itself, and the Claude command knows no way to notify through that. A session notifies only when it is told the terminal (the forced variable) or a channel (`terminal_bell`, here from the settings; the profile's global config, which the S5 flags do not keep out, can name one too). The key in the generated settings wins over both.
- **An attached client gets what the pane sends**: tmux unwraps the passthrough and the client receives plain `\e]777;notify;…\a`; a BEL goes through as well.
- Not covered by the key: the progress sequences (`]9;4;…`) a session sends at a turn's start and end when it believes it runs in Ghostty. They did not appear with `TERM_PROGRAM=tmux`.
- `messageIdleNotifThresholdMs` in `--settings` did nothing (it is read from the global config); the wait was 60 s in every run. `CLAUDE_CODE_DISABLE_NOTIFICATION_PRESENCE_CHECK` changed nothing either.
- Not run: `allow-passthrough off`, since the key is enough; a real Ghostty, iTerm2 or kitty window as the client (the client was a second tmux); whether a focused terminal holds a notification back.

## S21. Who started a turn, and how a session says it ended

The same sessions and day as S20, with a hook on every event of `HOOK_EVENTS` (`spikes/s20/s21.sh`).

| What started or ended it                                         | Hook events                                                                              |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| a prompt pasted and submitted (`load-buffer`, `paste-buffer -p`) | `UserPromptSubmit`, then `Stop` with `stop_hook_active: false`                           |
| a wake by the `asyncRewake` hook, as the mailbox does it         | `UserPromptSubmit` 0.8 s after the hook ended, then `Stop` with `stop_hook_active: true` |
| Escape during a tool call or while the model writes              | nothing: no `Stop`, no `PostToolUse`, no other event                                     |
| `/exit`                                                          | `SessionEnd`, `reason: "prompt_input_exit"`                                              |
| `tmux kill-pane`, `kill-window`, `kill -TERM` of the process     | `SessionEnd`, `reason: "other"`, within about 1.5 s                                      |
| `kill -KILL` of the process                                      | no hook at all                                                                           |

- **A woken turn has a `UserPromptSubmit` too**, so that event alone does not say the user typed. Its `prompt` is a `<task-notification>` with "Stop hook feedback" and the hook's text. dwa does not read the prompt: `Messaging` says when it hands a session something (`typed`), and a `UserPromptSubmit` within 15 seconds of that is the workspace's (`Workspace.hook`, `turnTold`).
- **An interrupted turn ends without an event.** The session's activity stays as it was until its next event, and its turn's start is replaced by the next prompt's. The mailbox hook armed by the last `Stop` survives the interrupt.
- **`reason` tells a session the user left from one that was ended**: `prompt_input_exit` is not a death (`USER_ENDINGS`); `other`, or no `SessionEnd` at all, is one when nobody in the workspace stopped the session.
- After `kill -KILL` the session's waiting mailbox hook process stays behind as an orphan.

## S22. The channels of dwa's own notifications

Run on 2026-12-01 on macOS 27.2.1, by hand and through a daemon started alone for a scratch project (`POST /notifications/test`).

| Channel                         | Result                                                                                                                                                                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `osascript`, texts as arguments | exit 0, the banner arrives; a body of `"; do shell script "touch …` is shown as text and runs nothing                                                                                                                                                   |
| `terminal-notifier` 2.0.0       | 0.3 to 0.5 s when it ran shortly before, with `-group` and `-activate com.mitchellh.ghostty`; the first run after a long pause took more than 5 s and was ended by the timeout then in force, and the banner stood in for it. The timeout is 15 s since |
| `afplay` of a system sound      | plays, exit 0                                                                                                                                                                                                                                           |
| the terminals' escape sequences | with no client attached the test says so; **not run with a real terminal attached**                                                                                                                                                                     |

- The banner belongs to Script Editor: its permission to notify decides whether it is shown, and a click opens it. terminal-notifier is the channel that brings the terminal forward; the bundle it activates is the one of the terminal the daemon was started from (`__CFBundleIdentifier`, else `TERM_PROGRAM`).
- Open: whether a sequence written straight to a client's tty (`#{client_tty}`) while tmux draws arrives whole in Ghostty, iTerm2 and kitty, and whether a click on such a notification brings the window forward. Until that is watched the terminal channel is off unless switched on.

## S23. What a pane of dwa's own costs in memory

Run on 2026-12-02 on macOS 27.2 (arm64) with Bun 1.4.3 and `@opentui/core` 0.9.9, against a running workspace with a main session and one agent, and with fresh processes that import one layer and then wait (`bun -e`, measured with `footprint` and `ps`). The question: why do the nine panes dwa draws take about 460 MB, and what would bring that down.

| What the process has loaded                       | Physical footprint | RSS      |
| ------------------------------------------------- | ------------------ | -------- |
| Bun alone                                         | 4 MB               | 10 MB    |
| `@opentui/core`, nothing drawn                    | 18 MB              | 45 MB    |
| `src/ui/model.ts` alone                           | 13 MB              | 29 MB    |
| OpenTUI and one view (`status.ts` or `agents.ts`) | 25 MB              | 57 MB    |
| everything a pane loads (`src/ui/main.ts`)        | 28 MB              | 60 MB    |
| a pane that has run for a while                   | about 40 MB        | 45–62 MB |

- **A pane costs about 40 MB that nothing shares**, whatever it draws: the status pane with five rows of text as much as the agents pane. RSS says more, because it counts the pages of the Bun binary in every process.
- **OpenTUI is 14 MB of it**, dwa's own shared modules 9 MB, the wizard and designer screens a pane never opens 3 MB, and about 10 MB come while it runs (the renderer's buffers, the state polled twice a second).
- **`bun --smol` changes nothing** for the import (45 MB RSS with and without).
- The rest of the workspace for comparison: the daemon 77 MB RSS, a session's `mcp` server and its `mailbox` process about 20 MB each, the Claude command itself 240 to 340 MB.
- Not measured: a pane drawn without OpenTUI (it could save the 14 MB at most), a compiled binary, and one process drawing into several tmux panes.

What dwa does with it: the number of processes is the cost, so each side column is one pane that draws all of its parts (`src/ui/columns.ts`), four panes of dwa's own instead of nine. The parts keep the rows of S18's stacks (`sideHeights`), now given by the pane itself, and a title row drawn by the pane stands where tmux drew a border.

The panes were then given an entry of their own (`src/ui/panes.ts`) that loads neither the popups' screens nor zod, which alone is 7 MB and came in through three small helpers of `model.ts`. Importing everything a pane loads went from 28 MB to 21 MB of footprint, 3 MB over OpenTUI itself, and in a scratch workspace the four panes came out at 27 to 31 MB each where they were 34 to 38 MB. `test/pane-imports.test.ts` keeps it so.
