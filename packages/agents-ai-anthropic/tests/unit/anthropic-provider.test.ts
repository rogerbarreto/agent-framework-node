import Anthropic from "@anthropic-ai/sdk";
import type { Message, RawMessageStreamEvent } from "@anthropic-ai/sdk/resources/messages/messages";
import {
  ChatClientMetadata,
  createAIFunction,
  createTextMessage,
  FeatureUsage,
  resetFeatureMaskForTesting,
} from "@rogerbarreto/agents-ai";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ANTHROPIC_FEATURE_INDEX,
  AnthropicBetaChatClient,
  type AnthropicBetaMessagesLike,
  AnthropicChatClient,
  AnthropicDefaults,
  type AnthropicMessagesLike,
  asAIAgent,
  asAnthropicMessage,
  asChatClient,
  DEFAULT_ANTHROPIC_MAX_TOKENS,
} from "../../src/index.js";

describe("@rogerbarreto/agents-ai-anthropic unit tests", () => {
  afterEach(() => {
    AnthropicDefaults.defaultMaxTokens = DEFAULT_ANTHROPIC_MAX_TOKENS;
    AnthropicDefaults.betaDefaultMaxTokens = DEFAULT_ANTHROPIC_MAX_TOKENS;
    resetFeatureMaskForTesting();
  });

  it("marks FeatureIndex 55 only on invocation, honors DefaultMaxTokens (4096), and preserves thinking signatures", async () => {
    // Arrange
    const capturedBodies: Array<Record<string, unknown>> = [];
    let turn = 0;

    const mockAnthropic: AnthropicMessagesLike = {
      messages: {
        create: (async (body: Record<string, unknown>) => {
          capturedBodies.push(body);
          if (body.stream) {
            const streamEvents: RawMessageStreamEvent[] = [
              {
                type: "message_start",
                message: {
                  id: "msg_s1",
                  type: "message",
                  role: "assistant",
                  model: "claude-sonnet-4-6",
                  content: [],
                  stop_reason: null,
                  stop_sequence: null,
                  usage: { input_tokens: 11, output_tokens: 0 },
                },
              } as unknown as RawMessageStreamEvent,
              {
                type: "content_block_delta",
                index: 0,
                delta: { type: "thinking_delta", thinking: "Thinking chunk" },
              } as unknown as RawMessageStreamEvent,
              {
                type: "content_block_start",
                index: 1,
                content_block: { type: "tool_use", id: "tu_s1", name: "calc", input: {} },
              } as unknown as RawMessageStreamEvent,
              {
                type: "content_block_delta",
                index: 1,
                delta: { type: "input_json_delta", partial_json: '{"n":7}' },
              } as unknown as RawMessageStreamEvent,
              {
                type: "content_block_stop",
                index: 1,
              } as unknown as RawMessageStreamEvent,
              {
                type: "message_delta",
                delta: { stop_reason: "end_turn", stop_sequence: null },
                usage: { output_tokens: 9 },
              } as unknown as RawMessageStreamEvent,
            ];
            return (async function* () {
              for (const ev of streamEvents) yield ev;
            })();
          }

          if (body.output_config) {
            return {
              id: "msg_json",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-6",
              stop_reason: "end_turn",
              stop_sequence: null,
              content: [{ type: "text", text: '{"data":77}', citations: null }],
              usage: { input_tokens: 5, output_tokens: 4 },
            } as unknown as Message;
          }

          if (turn++ === 0) {
            return {
              id: "msg_t1",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-6",
              stop_reason: "tool_use",
              stop_sequence: null,
              content: [
                { type: "thinking", thinking: "Let me compute", signature: "sig_abc_123" },
                { type: "tool_use", id: "tu_1", name: "double_num", input: { x: 21 } },
              ],
              usage: { input_tokens: 8, output_tokens: 6, cache_read_input_tokens: 2 },
            } as unknown as Message;
          }

          return {
            id: "msg_t2",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-6",
            stop_reason: "end_turn",
            stop_sequence: null,
            content: [{ type: "text", text: "Result is 42", citations: null }],
            usage: { input_tokens: 12, output_tokens: 5 },
          } as unknown as Message;
        }) as unknown as AnthropicMessagesLike["messages"]["create"],
      },
    };

    const doubleTool = createAIFunction({
      name: "double_num",
      schema: z.object({ x: z.number() }),
      execute: ({ x }) => x * 2,
    });

    // Construction MUST NOT mark FeatureIndex 55
    const client = asChatClient(mockAnthropic, { defaultModelId: "claude-sonnet-4-6" });
    expect(FeatureUsage.getToken()).toBeUndefined();
    expect(client.getService(ChatClientMetadata)?.providerName).toBe("anthropic");
    expect(client.getService(AnthropicChatClient)).toBe(client);

    const agent = asAIAgent(mockAnthropic, {
      model: "claude-sonnet-4-6",
      instructions: "Top system prompt",
      tools: [doubleTool],
    });

    // Act 1: Tool round-trip preserving thinking signature + merging system/image inputs
    const res = await agent.run([
      createTextMessage("system", "Extra system line"),
      {
        role: "user",
        contents: [
          { kind: "text", text: "Double 21" },
          { kind: "data", mediaType: "image/png", data: "aGVsbG8=" },
          { kind: "uri", mediaType: "image/jpeg", uri: "https://example.com/img.jpg" },
        ],
      },
    ]);

    expect(FeatureUsage.getToken()).toBe(
      `v1.${((1n << BigInt(ANTHROPIC_FEATURE_INDEX)) | 3n).toString(16)}`,
    );
    expect(res.text).toBe("Result is 42");
    expect(asAnthropicMessage(res).id).toBe("msg_t2");
    expect(capturedBodies[0]?.max_tokens).toBe(4096);
    expect(capturedBodies[0]?.system).toBe("Top system prompt\n\nExtra system line");
    expect(JSON.stringify(capturedBodies[1]?.messages)).toContain("sig_abc_123");

    // Act 2: Structured primitive output via unified agent.run
    const structured = await agent.run("Give 77", z.number());
    expect(structured.result).toBe(77);

    // Act 3: Streaming tool_use + thinking_delta
    const streamUpdates = [];
    for await (const u of client.getStreamingResponse([createTextMessage("user", "Stream")])) {
      streamUpdates.push(u);
    }
    expect(streamUpdates.flatMap((u) => u.contents).some((c) => c.kind === "functionCall")).toBe(
      true,
    );

    // Missing model throws RangeError
    await expect(new AnthropicChatClient(mockAnthropic).getResponse([])).rejects.toThrow(
      RangeError,
    );

    // Verify prototype extension `.asAIAgent` & `.asChatClient` on real Anthropic, client.messages, and client.beta
    const realSdk = new Anthropic({ apiKey: "sk-ant-placeholder" });
    expect(realSdk.asAIAgent({ model: "claude-sonnet-4-6" }).name).toBeUndefined();
    expect(realSdk.messages.asAIAgent({ model: "claude-sonnet-4-6" }).name).toBeUndefined();
    expect(realSdk.beta.asAIAgent({ model: "claude-sonnet-4-6" }).name).toBeUndefined();
    expect(realSdk.asChatClient("claude-sonnet-4-6")).toBeInstanceOf(AnthropicChatClient);
    expect(realSdk.beta.asChatClient("claude-sonnet-4-6")).toBeInstanceOf(AnthropicBetaChatClient);
  });

  it("supports AnthropicBetaChatClient and unified asAIAgent forwarding betas headers", async () => {
    // Arrange
    let seenBetas: unknown;
    const mockBeta: AnthropicBetaMessagesLike = {
      messages: {
        create: (async (body: Record<string, unknown>) => {
          seenBetas = body.betas;
          return {
            id: "bmsg_1",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-6",
            stop_reason: "end_turn",
            stop_sequence: null,
            content: [{ type: "text", text: "Beta reply", citations: null }],
            usage: { input_tokens: 3, output_tokens: 2 },
          };
        }) as unknown as AnthropicBetaMessagesLike["messages"]["create"],
      },
    };

    const betaClient = asChatClient(mockBeta, {
      defaultModelId: "claude-sonnet-4-6",
      betas: ["mcp-client-2025-04-04"],
    });
    expect(betaClient.getService(AnthropicBetaChatClient)).toBe(betaClient);

    let factoryHit = false;
    const betaAgent = asAIAgent(mockBeta, {
      model: "claude-sonnet-4-6",
      betas: ["mcp-client-2025-04-04"],
      clientFactory: (inner) => {
        factoryHit = true;
        return inner;
      },
    });

    // Act
    const r = await betaAgent.run("Test beta");

    // Assert
    expect(factoryHit).toBe(true);
    expect(r.text).toBe("Beta reply");
    expect(seenBetas).toEqual(["mcp-client-2025-04-04"]);

    // Exercise Beta streaming, stop_reason variants, toolMode variants, consecutive user merge, and extractor error
    const stopReasons = ["max_tokens", "refusal", "pause_turn", "custom_stop"];
    let srIdx = 0;
    const edgeAnth: AnthropicMessagesLike = {
      messages: {
        create: (async (body: Record<string, unknown>) => {
          if (body.stream) {
            return (async function* () {
              yield {
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: "BetaStream" },
              } as unknown as RawMessageStreamEvent;
            })();
          }
          return {
            id: "m_edge",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-6",
            stop_reason: stopReasons[srIdx++ % stopReasons.length],
            stop_sequence: null,
            content: [{ type: "text", text: "ok", citations: null }],
            usage: { input_tokens: 1, output_tokens: 1 },
          } as unknown as Message;
        }) as unknown as AnthropicMessagesLike["messages"]["create"],
      },
    };

    const edgeClient = new AnthropicChatClient(edgeAnth, { defaultModelId: "claude-sonnet-4-6" });
    const dummyFn = createAIFunction({ name: "f", execute: () => 1 });
    const tModes = [
      { mode: "auto" as const },
      { mode: "none" as const },
      { mode: "required" as const, requiredFunctionName: "f" },
      { mode: "required" as const },
    ];
    const mappedReasons = [];
    for (let i = 0; i < stopReasons.length; i++) {
      const resp = await edgeClient.getResponse(
        [
          createTextMessage("user", "First user"),
          {
            role: "user",
            contents: [
              { kind: "text", text: "Merged user" },
              { kind: "data", mediaType: "image/webp", data: new Uint8Array([9, 8]) },
            ],
          },
        ],
        {
          chatOptions: {
            tools: [dummyFn],
            toolMode: tModes[i],
            temperature: 0.3,
            topP: 0.8,
            topK: 10,
            stopSequences: ["HALT"],
          },
        },
      );
      mappedReasons.push(resp.finishReason);
    }
    expect(mappedReasons).toEqual(["length", "contentFilter", "interrupted", "other"]);

    const streamBetaClient = new AnthropicBetaChatClient(
      edgeAnth as unknown as AnthropicBetaMessagesLike,
      { defaultModelId: "claude-sonnet-4-6" },
    );
    let betaChunks = "";
    for await (const u of streamBetaClient.getStreamingResponse([
      createTextMessage("user", "hi"),
    ])) {
      betaChunks += u.contents[0]?.kind === "text" ? u.contents[0].text : "";
    }
    expect(betaChunks).toBe("BetaStream");
    expect(() =>
      asAnthropicMessage({ messages: [], text: "" } as unknown as Parameters<
        typeof asAnthropicMessage
      >[0]),
    ).toThrow(TypeError);
  });
});
