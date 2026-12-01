# S20 and S21

Real interactive sessions (`~/claude_me --model haiku`) in the spike's own tmux server (`tmux -L dwa-spike20`, `t.sh`), with dwa's launch flags and a generated `--settings` file. Results go to `docs/spikes.md`.

```sh
export S20_OUT=<scratch>/out S20_PROJECT=<scratch>/proj   # the project folder must be trusted once by hand

# S20: one run each; prints the hook events and what scan.ts finds in the pane's raw output
./s20.sh b1                                               # key absent
S20_NOTIF=notifications_disabled ./s20.sh k1              # key set
./s20.sh f1 TERM_PROGRAM=ghostty                          # makes "auto" pick a channel under tmux
S20_NOTIF=notifications_disabled ./s20.sh f2 TERM_PROGRAM=ghostty
S20_NOTIF=terminal_bell ./s20.sh c1                       # shows that the settings file's key is read
S20_SESSION=sa2 S20_CLIENT=1 ./s20.sh a2 TERM_PROGRAM=ghostty   # with a client attached from -L dwa-spike20b

# S21: order of hook events (typed prompt, asyncRewake wake, Escape) and SessionEnd reasons
./s21.sh

./t.sh kill-server; S20_SOCKET=dwa-spike20b ./t.sh kill-server
```

- `run.sh` starts a session (window, `pipe-pane` to `<tag>.raw` through `stamp.ts`, pid in `<tag>.pid`), `say.sh` types a prompt as `Messaging.prompt` does, `settings.ts` writes the settings, `hook.ts` logs every hook to `<tag>.hooks.jsonl`.
- `wake.sh` stands in for `dwa mailbox`: write `<tag>.wake` and it exits 2 with that text. After `kill -KILL` of a session its copy stays behind; end it by the pid in `<tag>.wake.holder`.
- `scan.ts <raw>` lists tmux passthrough, OSC numbers and bare BELs with offset and time.
