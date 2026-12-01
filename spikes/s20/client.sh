#!/bin/sh
# Spike S20: attach a client to the spike session from a pane of a second server
# (dwa-spike20b) and pipe what that client's terminal is sent to out/<tag>.client.raw.
# Usage: S20_OUT=.. [S20_SESSION=..] client.sh <tag> [focus]   ("focus" also reports focus-in to the client)
DIR="$(cd "$(dirname "$0")" && pwd)"; SN="${S20_SESSION:-s20}"; W="$1"; O="${S20_OUT:?set S20_OUT}"
export S20_SOCKET=dwa-spike20b
"$DIR/t.sh" new-session -d -s "c-$W" -x 140 -y 45 "env -u TMUX tmux -L dwa-spike20 attach -t '$SN:$W'"
"$DIR/t.sh" pipe-pane -t "c-$W" "$(command -v bun) $DIR/stamp.ts $O/$W.client.raw"
# Focus-in (CSI I) typed into the outer pane goes to the inner client as its terminal's report.
if [ "$2" = focus ]; then sleep 1; "$DIR/t.sh" send-keys -t "c-$W" -H 1b 5b 49; fi
