#!/bin/sh
# Spike S19: type the start of a slash command, save the menu that opens, then clear the box.
# Nothing is submitted (no Enter). Usage: menu.sh <name> <text, e.g. /feed>
DIR="$(cd "$(dirname "$0")" && pwd)"; T="$DIR/t.sh"; N="$1"; X="$2"
"$T" send-keys -t "$N" -l "$X"; sleep 2
echo "--- $X"; LINES_OUT=14 "$DIR/cap.sh" "$N" "menu$(echo "$X" | tr -c 'a-z\n' '_')" | grep -v '^─'
"$T" send-keys -t "$N" Escape; sleep 0.5; "$T" send-keys -t "$N" C-u; sleep 0.5
