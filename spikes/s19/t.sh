#!/bin/sh
# Spike S19 helper: tmux against the private spike server (dwa-spike19), with a clean environment
# (no inherited CLAUDE* or TMUX variables), as dwa starts its sessions.
DIR="$(cd "$(dirname "$0")" && pwd)"
exec env -i HOME="$HOME" PATH="$PATH" USER="$USER" SHELL="${SHELL:-/bin/sh}" \
  LANG="${LANG:-en_US.UTF-8}" TERM=xterm-256color COLORTERM=truecolor \
  tmux -L dwa-spike19 -f "$DIR/../tmux.conf" "$@"
