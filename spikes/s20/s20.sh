#!/bin/sh
# Spike S20: one run of the procedure. Starts a session, has it answer one short prompt, waits
# past the idle notification, asks for a Bash command that needs permission, waits, then prints
# the Notification hook events and what scan.ts finds in the raw output.
# Usage: S20_OUT=.. S20_PROJECT=.. [S20_NOTIF=..] [S20_IDLE_MS=..] [S20_IDLE_WAIT=75] [S20_SESSION=..] [S20_CLIENT=1|focus] s20.sh <tag> [KEY=VALUE for the pane ...]
DIR="$(cd "$(dirname "$0")" && pwd)"; W="$1"; O="${S20_OUT:?set S20_OUT}"
"$DIR/run.sh" "$@" >/dev/null
if [ -n "$S20_CLIENT" ]; then "$DIR/client.sh" "$W" "$S20_CLIENT"; fi
sleep 8
"$DIR/say.sh" "$W" "${S20_IDLE_WAIT:-75}" 'Reply with the single word: ready' >/dev/null
"$DIR/say.sh" "$W" 15 "Run the Bash command: touch s20-$W.txt" >/dev/null
echo "== $W: $(ps eww -p "$(cat "$O/$W.pid")" | tr ' ' '\n' | grep -E '^(TERM|TERM_PROGRAM|__CFBundleIdentifier)=' | tr '\n' ' ')"
grep -o '"preferredNotifChannel[^,]*\|"messageIdle[^,]*' "$O/$W.settings.json"
bun -e 'for (const l of (await Bun.file(process.argv[1]).text()).trim().split("\n")) { const e = JSON.parse(l); console.log(e.at, e.event, e.input.notification_type ?? "", e.input.reason ?? ""); }' "$O/$W.hooks.jsonl"
bun "$DIR/scan.ts" "$O/$W.raw"
if [ -f "$O/$W.client.raw" ]; then echo "-- what the attached client was sent:"; bun "$DIR/scan.ts" "$O/$W.client.raw"; fi
