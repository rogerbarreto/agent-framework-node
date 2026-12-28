import type {
  EmbeddingModelV4,
  LanguageModelV4,
  LanguageModelV4StreamPart,
} from "@ai-sdk/provider";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AgentResponse,
  type AgentResponseUpdate,
  type AgentRunOptions,
  AgentSession,
  AgentSessionStateBag,
  AIAgent,
  asChatResponse,
  asChatResponseUpdates,
  ChatClientBuilder,
  ChatClientMetadata,
  type ChatMessage,
  createServiceSymbol,
  createTextMessage,
  DelegatingAIAgent,
  DelegatingChatClient,
  EmbeddingGeneratorMetadata,
  FEATURE_MASK_DISABLED_ENV_VAR,
  FeatureUsage,
  fromEmbeddingModel,
  fromLanguageModel,
  isEmbeddingModelV4,
  isLanguageModelV4,
  type JsonObject,
  LanguageModelEmbeddingGenerator,
  parseFirstTopLevelJson,
  resetFeatureMaskForTesting,
  type ServiceToken,
  toAgentResponse,
  toAgentResponseAsync,
  toLanguageModel,
  USER_AGENT_DISABLED_ENV_VAR,
} from "../../src/index.js";

class MemorySession extends AgentSession {
  public constructor(bag?: AgentSessionStateBag) {
    super(bag);
  }
}

const CUSTOM_TOKEN = createServiceSymbol<{ tag: string }>("CustomCapability");

class EchoTestAgent extends AIAgent {
  public lastOptions?: AgentRunOptions;
  public observedContexts: string[] = [];

  public override get name(): string | undefined {
    return "EchoTestAgent";
  }

  public override get description(): string | undefined {
    return "Test echo agent";
  }

  public override getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceType === CUSTOM_TOKEN) {
      return { tag: "custom-ok" } as T;
    }
    return super.getService(serviceType, serviceKey);
  }

  protected override async createSessionCore(): Promise<AgentSession> {
    return new MemorySession();
  }

  protected override async serializeSessionCore(session: AgentSession): Promise<JsonObject> {
    return { stateBag: session.stateBag.toJSON() };
  }

  protected override async deserializeSessionCore(state: JsonObject): Promise<AgentSession> {
    return new MemorySession(AgentSessionStateBag.fromJSON(state.stateBag));
  }

  protected override async runCore(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): Promise<AgentResponse> {
    this.lastOptions = options;
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    const ctxName = AIAgent.currentRunContext?.agent.name ?? "missing";
    this.observedContexts.push(ctxName);

    const promptText = messages
      .map((m) => (m.contents[0]?.kind === "text" ? m.contents[0].text : ""))
      .join("");
    return new AgentResponse({
      messages: [createTextMessage("assistant", promptText)],
      agentId: this.id,
      responseId: "resp_1",
      finishReason: "stop",
      usage: { inputTokenCount: 3, outputTokenCount: 2, totalTokenCount: 5 },
    });
  }

  protected override async *runCoreStreaming(
    messages: readonly ChatMessage[],
  ): AsyncIterable<AgentResponseUpdate> {
    for (const msg of messages) {
      await Promise.resolve();
      this.observedContexts.push(AIAgent.currentRunContext?.agent.name ?? "missing");
      const text = msg.contents[0]?.kind === "text" ? msg.contents[0].text : "";
      yield {
        role: "assistant",
        contents: [{ kind: "text", text }],
        text,
        agentId: this.id,
        responseId: "stream_1",
      };
    }
  }
}

class PassthroughAgent extends DelegatingAIAgent {
  public constructor(inner: AIAgent) {
    super(inner);
  }
}

describe("AIAgent, structured output, @ai-sdk/provider bridges, embeddings, and telemetry", () => {
  afterEach(() => {
    delete process.env[FEATURE_MASK_DISABLED_ENV_VAR];
    delete process.env[USER_AGENT_DISABLED_ENV_VAR];
    resetFeatureMaskForTesting();
  });

  it("propagates AsyncLocalStorage runContext across timers/streams and converts AgentResponse updates", async () => {
    // Arrange
    const baseAgent = new EchoTestAgent();
    const delegated = new PassthroughAgent(baseAgent);

    // Act
    const [r1, r2] = await Promise.all([
      delegated.run('{"city":"Paris"}'),
      delegated.run('{"city":"Vienna"}'),
    ]);

    const updates = r1.toAgentResponseUpdates();
    const reassembled = toAgentResponse(updates);
    const streamReassembled = await toAgentResponseAsync(delegated.runStream("Streamed payload"));
    const chatUpdates: unknown[] = [];
    for await (const cu of asChatResponseUpdates(delegated.runStream("Chunk"))) {
      chatUpdates.push(cu);
    }

    // Assert
    expect(r1.toString()).toBe('{"city":"Paris"}');
    expect(r2.text).toBe('{"city":"Vienna"}');
    expect(baseAgent.observedContexts.every((n) => n === "EchoTestAgent")).toBe(true);
    expect(reassembled.text).toBe('{"city":"Paris"}');
    expect(reassembled.usage?.totalTokenCount).toBe(5);
    expect(streamReassembled.text).toBe("Streamed payload");
    expect(asChatResponse(r1).finishReason).toBe("stop");
    expect(chatUpdates).toHaveLength(1);
    expect(delegated.getService(CUSTOM_TOKEN)).toEqual({ tag: "custom-ok" });
    expect(delegated.description).toBe("Test echo agent");
  });

  it("supports runStructured for both object schemas and primitive schemas with { data } wrapping", async () => {
    // Arrange
    const agent = new EchoTestAgent();

    // Act 1: Object schema (not wrapped)
    const cityRes = await agent.runStructured(
      '{"name":"Paris","population":2100000}',
      z.object({ name: z.string(), population: z.number() }),
    );

    // Act 2: Primitive number schema (wrapped in { data: number })
    const sumRes = await agent.runStructured('{"data":42}', z.number());

    // Assert
    expect(cityRes.isWrappedInObject).toBe(false);
    expect(cityRes.result).toEqual({ name: "Paris", population: 2100000 });
    expect(sumRes.isWrappedInObject).toBe(true);
    expect(sumRes.result).toBe(42);
    expect(agent.lastOptions?.responseFormat?.type).toBe("json");

    // Verify recovery when an LLM emits two back-to-back JSON objects or arrays with escaped quotes
    expect(parseFirstTopLevelJson('{"a":"hello \\"world\\""}\n{"b":2}')).toEqual({
      a: 'hello "world"',
    });
    expect(parseFirstTopLevelJson("[1, 2]\n[3, 4]")).toEqual([1, 2]);
    expect(() => parseFirstTopLevelJson("   ")).toThrow(/did not contain JSON/);

    // Explicit jsonSchema without StandardSchema validator
    const rawSpecRes = await agent.runStructured<{ ok: boolean }>('{"ok":true}', {
      jsonSchema: { type: "object", properties: { ok: { type: "boolean" } } },
      schemaName: "RawSpec",
      schemaDescription: "Raw JSON schema test",
    });
    expect(rawSpecRes.result).toEqual({ ok: true });
    await expect(agent.runStructured("{}", {})).rejects.toThrow(/Structured output requires/);
    await expect(agent.runStructured('{"data":"wrong"}', z.number())).rejects.toThrow(
      /Structured output failed schema validation/,
    );
  });

  it("cancels ReadableStream cleanly on early consumer break and round-trips toLanguageModel", async () => {
    // Arrange
    let streamCancelled = false;
    const mockModel: LanguageModelV4 = {
      specificationVersion: "v4",
      provider: "test-v4",
      modelId: "m-1",
      supportedUrls: {},
      async doGenerate() {
        return {
          content: [
            { type: "reasoning", text: "step 1" },
            { type: "text", text: "Generated answer" },
          ],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 4, noCache: 4, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 6, text: 4, reasoning: 2 },
          },
          warnings: [],
        };
      },
      async doStream() {
        const parts: LanguageModelV4StreamPart[] = [
          { type: "response-metadata", id: "r1", modelId: "m-1" },
          { type: "text-delta", id: "t1", delta: "First " },
          { type: "text-delta", id: "t1", delta: "Second " },
          { type: "text-delta", id: "t1", delta: "Third" },
        ];
        let i = 0;
        const stream = new ReadableStream<LanguageModelV4StreamPart>({
          pull(controller) {
            const p = parts[i++];
            if (p) {
              controller.enqueue(p);
            } else {
              controller.close();
            }
          },
          cancel() {
            streamCancelled = true;
          },
        });
        return { stream };
      },
    };

    expect(isLanguageModelV4(mockModel)).toBe(true);
    expect(isLanguageModelV4(null)).toBe(false);

    class PassMiddleware extends DelegatingChatClient {
      public constructor(inner: ReturnType<typeof fromLanguageModel>) {
        super(inner);
      }
    }

    const client = new ChatClientBuilder(fromLanguageModel(mockModel))
      .use((inner) => new PassMiddleware(inner as ReturnType<typeof fromLanguageModel>))
      .build();

    // Act: break after first chunk
    const seen: string[] = [];
    for await (const chunk of client.getStreamingResponse([createTextMessage("user", "Go")])) {
      seen.push(chunk.contents[0]?.kind === "text" ? chunk.contents[0].text : "");
      break;
    }

    // Act: expose client back as LanguageModelV4 via toLanguageModel
    const exportedModel = toLanguageModel(client);
    const gen = await exportedModel.doGenerate({
      prompt: [
        { role: "system", content: "Be concise" },
        { role: "user", content: [{ type: "text", text: "Ping" }] },
      ],
    });
    const streamRes = await exportedModel.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "Stream" }] }],
    });
    const reader = streamRes.stream.getReader();
    const firstRead = await reader.read();
    await reader.cancel();

    // Assert
    expect(seen).toEqual(["First "]);
    expect(streamCancelled).toBe(true);
    expect(client.getService(ChatClientMetadata)?.providerName).toBe("test-v4");
    expect(gen.content).toHaveLength(2);
    expect(firstRead.done).toBe(false);
  });

  it("bridges EmbeddingModelV4 and stamps FeatureUsage User-Agent strings accurately", async () => {
    // Arrange
    const embedModel: EmbeddingModelV4 = {
      specificationVersion: "v4",
      provider: "embed-prov",
      modelId: "text-embed-v4",
      maxEmbeddingsPerCall: 16,
      supportsParallelCalls: true,
      async doEmbed({ values }) {
        return {
          embeddings: values.map((v) => [v.length, 0.5]),
          usage: { tokens: 7 },
          warnings: [],
        };
      },
    };

    expect(isEmbeddingModelV4(embedModel)).toBe(true);
    expect(isEmbeddingModelV4(null)).toBe(false);
    expect(isEmbeddingModelV4({})).toBe(false);

    const generator = fromEmbeddingModel(embedModel);
    const embedded = await generator.generate(["hello", "typescript"], { dimensions: 2 });

    expect(embedded.embeddings).toHaveLength(2);
    expect(embedded.embeddings[0]?.vector).toEqual([5, 0.5]);
    expect(embedded.usage?.inputTokenCount).toBe(7);
    expect(generator.getService(EmbeddingGeneratorMetadata)?.providerName).toBe("embed-prov");
    expect(generator.getService(LanguageModelEmbeddingGenerator)).toBe(generator);
    expect(generator.getService(EmbeddingGeneratorMetadata, "keyed")).toBeUndefined();

    // FeatureUsage User-Agent stamping
    expect(FeatureUsage.applyToUserAgent("agent-framework-node/0.1.0")).toBe(
      "agent-framework-node/0.1.0",
    );
    FeatureUsage.markUsed(1);
    expect(FeatureUsage.applyToUserAgent("agent-framework-node/0.1.0 (feat=v1.ff)")).toBe(
      "agent-framework-node/0.1.0 (feat=v1.2)",
    );
    expect(FeatureUsage.applyToUserAgent("agent-framework-node/0.1.0 (feat=v1.2)", false)).toBe(
      "agent-framework-node/0.1.0",
    );
    expect(() => FeatureUsage.markUsed(128)).toThrow(RangeError);

    process.env[USER_AGENT_DISABLED_ENV_VAR] = "1";
    expect(FeatureUsage.getToken()).toBeUndefined();
  });
});
