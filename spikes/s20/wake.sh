#!/bin/sh
# Spike S21: stands in for `dwa mailbox` (an asyncRewake hook). Waits until the trigger file is
# there, prints its text to stderr without a newline and exits 2, which wakes the session. A
# newer copy takes over: the older one exits 0 quietly, as the real one does.
# Usage: wake.sh <trigger-file>
F="$1"; echo $$ > "$F.holder"
while :; do
  [ "$(cat "$F.holder" 2>/dev/null)" = "$$" ] || exit 0
  if [ -f "$F" ]; then M="$(cat "$F")"; rm -f "$F"; printf '%s' "$M" >&2; exit 2; fi
  sleep 1
done
