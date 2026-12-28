import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from "@ai-sdk/provider";
import {
  AIAgent,
  AIContextProvider,
  createAIFunction,
  createApprovalResponse,
  type FunctionApprovalRequestContent,
  InMemoryChatHistoryProvider,
  PARTIAL_RESPONSE_MESSAGE_MARKER_KEY,
  requireApproval,
} from "@rogerbarreto/agents-ai";
import * as abstractions from "@rogerbarreto/agents-ai-abstractions";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AIAgentBuilder, ChatClientAgent, InMemoryAgentSessionStore } from "../src/index.js";

function createMockLanguageModel(handlers: {
  onGenerate?: (
    options: LanguageModelV4CallOptions,
    callIndex: number,
  ) => Promise<LanguageModelV4GenerateResult> | LanguageModelV4GenerateResult;
  onStream?: (
    options: LanguageModelV4CallOptions,
    callIndex: number,
  ) => Promise<LanguageModelV4StreamResult> | LanguageModelV4StreamResult;
}): LanguageModelV4 {
  let generateCount = 0;
  let streamCount = 0;

  return {
    specificationVersion: "v4",
    provider: "mock-provider",
    modelId: "mock-model-v4",
    supportedUrls: {},
    async doGenerate(options: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult> {
      const idx = generateCount++;
      if (!handlers.onGenerate) {
        throw new Error("Unexpected doGenerate call");
      }
      return await handlers.onGenerate(options, idx);
    },
    async doStream(options: LanguageModelV4CallOptions): Promise<LanguageModelV4StreamResult> {
      const idx = streamCount++;
      if (!handlers.onStream) {
        throw new Error("Unexpected doStream call");
      }
      return await handlers.onStream(options, idx);
    },
  };
}

const zeroUsage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

describe("@rogerbarreto/agents-ai ChatClientAgent", () => {
  it("runs a LanguageModelV4 directly with Zod tool invocation and AsyncLocalStorage run context", async () => {
    // Arrange
    let observedAgentNameInsideTool: string | undefined;

    const lookupCity = createAIFunction({
      name: "lookup_weather",
      description: "Gets weather for a city",
      schema: z.object({ city: z.string() }),
      execute: async ({ city }) => {
        observedAgentNameInsideTool = AIAgent.currentRunContext?.agent.name;
        return { city, tempF: 74 };
      },
    });

    const model = createMockLanguageModel({
      onGenerate: (_options, callIndex) => {
        if (callIndex === 0) {
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "call_1",
                toolName: "lookup_weather",
                input: JSON.stringify({ city: "Seattle" }),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: zeroUsage,
            warnings: [],
          };
        }

        return {
          content: [{ type: "text", text: "It is 74F in Seattle." }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: zeroUsage,
          warnings: [],
        };
      },
    });

    const agent = new ChatClientAgent(model, {
      name: "WeatherBot",
      instructions: "Use weather tools.",
      tools: [lookupCity],
    });
    const session = await agent.createSession();

    // Act
    const response = await agent.run("How is Seattle?", { session });

    // Assert
    expect(response.text).toBe("It is 74F in Seattle.");
    expect(observedAgentNameInsideTool).toBe("WeatherBot");
    expect(agent.getService(abstractions.AIAgentMetadata)?.providerName).toBe("mock-provider");
  });

  it("pauses on ApprovalRequiredAIFunction and executes after human approval", async () => {
    // Arrange
    let deletedPath: string | undefined;
    const deleteFile = requireApproval(
      createAIFunction({
        name: "delete_file",
        schema: z.object({ path: z.string() }),
        execute: ({ path }) => {
          deletedPath = path;
          return `Deleted ${path}`;
        },
      }),
    );

    const model = createMockLanguageModel({
      onGenerate: (_options, callIndex) => {
        if (callIndex === 0) {
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "call_del_1",
                toolName: "delete_file",
                input: JSON.stringify({ path: "temp.txt" }),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: zeroUsage,
            warnings: [],
          };
        }

        return {
          content: [{ type: "text", text: "File temp.txt has been deleted." }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: zeroUsage,
          warnings: [],
        };
      },
    });

    const agent = new ChatClientAgent(model, { tools: [deleteFile] });
    const session = await agent.createSession();

    // Act: Turn 1 pauses for approval without running the side effect
    const paused = await agent.run("Delete temp.txt", { session });
    const approvalReq = paused.messages
      .flatMap((m) => m.contents)
      .find((c): c is FunctionApprovalRequestContent => c.kind === "functionApprovalRequest");

    expect(approvalReq).toBeDefined();
    expect(deletedPath).toBeUndefined();
    if (!approvalReq) {
      throw new Error("Expected FunctionApprovalRequestContent");
    }

    // Act: Turn 2 supplies human approval and completes
    const resumed = await agent.run(
      [
        {
          role: "tool",
          contents: [createApprovalResponse(approvalReq, true)],
        },
      ],
      { session },
    );

    // Assert
    expect(deletedPath).toBe("temp.txt");
    expect(resumed.text).toBe("File temp.txt has been deleted.");
  });

  it("enforces copy-on-read isolation in InMemoryAgentSessionStore", async () => {
    // Arrange
    const model = createMockLanguageModel({
      onGenerate: () => ({
        content: [{ type: "text", text: "Ack" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: zeroUsage,
        warnings: [],
      }),
    });

    const agent = new ChatClientAgent(model);
    const store = new InMemoryAgentSessionStore();
    const key = { conversationId: "conv-1", isolationKey: "tenant-a" };

    const initial = await store.getOrCreateSession(agent, key);
    await agent.run("First turn", { session: initial });
    await store.saveSession(agent, key, initial);

    // Act: Load two concurrent branches from the same stored key and mutate only branchA
    const branchA = await store.getSession(agent, key);
    const branchB = await store.getSession(agent, key);
    branchA?.stateBag.setValue("customBranchFlag", true);

    // Assert
    expect(branchA).toBeDefined();
    expect(branchB).toBeDefined();
    expect(branchB?.stateBag.has("customBranchFlag")).toBe(false);
    expect(
      await store.getSession(agent, { conversationId: "conv-1", isolationKey: "tenant-b" }),
    ).toBeUndefined();
  });

  it("persists partial streamed messages with marker only when persistPartialMessagesOnCancellation is enabled", async () => {
    // Arrange
    const controller = new AbortController();
    const model = createMockLanguageModel({
      onStream: () => {
        const chunks: LanguageModelV4StreamPart[] = [
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Partial " },
          { type: "text-delta", id: "t1", delta: "stream" },
        ];
        let index = 0;
        const stream = new ReadableStream<LanguageModelV4StreamPart>({
          pull(streamController) {
            const nextChunk = chunks[index++];
            if (nextChunk !== undefined) {
              streamController.enqueue(nextChunk);
              return;
            }
            controller.abort(new Error("User cancelled"));
            streamController.error(new Error("Aborted"));
          },
        });
        return { stream };
      },
    });

    const historyProvider = new InMemoryChatHistoryProvider();
    const agent = new ChatClientAgent(model, {
      chatHistoryProvider: historyProvider,
      persistPartialMessagesOnCancellation: true,
    });
    const session = await agent.createSession();

    // Act
    const collected: string[] = [];
    await expect(async () => {
      for await (const update of agent.runStream("Stream something", {
        session,
        signal: controller.signal,
      })) {
        collected.push(update.text);
      }
    }).rejects.toThrow("Aborted");

    const storedMessages = await historyProvider.invoking({
      agent,
      session,
      requestMessages: [],
    });

    // Assert
    expect(collected.join("")).toBe("Partial stream");
    expect(storedMessages).toHaveLength(2);
    expect(storedMessages[1]?.additionalProperties?.[PARTIAL_RESPONSE_MESSAGE_MARKER_KEY]).toBe(
      true,
    );
  });

  it("rejects duplicate stateKeys across providers at construction time and supports AIAgentBuilder", () => {
    // Arrange
    class DuplicateKeyProvider extends AIContextProvider {
      public constructor() {
        super({ stateKey: "InMemoryChatHistoryProvider" });
      }
    }

    const model = createMockLanguageModel({});

    // Act & Assert
    expect(
      () =>
        new ChatClientAgent(model, {
          aiContextProviders: [new DuplicateKeyProvider()],
        }),
    ).toThrow(/Duplicate session state key/);

    const baseAgent = new ChatClientAgent(model, { name: "Wrapped" });
    const wrapped = new AIAgentBuilder(baseAgent)
      .useRunMiddleware({
        run: async (messages, options, next) => next(messages, options),
      })
      .build();
    expect(wrapped.name).toBe("Wrapped");
  });
});
