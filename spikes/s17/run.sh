#!/bin/sh
# Spike S17: start the interactive command in its own tmux window of the spike server.
# Usage: run.sh <window> <tools or "-" for no --tools flag> <allow-json> [claude args...]
# (scratch project: $S17_PROJECT; always Haiku and --permission-mode dontAsk)
DIR="$(cd "$(dirname "$0")" && pwd)"
P="${S17_PROJECT:?set S17_PROJECT to the scratch project}"; W="$1"; TOOLS="$2"; A="$3"; shift 3
T="$DIR/t.sh"; O="$DIR/../out/s17"
if ! "$T" has-session -t s17 2>/dev/null; then "$T" new-session -d -s s17 -x 160 -y 50 -c "$P" -n idle "sleep 86400"; fi
bun "$DIR/settings.ts" "$O/$W.json" "$W" "$A"
echo '{"mcpServers":{}}' > "$O/mcp.json"
if [ "$TOOLS" = "-" ]; then set -- "$@"; else set -- --tools "$TOOLS" "$@"; fi
"$T" new-window -d -t s17: -n "$W" -c "$P" -- "$HOME/claude_me" --model haiku \
  --setting-sources project,local --strict-mcp-config --mcp-config "$O/mcp.json" \
  --settings "$O/$W.json" --permission-mode dontAsk "$@"
"$T" resize-window -t "s17:$W" -x 160 -y 60
