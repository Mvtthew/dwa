#!/bin/sh
# Spike S16: start the interactive command in its own tmux window of the spike server.
# Usage: run.sh <window> <permission-mode> <model> <allow-json> [claude args...]
# (scratch project: $S16_PROJECT)
DIR="$(cd "$(dirname "$0")" && pwd)"
P="${S16_PROJECT:?set S16_PROJECT to the scratch project}"; W="$1"; M="$2"; MODEL="$3"; A="$4"; shift 4
T="$DIR/t.sh"; O="$DIR/../out/s16"
if ! "$T" has-session -t s16 2>/dev/null; then "$T" new-session -d -s s16 -x 160 -y 50 -c "$P" -n idle "sleep 86400"; fi
bun "$DIR/settings.ts" "$O/$W.json" "$W" "$A"
echo '{"mcpServers":{}}' > "$O/mcp.json"
"$T" new-window -d -t s16: -n "$W" -c "$P" -- "$HOME/claude_me" --model "$MODEL" \
  --setting-sources project,local --strict-mcp-config --mcp-config "$O/mcp.json" \
  --settings "$O/$W.json" --tools "Read,Edit,Write,Bash,Glob,Grep,Skill" --permission-mode "$M" "$@"
"$T" resize-window -t "s16:$W" -x 160 -y 60
