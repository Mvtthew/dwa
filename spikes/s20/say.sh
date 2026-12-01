#!/bin/sh
# Spike S20/S21: type a prompt the way Messaging.prompt does (load-buffer, paste-buffer -p,
# Enter), wait, print the screen. Usage: say.sh <tag> <wait-seconds> [text]
DIR="$(cd "$(dirname "$0")" && pwd)"; T="$DIR/t.sh"; SN="${S20_SESSION:-s20}"; W="$1"; S="$2"
if [ -n "$3" ]; then
  F="${S20_OUT:?set S20_OUT}/$W.paste"; printf '%s' "$3" > "$F"
  "$T" load-buffer -b "s20-$W" "$F"; "$T" paste-buffer -p -d -b "s20-$W" -t "$SN:$W"
  sleep 0.3; "$T" send-keys -t "$SN:$W" Enter
fi
sleep "$S"
"$T" capture-pane -p -t "$SN:$W" | grep -v '^ *$' | tail -${LINES_OUT:-25}
