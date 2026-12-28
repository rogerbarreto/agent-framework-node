import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4FinishReason,
  LanguageModelV4StreamPart,
} from "@ai-sdk/provider";
import { describe, expect, it } from "vitest";
import {
  type ChatFinishReason,
  type ChatMessage,
  createAIFunction,
  createApprovalResponse,
  createTextMessage,
  fromLanguageModel,
  functionCallContent,
  functionResultContent,
  LanguageModelChatClient,
  toLanguageModel,
} from "../../src/index.js";

describe("ai-sdk-bridge comprehensive protocol conversion tests", () => {
  it("maps multimodal files, tool calls/results/approvals, tool modes, response formats, and finish reasons", async () => {
    // Arrange
    const capturedCalls: LanguageModelV4CallOptions[] = [];
    const finishReasons: LanguageModelV4FinishReason[] = [
      { unified: "stop", raw: "stop" },
      { unified: "length", raw: "length" },
      { unified: "tool-calls", raw: "tool_calls" },
      { unified: "content-filter", raw: "content_filter" },
      { unified: "error", raw: "error" },
      { unified: "interrupted", raw: "interrupted" },
      { unified: "other", raw: "other" },
    ];
    let idx = 0;

    const model: LanguageModelV4 = {
      specificationVersion: "v4",
      provider: "bridge-test",
      modelId: "bridge-v4",
      supportedUrls: {},
      async doGenerate(opts) {
        capturedCalls.push(opts);
        const reason = finishReasons[idx % finishReasons.length] ?? {
          unified: "stop",
          raw: "stop",
        };
        idx++;
        return {
          content: [
            { type: "text", text: "Hello" },
            { type: "reasoning", text: "Chain" },
            {
              type: "file",
              mediaType: "image/png",
              data: { type: "data", data: "aGVsbG8=" },
            },
            {
              type: "file",
              mediaType: "application/pdf",
              data: {
                type: "url",
                url: new URL("https://example.com/doc.pdf"),
                originalUrl: "https://example.com/doc.pdf",
              },
            },
            {
              type: "tool-call",
              toolCallId: "tc_obj",
              toolName: "my_tool",
              input: '{"x":1}',
            },
            {
              type: "tool-call",
              toolCallId: "tc_prim",
              toolName: "my_tool",
              input: "42",
            },
            {
              type: "tool-call",
              toolCallId: "tc_bad",
              toolName: "my_tool",
              input: "{broken",
            },
            {
              type: "tool-call",
              toolCallId: "tc_empty",
              toolName: "my_tool",
              input: "   ",
            },
            {
              type: "tool-result",
              toolCallId: "tc_obj",
              toolName: "my_tool",
              result: { done: true },
            },
            {
              type: "tool-approval-request",
              approvalId: "apr_99",
              toolCallId: "tc_obj",
            },
            {
              type: "tool-approval-request",
              approvalId: "apr_orphan",
              toolCallId: "missing_tc",
            },
          ],
          finishReason: reason,
          usage: {
            inputTokens: { total: 5, noCache: 3, cacheRead: 2, cacheWrite: 0 },
            outputTokens: { total: 7, text: 5, reasoning: 2 },
          },
          response: {
            id: "resp_bridge",
            modelId: "bridge-v4-actual",
            timestamp: new Date("2026-01-01T00:00:00.000Z"),
          },
          warnings: [],
        };
      },
      async doStream() {
        const parts: LanguageModelV4StreamPart[] = [
          {
            type: "response-metadata",
            id: "s_id",
            modelId: "s_model",
            timestamp: new Date("2026-01-01T00:00:00.000Z"),
          },
          { type: "reasoning-delta", id: "r1", delta: "Think..." },
          { type: "text-delta", id: "t1", delta: "Answer" },
          {
            type: "tool-call",
            toolCallId: "stc_1",
            toolName: "my_tool",
            input: '{"k":"v"}',
          },
          {
            type: "tool-approval-request",
            approvalId: "sapr_1",
            toolCallId: "stc_1",
          },
          {
            type: "tool-approval-request",
            approvalId: "sapr_2",
            toolCallId: "unknown_id",
          },
          {
            type: "finish",
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: {
              inputTokens: { total: 2, noCache: 2, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 3, text: 3, reasoning: 0 },
            },
          },
        ];
        let i = 0;
        return {
          stream: new ReadableStream({
            pull(c) {
              const next = parts[i++];
              if (next) c.enqueue(next);
              else c.close();
            },
          }),
        };
      },
    };

    const client = fromLanguageModel(model);
    expect(client.getService(LanguageModelChatClient)).toBe(client);
    expect(client.getService(LanguageModelChatClient, "keyed")).toBeUndefined();

    const fnTool = createAIFunction({ name: "my_tool", execute: () => "ok" });
    const call = functionCallContent("c_prev", "my_tool", { q: "hi" });
    const approvalReq = {
      kind: "functionApprovalRequest" as const,
      id: "apr_prev",
      functionCall: call,
    };

    const historyMessages: ChatMessage[] = [
      createTextMessage("developer", "Dev rule"),
      {
        role: "user",
        contents: [
          { kind: "text", text: "Inspect these" },
          { kind: "data", mediaType: "image/jpeg", data: "ZmFrZQ==", name: "pic.jpg" },
          { kind: "uri", mediaType: "image/png", uri: "https://example.com/pic.png" },
        ],
      },
      {
        role: "assistant",
        contents: [
          { kind: "reasoning", text: "Prior reasoning" },
          { kind: "text", text: "Calling tool" },
          call,
        ],
      },
      {
        role: "tool",
        contents: [
          functionResultContent("c_prev", "string result", { name: "my_tool" }),
          functionResultContent("c_json", { nested: 1 }, { name: "my_tool" }),
          functionResultContent("c_err", { err: "bad" }, { name: "my_tool", isError: true }),
          createApprovalResponse(approvalReq, true),
        ],
      },
    ];

    // Act: exercise all toolModes, responseFormats, and finishReasons
    const modes = [
      { mode: "auto" as const },
      { mode: "none" as const },
      { mode: "required" as const },
      { mode: "required" as const, requiredFunctionName: "my_tool" },
      undefined,
      undefined,
      undefined,
    ];
    const observedReasons: Array<ChatFinishReason | undefined> = [];

    for (let m = 0; m < finishReasons.length; m++) {
      const res = await client.getResponse(historyMessages, {
        chatOptions: {
          instructions: "Top system",
          tools: [fnTool],
          toolMode: modes[m],
          stopSequences: ["STOP"],
          responseFormat:
            m === 0
              ? { type: "text" }
              : m === 1
                ? { type: "json", schema: { type: "object" }, schemaName: "Out" }
                : undefined,
        },
      });
      observedReasons.push(res.finishReason);
    }

    // Stream full sequence
    const streamUpdates = [];
    for await (const u of client.getStreamingResponse([createTextMessage("user", "Stream")])) {
      streamUpdates.push(u);
    }

    // Assert
    expect(observedReasons).toEqual([
      "stop",
      "length",
      "toolCalls",
      "contentFilter",
      "error",
      "interrupted",
      "other",
    ]);
    expect(capturedCalls[0]?.toolChoice).toEqual({ type: "auto" });
    expect(capturedCalls[1]?.toolChoice).toEqual({ type: "none" });
    expect(capturedCalls[2]?.toolChoice).toEqual({ type: "required" });
    expect(capturedCalls[3]?.toolChoice).toEqual({ type: "tool", toolName: "my_tool" });
    expect(streamUpdates).toHaveLength(6);
  });

  it("propagates stream error chunks and converts complex assistant/tool prompts in toLanguageModel", async () => {
    // Arrange: error stream model
    const errModel: LanguageModelV4 = {
      specificationVersion: "v4",
      provider: "err-prov",
      modelId: "err-m",
      supportedUrls: {},
      async doGenerate() {
        throw new Error("Unused");
      },
      async doStream() {
        return {
          stream: new ReadableStream<LanguageModelV4StreamPart>({
            start(c) {
              c.enqueue({ type: "error", error: "string stream failure" });
              c.close();
            },
          }),
        };
      },
    };

    const errClient = fromLanguageModel(errModel);
    await expect(async () => {
      for await (const _ of errClient.getStreamingResponse([createTextMessage("user", "x")])) {
        // consume
      }
    }).rejects.toThrow("string stream failure");

    // Arrange: round-trip all finish reasons & content types through toLanguageModel
    const reasons: ChatFinishReason[] = [
      "stop",
      "length",
      "toolCalls",
      "contentFilter",
      "error",
      "interrupted",
      "other",
    ];
    let rIdx = 0;

    const customClient = {
      async getResponse() {
        return {
          messages: [
            {
              role: "assistant" as const,
              contents: [
                { kind: "reasoning" as const, text: "r" },
                { kind: "text" as const, text: "ok" },
                functionCallContent("tc1", "fn1", { a: 1 }),
              ],
            },
          ],
          finishReason: reasons[rIdx++],
          usage: { inputTokenCount: 1, outputTokenCount: 2 },
        };
      },
      async *getStreamingResponse() {
        yield {
          role: "assistant" as const,
          contents: [{ kind: "text" as const, text: "chunk1" }],
        };
        yield {
          role: "assistant" as const,
          contents: [
            { kind: "usage" as const, details: { inputTokenCount: 1, outputTokenCount: 1 } },
          ],
          finishReason: "stop" as const,
        };
      },
      getService: () => undefined,
    };

    const lm = toLanguageModel(customClient, { provider: "custom", modelId: "c1" });
    for (let i = 0; i < reasons.length; i++) {
      const gen = await lm.doGenerate({
        prompt: [
          { role: "system", content: "sys" },
          { role: "user", content: [{ type: "text", text: "u" }] },
          {
            role: "assistant",
            content: [
              { type: "reasoning", text: "think" },
              { type: "text", text: "calling" },
              { type: "tool-call", toolCallId: "tc1", toolName: "fn1", input: { a: 1 } },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "tc1",
                toolName: "fn1",
                output: { type: "json", value: { ok: true } },
              },
              {
                type: "tool-result",
                toolCallId: "tc2",
                toolName: "fn1",
                output: { type: "error-text", value: "boom" },
              },
            ],
          },
        ],
      });
      expect(gen.content).toHaveLength(3);
    }

    // Consume full stream to completion (`done === true`)
    const { stream } = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "go" }] }],
    });
    const collected: LanguageModelV4StreamPart[] = [];
    for await (const part of stream) {
      collected.push(part);
    }
    expect(collected.map((p) => p.type)).toEqual([
      "text-start",
      "text-delta",
      "text-end",
      "finish",
    ]);
  });
});
