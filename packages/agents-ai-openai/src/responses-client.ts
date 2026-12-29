import {
  type AIContent,
  type ChatClient,
  ChatClientMetadata,
  type ChatFinishReason,
  type ChatMessage,
  type ChatOptions,
  type ChatRequestOptions,
  type ChatResponse,
  type ChatResponseUpdate,
  FeatureUsage,
  functionCallContent,
  getMessageText,
  isAIFunction,
  isApprovalRequiredAIFunction,
  isInstanceOfToken,
  matchesServiceToken,
  type ServiceToken,
  textContent,
  type UsageDetails,
} from "@rogerbarreto/agents-ai-abstractions";
import type OpenAI from "openai";
import type {
  FunctionTool,
  Response,
  ResponseCreateParamsNonStreaming,
  ResponseCreateParamsStreaming,
  ResponseIncludable,
  ResponseInputItem,
  ResponseStreamEvent,
} from "openai/resources/responses/responses";
import { buildOpenAIRequestHeaders, OPENAI_FEATURE_INDEX } from "./user-agent-policy.js";

export interface OpenAIResponsesResourceLike {
  create(
    body: ResponseCreateParamsNonStreaming,
    options?: { signal?: AbortSignal; headers?: Record<string, string> },
  ): PromiseLike<Response>;
  create(
    body: ResponseCreateParamsStreaming,
    options?: { signal?: AbortSignal; headers?: Record<string, string> },
  ): PromiseLike<AsyncIterable<ResponseStreamEvent>>;
}

export interface OpenAIResponsesLike {
  readonly baseURL?: string;
  readonly responses: OpenAIResponsesResourceLike;
}

function readInternalClientBaseUrl(resource: unknown): string | undefined {
  if (typeof resource === "object" && resource !== null && "_client" in resource) {
    const inner = (resource as { _client?: { baseURL?: string } })._client;
    return inner?.baseURL;
  }
  return undefined;
}

function normalizeResponsesTarget(
  target: OpenAI | OpenAIResponsesLike | OpenAIResponsesResourceLike,
): { responses: OpenAIResponsesResourceLike; baseURL?: string } {
  if ("responses" in target && target.responses) {
    return {
      responses: target.responses,
      baseURL: target.baseURL ?? readInternalClientBaseUrl(target.responses),
    };
  }
  const resource = target as OpenAIResponsesResourceLike;
  return {
    responses: resource,
    baseURL: readInternalClientBaseUrl(resource),
  };
}

export interface OpenAIResponsesClientOptions {
  readonly defaultModelId?: string;
  /**
   * When `true` (only set `disableStoredOutput: true` for zero-data-retention / `store: false`),
   * disables server-side output storage and requests `reasoning.encrypted_content` by default.
   */
  readonly disableStoredOutput?: boolean;
  readonly disableReasoningEncryptedContent?: boolean;
}

function parseJsonArgs(raw: string): Record<string, unknown> {
  if (!raw || raw.trim().length === 0) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return { raw };
  }
}

function mapResponsesUsage(usage?: Response["usage"] | null): UsageDetails | undefined {
  if (!usage) {
    return undefined;
  }
  return {
    inputTokenCount: usage.input_tokens,
    outputTokenCount: usage.output_tokens,
    totalTokenCount: usage.total_tokens,
    cachedInputTokenCount: usage.input_tokens_details?.cached_tokens,
    reasoningTokenCount: usage.output_tokens_details?.reasoning_tokens,
  };
}

function mapResponsesStatus(response: Response): ChatFinishReason {
  if (response.status === "incomplete") {
    return response.incomplete_details?.reason === "content_filter" ? "contentFilter" : "length";
  }
  if (response.status === "failed") {
    return "error";
  }
  if (response.output.some((item) => item.type === "function_call")) {
    return "toolCalls";
  }
  return "stop";
}

function toResponsesInput(messages: readonly ChatMessage[]): ResponseInputItem[] {
  const items: ResponseInputItem[] = [];

  for (const msg of messages) {
    if (msg.role === "system" || msg.role === "developer") {
      items.push({
        type: "message",
        role: msg.role,
        content: getMessageText(msg),
      });
      continue;
    }

    if (msg.role === "user") {
      const hasMedia = msg.contents.some((c) => c.kind === "data" || c.kind === "uri");
      if (!hasMedia) {
        items.push({
          type: "message",
          role: "user",
          content: getMessageText(msg),
        });
        continue;
      }

      const contentParts: Array<
        | { type: "input_text"; text: string }
        | { type: "input_image"; image_url: string; detail: "auto" }
      > = [];
      for (const c of msg.contents) {
        if (c.kind === "text") {
          contentParts.push({ type: "input_text", text: c.text });
        } else if (c.kind === "uri" && c.mediaType.startsWith("image/")) {
          contentParts.push({ type: "input_image", image_url: c.uri, detail: "auto" });
        } else if (c.kind === "data" && c.mediaType.startsWith("image/")) {
          const b64 = typeof c.data === "string" ? c.data : Buffer.from(c.data).toString("base64");
          contentParts.push({
            type: "input_image",
            image_url: `data:${c.mediaType};base64,${b64}`,
            detail: "auto",
          });
        }
      }
      items.push({
        type: "message",
        role: "user",
        content: contentParts,
      });
      continue;
    }

    if (msg.role === "assistant") {
      for (const c of msg.contents) {
        if (c.kind === "reasoning" && c.protectedData) {
          items.push({
            type: "reasoning",
            id: `rs_${Math.random().toString(36).slice(2, 10)}`,
            summary: c.text ? [{ type: "summary_text", text: c.text }] : [],
            encrypted_content: c.protectedData,
          });
        } else if (c.kind === "text" && c.text.length > 0) {
          items.push({
            type: "message",
            role: "assistant",
            content: c.text,
          });
        } else if (c.kind === "functionCall") {
          items.push({
            type: "function_call",
            call_id: c.callId,
            name: c.name,
            arguments: JSON.stringify(c.arguments),
          });
        }
      }
      continue;
    }

    if (msg.role === "tool") {
      for (const c of msg.contents) {
        if (c.kind === "functionResult") {
          items.push({
            type: "function_call_output",
            call_id: c.callId,
            output: typeof c.result === "string" ? c.result : JSON.stringify(c.result ?? ""),
          });
        }
      }
    }
  }

  return items;
}

function toResponsesTools(chatOptions?: ChatOptions): FunctionTool[] | undefined {
  if (!chatOptions?.tools || chatOptions.tools.length === 0) {
    return undefined;
  }
  const tools: FunctionTool[] = [];
  for (const tool of chatOptions.tools) {
    if (isAIFunction(tool) || isApprovalRequiredAIFunction(tool)) {
      tools.push({
        type: "function",
        name: tool.name,
        description: tool.description ?? null,
        parameters: tool.jsonSchema as Record<string, unknown>,
        strict: false,
      });
    }
  }
  return tools.length > 0 ? tools : undefined;
}

/**
 * Native `ChatClient` backed by the OpenAI Responses API (`client.responses.create`),
 * supporting both stateful server conversations and `store: false` stateless mode with
 * `reasoning.encrypted_content` preservation (matching `.NET` `OpenAIResponseClientExtensions`).
 */
export class OpenAIResponsesChatClient implements ChatClient {
  public readonly responses: OpenAIResponsesResourceLike;
  public readonly baseURL?: string;
  public readonly defaultModelId?: string;
  public readonly disableStoredOutput: boolean;
  public readonly disableReasoningEncryptedContent: boolean;
  private readonly metadata: ChatClientMetadata;

  public constructor(
    clientOrResponses: OpenAI | OpenAIResponsesLike | OpenAIResponsesResourceLike,
    options?: OpenAIResponsesClientOptions,
  ) {
    const resolved = normalizeResponsesTarget(clientOrResponses);
    this.responses = resolved.responses;
    this.baseURL = resolved.baseURL;
    this.defaultModelId = options?.defaultModelId;
    this.disableStoredOutput = options?.disableStoredOutput ?? false;
    this.disableReasoningEncryptedContent = options?.disableReasoningEncryptedContent ?? false;
    this.metadata = new ChatClientMetadata({
      providerName: "openai",
      providerUri: this.baseURL,
      defaultModelId: options?.defaultModelId,
    });
  }

  private resolveModel(chatOptions?: ChatOptions): string {
    const model = chatOptions?.modelId ?? this.defaultModelId;
    if (!model || model.trim().length === 0) {
      throw new RangeError(
        "A model ID must be supplied either to OpenAIResponsesChatClient or via ChatOptions.modelId.",
      );
    }
    return model;
  }

  private buildBaseParams(
    messages: readonly ChatMessage[],
    chatOptions?: ChatOptions,
  ): Omit<ResponseCreateParamsNonStreaming, "stream"> {
    const tools = toResponsesTools(chatOptions);
    const include: ResponseIncludable[] = [];
    if (this.disableStoredOutput && !this.disableReasoningEncryptedContent) {
      include.push("reasoning.encrypted_content");
    }

    const toolChoice = chatOptions?.toolMode
      ? chatOptions.toolMode.mode === "auto"
        ? ("auto" as const)
        : chatOptions.toolMode.mode === "none"
          ? ("none" as const)
          : chatOptions.toolMode.requiredFunctionName
            ? { type: "function" as const, name: chatOptions.toolMode.requiredFunctionName }
            : ("required" as const)
      : undefined;

    const textConfig =
      chatOptions?.responseFormat?.type === "json" && chatOptions.responseFormat.schema
        ? {
            format: {
              type: "json_schema" as const,
              name: chatOptions.responseFormat.schemaName ?? "structured_output",
              description: chatOptions.responseFormat.schemaDescription,
              schema: chatOptions.responseFormat.schema as Record<string, unknown>,
              strict: false,
            },
          }
        : undefined;

    return {
      model: this.resolveModel(chatOptions),
      input: toResponsesInput(messages),
      ...(chatOptions?.instructions ? { instructions: chatOptions.instructions } : {}),
      ...(chatOptions?.conversationId ? { conversation: chatOptions.conversationId } : {}),
      ...(this.disableStoredOutput ? { store: false } : {}),
      ...(include.length > 0 ? { include } : {}),
      ...(chatOptions?.temperature !== undefined ? { temperature: chatOptions.temperature } : {}),
      ...(chatOptions?.maxOutputTokens !== undefined
        ? { max_output_tokens: chatOptions.maxOutputTokens }
        : {}),
      ...(chatOptions?.topP !== undefined ? { top_p: chatOptions.topP } : {}),
      ...(tools ? { tools } : {}),
      ...(tools && toolChoice ? { tool_choice: toolChoice } : {}),
      ...(chatOptions?.allowMultipleToolCalls !== undefined && tools
        ? { parallel_tool_calls: chatOptions.allowMultipleToolCalls }
        : {}),
      ...(textConfig ? { text: textConfig } : {}),
    };
  }

  public async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    FeatureUsage.markUsed(OPENAI_FEATURE_INDEX);
    options?.signal?.throwIfAborted();

    const params: ResponseCreateParamsNonStreaming = {
      ...this.buildBaseParams(messages, options?.chatOptions),
      stream: false,
    };

    const headers = buildOpenAIRequestHeaders(this.baseURL);
    const response = await this.responses.create(params, {
      signal: options?.signal,
      ...(headers ? { headers } : {}),
    });

    const contents: AIContent[] = [];
    for (const item of response.output) {
      if (item.type === "message") {
        for (const part of item.content) {
          if (part.type === "output_text") {
            contents.push(textContent(part.text, { rawRepresentation: part }));
          } else if (part.type === "refusal") {
            contents.push({
              kind: "error",
              message: part.refusal,
              errorCode: "refusal",
              rawRepresentation: part,
            });
          }
        }
      } else if (item.type === "reasoning") {
        const summaryText = item.summary.map((s) => s.text).join("\n");
        contents.push({
          kind: "reasoning",
          text: summaryText,
          protectedData: item.encrypted_content ?? undefined,
          rawRepresentation: item,
        });
      } else if (item.type === "function_call") {
        contents.push(
          functionCallContent(item.call_id, item.name, parseJsonArgs(item.arguments), {
            rawRepresentation: item,
          }),
        );
      }
    }

    const createdAt = response.created_at
      ? new Date(response.created_at * 1000).toISOString()
      : undefined;
    const conversationId =
      typeof response.conversation === "object" && response.conversation !== null
        ? response.conversation.id
        : undefined;

    return {
      messages: [
        {
          role: "assistant",
          contents,
          messageId: response.id,
          createdAt,
          rawRepresentation: response,
        },
      ],
      responseId: response.id,
      conversationId,
      modelId: response.model,
      createdAt,
      finishReason: mapResponsesStatus(response),
      usage: mapResponsesUsage(response.usage),
      rawRepresentation: response,
    };
  }

  public async *getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate> {
    FeatureUsage.markUsed(OPENAI_FEATURE_INDEX);
    options?.signal?.throwIfAborted();

    const params: ResponseCreateParamsStreaming = {
      ...this.buildBaseParams(messages, options?.chatOptions),
      stream: true,
    };

    const headers = buildOpenAIRequestHeaders(this.baseURL);
    const stream = await this.responses.create(params, {
      signal: options?.signal,
      ...(headers ? { headers } : {}),
    });

    let responseId: string | undefined;
    let modelId: string | undefined = this.defaultModelId;
    let conversationId: string | undefined;

    for await (const event of stream) {
      if (event.type === "response.created") {
        responseId = event.response.id;
        modelId = event.response.model;
        if (event.response.conversation) {
          conversationId = event.response.conversation.id;
        }
      } else if (event.type === "response.output_text.delta") {
        yield {
          role: "assistant",
          contents: [textContent(event.delta, { rawRepresentation: event })],
          responseId,
          messageId: event.item_id,
          conversationId,
          modelId,
          rawRepresentation: event,
        };
      } else if (event.type === "response.reasoning_summary_text.delta") {
        yield {
          role: "assistant",
          contents: [{ kind: "reasoning", text: event.delta, rawRepresentation: event }],
          responseId,
          messageId: event.item_id,
          conversationId,
          modelId,
          rawRepresentation: event,
        };
      } else if (event.type === "response.output_item.done") {
        if (event.item.type === "function_call") {
          yield {
            role: "assistant",
            contents: [
              functionCallContent(
                event.item.call_id,
                event.item.name,
                parseJsonArgs(event.item.arguments),
                { rawRepresentation: event.item },
              ),
            ],
            responseId,
            conversationId,
            modelId,
            rawRepresentation: event,
          };
        }
      } else if (event.type === "response.completed") {
        const mappedUsage = mapResponsesUsage(event.response.usage);
        yield {
          role: "assistant",
          contents: mappedUsage ? [{ kind: "usage", details: mappedUsage }] : [],
          responseId: event.response.id,
          conversationId: event.response.conversation?.id ?? conversationId,
          modelId: event.response.model,
          finishReason: mapResponsesStatus(event.response),
          rawRepresentation: event,
        };
      } else if (event.type === "error") {
        throw new Error(event.message || "OpenAI Responses stream error");
      }
    }
  }

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined) {
      if (matchesServiceToken(serviceType, ChatClientMetadata)) {
        return this.metadata as T;
      }
      if (isInstanceOfToken(this, serviceType)) {
        return this as unknown as T;
      }
    }
    return undefined;
  }
}

/**
 * Creates a `ChatClient` backed by the OpenAI Responses API with `store: false` and
 * optional `reasoning.encrypted_content` inclusion for stateless multi-turn conversations,
 * matching `.NET` `OpenAIResponseClientExtensions.AsIChatClientWithStoredOutputDisabled`.
 */
export function asChatClientWithStoredOutputDisabled(
  clientOrResponses: OpenAI | OpenAIResponsesLike | OpenAIResponsesResourceLike,
  model?: string,
  includeReasoningEncryptedContent = true,
): OpenAIResponsesChatClient {
  return new OpenAIResponsesChatClient(clientOrResponses, {
    defaultModelId: model,
    disableStoredOutput: true,
    disableReasoningEncryptedContent: !includeReasoningEncryptedContent,
  });
}
