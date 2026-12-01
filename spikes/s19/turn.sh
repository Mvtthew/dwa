#!/bin/sh
# Spike S19: one turn that takes a few seconds, captured during it and after it.
# Usage: turn.sh <name> <turn-label> [prompt]
# Prints the lines around the spinner of every capture during the turn, and the prompt box after it.
DIR="$(cd "$(dirname "$0")" && pwd)"; O="$DIR/../out/s19"; T="$DIR/t.sh"
N="$1"; L="$2"; PROMPT="${3:-Run \`sleep 8\` with Bash, then say done}"
"$T" send-keys -t "$N" -l "$PROMPT"; sleep 1; "$T" send-keys -t "$N" Enter
for I in 1 2 3 4 5 6; do
  sleep 2; "$DIR/cap.sh" "$N" "$L.during$I" > /dev/null
  echo "--- during$I"; grep -v '^ *$' "$O/$N.$L.during$I.txt" | grep -B1 -A3 -E '^[^ ] .*…' | tail -6
done
sleep "${AFTER_WAIT:-10}"; "$DIR/cap.sh" "$N" "$L.after" > /dev/null
echo "--- after (escapes shown)"; grep '❯' "$O/$N.$L.after.ansi.txt" | tail -1 | cat -v
