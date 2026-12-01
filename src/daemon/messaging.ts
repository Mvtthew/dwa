import type { MessageInfo, QuestionInfo } from "../shared/protocol.ts";
import type { TmuxRunner } from "../tmux/driver.ts";
import { snippet } from "./activity.ts";
import type { AgentRow, QuestionRow, Store } from "./db.ts";
import { WorkspaceError } from "./errors.ts";
import type { Feed } from "./feed.ts";

/** The id used for the person at the keyboard, as sender or recipient. */
export const USER = "user";

/** The sender id of messages the workflow engine writes itself (reminders, run reports). */
export const WORKFLOW = "workflow";

/** The sender id of what the workspace itself says about handed-over work (`Delegation`). */
export const WORKSPACE = "workspace";

/** How long a message waits for the mailbox hook before it is pasted into an idle session. */
const PASTE_FALLBACK_MS = 3000;

export interface MessagingDeps {
  store: Store;
  /** Where messages and questions are recorded for the feed pane. */
  feed?: Feed;
  run: TmuxRunner;
  /**
   * Writes a prompt for this session to a file and returns its path, for tmux to load. A text
   * handed to tmux as an argument is refused beyond a few thousand characters; a file has no
   * such limit.
   */
  writePaste: (agentId: string, text: string) => string;
  now: () => number;
  /** Shortcut prefix, for the hint shown when a question for the user arrives. */
  keyPrefix: string;
  /** Replaced in tests to run the paste fallback at once (or never). */
  schedule?: (callback: () => void, ms: number) => void;
  /**
   * Told when a session is given something to work on that the user did not type: a prompt
   * typed into its box or messages handed to its mailbox hook. It must return at once.
   */
  typed?: (agentId: string) => void;
}

type MailboxWaiter = (messages: string[]) => void;
type QuestionWaiter = (question: QuestionRow) => void;

/**
 * Messages and questions between agents and the user.
 *
 * Delivery to a session goes through its mailbox hook: a background hook that waits here and,
 * when a message arrives, wakes the session with it (docs/spikes.md, S3). If no hook is waiting
 * and the session is idle, the text is pasted into its prompt instead. Questions are stored and
 * never expire; whoever asked waits until an answer or a cancellation.
 */
export class Messaging {
  private readonly mailboxes = new Map<string, MailboxWaiter>();
  private readonly questionWaiters = new Map<number, Set<QuestionWaiter>>();
  private readonly schedule: (callback: () => void, ms: number) => void;
  private readonly closedListeners: Array<(question: QuestionRow) => void> = [];

  constructor(private readonly deps: MessagingDeps) {
    this.schedule = deps.schedule ?? ((callback, ms) => void setTimeout(callback, ms));
  }

  /** Calls the listener whenever a question is answered or cancelled. Listeners must not throw or wait. */
  onQuestionClosed(listener: (question: QuestionRow) => void): void {
    this.closedListeners.push(listener);
  }

  /** Resolves "user", an agent name or an agent id to an id. Agents must be running. */
  resolve(target: string): string {
    if (target === USER) return USER;
    const agent = this.deps.store.running().find((row) => row.name === target || row.id === target);
    if (!agent) {
      const names = this.deps.store
        .running()
        .map((row) => row.name)
        .join(", ");
      throw new WorkspaceError(
        `No running agent "${target}". Use "user" or one of: ${names || "none"}.`,
      );
    }
    return agent.id;
  }

  nameOf(id: string): string {
    if (id === USER || id === WORKFLOW || id === WORKSPACE) return id;
    return this.deps.store.getAgentName(id) ?? "unknown";
  }

  /** A session's id for a feed item; the user, the workflow engine and dwa have none. */
  private sessionId(id: string): string | null {
    return id === USER || id === WORKFLOW || id === WORKSPACE ? null : id;
  }

  /**
   * Sends a message. Returns once it is stored; delivery follows on its own. `feed: false`
   * leaves it out of the feed, for a message the feed has as an item of its own.
   */
  send(
    fromId: string,
    to: string,
    body: string,
    options: { feed?: boolean } = {},
  ): { id: number; to: string } {
    if (body.trim() === "") throw new WorkspaceError("The message is empty.");
    const toId = this.resolve(to);
    if (toId === fromId) throw new WorkspaceError("A message to yourself would go nowhere.");
    const id = this.deps.store.addMessage({ fromId, toId, body, createdAt: this.deps.now() });
    if (options.feed !== false) {
      this.deps.feed?.add({
        kind: "message",
        agentId: this.sessionId(fromId),
        agentName: this.nameOf(fromId),
        refId: this.sessionId(toId),
        refName: this.nameOf(toId),
        title: `${this.nameOf(fromId)} → ${toId === USER ? "you" : this.nameOf(toId)}: ${snippet(body) ?? ""}`,
        body,
      });
    }
    if (toId === USER) {
      // The user reads these in the status pane; there is nothing to wake.
      this.deps.store.markDelivered([id], this.deps.now());
      this.notifyUser(`${this.nameOf(fromId)}: ${snippet(body, 80) ?? ""}`);
    } else {
      this.flush(toId);
    }
    return { id, to: this.nameOf(toId) };
  }

  /** Stores a question and tells its addressee. The caller then waits with `waitQuestion`. */
  ask(fromId: string, to: string, question: string, options: string[] | null): QuestionRow {
    if (question.trim() === "") throw new WorkspaceError("The question is empty.");
    const toId = this.resolve(to);
    if (toId === fromId) throw new WorkspaceError("You cannot ask yourself.");
    const { store } = this.deps;
    const id = store.addQuestion({ fromId, toId, question, options, createdAt: this.deps.now() });
    const from = this.nameOf(fromId);
    this.deps.feed?.add({
      kind: "question",
      agentId: this.sessionId(fromId),
      agentName: from,
      refId: this.sessionId(toId),
      refName: this.nameOf(toId),
      title: `#${id} ${from} asks ${toId === USER ? "you" : this.nameOf(toId)}: ${snippet(question) ?? ""}`,
      body: options?.length ? `${question}\n\nSuggested answers: ${options.join(" | ")}` : question,
      data: { questionId: id },
    });
    if (toId === USER) {
      this.notifyUser(
        `${from} asks: ${snippet(question, 60) ?? ""}  (${this.deps.keyPrefix} then q)`,
      );
    } else {
      const lines = [`Question #${id}: ${question}`];
      if (options?.length) lines.push(`Suggested answers: ${options.join(" | ")}`);
      lines.push(
        `${fromId === USER ? "The user" : from} is waiting for your answer. Give it with the dwa "answer" tool (question_id: ${id}).`,
      );
      store.addMessage({ fromId, toId, body: lines.join("\n"), createdAt: this.deps.now() });
      this.flush(toId);
    }
    return store.getQuestion(id) as QuestionRow;
  }

  /** Answers an open question. Only its addressee or the user may answer. */
  answer(id: number, byId: string, answer: string): QuestionRow {
    const question = this.requireQuestion(id);
    if (byId !== USER && byId !== question.toId) {
      throw new WorkspaceError(`Question #${id} is not addressed to you.`);
    }
    if (answer.trim() === "") throw new WorkspaceError("The answer is empty.");
    return this.close(question, { state: "answered", answer, by: byId });
  }

  cancel(id: number, byId: string, reason: string | null = null): QuestionRow {
    return this.close(this.requireQuestion(id), { state: "cancelled", answer: reason, by: byId });
  }

  /** Resolves when the question is answered or cancelled, however long that takes. */
  waitQuestion(id: number, signal?: AbortSignal): Promise<QuestionRow> {
    const question = this.requireQuestion(id);
    if (question.state !== "open") return Promise.resolve(question);
    return new Promise((resolve) => {
      const waiters = this.questionWaiters.get(id) ?? new Set();
      this.questionWaiters.set(id, waiters);
      waiters.add(resolve);
      signal?.addEventListener("abort", () => waiters.delete(resolve));
    });
  }

  /**
   * Called by an agent's mailbox hook. Resolves with the messages to show the session, or with
   * an empty list when a newer hook has taken over.
   */
  waitMailbox(agentId: string, signal?: AbortSignal): Promise<string[]> {
    const ready = this.prompted(agentId) ? this.take(agentId) : [];
    if (ready.length > 0) {
      this.deps.typed?.(agentId);
      return Promise.resolve(ready);
    }
    return new Promise((resolve) => {
      this.mailboxes.get(agentId)?.([]);
      this.mailboxes.set(agentId, resolve);
      if (!this.prompted(agentId)) this.flush(agentId);
      signal?.addEventListener("abort", () => {
        if (this.mailboxes.get(agentId) === resolve) this.mailboxes.delete(agentId);
      });
    });
  }

  /** An agent's session ended: nobody will answer its questions or read answers to them. */
  agentStopped(agentId: string): void {
    this.mailboxes.get(agentId)?.([]);
    this.mailboxes.delete(agentId);
    for (const question of this.deps.store.openQuestions()) {
      if (question.fromId === agentId) {
        this.close(question, { state: "cancelled", answer: "the asking agent stopped", by: USER });
      } else if (question.toId === agentId) {
        this.close(question, {
          state: "cancelled",
          answer: `${this.nameOf(agentId)} stopped before answering`,
          by: USER,
        });
      }
    }
  }

  openQuestions(): QuestionInfo[] {
    return this.deps.store.openQuestions().map((question) => ({
      id: question.id,
      from: this.nameOf(question.fromId),
      to: this.nameOf(question.toId),
      fromId: question.fromId,
      toId: question.toId,
      question: question.question,
      options: question.options ? (JSON.parse(question.options) as string[]) : [],
      createdAt: question.createdAt,
    }));
  }

  /**
   * Latest messages sent to the user at or after `since`, newest first; none with an id up to
   * `after`, which is how the user's cleared messages stay out.
   */
  inbox(limit: number, since = 0, after = 0): MessageInfo[] {
    return this.deps.store.recentMessages(USER, limit, since, after).map((message) => ({
      id: message.id,
      from: this.nameOf(message.fromId),
      body: message.body,
      createdAt: message.createdAt,
    }));
  }

  /** Hands pending messages to the agent's mailbox hook, or arranges the paste fallback. */
  flush(agentId: string): void {
    const waiter = this.mailboxes.get(agentId);
    if (waiter && this.prompted(agentId)) {
      const messages = this.take(agentId);
      if (messages.length === 0) return;
      this.mailboxes.delete(agentId);
      this.deps.typed?.(agentId);
      waiter(messages);
      return;
    }
    this.schedule(() => void this.pasteIfIdle(agentId), PASTE_FALLBACK_MS);
  }

  /**
   * Whether the session has had a prompt from its prompt box. Until then nothing goes through
   * the hook: a first turn started by it does not list the session's deferred tools, the dwa
   * tools among them (docs/spikes.md, S8), so the message is pasted instead.
   */
  private prompted(agentId: string): boolean {
    return this.deps.store.hadTurn(agentId);
  }

  /** Marks the agent's pending messages delivered and returns them as display text. */
  private take(agentId: string): string[] {
    const pending = this.deps.store.pendingMessages(agentId);
    if (pending.length === 0) return [];
    this.deps.store.markDelivered(
      pending.map((message) => message.id),
      this.deps.now(),
    );
    return pending.map((message) => this.format(message.fromId, message.body));
  }

  private format(fromId: string, body: string): string {
    const from =
      fromId === USER
        ? "the user"
        : fromId === WORKFLOW
          ? "the workflow engine"
          : fromId === WORKSPACE
            ? "the workspace"
            : `agent "${this.nameOf(fromId)}"`;
    return `[dwa] Message from ${from}:\n${body}`;
  }

  /** Fallback when no mailbox hook is connected: type the message into an idle session. */
  private async pasteIfIdle(agentId: string): Promise<void> {
    if (this.mailboxes.has(agentId) && this.prompted(agentId)) return this.flush(agentId);
    const agent: AgentRow | null = this.deps.store.getRunning(agentId);
    if (agent?.activity !== "idle") return; // stays queued for the next hook
    const messages = this.take(agentId);
    if (messages.length === 0) return;
    await this.prompt(agent, messages.join("\n\n"));
  }

  /**
   * Types a prompt into a session's prompt box and submits it. Unlike a hook, a prompt given
   * this way lets the session see the tools of MCP servers that connected after its last one
   * (docs/spikes.md, S8). The text goes through a file, so its length does not matter. Returns
   * the reason when it could not be typed in, and null when it was.
   */
  async prompt(
    agent: { id: string; name: string; paneId: string },
    text: string,
  ): Promise<string | null> {
    const { run } = this.deps;
    const buffer = `dwa-${agent.id}`;
    try {
      this.deps.typed?.(agent.id);
      const file = this.deps.writePaste(agent.id, text);
      await run(["load-buffer", "-b", buffer, file]);
      await run(["paste-buffer", "-p", "-d", "-b", buffer, "-t", agent.paneId]);
      await Bun.sleep(300);
      await run(["send-keys", "-t", agent.paneId, "Enter"]);
      return null;
    } catch (error) {
      console.error(`paste delivery to ${agent.name} failed:`, error);
      return error instanceof Error ? error.message : String(error);
    }
  }

  private close(
    question: QuestionRow,
    result: { state: "answered" | "cancelled"; answer: string | null; by: string },
  ): QuestionRow {
    const { store } = this.deps;
    if (!store.closeQuestion(question.id, { ...result, now: this.deps.now() })) {
      throw new WorkspaceError(`Question #${question.id} is already ${question.state}.`);
    }
    const closed = store.getQuestion(question.id) as QuestionRow;
    const by = this.nameOf(result.by);
    this.deps.feed?.add({
      kind: "answer",
      agentId: this.sessionId(result.by),
      agentName: by,
      refId: this.sessionId(question.fromId),
      refName: this.nameOf(question.fromId),
      title:
        closed.state === "answered"
          ? `#${closed.id} ${by === USER ? "you" : by} answered: ${snippet(closed.answer) ?? ""}`
          : `#${closed.id} cancelled${closed.answer ? `: ${snippet(closed.answer)}` : ""}`,
      body: `${closed.question}\n\n${closed.state === "answered" ? "Answer" : "Cancelled"}: ${closed.answer ?? ""}`,
      data: { questionId: closed.id, state: closed.state },
    });
    const waiters = this.questionWaiters.get(question.id);
    this.questionWaiters.delete(question.id);
    if (waiters && waiters.size > 0) {
      for (const waiter of waiters) waiter(closed);
    } else if (question.fromId !== USER && store.getRunning(question.fromId)) {
      // The asker's tool call is no longer open (it was interrupted), so send the outcome.
      const outcome =
        closed.state === "answered"
          ? `Answer to your question #${closed.id} ("${snippet(closed.question, 60)}"): ${closed.answer}`
          : `Your question #${closed.id} was cancelled${closed.answer ? `: ${closed.answer}` : "."}`;
      store.addMessage({
        fromId: result.by,
        toId: question.fromId,
        body: outcome,
        createdAt: this.deps.now(),
      });
      this.flush(question.fromId);
    }
    for (const listener of this.closedListeners) listener(closed);
    return closed;
  }

  private requireQuestion(id: number): QuestionRow {
    const question = this.deps.store.getQuestion(id);
    if (!question) throw new WorkspaceError(`There is no question #${id}.`);
    return question;
  }

  private notifyUser(message: string): void {
    this.deps.run(["display-message", "-d", "5000", message]).catch(() => undefined);
  }
}
