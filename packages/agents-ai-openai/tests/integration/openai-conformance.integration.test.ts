import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AzureCliCredential, getBearerTokenProvider } from "@azure/identity";
import OpenAI from "openai";
import type {
  ChatCompletion,
  ChatCompletionChunk,
} from "openai/resources/chat/completions/completions";
import { describe, expect, it } from "vitest";
import {
  readDefaultSessionHistory,
  registerAgentConformanceSuite,
} from "../../../agents-ai/tests/integration/conformance-harness.js";
import { asAIAgent, type OpenAIChatCompletionsLike } from "../../src/index.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(currentDir, "../..");

function createSimulatedOpenAIServer(): OpenAIChatCompletionsLike {
  const decide = (body: {
    messages: Array<{ role: string; content?: unknown }>;
    response_format?: {
      type?: string;
      json_schema?: { schema?: { properties?: Record<string, unknown> } };
    };
  }) => {
    if (body.response_format?.type === "json_schema") {
      const props = body.response_format.json_schema?.schema?.properties ?? {};
      return { text: "data" in props ? '{"data":42}' : '{"name":"Paris"}' };
    }

    const last = body.messages.at(-1);
    const latestUser = [...body.messages].reverse().find((m) => m.role === "user");
    const latestUserStr = JSON.stringify(latestUser?.content ?? "").toLowerCase();
    const allStr = JSON.stringify(body.messages);

    if (last?.role === "tool") {
      const toolOut = String(last.content ?? "");
      if (toolOut.includes("$9.99")) {
        return { text: "The Clam Chowder costs $9.99." };
      }
      if (latestUserStr.includes("special drink")) {
        return { text: "The special drink is Chai Tea." };
      }
      return { text: "The special soup is Clam Chowder." };
    }

    if (latestUserStr.includes("how much") || latestUserStr.includes("cost")) {
      return {
        tool: { id: "tc_p1", name: "get_item_price", args: '{"menuItem":"Clam Chowder"}' },
      };
    }
    if (latestUserStr.includes("special soup") || latestUserStr.includes("special drink")) {
      return {
        tool: { id: "tc_s1", name: "get_specials", args: "{}" },
      };
    }
    if (latestUserStr.includes("austria") && allStr.includes("Paris")) {
      return { text: "Vienna is the capital of Austria." };
    }
    if (latestUserStr.includes("france")) {
      return { text: "Paris is the capital of France." };
    }
    return { text: "Ready." };
  };

  return {
    chat: {
      completions: {
        create: (async (body: {
          stream?: boolean;
          messages: Array<{ role: string; content?: unknown }>;
        }) => {
          const decision = decide(body as Parameters<typeof decide>[0]);
          if (body.stream) {
            const chunks: ChatCompletionChunk[] = decision.tool
              ? [
                  {
                    id: "cmpl_s",
                    object: "chat.completion.chunk",
                    created: 1700000000,
                    model: "gpt-5.4-mini",
                    choices: [
                      {
                        index: 0,
                        finish_reason: "tool_calls",
                        delta: {
                          role: "assistant",
                          tool_calls: [
                            {
                              index: 0,
                              id: decision.tool.id,
                              type: "function",
                              function: {
                                name: decision.tool.name,
                                arguments: decision.tool.args,
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                ]
              : [
                  {
                    id: "cmpl_s",
                    object: "chat.completion.chunk",
                    created: 1700000000,
                    model: "gpt-5.4-mini",
                    choices: [
                      {
                        index: 0,
                        finish_reason: "stop",
                        delta: { role: "assistant", content: decision.text ?? "" },
                      },
                    ],
                  },
                ];
            return (async function* () {
              for (const c of chunks) yield c;
            })();
          }

          return {
            id: "cmpl_1",
            object: "chat.completion",
            created: 1700000000,
            model: "gpt-5.4-mini",
            choices: [
              {
                index: 0,
                finish_reason: decision.tool ? "tool_calls" : "stop",
                logprobs: null,
                message: {
                  role: "assistant",
                  content: decision.text ?? null,
                  refusal: null,
                  ...(decision.tool
                    ? {
                        tool_calls: [
                          {
                            id: decision.tool.id,
                            type: "function",
                            function: {
                              name: decision.tool.name,
                              arguments: decision.tool.args,
                            },
                          },
                        ],
                      }
                    : {}),
                },
              },
            ],
          } satisfies ChatCompletion;
        }) as OpenAIChatCompletionsLike["chat"]["completions"]["create"],
      },
    },
  };
}

describe("@rogerbarreto/agents-ai-openai ESM exports & AgentConformance integration", () => {
  it("resolves dist/index.js and dist/index.d.ts cleanly under Node ESM", async () => {
    const pkgJson = JSON.parse(await readFile(resolve(pkgRoot, "package.json"), "utf8")) as {
      exports: { ".": { types: string; import: string } };
    };
    await expect(access(resolve(pkgRoot, pkgJson.exports["."].import))).resolves.toBeUndefined();
    await expect(access(resolve(pkgRoot, pkgJson.exports["."].types))).resolves.toBeUndefined();

    const mod = await import("@rogerbarreto/agents-ai-openai");
    expect(typeof mod.asAIAgent).toBe("function");
    expect(typeof mod.asChatClient).toBe("function");
  });

  registerAgentConformanceSuite(() => ({
    createAgent: async (opts) =>
      asAIAgent(createSimulatedOpenAIServer(), {
        model: "gpt-5.4-mini",
        instructions: opts?.instructions,
        tools: opts?.tools,
      }),
    getChatHistory: readDefaultSessionHistory,
  }));
});

const liveKey = process.env.OPENAI_API_KEY;
describe.runIf(Boolean(liveKey))(
  "Live OpenAI SDK (ChatCompletions & Responses) conformance",
  () => {
    const model = process.env.OPENAI_CHAT_MODEL_ID ?? "gpt-4o-mini";

    describe("OpenAIChatCompletion.IntegrationTests parity", () => {
      registerAgentConformanceSuite(() => ({
        createAgent: async (opts) =>
          new OpenAI({ apiKey: liveKey }).asAIAgent({
            model,
            instructions: opts?.instructions,
            tools: opts?.tools,
          }),
        getChatHistory: readDefaultSessionHistory,
      }));
    });

    describe("OpenAIResponse.IntegrationTests parity (store: false)", () => {
      registerAgentConformanceSuite(
        () => ({
          createAgent: async (opts) =>
            new OpenAI({ apiKey: liveKey }).responses.asAIAgent({
              model,
              disableStoredOutput: true,
              instructions: opts?.instructions,
              tools: opts?.tools,
            }),
          getChatHistory: readDefaultSessionHistory,
        }),
        { supportsEmptyMessages: false },
      );
    });
  },
);

const foundryEndpoint = process.env.FOUNDRY_OPENAI_ENDPOINT;
describe.runIf(Boolean(foundryEndpoint))(
  "Live Microsoft Foundry (ChatCompletions & Responses) conformance",
  () => {
    const model = process.env.FOUNDRY_MODEL ?? "gpt-5.4-mini";
    const baseURL = `${(foundryEndpoint ?? "").replace(/\/+$/, "")}/openai/v1/`;
    const tokenProvider = getBearerTokenProvider(
      new AzureCliCredential(),
      "https://cognitiveservices.azure.com/.default",
    );

    describe("Foundry ChatCompletions (streaming + non-streaming + tools + structured)", () => {
      registerAgentConformanceSuite(() => ({
        createAgent: async (opts) =>
          new OpenAI({ baseURL, apiKey: tokenProvider }).asAIAgent({
            model,
            instructions: opts?.instructions,
            tools: opts?.tools,
          }),
        getChatHistory: readDefaultSessionHistory,
      }));
    });

    describe("Foundry Responses API (streaming + non-streaming + store: false)", () => {
      registerAgentConformanceSuite(
        () => ({
          createAgent: async (opts) =>
            new OpenAI({ baseURL, apiKey: tokenProvider }).responses.asAIAgent({
              model,
              disableStoredOutput: true,
              instructions: opts?.instructions,
              tools: opts?.tools,
            }),
          getChatHistory: readDefaultSessionHistory,
        }),
        { supportsEmptyMessages: false },
      );
    });
  },
);
