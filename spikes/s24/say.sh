#!/bin/sh
# Spike S24: type a prompt the way Messaging.prompt does (load-buffer, paste-buffer -p, Enter),
# then wait until the session's hook log has one more `Stop` (or <max-seconds> have passed) and
# print the screen. Without a text it only prints the screen.
# Usage: S24_OUT=<dir> say.sh <tag> <max-seconds> [text]
DIR="$(cd "$(dirname "$0")" && pwd)"; T="$DIR/t.sh"; O="${S24_OUT:?set S24_OUT}"; W="$1"; MAX="$2"
stops() { grep -c '"event":"Stop"' "$O/$W.hooks.jsonl" 2>/dev/null || true; }
if [ -n "$3" ]; then
  BEFORE="$(stops)"; F="$O/$W.paste"; printf '%s' "$3" > "$F"
  "$T" load-buffer -b "s24-$W" "$F"; "$T" paste-buffer -p -d -b "s24-$W" -t "s24:$W"
  sleep 0.4; "$T" send-keys -t "s24:$W" Enter
  N=0; while [ "$(stops)" = "$BEFORE" ] && [ "$N" -lt "$MAX" ]; do sleep 1; N=$((N + 1)); done
  sleep 1
fi
"$T" capture-pane -p -t "s24:$W" | grep -v '^ *$' | tail -"${LINES_OUT:-30}"
