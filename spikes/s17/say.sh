#!/bin/sh
# Spike S17: type a line into a window, wait, save and print the visible screen without empty lines.
# Usage: say.sh <window> <wait-seconds> [text]   (capture appended to out/<window>.screen.txt)
DIR="$(cd "$(dirname "$0")" && pwd)"
W="$1"; S="$2"; T="$DIR/t.sh"
if [ -n "$3" ]; then "$T" send-keys -t "s17:$W" -l "$3"; sleep 1; "$T" send-keys -t "s17:$W" Enter; fi
sleep "$S"
{ echo "===== $(date -u +%FT%TZ) after: ${3:-(no input)}"; "$T" capture-pane -p -t "s17:$W" | grep -v '^ *$'; } >> "$DIR/../out/s17/$W.screen.txt"
"$T" capture-pane -p -t "s17:$W" | grep -v '^ *$' | tail -${LINES_OUT:-45}
