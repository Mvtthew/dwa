#!/bin/sh
# Spike S19: stop every session that was started (by recorded pid, never by pattern), then the server.
DIR="$(cd "$(dirname "$0")" && pwd)"; O="$DIR/../out/s19"
while read -r N PID; do kill "$PID" 2>/dev/null && echo "killed $N $PID"; done < "$O/pids"
sleep 1
"$DIR/t.sh" kill-server 2>/dev/null; echo "server: $("$DIR/t.sh" ls 2>&1 | head -1)"
while read -r N PID; do kill -0 "$PID" 2>/dev/null && echo "STILL ALIVE $N $PID"; done < "$O/pids"; true
