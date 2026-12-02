# S24

Real interactive sessions (`~/claude_me --model claude-haiku-5-5`) in the spike's own tmux server (`tmux -L dwa-spike24`, `t.sh`), with dwa's launch flags, a generated `--settings` file and, when asked for, the Claude command's Code Mode (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`). Results go to `docs/spikes.md`.

The command asks once to confirm Code Mode and keeps the answer in its own config; answer it by hand before the first run. The project folder must be trusted, so a scratch folder under this repository (`spikes/out/s24/`, not committed) is the simple choice.

```sh
export S24_OUT=<scratch>/out S24_PROJECT=<scratch>/proj

# One session: <tag> <on|off> <tools> <permission-mode>. "REPL" is not added to the tools for you.
./run.sh a1 on "Read,Bash,Grep,REPL" default
./say.sh a1 120 'Which tools do you have? Then read package.json and count its lines.'
bun events.ts "$S24_OUT/a1.hooks.jsonl"                     # one line per hook event

# The hook answers like `dwa hook` when <tag>.rules.json says so
echo '{"deny":["Grep"],"context":{"Read":"a reminder"}}' > "$S24_OUT/a1.rules.json"

# A blocking MCP call from a script (the `wait` tool stands in for `ask` and `wait_for`)
S24_MCP=1 ./run.sh a2 on "Read,Bash,REPL" default
./say.sh a2 700 'Call mcp__spike__wait with seconds 660 once and tell me what came back.'

# Continuing a conversation with the mode kept or changed
S24_ID=<uuid> ./run.sh r1 on "Read,Bash,REPL" default
S24_ID=resume:<uuid> ./run.sh r1 off "Read,Bash" default

# The measurement: three tasks, three runs each, both ways; a pair at a time
export S24_BENCH=<scratch>/bench
for run in 1 2 3; do for task in 1 2 3; do ./bench.sh on $task $run & ./bench.sh off $task $run & wait; done; done
bun report.ts "$S24_OUT" "$S24_BENCH"
# and once more in auto mode, with other folders: S24_PM=auto S24_OUT=<scratch>/out-auto S24_BENCH=<scratch>/bench-auto

./t.sh kill-server
```

- `run.sh` starts a session in a window of its own (pid in `<tag>.pid`), `say.sh` types a prompt as `Messaging.prompt` does and waits for one more `Stop`, `settings.ts` writes the settings (`S24_ALLOW` and `S24_DENY` are permission rules separated by `|`), `hook.ts` logs every hook to `<tag>.hooks.jsonl` and `status.ts` every status line input to `<tag>.status.jsonl`.
- `fixture.ts <dir> [bugs]` writes the project of the measurement, the same every time: 36 modules and a test suite, with three planted bugs for the third task. `bench.sh` makes a fresh copy for every run, keeps its tests beside it (`<copy>.tests`) and ends the session by its pid. The copy must not be a git repository of its own: the command then asks whether to trust it, and the run ends there (`NOT STARTED`).
- With `S24_PM=auto` the sessions of the measurement run in `auto` mode, their git cut off from this repository (`S24_CEILING`, which `run.sh` turns into `GIT_CEILING_DIRECTORIES`) and with deny rules for the git commands that write: the copies lie inside this repository, and a session that tidies up with `git checkout` or `git stash` would otherwise reach it.
- Without it they run in `dontAsk` mode with a short allow list, and each task says which shell commands are allowed: in a mode that asks, a session sits at the prompt for a `sed -i` until the run's time is up, and after one refused command a session tends to leave the shell alone.
- `report.ts` prints one row per run and the medians per task and mode. A run counts as right when the search task named exactly the expected files, the rename left no old name and the tests pass, or the tests pass with the test files unchanged.
- Remove the copies under `S24_BENCH` when done: they hold test files that `bun test` of this repository would find.
