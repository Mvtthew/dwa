/** How often a pane or a dialog checks that the terminal it was started in is still there. */
const ORPHAN_CHECK_MS = 2000;

/**
 * Ends the process when its terminal is gone: the workspace was stopped or the popup's
 * server went away. The hangup signal is not enough by itself, because the renderer keeps
 * the process alive and reads no end of input; a process whose parent is gone is adopted
 * by process 1, which is what the timer looks for.
 */
export function exitWithTerminal(cleanup: () => void): void {
  const leave = () => {
    try {
      cleanup();
    } catch {
      // The terminal is gone; there is nothing left to restore.
    }
    process.exit(0);
  };
  process.on("SIGHUP", leave);
  process.on("SIGTERM", leave);
  process.stdin.on("end", leave);
  process.stdin.on("close", leave);
  const timer = setInterval(() => {
    if (process.ppid === 1) leave();
  }, ORPHAN_CHECK_MS);
  // The check alone must not keep a finished wizard running.
  timer.unref();
}
