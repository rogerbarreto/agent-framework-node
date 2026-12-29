import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
} from "@ai-sdk/provider";
import { describe, expect, it } from "vitest";
import {
  AgentInlineSkill,
  AgentSkillsProviderBuilder,
  ChatClientAgent,
  CompactionProvider,
  CompactionTriggers,
  EvalChecks,
  evaluateAgent,
  LocalEvaluator,
  TextSearchProvider,
  TruncationCompactionStrategy,
} from "../../src/index.js";
import { readDefaultSessionHistory, registerAgentConformanceSuite } from "./conformance-harness.js";

const currentDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(currentDir, "../..");

/**
 * Deterministic wire-level `LanguageModelV4` simulator exercising the full `AgentConformance`
 * protocol (multi-turn context, `MenuPlugin` tool-call round-trips, streaming chunks, and
 * JSON Schema object + primitive `{ data }` structured outputs) on every CI run.
 */
function createDeterministicConformanceModel(): LanguageModelV4 {
  const zeroUsage = {
    inputTokens: { total: 12, noCache: 12, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 8, text: 8, reasoning: 0 },
  };

  function decideTurn(options: LanguageModelV4CallOptions): {
    toolCall?: { id: string; name: string; input: string };
    text?: string;
  } {
    const serializedPrompt = JSON.stringify(options.prompt);
    const lastEntry = options.prompt.at(-1);

    if (options.responseFormat?.type === "json") {
      const schemaProps = options.responseFormat.schema?.properties ?? {};
      if ("data" in schemaProps) {
        return { text: JSON.stringify({ data: 42 }) };
      }
      return { text: JSON.stringify({ name: "Paris" }) };
    }

    const latestUserMsg = [...options.prompt].reverse().find((m) => m.role === "user");
    const latestUserText = latestUserMsg ? JSON.stringify(latestUserMsg.content).toLowerCase() : "";

    if (lastEntry?.role === "tool") {
      const toolPayload = JSON.stringify(lastEntry.content);
      if (toolPayload.includes("$9.99")) {
        return { text: "The Clam Chowder costs $9.99." };
      }
      if (latestUserText.includes("special drink")) {
        return { text: "Today's special drink is Chai Tea." };
      }
      return { text: "Today's special soup is Clam Chowder." };
    }

    const lastUserText =
      lastEntry?.role === "user" ? JSON.stringify(lastEntry.content).toLowerCase() : "";

    if (lastUserText.includes("how much") || lastUserText.includes("cost")) {
      return {
        toolCall: {
          id: "call_price_1",
          name: "get_item_price",
          input: JSON.stringify({ menuItem: "Clam Chowder" }),
        },
      };
    }

    if (lastUserText.includes("special soup") || lastUserText.includes("special drink")) {
      return {
        toolCall: {
          id: "call_specials_1",
          name: "get_specials",
          input: "{}",
        },
      };
    }

    if (lastUserText.includes("austria") && serializedPrompt.includes("Paris")) {
      return { text: "The capital of Austria is Vienna." };
    }

    if (lastUserText.includes("france")) {
      return { text: "The capital of France is Paris." };
    }

    return { text: "Ready." };
  }

  return {
    specificationVersion: "v4",
    provider: "deterministic-conformance",
    modelId: "conformance-v4",
    supportedUrls: {},
    async doGenerate(options) {
      const decision = decideTurn(options);
      if (decision.toolCall) {
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: decision.toolCall.id,
              toolName: decision.toolCall.name,
              input: decision.toolCall.input,
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          usage: zeroUsage,
          warnings: [],
        };
      }
      return {
        content: [{ type: "text", text: decision.text ?? "" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: zeroUsage,
        warnings: [],
      };
    },
    async doStream(options) {
      const decision = decideTurn(options);
      const parts: LanguageModelV4StreamPart[] = decision.toolCall
        ? [
            {
              type: "tool-call",
              toolCallId: decision.toolCall.id,
              toolName: decision.toolCall.name,
              input: decision.toolCall.input,
            },
            {
              type: "finish",
              finishReason: { unified: "tool-calls", raw: "tool_calls" },
              usage: zeroUsage,
            },
          ]
        : [
            ...(decision.text ?? "").split(" ").map((word, idx) => ({
              type: "text-delta" as const,
              id: "txt_0",
              delta: idx === 0 ? word : ` ${word}`,
            })),
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: zeroUsage,
            },
          ];

      let index = 0;
      return {
        stream: new ReadableStream({
          pull(controller) {
            const next = parts[index++];
            if (next) {
              controller.enqueue(next);
            } else {
              controller.close();
            }
          },
        }),
      };
    },
  };
}

describe("@rogerbarreto/agents-ai ESM exports & deterministic AgentConformance integration suite", () => {
  it("resolves dist/index.js and dist/index.d.ts cleanly under Node ESM", async () => {
    const pkgJson = JSON.parse(await readFile(resolve(pkgRoot, "package.json"), "utf8")) as {
      exports: { ".": { types: string; import: string } };
    };
    await expect(access(resolve(pkgRoot, pkgJson.exports["."].import))).resolves.toBeUndefined();
    await expect(access(resolve(pkgRoot, pkgJson.exports["."].types))).resolves.toBeUndefined();

    const mod = await import("@rogerbarreto/agents-ai");
    expect(typeof mod.ChatClientAgent).toBe("function");
    expect(typeof mod.FunctionInvokingChatClient).toBe("function");
    expect(typeof mod.OpenTelemetryAgent).toBe("function");
  });

  registerAgentConformanceSuite(() => ({
    createAgent: async (opts) =>
      new ChatClientAgent(createDeterministicConformanceModel(), {
        name: "ConformanceAgent",
        instructions: opts?.instructions,
        tools: opts?.tools,
      }),
    getChatHistory: readDefaultSessionHistory,
  }));

  it("integrates Skills, TextSearch RAG, Compaction, and LocalEvaluator end-to-end", async () => {
    const skills = new AgentSkillsProviderBuilder()
      .useSkills([
        new AgentInlineSkill({
          frontmatter: { name: "geo-guide", description: "Geography reference skill" },
          instructions: "Use concise capital names.",
        }),
      ])
      .useOptions({
        disableLoadSkillApproval: true,
        disableReadSkillResourceApproval: true,
        disableRunSkillScriptApproval: true,
      })
      .build();

    const rag = new TextSearchProvider(async () => [
      { sourceName: "Atlas", text: "France capital is Paris." },
    ]);

    const compaction = new CompactionProvider(
      new TruncationCompactionStrategy(CompactionTriggers.messagesExceed(50)),
    );

    const agent = new ChatClientAgent(createDeterministicConformanceModel(), {
      name: "IntegratedPhase2Agent",
      aiContextProviders: [skills, rag, compaction],
    });

    const [results] = await evaluateAgent(
      agent,
      ["What is the capital of France?"],
      new LocalEvaluator([EvalChecks.keywordCheck(["Paris"]), EvalChecks.nonEmpty()]),
    );

    expect(results?.passed).toBe(true);
  });
});

const openAiApiKey = process.env.OPENAI_API_KEY;
describe.runIf(Boolean(openAiApiKey))("Live OpenAI (@ai-sdk/openai) AgentConformance suite", () => {
  const provider = createOpenAI({ apiKey: openAiApiKey });
  const modelId = process.env.OPENAI_CHAT_MODEL_ID ?? "gpt-4o-mini";

  registerAgentConformanceSuite(() => ({
    createAgent: async (opts) =>
      new ChatClientAgent(provider(modelId), {
        name: "LiveOpenAIAgent",
        instructions: opts?.instructions,
        tools: opts?.tools,
      }),
    getChatHistory: readDefaultSessionHistory,
  }));
});

const anthropicApiKey = process.env.ANTHROPIC_API_KEY;
describe.runIf(Boolean(anthropicApiKey))(
  "Live Anthropic (@ai-sdk/anthropic) AgentConformance suite",
  () => {
    const provider = createAnthropic({ apiKey: anthropicApiKey });
    const modelId = process.env.ANTHROPIC_MODEL_ID ?? "claude-3-5-haiku-latest";

    registerAgentConformanceSuite(() => ({
      createAgent: async (opts) =>
        new ChatClientAgent(provider(modelId), {
          name: "LiveAnthropicAgent",
          instructions: opts?.instructions,
          tools: opts?.tools,
        }),
      getChatHistory: readDefaultSessionHistory,
    }));
  },
);
