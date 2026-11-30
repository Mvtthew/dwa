#!/bin/sh
# Spike S16 helper: tmux against the private spike server (dwa-spike16), with a clean environment.
DIR="$(cd "$(dirname "$0")" && pwd)"
exec env -i HOME="$HOME" PATH="$PATH" USER="$USER" SHELL="${SHELL:-/bin/sh}" \
  LANG="${LANG:-en_US.UTF-8}" TERM=xterm-256color COLORTERM=truecolor \
  tmux -L dwa-spike16 -f "$DIR/../tmux.conf" "$@"
