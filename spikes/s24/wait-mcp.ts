// Spike S24: a stdio MCP server with one tool, `wait`, that answers after the given seconds.
// It stands in for dwa's blocking `ask` and `wait_for`. Logs to $S24_OUT/wait.log.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const out = process.env.S24_OUT ?? ".";
const log = (line: string) =>
  appendFileSync(join(out, "wait.log"), `${new Date().toISOString()} ${line}\n`);

const server = new McpServer({ name: "spike", version: "0.0.0" });
server.registerTool(
  "wait",
  {
    description: "Waits the given number of seconds, then answers. Blocks until then.",
    inputSchema: { seconds: z.number() },
  },
  async ({ seconds }, extra) => {
    const started = Date.now();
    const took = () => Math.round((Date.now() - started) / 1000);
    log(`wait ${seconds}s started`);
    extra.signal.addEventListener("abort", () =>
      log(`wait ABORTED by the client after ${took()}s`),
    );
    while (Date.now() - started < seconds * 1000) {
      if (extra.signal.aborted) return { content: [{ type: "text", text: "aborted" }] };
      await Bun.sleep(500);
    }
    log(`wait answered after ${took()}s`);
    return { content: [{ type: "text", text: `Waited ${seconds} seconds. The word is OSPREY.` }] };
  },
);
await server.connect(new StdioServerTransport());
log("server connected");
