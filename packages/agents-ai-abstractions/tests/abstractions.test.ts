import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type AgentResponse,
  type AgentResponseUpdate,
  AgentSession,
  AgentSessionStateBag,
  AIAgent,
  type AIContext,
  type AIContextInvokingContext,
  AIContextProvider,
  type ChatMessage,
  createAIFunction,
  createTextMessage,
  FEATURE_MASK_DISABLED_ENV_VAR,
  getAgentRequestMessageSourceType,
  getFeatureToken,
  InMemoryChatHistoryProvider,
  type JsonObject,
  markFeatureUsed,
  resetFeatureMaskForTesting,
  USER_AGENT_DISABLED_ENV_VAR,
} from "../src/index.js";

class DummySession extends AgentSession {
  public constructor(stateBag?: AgentSessionStateBag) {
    super(stateBag);
  }
}

class DummyAgent extends AIAgent {
  protected override async createSessionCore(): Promise<AgentSession> {
    return new DummySession();
  }

  protected override async serializeSessionCore(session: AgentSession): Promise<JsonObject> {
    return { stateBag: session.stateBag.toJSON() };
  }

  protected override async deserializeSessionCore(state: JsonObject): Promise<AgentSession> {
    return new DummySession(AgentSessionStateBag.fromJSON(state.stateBag));
  }

  protected override async runCore(): Promise<AgentResponse> {
    throw new Error("Not implemented");
  }

  protected override async *runCoreStreaming(): AsyncIterable<AgentResponseUpdate> {
    yield* [];
  }
}

class RecordingContextProvider extends AIContextProvider {
  public seenInputMessages: ChatMessage[] = [];

  public constructor() {
    super({ stateKey: "RecordingContextProvider" });
  }

  protected override async provideAIContext(context: AIContextInvokingContext): Promise<AIContext> {
    this.seenInputMessages = [...(context.aiContext.messages ?? [])];
    return {
      instructions: "Grounded memory: user prefers TypeScript.",
      messages: [createTextMessage("system", "Injected context note")],
    };
  }
}

describe("@rogerbarreto/agents-ai-abstractions", () => {
  afterEach(() => {
    delete process.env[FEATURE_MASK_DISABLED_ENV_VAR];
    delete process.env[USER_AGENT_DISABLED_ENV_VAR];
    resetFeatureMaskForTesting();
  });

  it("extracts JSON Schema and validates inputs via @standard-schema/spec (Zod v4)", async () => {
    // Arrange
    const addNumbers = createAIFunction({
      name: "add_numbers",
      description: "Adds two numbers",
      schema: z.object({
        a: z.number(),
        b: z.number(),
      }),
      execute: ({ a, b }) => a + b,
    });

    // Act
    const sum = await addNumbers.invoke({ a: 12, b: 30 });

    // Assert
    expect(sum).toBe(42);
    expect(addNumbers.jsonSchema.type).toBe("object");
    expect(addNumbers.jsonSchema.properties).toHaveProperty("a");
    await expect(addNumbers.invoke({ a: "not-a-number", b: 2 })).rejects.toThrow(
      /Invalid arguments for tool 'add_numbers'/,
    );
  });

  it("isolates AgentSessionStateBag entries against external mutation", () => {
    // Arrange
    const bag = new AgentSessionStateBag();
    const original = { nested: { count: 1 } };

    // Act
    bag.setValue("counter", original);
    original.nested.count = 999;
    const retrieved = bag.getValue<{ nested: { count: number } }>("counter");
    if (retrieved) {
      retrieved.nested.count = 555;
    }
    const retrievedAgain = bag.getValue<{ nested: { count: number } }>("counter");

    // Assert
    expect(retrievedAgain).toEqual({ nested: { count: 1 } });
  });

  it("prevents history duplication and filters non-external messages in AIContextProvider", async () => {
    // Arrange
    const agent = new DummyAgent();
    const session = await agent.createSession();
    const historyProvider = new InMemoryChatHistoryProvider();
    const contextProvider = new RecordingContextProvider();

    // Act: Turn 1 stores user + assistant messages
    const turn1Request = [createTextMessage("user", "Hello")];
    const turn1Response = [createTextMessage("assistant", "Hi there!")];
    await historyProvider.invoked({
      agent,
      session,
      requestMessages: turn1Request,
      responseMessages: turn1Response,
    });

    // Act: Turn 2 loads prior history, runs AIContextProvider, then stores Turn 2
    const turn2External = [createTextMessage("user", "Follow up")];
    const withHistory = await historyProvider.invoking({
      agent,
      session,
      requestMessages: turn2External,
    });
    const enriched = await contextProvider.invoking({
      agent,
      session,
      aiContext: {
        instructions: "Base instruction.",
        messages: withHistory,
      },
    });
    await historyProvider.invoked({
      agent,
      session,
      requestMessages: withHistory,
      responseMessages: [createTextMessage("assistant", "Second reply")],
    });
    const finalLoaded = await historyProvider.invoking({
      agent,
      session,
      requestMessages: [],
    });

    // Assert
    expect(contextProvider.seenInputMessages).toHaveLength(1);
    expect(contextProvider.seenInputMessages[0]?.contents[0]).toMatchObject({
      kind: "text",
      text: "Follow up",
    });
    expect(enriched.instructions).toBe(
      "Base instruction.\nGrounded memory: user prefers TypeScript.",
    );
    const fourthMessage = enriched.messages?.[3];
    expect(fourthMessage).toBeDefined();
    if (fourthMessage) {
      expect(getAgentRequestMessageSourceType(fourthMessage)).toBe("aiContextProvider");
    }
    expect(finalLoaded).toHaveLength(4);
  });

  it("tracks 128-bit monotonic feature usage bitmask and honors disable flags", () => {
    // Arrange & Act
    expect(getFeatureToken()).toBeUndefined();
    markFeatureUsed(0);
    markFeatureUsed(4);
    markFeatureUsed(64);
    const token = getFeatureToken();

    // Assert
    expect(token).toBe("v1.10000000000000011");

    process.env[FEATURE_MASK_DISABLED_ENV_VAR] = "true";
    expect(getFeatureToken()).toBeUndefined();
  });
});
