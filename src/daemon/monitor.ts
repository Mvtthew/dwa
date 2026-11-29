// Tells a program outside dwa that the workspace changed, by running the command the personal
// config names (`[monitor] command`). dwa knows nothing about what that program shows or where.

/** How long changes are gathered before the command runs, so a burst is one run. */
export const MONITOR_SETTLE_MS = 200;
/** The least time between the starts of two runs. */
export const MONITOR_GAP_MS = 1000;
/** A run that takes longer than this is ended. */
export const MONITOR_TIMEOUT_MS = 10_000;

export interface MonitorDeps {
  /** The command as the config has it now; undefined for none. */
  command: () => Promise<string | undefined>;
  /** The environment the command runs in; `DWA_EVENT` is added to it. */
  env: Record<string, string | undefined>;
  /** Runs a shell command to its end; replaced in tests. */
  spawn?: (command: string, env: Record<string, string | undefined>) => Promise<void>;
  /** Replaced in tests. */
  schedule?: (callback: () => void, ms: number) => void;
  now?: () => number;
}

async function runShell(command: string, env: Record<string, string | undefined>): Promise<void> {
  const child = Bun.spawn(["sh", "-c", command], {
    env,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    timeout: MONITOR_TIMEOUT_MS,
  });
  await child.exited;
}

/**
 * Runs the monitor command after a change: one run at a time, a burst of changes gathered into
 * one run, and never more often than once a second. `poke` only notes the change and returns,
 * so it is safe anywhere, also inside the workspace's tmux queue. A command that fails or is
 * missing is nobody's problem but the log's.
 */
export class Monitor {
  private readonly spawn: NonNullable<MonitorDeps["spawn"]>;
  private readonly schedule: NonNullable<MonitorDeps["schedule"]>;
  private readonly now: () => number;
  /** What changed since the last run started, in the order it was first said. */
  private reasons: string[] = [];
  private waiting = false;
  private running = false;
  private lastStart = Number.NEGATIVE_INFINITY;

  constructor(private readonly deps: MonitorDeps) {
    this.spawn = deps.spawn ?? runShell;
    // Not kept alive for: a daemon that is shutting down runs the command itself (`last`).
    this.schedule = deps.schedule ?? ((callback, ms) => void setTimeout(callback, ms).unref());
    this.now = deps.now ?? Date.now;
  }

  /** Notes a change; the command runs soon. */
  poke(reason: string): void {
    if (!this.reasons.includes(reason)) this.reasons.push(reason);
    if (this.waiting || this.running) return;
    this.waiting = true;
    const wait = Math.max(MONITOR_SETTLE_MS, this.lastStart + MONITOR_GAP_MS - this.now());
    this.schedule(() => {
      this.waiting = false;
      void this.run();
    }, wait);
  }

  /** Runs the command once more, now, and waits for it: for the moment the daemon stops. */
  async last(reason: string): Promise<void> {
    this.reasons = [reason];
    await this.run(true);
  }

  private async run(force = false): Promise<void> {
    if (this.running && !force) return;
    const reasons = this.reasons;
    this.reasons = [];
    if (reasons.length === 0) return;
    this.running = true;
    this.lastStart = this.now();
    try {
      const command = await this.deps.command();
      if (command) await this.spawn(command, { ...this.deps.env, DWA_EVENT: reasons.join(",") });
    } catch (error) {
      console.error("the monitor command could not be run:", error);
    } finally {
      this.running = false;
    }
    // What changed while it ran is for the next run.
    if (this.reasons.length > 0 && !force) this.poke(this.reasons[0] as string);
  }
}
