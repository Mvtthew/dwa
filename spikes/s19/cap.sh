#!/bin/sh
# Spike S19: save the visible screen of a session, plain and with escapes (-e, for grey text).
# Usage: cap.sh <name> <label>   -> out/s19/<name>.<label>.txt and .ansi.txt; prints the plain one.
DIR="$(cd "$(dirname "$0")" && pwd)"; O="$DIR/../out/s19"; T="$DIR/t.sh"
"$T" capture-pane -p -t "$1" > "$O/$1.$2.txt"
"$T" capture-pane -p -e -t "$1" > "$O/$1.$2.ansi.txt"
grep -v '^ *$' "$O/$1.$2.txt" | tail -${LINES_OUT:-25}
