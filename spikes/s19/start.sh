#!/bin/sh
# Spike S19: start one variant as its own tmux session (so the pane has its width from the start).
# Usage: start.sh <name> <columns> <extra-settings-json or {}> [VAR=value ...] [-- claude args...]
# Scratch project: spikes/out/s19/proj. Always Haiku, the S5 isolation flags and dontAsk.
# The trust prompt defaults to "No, exit": Down, Enter accepts it (as spikes/s9/start.sh).
# The pane's pid goes to out/s19/pids (stop.sh kills by these pids).
DIR="$(cd "$(dirname "$0")" && pwd)"
O="$(cd "$DIR/../out/s19" && pwd)"; P="$O/proj"; T="$DIR/t.sh"
N="$1"; COLS="$2"; EXTRA="$3"; shift 3
ENVS=""
while [ $# -gt 0 ] && [ "$1" != "--" ]; do ENVS="$ENVS '$1'"; shift; done
[ "$1" = "--" ] && shift
bun -e 'const [f,x]=process.argv.slice(1); await Bun.write(f, JSON.stringify({claudeMdExcludes:[process.env.HOME+"/.claude/CLAUDE.md"],autoMemoryEnabled:false,permissions:{allow:["Bash"]},...JSON.parse(x)},null,2)+"\n")' "$O/$N.settings.json" "$EXTRA"
echo '{"mcpServers":{}}' > "$O/mcp.json"
CMD="exec env$ENVS $HOME/claude_me --model haiku --setting-sources project,local --strict-mcp-config --mcp-config '$O/mcp.json' --settings '$O/$N.settings.json' --permission-mode dontAsk"
for A in "$@"; do CMD="$CMD '$A'"; done
echo "$N: $CMD" >> "$O/commands.txt"
"$T" new-session -d -s "$N" -x "$COLS" -y 50 -c "$P" "$CMD"
echo "$N $("$T" display-message -p -t "$N" '#{pane_pid}')" >> "$O/pids"
sleep "${START_WAIT:-7}"
if "$T" capture-pane -p -t "$N" | grep -qi "trust"; then
  "$T" capture-pane -p -t "$N" > "$O/$N.trust.txt"; "$T" send-keys -t "$N" Down; sleep 0.5; "$T" send-keys -t "$N" Enter; sleep 6
fi
"$T" capture-pane -p -t "$N" > "$O/$N.start.txt"
"$T" capture-pane -p -e -t "$N" > "$O/$N.start.ansi.txt"
cat "$O/$N.start.txt" | grep -v '^ *$'
