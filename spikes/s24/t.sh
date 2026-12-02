#!/bin/sh
# Spike S24 helper: tmux against the spike's own server, with a clean environment so a session
# started from inside another Claude Code session inherits none of its CLAUDE* / TMUX variables.
DIR="$(cd "$(dirname "$0")" && pwd)"
exec env -i HOME="$HOME" PATH="$PATH" USER="$USER" SHELL="${SHELL:-/bin/sh}" \
  LANG="${LANG:-en_US.UTF-8}" TERM=xterm-256color COLORTERM=truecolor \
  tmux -L dwa-spike24 -f "$DIR/tmux.conf" "$@"
