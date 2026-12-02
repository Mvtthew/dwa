#!/bin/sh
# Spike S24: one run of the measurement. A fresh copy of the fixture, one session, one prompt,
# then the session is ended by its pid. The copy is no git repository of its own: the Claude
# command asks whether to trust a new repository, and a folder inside a trusted one it takes.
# Its tests are kept beside it (<copy>.tests) to see afterwards that none was changed.
# Usage: S24_OUT=<dir> S24_BENCH=<dir for the copies> bench.sh <on|off> <task 1|2|3> <run number>
# Env: S24_PM, the permission mode: dontAsk (default) with a short allow list, or auto, where the
# session's git is cut off from the repository the copies lie in (S24_CEILING) and may not write.
DIR="$(cd "$(dirname "$0")" && pwd)"; T="$DIR/t.sh"
O="${S24_OUT:?set S24_OUT}"; B="${S24_BENCH:?set S24_BENCH}"; MODE="$1"; TASK="$2"; RUN="$3"
W="b-$MODE-t$TASK-r$RUN"; P="$B/$W"
rm -rf "$P" "$P.expected.json" "$P.tests"; mkdir -p "$B"
if [ "$TASK" = 3 ]; then bun "$DIR/fixture.ts" "$P" bugs; else bun "$DIR/fixture.ts" "$P"; fi
cp -R "$P/test" "$P.tests"
case "$TASK" in
  1) PROMPT='In this project, which files under src define `weight` with a value greater than 100 and also call logEvent? Answer with just the sorted file names, comma separated.';;
  2) PROMPT='Rename the function formatLabel to renderLabel everywhere in this project (definition, imports, calls, tests). Then run `bun test` and tell me whether it passes.';;
  3) PROMPT='`bun test` fails in this project. Find and fix the bugs in src (do not change the tests) until `bun test` passes. Then say what you fixed, one line each.';;
esac
PM="${S24_PM:-dontAsk}"
# Said with Code Mode on and off: after one refused command a session tends to give up on the shell.
[ "$PM" = dontAsk ] && PROMPT="$PROMPT Shell commands here are limited to \`bun test\` and read-only ones (ls, cat, grep, rg, find, head, tail, wc), one per call, without cd; anything else is refused, so change files with your edit tool."
TOOLS="Read,Bash,Glob,Grep,Edit,Write"; [ "$MODE" = on ] && TOOLS="$TOOLS,REPL"
if [ "$PM" = auto ]; then
  export S24_CEILING="$B" S24_DENY='Bash(git push*)|Bash(git commit*)|Bash(git add*)|Bash(git stash*)|Bash(git reset*)|Bash(git checkout*)|Bash(git restore*)|Bash(git clean*)'
fi
S24_PROJECT="$P" S24_ALLOW='Read|Grep|Glob|Edit|Write|Bash(bun test*)|Bash(ls *)|Bash(grep *)|Bash(rg *)|Bash(cat *)|Bash(find *)|Bash(wc *)|Bash(head *)|Bash(tail *)|Bash(echo *)|Bash(sort *)|Bash(cd *)|Bash(git log*)|Bash(git rev-parse*)|Bash(git status*)|Bash(git diff*)' \
  "$DIR/run.sh" "$W" "$MODE" "$TOOLS" "$PM" > /dev/null
N=0; while ! grep -q '"event":"SessionStart"' "$O/$W.hooks.jsonl" 2>/dev/null && [ "$N" -lt 40 ]; do sleep 1; N=$((N + 1)); done
if [ "$N" -ge 40 ]; then
  "$T" capture-pane -p -t "s24:$W" > "$O/$W.screen" 2>/dev/null; "$T" kill-window -t "s24:$W" 2>/dev/null
  echo "NOT STARTED $W (see $O/$W.screen)"; exit 1
fi
sleep 3
"$DIR/say.sh" "$W" "${S24_MAX:-420}" "$PROMPT" > "$O/$W.screen"
sleep 3
kill "$(cat "$O/$W.pid")" 2>/dev/null; sleep 1; "$T" kill-window -t "s24:$W" 2>/dev/null
echo "done $W"
