#!/bin/sh
# Spike S16: paste a (multi-line) prompt file into a window as a bracketed paste, submit, then as say.sh.
# Usage: paste.sh <window> <wait-seconds> <prompt-file>
DIR="$(cd "$(dirname "$0")" && pwd)"
W="$1"; S="$2"; F="$3"; T="$DIR/t.sh"
"$T" load-buffer -b s16 "$F"; "$T" paste-buffer -p -d -b s16 -t "s16:$W"; sleep 1; "$T" send-keys -t "s16:$W" Enter
sleep "$S"
{ echo "===== $(date -u +%FT%TZ) after pasting: $(basename "$F")"; "$T" capture-pane -p -t "s16:$W" | grep -v '^ *$'; } >> "$DIR/../out/s16/$W.screen.txt"
"$T" capture-pane -p -t "s16:$W" | grep -v '^ *$' | tail -${LINES_OUT:-45}
