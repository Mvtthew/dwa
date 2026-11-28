import type { AgentInfo, FinishedAgent, WorkflowRunInfo } from "./protocol.ts";

/**
 * Who works for whom, as a tree: an agent with the sessions it started and the workflow runs it
 * started, a run with the agents of its steps, and under a session that leads a part the agents
 * that have finished for it.
 */
export type TreeNode =
  | { kind: "agent"; agent: AgentInfo; children: TreeNode[] }
  | { kind: "finished"; agent: FinishedAgent }
  | { kind: "workflow"; run: WorkflowRunInfo; children: TreeNode[] };

export interface AgentTree {
  /** What the main session started: the parts, its own agents and its workflow runs. */
  under: TreeNode[];
  /** What nobody running started: the user's own agents and runs. */
  top: TreeNode[];
}

export interface TreeInput {
  main: Pick<AgentInfo, "id"> | null;
  agents: AgentInfo[];
  finished?: FinishedAgent[];
  workflows: WorkflowRunInfo[];
}

/**
 * Builds the tree from the flat state. The agents keep the order they are given in (oldest
 * first) among those of one parent. Under a parent come, in this order, the agents that have
 * finished for it, its running agents, and its running workflow runs; a run that has ended is
 * not in the tree. An agent whose starter is gone stands at the top.
 */
export function buildTree(input: TreeInput): AgentTree {
  const runs = input.workflows.filter((run) => run.state === "running");
  const byId = new Map(input.agents.map((agent) => [agent.id, agent]));
  const mainId = input.main?.id ?? null;
  // The agent of a step belongs to its run, whoever its session says started it.
  const stepOf = new Map<string, number>();
  for (const run of runs) {
    for (const step of run.steps) {
      if (step.agentId && step.state === "running" && byId.has(step.agentId)) {
        stepOf.set(step.agentId, run.id);
      }
    }
  }
  const known = (id: string | undefined): id is string =>
    id !== undefined && (id === mainId || byId.has(id));

  const node = (agent: AgentInfo): TreeNode => ({
    kind: "agent",
    agent,
    children: childrenOf(agent.id),
  });
  const childrenOf = (parentId: string): TreeNode[] => [
    ...(input.finished ?? [])
      .filter((agent) => agent.parentId === parentId)
      .map((agent): TreeNode => ({ kind: "finished", agent })),
    ...input.agents
      .filter((agent) => agent.startedById === parentId && !stepOf.has(agent.id))
      .map(node),
    ...runs.filter((run) => run.startedById === parentId).map(runNode),
  ];
  const runNode = (run: WorkflowRunInfo): TreeNode => ({
    kind: "workflow",
    run,
    children: input.agents.filter((agent) => stepOf.get(agent.id) === run.id).map(node),
  });

  return {
    under: mainId === null ? [] : childrenOf(mainId),
    top: [
      ...input.agents
        .filter((agent) => !known(agent.startedById) && !stepOf.has(agent.id))
        .map(node),
      ...runs.filter((run) => !known(run.startedById)).map(runNode),
    ],
  };
}

/** The running agents in the order the tree shows them: each one followed by what is under it. */
export function treeOrder(input: TreeInput): AgentInfo[] {
  const tree = buildTree(input);
  const order: AgentInfo[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const item of nodes) {
      if (item.kind === "agent") order.push(item.agent);
      if (item.kind !== "finished") walk(item.children);
    }
  };
  walk(tree.under);
  walk(tree.top);
  // Nothing is ever dropped: a session the tree could not place keeps its turn at the end.
  for (const agent of input.agents) if (!order.includes(agent)) order.push(agent);
  return order;
}
