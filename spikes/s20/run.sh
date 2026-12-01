#!/bin/sh
# Spike S20/S21: start the interactive command in its own window of the spike server, with its
# raw output piped to out/<tag>.raw and its pid in out/<tag>.pid.
# Usage: S20_OUT=<dir> S20_PROJECT=<scratch cwd> run.sh <tag> [KEY=VALUE for the pane ...]
# Settings come from the env settings.ts reads (S20_NOTIF, S20_IDLE_MS, S20_WAKE).
DIR="$(cd "$(dirname "$0")" && pwd)"; T="$DIR/t.sh"
O="${S20_OUT:?set S20_OUT}"; P="${S20_PROJECT:?set S20_PROJECT}"; SN="${S20_SESSION:-s20}"; W="$1"; shift
mkdir -p "$O" "$P"
E=""; for kv in "$@"; do E="$E -e $kv"; done
if ! "$T" has-session -t "$SN" 2>/dev/null; then "$T" new-session -d -s "$SN" -x 140 -y 45 -c "$P" -n idle "sleep 86400"; fi
rm -f "$O/$W".*
bun "$DIR/settings.ts" "$O" "$W"
echo '{"mcpServers":{}}' > "$O/mcp.json"
# shellcheck disable=SC2086
"$T" new-window -d -t "$SN:" -n "$W" -c "$P" $E -- "$HOME/claude_me" --model haiku \
  --setting-sources project,local --strict-mcp-config --mcp-config "$O/mcp.json" \
  --settings "$O/$W.settings.json" --tools "Read,Bash" --permission-mode default
"$T" pipe-pane -t "$SN:$W" "$(command -v bun) $DIR/stamp.ts $O/$W.raw"
"$T" display-message -p -t "$SN:$W" '#{pane_pid}' > "$O/$W.pid"
echo "started $W pid $(cat "$O/$W.pid")"
