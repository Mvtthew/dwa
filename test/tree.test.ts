import { describe, expect, test } from "bun:test";
import type { AgentInfo, FinishedAgent, WorkflowRunInfo } from "../src/shared/protocol.ts";
import { buildTree, type TreeNode, treeOrder } from "../src/shared/tree.ts";

function agent(id: string, startedById?: string): AgentInfo {
  return { id, name: id, ...(startedById ? { startedById } : {}) } as AgentInfo;
}

function run(id: number, startedById: string | undefined, agents: string[]): WorkflowRunInfo {
  return {
    id,
    name: `flow${id}`,
    state: "running",
    ...(startedById ? { startedById } : {}),
    steps: agents.map((agentId) => ({ id: agentId, state: "running", agentId })),
  } as WorkflowRunInfo;
}

/** The tree as indented names, one per line. */
function picture(nodes: TreeNode[], depth = 0): string[] {
  return nodes.flatMap((item) => {
    const pad = "  ".repeat(depth);
    if (item.kind === "finished") return [`${pad}✓ ${item.agent.name}`];
    const name = item.kind === "agent" ? item.agent.name : `#${item.run.id}`;
    return [`${pad}${name}`, ...picture(item.children, depth + 1)];
  });
}

const main = { id: "main" };

describe("the tree of who works for whom", () => {
  test("puts each agent under the one that started it, the finished ones first", () => {
    const agents = [
      agent("api", "main"),
      agent("lint", "main"),
      agent("ui", "main"),
      agent("api-dev", "api"),
      agent("scratch"),
      agent("ui-dev", "ui"),
      agent("api-tests", "api"),
    ];
    const finished: FinishedAgent[] = [
      { id: "x", name: "api-explore", role: "explore", parentId: "api", result: "Found it." },
    ];
    const tree = buildTree({ main, agents, finished, workflows: [] });
    expect(picture(tree.under)).toEqual([
      "api",
      "  ✓ api-explore",
      "  api-dev",
      "  api-tests",
      "lint",
      "ui",
      "  ui-dev",
    ]);
    expect(picture(tree.top)).toEqual(["scratch"]);
    expect(treeOrder({ main, agents, workflows: [] }).map((item) => item.name)).toEqual([
      "api",
      "api-dev",
      "api-tests",
      "lint",
      "ui",
      "ui-dev",
      "scratch",
    ]);
  });

  test("a running workflow is a group under whoever started it, with its step agents", () => {
    const agents = [
      agent("api", "main"),
      agent("build"),
      agent("check"),
      agent("mine"),
      agent("look"),
      agent("old"),
    ];
    const done = { ...run(9, "main", ["old"]), state: "done" } as WorkflowRunInfo;
    const tree = buildTree({
      main,
      agents,
      workflows: [run(1, "api", ["build", "check"]), run(2, undefined, ["look"]), done],
    });
    expect(picture(tree.under)).toEqual(["api", "  #1", "    build", "    check"]);
    // A run that has ended is no group: what is left of it stands by itself.
    expect(picture(tree.top)).toEqual(["mine", "old", "#2", "  look"]);
  });

  test("an agent whose starter is gone stands at the top, and none is lost", () => {
    const agents = [agent("helper", "gone"), agent("a", "b"), agent("b", "a")];
    const tree = buildTree({ main, agents, workflows: [] });
    expect(picture(tree.top)).toEqual(["helper"]);
    // Two that name each other are in no tree, and still in the list.
    expect(treeOrder({ main, agents, workflows: [] }).map((item) => item.name)).toEqual([
      "helper",
      "a",
      "b",
    ]);
    expect(buildTree({ main: null, agents: [agent("x", "main")], workflows: [] }).top).toHaveLength(
      1,
    );
  });
});
