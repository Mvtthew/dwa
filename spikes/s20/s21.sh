#!/bin/sh
# Spike S21: the order of hook events for (a) a prompt typed in, (b) a turn woken by the
# asyncRewake stand-in (wake.sh), (c) Escape during a turn; then how SessionEnd reports four
# ways of ending a session. Prints one line per hook event.
# Usage: S20_OUT=.. S20_PROJECT=.. s21.sh
DIR="$(cd "$(dirname "$0")" && pwd)"; T="$DIR/t.sh"; O="${S20_OUT:?set S20_OUT}"
export S20_SESSION=s21 S20_WAKE=1
log() { bun -e 'for (const l of (await Bun.file(process.argv[1]).text()).trim().split("\n")) { const e = JSON.parse(l); const i = e.input; console.log(e.at, e.event, i.reason ?? "", i.source ?? "", i.tool_name ?? "", i.prompt ? JSON.stringify(i.prompt).slice(0, 60) : "", i.stop_hook_active ?? "", i.notification_type ?? ""); }' "$O/$1.hooks.jsonl" 2>/dev/null || echo "(no hook log)"; }
mark() { printf '{"at":"%s","event":"--- %s","input":{}}\n' "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" "$1" >> "$O/$2.hooks.jsonl"; }

"$DIR/run.sh" t1 >/dev/null; sleep 8
mark "(a) prompt pasted" t1
"$DIR/say.sh" t1 10 'Reply with the single word: ready' >/dev/null
mark "(b) wake file written" t1
printf 'Message from the spike: reply with the single word: woken' > "$O/t1.wake"
sleep 15
mark "(c) prompt pasted, Escape after 6 s, while the tool runs" t1
"$DIR/say.sh" t1 6 "Run this Bash command exactly, in the foreground: python3 -c 'import time; time.sleep(40)'" >/dev/null
"$T" send-keys -t s21:t1 Escape
sleep 8
mark "(c2) prompt pasted, Escape after 1 s, while the model answers" t1
"$DIR/say.sh" t1 1 'Write a 400 word story about a lighthouse.' >/dev/null
"$T" send-keys -t s21:t1 Escape
sleep 6
echo "== t1: order of events"; log t1
"$T" capture-pane -p -t s21:t1 | grep -v '^ *$' | tail -12

for how in exit killpane term kill; do "$DIR/run.sh" "e-$how" >/dev/null; done
sleep 8
for how in exit killpane term kill; do "$DIR/say.sh" "e-$how" 0 'Reply with the single word: ready' >/dev/null; done
sleep 8
for how in exit killpane term kill; do mark "ending: $how" "e-$how"; done
"$T" send-keys -t s21:e-exit -l '/exit'; sleep 1; "$T" send-keys -t s21:e-exit Enter
"$T" kill-pane -t s21:e-killpane
kill -TERM "$(cat "$O/e-term.pid")"
kill -KILL "$(cat "$O/e-kill.pid")"
sleep 6
for how in exit killpane term kill; do
  echo "== e-$how (pid $(cat "$O/e-$how.pid") alive: $(kill -0 "$(cat "$O/e-$how.pid")" 2>/dev/null && echo yes || echo no))"; log "e-$how" | tail -3
done
