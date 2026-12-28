import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from "@ai-sdk/provider";
import { type Span, SpanStatusCode, type Tracer } from "@opentelemetry/api";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AgentSession,
  AIAgent,
  AIAgentBuilder,
  AIAgentChatClient,
  AIAgentMetadata,
  AIContextProvider,
  asAIAgent,
  asChatClient,
  ChatClientAgent,
  ChatClientMetadata,
  createAIFunction,
  createApprovalResponse,
  createTextMessage,
  DelegatingAgentSessionStore,
  type FunctionApprovalRequestContent,
  InMemoryAgentSessionStore,
  InMemoryChatHistoryProvider,
  OpenTelemetryConsts,
  PARTIAL_RESPONSE_MESSAGE_MARKER_KEY,
  requireApproval,
  toLanguageModel,
} from "../../src/index.js";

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

const sampleUsage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

class CustomStoreDecorator extends DelegatingAgentSessionStore {
  public constructor(inner: InMemoryAgentSessionStore) {
    super(inner);
  }
}

describe("@rogerbarreto/agents-ai core runtime unit tests", () => {
  it("executes tools, handles tool errors without orphaning call/result pairs, and caps max iterations", async () => {
    // Arrange
    let observedAgentName: string | undefined;
    const goodTool = createAIFunction({
      name: "good_tool",
      schema: z.object({ city: z.string() }),
      execute: ({ city }) => {
        observedAgentName = AIAgent.currentRunContext?.agent.name;
        return `72F in ${city}`;
      },
    });
    const throwingTool = createAIFunction({
      name: "throwing_tool",
      execute: () => {
        throw new Error("Disk full");
      },
    });

    const model = createMockLanguageModel({
      onGenerate: (_options, callIndex) => {
        if (callIndex === 0) {
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "c1",
                toolName: "good_tool",
                input: JSON.stringify({ city: "Seattle" }),
              },
              {
                type: "tool-call",
                toolCallId: "c2",
                toolName: "throwing_tool",
                input: "{}",
              },
              {
                type: "tool-call",
                toolCallId: "c3",
                toolName: "unregistered_tool",
                input: "{}",
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: sampleUsage,
            warnings: [],
          };
        }

        return {
          content: [{ type: "text", text: "Recovered and answered." }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: sampleUsage,
          warnings: [],
        };
      },
    });

    const agent = asAIAgent(model, {
      id: "agent-fixed-id",
      name: "ResilientBot",
      description: "Tests tool failure resilience",
      tools: [goodTool, throwingTool],
    });
    const session = await agent.createSession();

    // Act
    const response = await agent.run("Run tools", { session });

    // Assert
    expect(agent.id).toBe("agent-fixed-id");
    expect(agent.description).toBe("Tests tool failure resilience");
    expect(observedAgentName).toBe("ResilientBot");
    expect(response.text).toBe("Recovered and answered.");
    expect(response.usage?.totalTokenCount).toBe(30);
    expect(agent.getService(AIAgentMetadata)?.providerName).toBe("mock-provider");

    // Verify maximumIterationsPerRequest cap
    const infiniteToolModel = createMockLanguageModel({
      onGenerate: () => ({
        content: [
          { type: "tool-call", toolCallId: "loop1", toolName: "good_tool", input: '{"city":"NY"}' },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
        usage: sampleUsage,
        warnings: [],
      }),
    });
    const cappedAgent = new ChatClientAgent(infiniteToolModel, {
      tools: [goodTool],
      maximumIterationsPerRequest: 2,
    });
    const cappedRes = await cappedAgent.run("Loop");
    expect(cappedRes.finishReason).toBe("length");
  });

  it("supports human-in-the-loop approval grant, denial, and streaming tool execution", async () => {
    // Arrange
    const executedPaths: string[] = [];
    const protectedDelete = requireApproval(
      createAIFunction({
        name: "delete_item",
        schema: z.object({ path: z.string() }),
        execute: ({ path }) => {
          executedPaths.push(path);
          return `Deleted ${path}`;
        },
      }),
    );

    const model = createMockLanguageModel({
      onGenerate: (options, callIndex) => {
        if (callIndex === 0) {
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "del_1",
                toolName: "delete_item",
                input: JSON.stringify({ path: "secret.txt" }),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: sampleUsage,
            warnings: [],
          };
        }
        const lastPrompt = options.prompt.at(-1);
        const deniedText = JSON.stringify(lastPrompt).includes("User said no");
        return {
          content: [
            { type: "text", text: deniedText ? "Aborted deletion." : "Completed deletion." },
          ],
          finishReason: { unified: "stop", raw: "stop" },
          usage: sampleUsage,
          warnings: [],
        };
      },
      onStream: (_options, streamIdx) => {
        const parts: LanguageModelV4StreamPart[] =
          streamIdx === 0
            ? [
                {
                  type: "tool-call",
                  toolCallId: "s_1",
                  toolName: "echo_stream",
                  input: '{"word":"ping"}',
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: "tool_calls" },
                  usage: sampleUsage,
                },
              ]
            : [
                { type: "text-delta", id: "t1", delta: "pong" },
                {
                  type: "finish",
                  finishReason: { unified: "stop", raw: "stop" },
                  usage: sampleUsage,
                },
              ];
        let i = 0;
        return {
          stream: new ReadableStream({
            pull(c) {
              const p = parts[i++];
              if (p) c.enqueue(p);
              else c.close();
            },
          }),
        };
      },
    });

    const echoStream = createAIFunction({
      name: "echo_stream",
      schema: z.object({ word: z.string() }),
      execute: ({ word }) => word,
    });

    const agent = new ChatClientAgent(model, { tools: [protectedDelete, echoStream] });
    const session = await agent.createSession();

    // Act 1: Pause and then deny approval
    const paused = await agent.run("Delete secret.txt", { session });
    const req = paused.messages
      .flatMap((m) => m.contents)
      .find((c): c is FunctionApprovalRequestContent => c.kind === "functionApprovalRequest");
    if (!req) throw new Error("Expected approval request");

    const deniedRes = await agent.run(
      [{ role: "tool", contents: [createApprovalResponse(req, false, "User said no")] }],
      { session },
    );

    // Act 2: Streaming multi-step tool loop
    const streamChunks: string[] = [];
    for await (const u of agent.runStream("Stream tool")) {
      if (u.text) streamChunks.push(u.text);
    }

    // Assert
    expect(executedPaths).toHaveLength(0);
    expect(deniedRes.text).toBe("Aborted deletion.");
    expect(streamChunks.join("")).toBe("pong");
  });

  it("records OpenTelemetry spans and structured logs via AIAgentBuilder and adapts AIAgentChatClient", async () => {
    // Arrange
    const recordedAttrs: Record<string, unknown> = {};
    let spanEnded = false;
    let recordedStatus: unknown;

    const fakeSpan = {
      setAttribute: (k: string, v: unknown) => {
        recordedAttrs[k] = v;
      },
      setStatus: (s: unknown) => {
        recordedStatus = s;
      },
      recordException: () => {},
      end: () => {
        spanEnded = true;
      },
    } as unknown as Span;

    const fakeTracer = {
      startActiveSpan: async (
        _name: string,
        opts: { attributes?: Record<string, string> },
        fn: (s: Span) => Promise<unknown>,
      ) => {
        Object.assign(recordedAttrs, opts.attributes);
        return await fn(fakeSpan);
      },
      startSpan: (_name: string, opts?: { attributes?: Record<string, string> }) => {
        Object.assign(recordedAttrs, opts?.attributes);
        return fakeSpan;
      },
    } as unknown as Tracer;

    const logEvents: string[] = [];
    const model = createMockLanguageModel({
      onGenerate: () => ({
        content: [{ type: "text", text: '{"answer":42}' }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: sampleUsage,
        warnings: [],
      }),
      onStream: () => {
        const parts: LanguageModelV4StreamPart[] = [
          { type: "text-delta", id: "t1", delta: "StreamOK" },
          { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: sampleUsage },
        ];
        let idx = 0;
        return {
          stream: new ReadableStream({
            pull(c) {
              const p = parts[idx++];
              if (p) c.enqueue(p);
              else c.close();
            },
          }),
        };
      },
    });

    const baseAgent = new ChatClientAgent(model, {
      name: "TelemetryAgent",
      description: "Traced agent",
    });

    const decorated = new AIAgentBuilder(baseAgent)
      .useLogging({
        info: (msg) => logEvents.push(`INFO:${msg}`),
        error: (msg) => logEvents.push(`ERR:${msg}`),
      })
      .useOpenTelemetry({ tracer: fakeTracer })
      .useRunMiddleware({
        run: (msgs, opts, next) => next(msgs, opts),
      })
      .build();

    // Act
    const structured = await decorated.runStructured(
      "Compute answer",
      z.object({ answer: z.number() }),
    );

    const streamOut: string[] = [];
    for await (const u of decorated.runStream("Stream test")) {
      streamOut.push(u.text);
    }

    // Wrap agent as ChatClient and as LanguageModelV4
    const agentClient = asChatClient(decorated);
    const clientRes = await agentClient.getResponse([createTextMessage("user", "Via ChatClient")]);
    const agentAsLm = toLanguageModel(agentClient);
    const lmRes = await agentAsLm.doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "Via LanguageModelV4" }] }],
    });

    // Assert
    expect(structured.result).toEqual({ answer: 42 });
    expect(spanEnded).toBe(true);
    expect(recordedStatus).toEqual({ code: SpanStatusCode.OK });
    expect(recordedAttrs[OpenTelemetryConsts.GenAI.Agent.Name]).toBe("TelemetryAgent");
    expect(recordedAttrs[OpenTelemetryConsts.GenAI.Provider.Name]).toBe("mock-provider");
    expect(recordedAttrs["gen_ai.usage.input_tokens"]).toBe(10);
    expect(streamOut.join("")).toBe("StreamOK");
    expect(logEvents.some((e) => e.startsWith("INFO:Invoking agent run"))).toBe(true);
    expect(agentClient.getService(AIAgentChatClient)).toBe(agentClient);
    expect(agentClient.getService(ChatClientMetadata)?.providerName).toBe("mock-provider");
    expect(clientRes.messages).toHaveLength(1);
    expect(lmRes.content[0]).toMatchObject({ type: "text", text: '{"answer":42}' });
  });

  it("enforces store isolation, DelegatingAgentSessionStore, partial cancellation persistence, and stateKey validation", async () => {
    // Arrange
    class ForeignSession extends AgentSession {
      public readonly tag: string;
      public constructor(tag = "foreign") {
        super();
        this.tag = tag;
      }
    }

    class DuplicateProvider extends AIContextProvider {
      public constructor() {
        super({ stateKey: "InMemoryChatHistoryProvider" });
      }
    }

    const controller = new AbortController();
    const model = createMockLanguageModel({
      onGenerate: () => ({
        content: [{ type: "text", text: "Stored" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: sampleUsage,
        warnings: [],
      }),
      onStream: () => {
        let sent = false;
        return {
          stream: new ReadableStream({
            pull(c) {
              if (!sent) {
                sent = true;
                c.enqueue({ type: "text-delta", id: "t1", delta: "Halfway" });
                return;
              }
              controller.abort(new Error("Stop"));
              c.error(new Error("Aborted"));
            },
          }),
        };
      },
    });

    expect(
      () => new ChatClientAgent(model, { aiContextProviders: [new DuplicateProvider()] }),
    ).toThrow(/Duplicate session state key/);

    const history = new InMemoryChatHistoryProvider();
    const agent = new ChatClientAgent(model, {
      chatHistoryProvider: history,
      persistPartialMessagesOnCancellation: true,
    });

    await expect(agent.serializeSession(new ForeignSession())).rejects.toThrow(TypeError);
    await expect(agent.run("Hi", { session: new ForeignSession() })).rejects.toThrow(TypeError);

    const rawStore = new InMemoryAgentSessionStore();
    const store = new CustomStoreDecorator(rawStore);
    const key = { conversationId: "c-1", isolationKey: "tenant-1" };
    const s1 = await store.getOrCreateSession(agent, key);
    await agent.run("Hello", { session: s1 });
    await store.saveSession(agent, key, s1);

    const copyA = await store.getSession(agent, key);
    const copyB = await store.getSession(agent, key);
    copyA?.stateBag.setValue("mutated", 1);
    expect(copyB?.stateBag.has("mutated")).toBe(false);
    expect(rawStore.size).toBe(1);
    expect(store.getService(CustomStoreDecorator)).toBe(store);
    await store.deleteSession(agent, key);
    expect(await store.getSession(agent, key)).toBeUndefined();

    // Partial cancellation marker check
    const streamSession = await agent.createSession();
    await expect(async () => {
      for await (const _ of agent.runStream("Start", {
        session: streamSession,
        signal: controller.signal,
      })) {
        // consume until abort
      }
    }).rejects.toThrow("Aborted");

    const savedMsgs = history.getMessages(streamSession);
    expect(savedMsgs.at(-1)?.additionalProperties?.[PARTIAL_RESPONSE_MESSAGE_MARKER_KEY]).toBe(
      true,
    );
  });

  it("handles concurrent tool invocation, streaming approval pause, server conversationId, and telemetry error paths", async () => {
    // Arrange 1: Concurrent tool invocation + server-managed conversationId
    const order: string[] = [];
    const slowA = createAIFunction({
      name: "slow_a",
      execute: async () => {
        order.push("start_a");
        await new Promise((r) => setTimeout(r, 10));
        order.push("end_a");
        return "A";
      },
    });
    const fastB = createAIFunction({
      name: "fast_b",
      execute: async () => {
        order.push("start_b");
        order.push("end_b");
        return "B";
      },
    });

    let callCount = 0;
    const baseClient = {
      async getResponse() {
        if (callCount++ === 0) {
          return {
            messages: [
              {
                role: "assistant" as const,
                contents: [
                  { kind: "functionCall" as const, callId: "1", name: "slow_a", arguments: {} },
                  { kind: "functionCall" as const, callId: "2", name: "fast_b", arguments: {} },
                ],
              },
            ],
            conversationId: "srv_conv_99",
          };
        }
        return {
          messages: [createTextMessage("assistant", "Done parallel")],
          conversationId: "srv_conv_99",
        };
      },
      async *getStreamingResponse() {
        yield {
          role: "assistant" as const,
          contents: [
            {
              kind: "functionCall" as const,
              callId: "ap_1",
              name: "needs_approval",
              arguments: {},
            },
          ],
          conversationId: "srv_stream_1",
        };
      },
      getService: () => undefined,
    };

    const { FunctionInvokingChatClient } = await import("../../src/index.js");
    const parallelLoop = new FunctionInvokingChatClient(baseClient, {
      allowConcurrentInvocation: true,
    });
    const approvalFn = requireApproval(
      createAIFunction({ name: "needs_approval", execute: () => "approved" }),
    );
    const serverAgent = new ChatClientAgent(parallelLoop, {
      tools: [slowA, fastB, approvalFn],
    });
    const srvSession = await serverAgent.createSession();

    // Act 1
    const parallelRes = await serverAgent.run("Go parallel", { session: srvSession });
    expect(parallelRes.text).toBe("Done parallel");
    expect(srvSession.conversationId).toBe("srv_conv_99");
    expect(order.slice(0, 2)).toEqual(["start_a", "start_b"]);

    const serializedSrv = await serverAgent.serializeSession(srvSession);
    const restoredSrv = await serverAgent.deserializeSession(serializedSrv);
    expect(restoredSrv.conversationId).toBe("srv_conv_99");

    // Act 2: Streaming approval pause + AIAgentChatClient streaming
    const streamItems = [];
    for await (const u of asChatClient(serverAgent).getStreamingResponse([
      createTextMessage("user", "Trigger approval"),
    ])) {
      streamItems.push(u);
    }
    expect(
      streamItems.flatMap((u) => u.contents).some((c) => c.kind === "functionApprovalRequest"),
    ).toBe(true);

    // Arrange 3: OpenTelemetryAgent & LoggingAgent failure paths (non-streaming and streaming)
    const errorsLogged: string[] = [];
    let exceptionsRecorded = 0;
    const errSpan = {
      setAttribute: () => {},
      setStatus: () => {},
      recordException: () => {
        exceptionsRecorded++;
      },
      end: () => {},
    } as unknown as Span;
    const errTracer = {
      startActiveSpan: async (_n: string, _o: unknown, fn: (s: Span) => Promise<unknown>) =>
        fn(errSpan),
      startSpan: () => errSpan,
    } as unknown as Tracer;

    const failingModel = createMockLanguageModel({
      onGenerate: (_opts, i) => {
        if (i === 0) throw new Error("Upstream 503");
        throw "raw-string-error";
      },
      onStream: (_opts, i) => {
        if (i === 0) throw new Error("Stream 503");
        throw "raw-stream-error";
      },
    });

    const failingAgent = new AIAgentBuilder(new ChatClientAgent(failingModel))
      .useLogging({
        info: () => {},
        error: (msg) => errorsLogged.push(msg),
      })
      .useOpenTelemetry({ tracer: errTracer })
      .useRunMiddleware({})
      .build();

    await expect(failingAgent.run("Fail")).rejects.toThrow("Upstream 503");
    await expect(failingAgent.run("Fail string")).rejects.toBe("raw-string-error");
    await expect(async () => {
      for await (const _ of failingAgent.runStream("Fail stream")) {
        // consume
      }
    }).rejects.toThrow("Stream 503");
    await expect(async () => {
      for await (const _ of failingAgent.runStream("Fail stream string")) {
        // consume
      }
    }).rejects.toBe("raw-stream-error");

    expect(exceptionsRecorded).toBe(2);
    expect(errorsLogged).toHaveLength(4);
  });
});
