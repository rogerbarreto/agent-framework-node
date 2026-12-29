import {
  ChatClientMetadata,
  createAIFunction,
  createTextMessage,
  FeatureUsage,
  resetFeatureMaskForTesting,
  USER_AGENT_DISABLED_ENV_VAR,
} from "@rogerbarreto/agents-ai";
import OpenAI from "openai";
import type {
  ChatCompletion,
  ChatCompletionChunk,
} from "openai/resources/chat/completions/completions";
import type {
  Response as OpenAIResponse,
  ResponseStreamEvent,
} from "openai/resources/responses/responses";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  asAIAgent,
  asChatClient,
  asChatClientWithStoredOutputDisabled,
  asOpenAIChatCompletion,
  asOpenAIResponse,
  buildOpenAIRequestHeaders,
  isApprovedAzureOpenAIOrigin,
  OPENAI_FEATURE_INDEX,
  OpenAIChatCompletionsClient,
  type OpenAIChatCompletionsLike,
  OpenAIResponsesChatClient,
  type OpenAIResponsesLike,
} from "../../src/index.js";

describe("@rogerbarreto/agents-ai-openai unit tests", () => {
  afterEach(() => {
    delete process.env[USER_AGENT_DISABLED_ENV_VAR];
    resetFeatureMaskForTesting();
  });

  it("stamps User-Agent and feat token ONLY on approved Azure origins and marks FeatureIndex 54 on call", async () => {
    // Arrange & Assert: origin allowlist
    expect(isApprovedAzureOpenAIOrigin("https://my-res.openai.azure.com/openai/v1/")).toBe(true);
    expect(isApprovedAzureOpenAIOrigin("https://proj.services.ai.azure.com/models")).toBe(true);
    expect(isApprovedAzureOpenAIOrigin("https://res.cognitiveservices.azure.com/")).toBe(true);
    expect(isApprovedAzureOpenAIOrigin("https://api.openai.com/v1")).toBe(false);
    expect(isApprovedAzureOpenAIOrigin("http://insecure.openai.azure.com")).toBe(false);
    expect(isApprovedAzureOpenAIOrigin("https://openai.azure.com.evil.example")).toBe(false);
    expect(isApprovedAzureOpenAIOrigin(undefined)).toBe(false);

    let capturedHeaders: Record<string, string> | undefined;
    const azureMock: OpenAIChatCompletionsLike = {
      baseURL: "https://contoso.openai.azure.com/openai/v1",
      chat: {
        completions: {
          create: (async (_body: unknown, opts?: { headers?: Record<string, string> }) => {
            capturedHeaders = opts?.headers;
            return {
              id: "chatcmpl_az",
              object: "chat.completion",
              created: 1700000000,
              model: "gpt-5.4-mini",
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  logprobs: null,
                  message: { role: "assistant", content: "Hello Azure", refusal: null },
                },
              ],
              usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
            } satisfies ChatCompletion;
          }) as unknown as OpenAIChatCompletionsLike["chat"]["completions"]["create"],
        },
      },
    };

    // Construction alone MUST NOT mark FeatureIndex 54
    const agent = asAIAgent(azureMock, { model: "gpt-5.4-mini" });
    expect(FeatureUsage.getToken()).toBeUndefined();

    // Invocation marks bit 54 (1n << 54n) and stamps User-Agent on Azure host
    const res = await agent.run("Ping");
    expect(res.text).toBe("Hello Azure");
    expect(FeatureUsage.getToken()).toContain(
      ((1n << BigInt(OPENAI_FEATURE_INDEX)) | 3n).toString(16),
    );
    expect(capturedHeaders?.["User-Agent"]).toContain("agent-framework-node/0.1.0 (feat=v1.");
    expect(asOpenAIChatCompletion(res).id).toBe("chatcmpl_az");

    // Public api.openai.com NEVER receives User-Agent / feat token
    expect(buildOpenAIRequestHeaders("https://api.openai.com/v1")).toBeUndefined();
    process.env[USER_AGENT_DISABLED_ENV_VAR] = "true";
    expect(buildOpenAIRequestHeaders("https://contoso.openai.azure.com")).toBeUndefined();
  });

  it("handles ChatCompletions tools, multimodal inputs, structured JSON, and chunked tool-call streaming", async () => {
    // Arrange
    const weatherTool = createAIFunction({
      name: "get_weather",
      schema: z.object({ city: z.string() }),
      execute: ({ city }) => `Sunny in ${city}`,
    });

    let callIdx = 0;
    const mockOpenAI: OpenAIChatCompletionsLike = {
      chat: {
        completions: {
          create: (async (body: { stream?: boolean; response_format?: unknown }) => {
            if (body.stream) {
              const step = callIdx++;
              const chunks: ChatCompletionChunk[] =
                step === 0
                  ? [
                      {
                        id: "c_s1",
                        object: "chat.completion.chunk",
                        created: 1700000000,
                        model: "gpt-5.4-mini",
                        choices: [
                          {
                            index: 0,
                            finish_reason: null,
                            delta: {
                              role: "assistant",
                              tool_calls: [
                                {
                                  index: 0,
                                  id: "tc_s1",
                                  type: "function",
                                  function: { name: "get_weather", arguments: '{"ci' },
                                },
                              ],
                            },
                          },
                        ],
                      },
                      {
                        id: "c_s1",
                        object: "chat.completion.chunk",
                        created: 1700000000,
                        model: "gpt-5.4-mini",
                        choices: [
                          {
                            index: 0,
                            finish_reason: "tool_calls",
                            delta: {
                              tool_calls: [
                                {
                                  index: 0,
                                  function: { arguments: 'ty":"Seattle"}' },
                                },
                              ],
                            },
                          },
                        ],
                      },
                    ]
                  : [
                      {
                        id: "c_s2",
                        object: "chat.completion.chunk",
                        created: 1700000000,
                        model: "gpt-5.4-mini",
                        choices: [
                          {
                            index: 0,
                            finish_reason: "stop",
                            delta: { content: "Streamed Sunny in Seattle" },
                          },
                        ],
                        usage: { prompt_tokens: 4, completion_tokens: 4, total_tokens: 8 },
                      },
                    ];
              return (async function* () {
                for (const ch of chunks) {
                  yield ch;
                }
              })();
            }

            if (body.response_format) {
              return {
                id: "c_json",
                object: "chat.completion",
                created: 1700000000,
                model: "gpt-5.4-mini",
                choices: [
                  {
                    index: 0,
                    finish_reason: "stop",
                    logprobs: null,
                    message: { role: "assistant", content: '{"data":99}', refusal: null },
                  },
                ],
              } satisfies ChatCompletion;
            }

            return {
              id: "c_plain",
              object: "chat.completion",
              created: 1700000000,
              model: "gpt-5.4-mini",
              choices: [
                {
                  index: 0,
                  finish_reason: "length",
                  logprobs: null,
                  message: { role: "assistant", content: "Image seen", refusal: "Refusal note" },
                },
              ],
            } satisfies ChatCompletion;
          }) as OpenAIChatCompletionsLike["chat"]["completions"]["create"],
        },
      },
    };

    const client = asChatClient(mockOpenAI, "gpt-5.4-mini");
    expect(client.getService(ChatClientMetadata)?.providerName).toBe("openai");
    expect(client.getService(OpenAIChatCompletionsClient)).toBe(client);

    let factoryCalled = false;
    const agent = asAIAgent(mockOpenAI, {
      model: "gpt-5.4-mini",
      instructions: "Help",
      tools: [weatherTool],
      clientFactory: (inner) => {
        factoryCalled = true;
        return inner;
      },
    });
    expect(factoryCalled).toBe(true);

    // Act 1: Multimodal + developer message
    const multimodalRes = await agent.run(
      [
        createTextMessage("developer", "Dev guidance"),
        {
          role: "user",
          contents: [
            { kind: "text", text: "Check image" },
            { kind: "data", mediaType: "image/png", data: "aGVsbG8=" },
            { kind: "uri", mediaType: "image/jpeg", uri: "https://example.com/a.jpg" },
          ],
        },
      ],
      {
        chatOptions: {
          temperature: 0.2,
          maxOutputTokens: 100,
          toolMode: { mode: "none" },
          stopSequences: ["END"],
        },
      },
    );
    expect(multimodalRes.text).toBe("Image seen");
    expect(multimodalRes.finishReason).toBe("length");

    // Act 2: Streaming tool-call assembly + execution
    let streamed = "";
    for await (const u of agent.runStream("Weather in Seattle?")) {
      streamed += u.text;
    }
    expect(streamed).toBe("Streamed Sunny in Seattle");

    // Act 3: Structured primitive output via unified agent.run
    const structured = await agent.run("Give 99", z.number());
    expect(structured.result).toBe(99);

    // Missing model throws RangeError
    await expect(new OpenAIChatCompletionsClient(mockOpenAI).getResponse([])).rejects.toThrow(
      RangeError,
    );

    // Verify prototype extension `.asAIAgent` on real OpenAI, client.chat.completions, and client.responses
    const realSdkClient = new OpenAI({ apiKey: "sk-test-placeholder" });
    expect(realSdkClient.asAIAgent({ model: "gpt-5.4-mini" }).name).toBeUndefined();
    expect(
      realSdkClient.chat.completions.asAIAgent({ model: "gpt-5.4-mini" }).name,
    ).toBeUndefined();
    expect(realSdkClient.responses.asAIAgent({ model: "gpt-5.4-mini" }).name).toBeUndefined();
    expect(realSdkClient.asChatClient("gpt-5.4-mini")).toBeInstanceOf(OpenAIChatCompletionsClient);
    expect(realSdkClient.responses.asChatClient("gpt-5.4-mini")).toBeInstanceOf(
      OpenAIResponsesChatClient,
    );
    expect(
      realSdkClient.responses.asChatClientWithStoredOutputDisabled("gpt-5.4-mini"),
    ).toBeInstanceOf(OpenAIResponsesChatClient);
  });

  it("supports OpenAIResponsesChatClient, store:false encrypted reasoning, stateful conversations, and streaming", async () => {
    // Arrange
    const capturedBodies: Array<Record<string, unknown>> = [];
    let turn = 0;

    const mockResponses: OpenAIResponsesLike = {
      responses: {
        create: (async (body: Record<string, unknown>) => {
          capturedBodies.push(body);
          if (body.stream) {
            const events: ResponseStreamEvent[] = [
              {
                type: "response.created",
                sequence_number: 1,
                response: {
                  id: "resp_s1",
                  model: "gpt-5.4-mini",
                  created_at: 1700000000,
                  object: "response",
                  output: [],
                  output_text: "",
                  error: null,
                  incomplete_details: null,
                  instructions: null,
                  metadata: null,
                  parallel_tool_calls: true,
                  temperature: 1,
                  tool_choice: "auto",
                  tools: [],
                  top_p: 1,
                  status: "in_progress",
                  conversation: { id: "conv_stream_1" },
                },
              } as unknown as ResponseStreamEvent,
              {
                type: "response.reasoning_summary_text.delta",
                delta: "Thinking...",
                item_id: "rs_1",
                output_index: 0,
                summary_index: 0,
                sequence_number: 2,
              } as unknown as ResponseStreamEvent,
              {
                type: "response.output_text.delta",
                delta: "Streamed Responses API",
                item_id: "msg_1",
                output_index: 1,
                content_index: 0,
                logprobs: [],
                sequence_number: 3,
              } as unknown as ResponseStreamEvent,
              {
                type: "response.completed",
                sequence_number: 4,
                response: {
                  id: "resp_s1",
                  model: "gpt-5.4-mini",
                  created_at: 1700000000,
                  object: "response",
                  output: [],
                  output_text: "Streamed Responses API",
                  error: null,
                  incomplete_details: null,
                  instructions: null,
                  metadata: null,
                  parallel_tool_calls: true,
                  temperature: 1,
                  tool_choice: "auto",
                  tools: [],
                  top_p: 1,
                  status: "completed",
                  conversation: { id: "conv_stream_1" },
                  usage: {
                    input_tokens: 6,
                    output_tokens: 4,
                    total_tokens: 10,
                    input_tokens_details: { cached_tokens: 0 },
                    output_tokens_details: { reasoning_tokens: 1 },
                  },
                },
              } as unknown as ResponseStreamEvent,
            ];
            return (async function* () {
              for (const ev of events) {
                yield ev;
              }
            })();
          }

          const current = turn++;
          if (current === 0) {
            return {
              id: "resp_1",
              object: "response",
              created_at: 1700000000,
              model: "gpt-5.4-mini",
              status: "completed",
              output_text: "",
              error: null,
              incomplete_details: null,
              instructions: null,
              metadata: null,
              parallel_tool_calls: true,
              temperature: 1,
              tool_choice: "auto",
              tools: [],
              top_p: 1,
              output: [
                {
                  type: "reasoning",
                  id: "rs_1",
                  summary: [{ type: "summary_text", text: "Step reasoning" }],
                  encrypted_content: "enc_blob_xyz",
                },
                {
                  type: "function_call",
                  id: "fc_item_1",
                  call_id: "call_r1",
                  name: "add",
                  arguments: '{"a":2,"b":3}',
                },
              ],
            } as unknown as OpenAIResponse;
          }

          return {
            id: "resp_2",
            object: "response",
            created_at: 1700000001,
            model: "gpt-5.4-mini",
            status: "completed",
            output_text: "Sum is 5",
            error: null,
            incomplete_details: null,
            instructions: null,
            metadata: null,
            parallel_tool_calls: true,
            temperature: 1,
            tool_choice: "auto",
            tools: [],
            top_p: 1,
            output: [
              {
                type: "message",
                id: "m_2",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: "Sum is 5", annotations: [] }],
              },
            ],
          } as unknown as OpenAIResponse;
        }) as unknown as OpenAIResponsesLike["responses"]["create"],
      },
    };

    const statelessClient = asChatClientWithStoredOutputDisabled(mockResponses, "gpt-5.4-mini");
    expect(statelessClient.getService(OpenAIResponsesChatClient)).toBe(statelessClient);

    const addFn = createAIFunction({
      name: "add",
      schema: z.object({ a: z.number(), b: z.number() }),
      execute: ({ a, b }) => a + b,
    });

    const agent = asAIAgent(mockResponses, {
      model: "gpt-5.4-mini",
      disableStoredOutput: true,
      tools: [addFn],
    });

    // Act 1: Stateless tool-call round-trip with encrypted reasoning preserved
    const r = await agent.run("2 + 3?");
    expect(r.text).toBe("Sum is 5");
    expect(r.asOpenAIResponse().id).toBe("resp_2");
    expect(capturedBodies[0]?.store).toBe(false);
    expect(capturedBodies[0]?.include).toEqual(["reasoning.encrypted_content"]);
    expect(JSON.stringify(capturedBodies[1]?.input)).toContain("enc_blob_xyz");

    // Act 2: Streaming stateful conversation capture
    const session = await agent.createSession();
    let sText = "";
    for await (const u of agent.runStream("Stream", { session })) {
      sText += u.text;
    }
    expect(sText).toBe("Streamed Responses API");
    expect(session.conversationId).toBe("conv_stream_1");

    // Act 3: Multimodal Responses inputs, refusal/incomplete/failed statuses, toolModes, streaming function_call & error, and extractor guards
    const statuses: Array<{
      status: string;
      incompleteReason?: string;
      withRefusal?: boolean;
    }> = [
      { status: "incomplete", incompleteReason: "content_filter", withRefusal: true },
      { status: "incomplete", incompleteReason: "max_output_tokens" },
      { status: "failed" },
    ];
    let stIdx = 0;

    const edgeResponses: OpenAIResponsesLike = {
      responses: {
        create: (async (body: Record<string, unknown>) => {
          if (body.stream) {
            const failMode = JSON.stringify(body.input).includes("trigger_stream_err");
            const evs: ResponseStreamEvent[] = failMode
              ? ([
                  {
                    type: "error",
                    code: "server_error",
                    message: "Responses stream exploded",
                    param: null,
                    sequence_number: 1,
                  },
                ] as unknown as ResponseStreamEvent[])
              : ([
                  {
                    type: "response.output_item.done",
                    output_index: 0,
                    sequence_number: 1,
                    item: {
                      type: "function_call",
                      id: "fci_1",
                      call_id: "sc_1",
                      name: "add",
                      arguments: "{broken_json",
                    },
                  },
                ] as unknown as ResponseStreamEvent[]);
            return (async function* () {
              for (const e of evs) yield e;
            })();
          }

          const spec = statuses[stIdx++ % statuses.length] ?? { status: "failed" };
          return {
            id: "resp_edge",
            object: "response",
            created_at: 1700000002,
            model: "gpt-5.4-mini",
            status: spec.status,
            incomplete_details: spec.incompleteReason ? { reason: spec.incompleteReason } : null,
            output_text: "",
            error: null,
            instructions: null,
            metadata: null,
            parallel_tool_calls: false,
            temperature: 0.5,
            tool_choice: "auto",
            tools: [],
            top_p: 0.9,
            output: spec.withRefusal
              ? [
                  {
                    type: "message",
                    id: "m_ref",
                    role: "assistant",
                    status: "completed",
                    content: [{ type: "refusal", refusal: "Policy block" }],
                  },
                ]
              : [],
          } as unknown as OpenAIResponse;
        }) as unknown as OpenAIResponsesLike["responses"]["create"],
      },
    };

    const rawRespClient = asChatClient(edgeResponses.responses, {
      defaultModelId: "gpt-5.4-mini",
    });

    const modes = [
      { mode: "auto" as const },
      { mode: "none" as const },
      { mode: "required" as const, requiredFunctionName: "add" },
      { mode: "required" as const },
    ];
    const reasons: Array<string | undefined> = [];
    for (let m = 0; m < 3; m++) {
      const resEdge = await rawRespClient.getResponse(
        [
          createTextMessage("system", "Sys"),
          createTextMessage("developer", "Dev"),
          {
            role: "user",
            contents: [
              { kind: "text", text: "Img" },
              { kind: "data", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) },
              { kind: "uri", mediaType: "image/jpeg", uri: "https://example.com/x.jpg" },
            ],
          },
        ],
        {
          chatOptions: {
            tools: [addFn],
            toolMode: modes[m],
            allowMultipleToolCalls: false,
            temperature: 0.5,
            maxOutputTokens: 50,
            topP: 0.9,
            responseFormat: {
              type: "json",
              schema: { type: "object" },
              schemaName: "EdgeSchema",
            },
          },
        },
      );
      reasons.push(resEdge.finishReason);
    }
    expect(reasons).toEqual(["contentFilter", "length", "error"]);

    // Streaming function_call item & error event
    const doneUpdates = [];
    for await (const u of rawRespClient.getStreamingResponse([createTextMessage("user", "ok")])) {
      doneUpdates.push(u);
    }
    expect(doneUpdates[0]?.contents[0]?.kind).toBe("functionCall");

    await expect(async () => {
      for await (const _ of rawRespClient.getStreamingResponse([
        createTextMessage("user", "trigger_stream_err"),
      ])) {
        // consume
      }
    }).rejects.toThrow("Responses stream exploded");

    // asAIAgent api: "responses" validation & extractor TypeErrors
    expect(() =>
      asAIAgent({ chat: { completions: { create: (() => {}) as never } } }, { api: "responses" }),
    ).toThrow(TypeError);
    expect(() => asOpenAIChatCompletion(r)).toThrow(TypeError);
    expect(() =>
      asOpenAIResponse({ messages: [], text: "" } as unknown as Parameters<
        typeof asOpenAIResponse
      >[0]),
    ).toThrow(TypeError);
  });
});
