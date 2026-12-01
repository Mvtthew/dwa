#!/bin/sh
# Spike S20/S21 helper: tmux against the spike's own server, with a clean environment.
# S20_SOCKET picks the server (default dwa-spike20; dwa-spike20b is the outer one for a client).
DIR="$(cd "$(dirname "$0")" && pwd)"
exec env -i HOME="$HOME" PATH="$PATH" USER="$USER" SHELL="${SHELL:-/bin/sh}" \
  LANG="${LANG:-en_US.UTF-8}" TERM=xterm-256color COLORTERM=truecolor \
  tmux -L "${S20_SOCKET:-dwa-spike20}" -f "$DIR/tmux.conf" "$@"
