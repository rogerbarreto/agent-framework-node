import type { StandardSchemaV1 } from "@standard-schema/spec";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type AgentResponse,
  type AgentResponseUpdate,
  AgentSession,
  AgentSessionStateBag,
  AIAgent,
  type AIContext,
  type AIContextInvokedContext,
  type AIContextInvokingContext,
  AIContextProvider,
  type ChatMessage,
  createAIFunction,
  createTextMessage,
  InMemoryChatHistoryProvider,
  isAIFunction,
  isApprovalRequiredAIFunction,
  type JsonObject,
  type MessageAIContextInvokingContext,
  MessageAIContextProvider,
  requireApproval,
} from "../../src/index.js";

class DummySession extends AgentSession {
  public constructor(bag?: AgentSessionStateBag) {
    super(bag);
  }
}

class DummyAgent extends AIAgent {
  protected override async createSessionCore(): Promise<AgentSession> {
    return new DummySession();
  }
  protected override async serializeSessionCore(s: AgentSession): Promise<JsonObject> {
    return { stateBag: s.stateBag.toJSON() };
  }
  protected override async deserializeSessionCore(d: JsonObject): Promise<AgentSession> {
    return new DummySession(AgentSessionStateBag.fromJSON(d.stateBag));
  }
  protected override async runCore(): Promise<AgentResponse> {
    throw new Error("Unused");
  }
  protected override async *runCoreStreaming(): AsyncIterable<AgentResponseUpdate> {
    yield* [];
  }
}

class CustomContextProvider extends AIContextProvider {
  public storedCount = 0;

  public constructor() {
    super({ stateKey: "CustomCtx" });
  }

  protected override async provideAIContext(
    _context: AIContextInvokingContext,
  ): Promise<AIContext> {
    return {
      instructions: "Extra rule",
      messages: [createTextMessage("system", "Extra msg")],
      tools: [
        createAIFunction({
          name: "ctx_tool",
          execute: () => "ok",
        }),
      ],
    };
  }

  protected override async storeAIContext(context: AIContextInvokedContext): Promise<void> {
    this.storedCount += context.requestMessages.length + (context.responseMessages?.length ?? 0);
  }
}

class CustomMessageProvider extends MessageAIContextProvider {
  public seenCount = 0;

  public constructor() {
    super({ stateKey: "CustomMsgCtx" });
  }

  protected override async provideMessages(
    context: MessageAIContextInvokingContext,
  ): Promise<readonly ChatMessage[]> {
    this.seenCount = context.requestMessages.length;
    return [createTextMessage("system", "Message-only note")];
  }
}

describe("AIContextProvider, MessageAIContextProvider, ChatHistoryProvider, and AIFunction", () => {
  it("merges instructions, messages, and tools in AIContextProvider and skips store on error", async () => {
    // Arrange
    const agent = new DummyAgent();
    const session = new DummySession();
    const provider = new CustomContextProvider();
    const baseTool = createAIFunction({ name: "base_tool", execute: () => "base" });

    // Act
    const merged = await provider.invoking({
      agent,
      session,
      aiContext: {
        instructions: "Base rule",
        messages: [createTextMessage("user", "Hi")],
        tools: [baseTool],
      },
    });
    await provider.invoked({
      agent,
      session,
      requestMessages: [createTextMessage("user", "Hi")],
      responseMessages: [createTextMessage("assistant", "Yo")],
      error: new Error("Failed turn"),
    });
    expect(provider.storedCount).toBe(0);

    await provider.invoked({
      agent,
      session,
      requestMessages: [createTextMessage("user", "Hi")],
      responseMessages: [createTextMessage("assistant", "Yo")],
    });

    // Assert
    expect(merged.instructions).toBe("Base rule\nExtra rule");
    expect(merged.messages).toHaveLength(2);
    expect(merged.tools).toHaveLength(2);
    expect(provider.storedCount).toBe(2);
    expect(provider.getService(CustomContextProvider)).toBe(provider);
  });

  it("supports MessageAIContextProvider and InMemoryChatHistoryProvider with ChatReducer triggers", async () => {
    // Arrange
    const agent = new DummyAgent();
    const session = new DummySession();
    const msgProvider = new CustomMessageProvider();

    const directMessages = await msgProvider.invokingMessages({
      agent,
      session,
      requestMessages: [createTextMessage("user", "External")],
    });
    expect(directMessages).toHaveLength(2);
    expect(msgProvider.seenCount).toBe(1);

    // Arrange reducer triggered afterMessageAdded
    const afterAddHistory = new InMemoryChatHistoryProvider({
      stateInitializer: () => [createTextMessage("system", "Seeded")],
      chatReducer: {
        reduce: (msgs) => msgs.slice(-2),
      },
      reducerTriggerEvent: "afterMessageAdded",
    });

    // Act
    await afterAddHistory.invoked({
      agent,
      session,
      requestMessages: [createTextMessage("user", "Q1")],
      responseMessages: [createTextMessage("assistant", "A1")],
    });

    // Assert
    expect(afterAddHistory.getMessages(session)).toHaveLength(2);
    expect(afterAddHistory.getService(InMemoryChatHistoryProvider)).toBe(afterAddHistory);

    // Arrange reducer triggered beforeMessagesRetrieval
    const beforeReadHistory = new InMemoryChatHistoryProvider({
      stateKey: "BeforeRead",
      chatReducer: {
        reduce: async (msgs) => msgs.slice(0, 1),
      },
      reducerTriggerEvent: "beforeMessagesRetrieval",
      provideOutputMessageFilter: (msgs) => msgs,
    });
    beforeReadHistory.setMessages(session, [
      createTextMessage("user", "First"),
      createTextMessage("assistant", "Second"),
    ]);

    const retrieved = await beforeReadHistory.invoking({
      agent,
      session,
      requestMessages: [createTextMessage("user", "Current")],
    });
    expect(retrieved).toHaveLength(2);
  });

  it("supports both Zod StandardJSONSchemaV1 and custom async StandardSchemaV1 validators", async () => {
    // Arrange: custom async StandardSchemaV1 without jsonSchema converter
    const asyncPositiveSchema: StandardSchemaV1<unknown, { count: number }> = {
      "~standard": {
        version: 1,
        vendor: "custom-async",
        validate: async (value) => {
          await Promise.resolve();
          if (
            typeof value === "object" &&
            value !== null &&
            "count" in value &&
            typeof (value as { count: unknown }).count === "number" &&
            (value as { count: number }).count > 0
          ) {
            return { value: { count: (value as { count: number }).count } };
          }
          return {
            issues: [{ message: "Must be positive", path: [{ key: "count" }] }],
          };
        },
      },
    };

    const customFn = createAIFunction({
      name: "increment",
      schema: asyncPositiveSchema,
      jsonSchema: {
        type: "object",
        properties: { count: { type: "number" } },
        required: ["count"],
      },
      execute: ({ count }) => count + 1,
    });

    const zodFn = requireApproval(
      createAIFunction({
        name: "zod_fn",
        schema: z.object({ label: z.string() }),
        execute: ({ label }) => label.toUpperCase(),
      }),
    );

    // Act & Assert
    expect(await customFn.invoke({ count: 4 })).toBe(5);
    await expect(customFn.invoke({ count: -1 })).rejects.toThrow("count: Must be positive");
    await expect(
      customFn.invoke({ count: 1 }, { signal: AbortSignal.abort(new Error("Cancelled")) }),
    ).rejects.toThrow("Cancelled");

    expect(isAIFunction(customFn)).toBe(true);
    expect(isApprovalRequiredAIFunction(zodFn)).toBe(true);
    expect(zodFn.innerFunction.name).toBe("zod_fn");
  });
});
