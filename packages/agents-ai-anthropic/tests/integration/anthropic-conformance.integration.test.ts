import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Message,
  RawMessageStreamEvent,
} from "@anthropic-ai/sdk/resources/messages/messages.js";
import { AgentInlineSkill, AgentSkillsProviderBuilder } from "@rogerbarreto/agents-ai";
import { describe, expect, it } from "vitest";
import {
  readDefaultSessionHistory,
  registerAgentConformanceSuite,
} from "../../../agents-ai/tests/integration/conformance-harness.js";
import { type AnthropicMessagesLike, asAIAgent, createAnthropicAgent } from "../../src/index.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(currentDir, "../..");

function createSimulatedAnthropicServer(): AnthropicMessagesLike {
  const decide = (body: {
    messages: Array<{ role: string; content: unknown }>;
    output_config?: { format?: { schema?: { properties?: Record<string, unknown> } } };
  }) => {
    if (body.output_config?.format?.schema) {
      const props = body.output_config.format.schema.properties ?? {};
      return { text: "data" in props ? '{"data":42}' : '{"name":"Paris"}' };
    }

    const last = body.messages.at(-1);
    const lastStr = JSON.stringify(last?.content ?? "");
    const allStr = JSON.stringify(body.messages);
    const latestUserQuestion = [...body.messages]
      .reverse()
      .find(
        (m) => m.role === "user" && !JSON.stringify(m.content).includes('"type":"tool_result"'),
      );
    const latestQuestionLower = JSON.stringify(latestUserQuestion?.content ?? "").toLowerCase();

    if (lastStr.includes('"type":"tool_result"')) {
      if (lastStr.includes("$9.99")) {
        return { text: "The Clam Chowder costs $9.99." };
      }
      if (latestQuestionLower.includes("special drink")) {
        return { text: "The special drink is Chai Tea." };
      }
      return { text: "The special soup is Clam Chowder." };
    }

    const lower = lastStr.toLowerCase();
    if (lower.includes("how much") || lower.includes("cost")) {
      return { tool: { id: "tu_p1", name: "get_item_price", input: { menuItem: "Clam Chowder" } } };
    }
    if (lower.includes("special soup") || lower.includes("special drink")) {
      return { tool: { id: "tu_s1", name: "get_specials", input: {} } };
    }
    if (lower.includes("austria") && allStr.includes("Paris")) {
      return { text: "Vienna is the capital of Austria." };
    }
    if (lower.includes("france")) {
      return { text: "Paris is the capital of France." };
    }
    return { text: "Ready." };
  };

  return {
    messages: {
      create: (async (body: {
        stream?: boolean;
        messages: Array<{ role: string; content: unknown }>;
      }) => {
        const decision = decide(body as Parameters<typeof decide>[0]);
        if (body.stream) {
          const events: RawMessageStreamEvent[] = decision.tool
            ? [
                {
                  type: "message_start",
                  message: {
                    id: "m_s1",
                    type: "message",
                    role: "assistant",
                    model: "claude-sonnet-4-6",
                    content: [],
                    stop_reason: null,
                    stop_sequence: null,
                    usage: { input_tokens: 5, output_tokens: 0 },
                  },
                } as unknown as RawMessageStreamEvent,
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: {
                    type: "tool_use",
                    id: decision.tool.id,
                    name: decision.tool.name,
                    input: {},
                  },
                } as unknown as RawMessageStreamEvent,
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: {
                    type: "input_json_delta",
                    partial_json: JSON.stringify(decision.tool.input),
                  },
                } as unknown as RawMessageStreamEvent,
                {
                  type: "content_block_stop",
                  index: 0,
                } as unknown as RawMessageStreamEvent,
                {
                  type: "message_delta",
                  delta: { stop_reason: "tool_use", stop_sequence: null },
                  usage: { output_tokens: 4 },
                } as unknown as RawMessageStreamEvent,
              ]
            : [
                {
                  type: "message_start",
                  message: {
                    id: "m_s2",
                    type: "message",
                    role: "assistant",
                    model: "claude-sonnet-4-6",
                    content: [],
                    stop_reason: null,
                    stop_sequence: null,
                    usage: { input_tokens: 5, output_tokens: 0 },
                  },
                } as unknown as RawMessageStreamEvent,
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "text_delta", text: decision.text ?? "" },
                } as unknown as RawMessageStreamEvent,
                {
                  type: "message_delta",
                  delta: { stop_reason: "end_turn", stop_sequence: null },
                  usage: { output_tokens: 4 },
                } as unknown as RawMessageStreamEvent,
              ];
          return (async function* () {
            for (const ev of events) yield ev;
          })();
        }

        return {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-4-6",
          stop_reason: decision.tool ? "tool_use" : "end_turn",
          stop_sequence: null,
          content: decision.tool
            ? [
                {
                  type: "tool_use",
                  id: decision.tool.id,
                  name: decision.tool.name,
                  input: decision.tool.input,
                },
              ]
            : [{ type: "text", text: decision.text ?? "", citations: null }],
          usage: { input_tokens: 5, output_tokens: 4 },
        } as unknown as Message;
      }) as AnthropicMessagesLike["messages"]["create"],
    },
  };
}

describe("@rogerbarreto/agents-ai-anthropic ESM exports & AgentConformance integration", () => {
  it("resolves dist/index.js and dist/index.d.ts cleanly under Node ESM", async () => {
    const pkgJson = JSON.parse(await readFile(resolve(pkgRoot, "package.json"), "utf8")) as {
      exports: { ".": { types: string; import: string } };
    };
    await expect(access(resolve(pkgRoot, pkgJson.exports["."].import))).resolves.toBeUndefined();
    await expect(access(resolve(pkgRoot, pkgJson.exports["."].types))).resolves.toBeUndefined();

    const mod = await import("@rogerbarreto/agents-ai-anthropic");
    expect(typeof mod.createAnthropicAgent).toBe("function");
    expect(typeof mod.asAIAgent).toBe("function");
    expect(typeof mod.asBetaAIAgent).toBe("function");
  });

  registerAgentConformanceSuite(() => ({
    createAgent: async (opts) =>
      asAIAgent(createSimulatedAnthropicServer(), {
        model: "claude-sonnet-4-6",
        instructions: opts?.instructions,
        tools: opts?.tools,
      }),
    getChatHistory: readDefaultSessionHistory,
  }));

  it("AnthropicSkillsIntegrationTests parity: attaches AgentSkillsProvider cleanly to Anthropic agent", async () => {
    const skillsProvider = new AgentSkillsProviderBuilder()
      .useSkills([
        new AgentInlineSkill({
          frontmatter: { name: "france-facts", description: "Facts about France" },
          instructions: "Capital is Paris.",
        }),
      ])
      .useOptions({
        disableLoadSkillApproval: true,
        disableReadSkillResourceApproval: true,
        disableRunSkillScriptApproval: true,
      })
      .build();

    const agent = asAIAgent(createSimulatedAnthropicServer(), {
      model: "claude-sonnet-4-6",
      aiContextProviders: [skillsProvider],
    });
    const res = await agent.run("What is the capital of France?");
    expect(res.text).toContain("Paris");
  });
});

const liveAnthropicKey = process.env.ANTHROPIC_API_KEY;
describe.runIf(Boolean(liveAnthropicKey))("Live Anthropic SDK AgentConformance suite", () => {
  const model = process.env.ANTHROPIC_MODEL_ID ?? "claude-3-5-haiku-latest";

  registerAgentConformanceSuite(() => ({
    createAgent: async (opts) =>
      createAnthropicAgent({
        model,
        apiKey: liveAnthropicKey,
        instructions: opts?.instructions,
        tools: opts?.tools,
      }),
    getChatHistory: readDefaultSessionHistory,
  }));
});
