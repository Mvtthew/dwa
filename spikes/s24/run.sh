#!/bin/sh
# Spike S24: start the interactive command in its own window of the spike server, with dwa's
# launch flags, its pid in out/<tag>.pid.
# Usage: S24_OUT=<dir> S24_PROJECT=<scratch cwd> run.sh <tag> <on|off> <tools> <permission-mode> [claude args...]
#   on|off   Code Mode: whether CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1 is in the pane's environment
#   tools    the --tools list as given ("REPL" is not added for you)
# Env: S24_MODEL (default claude-haiku-5-5), S24_MCP=1 (the `wait` server), S24_ALLOW, S24_DENY
# (see settings.ts), S24_ID (a session id; "resume:<id>" continues one), S24_CEILING (a folder
# above the project that git must not look beyond).
DIR="$(cd "$(dirname "$0")" && pwd)"; T="$DIR/t.sh"
O="${S24_OUT:?set S24_OUT}"; P="${S24_PROJECT:?set S24_PROJECT}"
W="$1"; MODE="$2"; TOOLS="$3"; PM="$4"; shift 4
mkdir -p "$O" "$P"
if ! "$T" has-session -t s24 2>/dev/null; then "$T" new-session -d -s s24 -x 150 -y 50 -c "$P" -n idle "sleep 86400"; fi
case "${S24_ID:-}" in resume:*) ;; *) rm -f "$O/$W".*;; esac
bun "$DIR/settings.ts" "$O" "$W"
if [ -n "$S24_MCP" ]; then
  printf '{"mcpServers":{"spike":{"type":"stdio","command":"%s","args":["%s"],"env":{"S24_OUT":"%s"}}}}\n' \
    "$(command -v bun)" "$DIR/wait-mcp.ts" "$O" > "$O/$W.mcp.json"
else
  echo '{"mcpServers":{}}' > "$O/$W.mcp.json"
fi
E="-e CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0 -e CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT=0 -e MCP_TOOL_TIMEOUT=2000000000"
E="$E -e CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false -e CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1 -e DISABLE_FEEDBACK_COMMAND=1"
[ "$MODE" = on ] && E="$E -e CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1"
# A scratch folder inside a repository: with this no git command of the session finds that one.
[ -n "$S24_CEILING" ] && E="$E -e GIT_CEILING_DIRECTORIES=$S24_CEILING"
case "${S24_ID:-}" in
  resume:*) ID="--resume ${S24_ID#resume:} --system-prompt-snapshot off";;
  "") ID="";;
  *) ID="--session-id $S24_ID";;
esac
# shellcheck disable=SC2086
"$T" new-window -d -t s24: -n "$W" -c "$P" $E -- "$HOME/claude_me" \
  --setting-sources project,local --tools "$TOOLS" $ID --name "$W" \
  --settings "$O/$W.settings.json" --strict-mcp-config --mcp-config "$O/$W.mcp.json" \
  --permission-mode "$PM" --model "${S24_MODEL:-claude-haiku-5-5}" "$@"
"$T" display-message -p -t "s24:$W" '#{pane_pid}' > "$O/$W.pid"
echo "started $W pid $(cat "$O/$W.pid")"
