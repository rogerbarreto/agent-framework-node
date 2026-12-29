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
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionContentPart,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
  ChatCompletionMessageParam,
  ChatCompletionTool,
  ChatCompletionToolChoiceOption,
} from "openai/resources/chat/completions/completions";
import { buildOpenAIRequestHeaders, OPENAI_FEATURE_INDEX } from "./user-agent-policy.js";

export interface OpenAIChatCompletionsResourceLike {
  create(
    body: ChatCompletionCreateParamsNonStreaming,
    options?: { signal?: AbortSignal; headers?: Record<string, string> },
  ): PromiseLike<ChatCompletion>;
  create(
    body: ChatCompletionCreateParamsStreaming,
    options?: { signal?: AbortSignal; headers?: Record<string, string> },
  ): PromiseLike<AsyncIterable<ChatCompletionChunk>>;
}

export interface OpenAIChatCompletionsLike {
  readonly baseURL?: string;
  readonly chat: {
    readonly completions: OpenAIChatCompletionsResourceLike;
  };
}

function readInternalClientBaseUrl(resource: unknown): string | undefined {
  if (typeof resource === "object" && resource !== null && "_client" in resource) {
    const inner = (resource as { _client?: { baseURL?: string } })._client;
    return inner?.baseURL;
  }
  return undefined;
}

function normalizeCompletionsTarget(
  target: OpenAI | OpenAIChatCompletionsLike | OpenAIChatCompletionsResourceLike,
): { completions: OpenAIChatCompletionsResourceLike; baseURL?: string } {
  if ("chat" in target && target.chat?.completions) {
    return {
      completions: target.chat.completions,
      baseURL: target.baseURL ?? readInternalClientBaseUrl(target.chat.completions),
    };
  }
  const resource = target as OpenAIChatCompletionsResourceLike;
  return {
    completions: resource,
    baseURL: readInternalClientBaseUrl(resource),
  };
}

function parseToolJson(raw: string): Record<string, unknown> {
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

function mapChatFinishReason(reason?: string | null): ChatFinishReason | undefined {
  switch (reason) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "tool_calls":
    case "function_call":
      return "toolCalls";
    case "content_filter":
      return "contentFilter";
    case null:
    case undefined:
      return undefined;
    default:
      return "other";
  }
}

function mapCompletionUsage(usage?: ChatCompletion["usage"] | null): UsageDetails | undefined {
  if (!usage) {
    return undefined;
  }
  return {
    inputTokenCount: usage.prompt_tokens,
    outputTokenCount: usage.completion_tokens,
    totalTokenCount: usage.total_tokens,
    cachedInputTokenCount: usage.prompt_tokens_details?.cached_tokens,
    reasoningTokenCount: usage.completion_tokens_details?.reasoning_tokens,
  };
}

function toOpenAIMessages(
  messages: readonly ChatMessage[],
  instructions?: string,
): ChatCompletionMessageParam[] {
  const out: ChatCompletionMessageParam[] = [];

  if (instructions && instructions.trim().length > 0) {
    out.push({ role: "system", content: instructions });
  }

  for (const msg of messages) {
    if (msg.role === "system") {
      out.push({ role: "system", content: getMessageText(msg) });
      continue;
    }
    if (msg.role === "developer") {
      out.push({ role: "developer", content: getMessageText(msg) });
      continue;
    }
    if (msg.role === "user") {
      const hasMedia = msg.contents.some((c) => c.kind === "data" || c.kind === "uri");
      if (!hasMedia) {
        out.push({ role: "user", content: getMessageText(msg) });
        continue;
      }

      const parts: ChatCompletionContentPart[] = [];
      for (const c of msg.contents) {
        if (c.kind === "text") {
          parts.push({ type: "text", text: c.text });
        } else if (c.kind === "uri" && c.mediaType.startsWith("image/")) {
          parts.push({ type: "image_url", image_url: { url: c.uri } });
        } else if (c.kind === "data" && c.mediaType.startsWith("image/")) {
          const b64 = typeof c.data === "string" ? c.data : Buffer.from(c.data).toString("base64");
          parts.push({
            type: "image_url",
            image_url: { url: `data:${c.mediaType};base64,${b64}` },
          });
        }
      }
      out.push({ role: "user", content: parts });
      continue;
    }
    if (msg.role === "assistant") {
      const text = getMessageText(msg);
      const toolCalls = msg.contents
        .filter((c) => c.kind === "functionCall")
        .map((c) => ({
          id: c.callId,
          type: "function" as const,
          function: {
            name: c.name,
            arguments: JSON.stringify(c.arguments),
          },
        }));

      out.push({
        role: "assistant",
        content: text.length > 0 ? text : null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }
    if (msg.role === "tool") {
      for (const c of msg.contents) {
        if (c.kind === "functionResult") {
          out.push({
            role: "tool",
            tool_call_id: c.callId,
            content: typeof c.result === "string" ? c.result : JSON.stringify(c.result ?? ""),
          });
        }
      }
    }
  }

  return out;
}

function toOpenAITools(chatOptions?: ChatOptions): ChatCompletionTool[] | undefined {
  if (!chatOptions?.tools || chatOptions.tools.length === 0) {
    return undefined;
  }
  const mapped: ChatCompletionTool[] = [];
  for (const tool of chatOptions.tools) {
    if (isAIFunction(tool) || isApprovalRequiredAIFunction(tool)) {
      mapped.push({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.jsonSchema as Record<string, unknown>,
        },
      });
    }
  }
  return mapped.length > 0 ? mapped : undefined;
}

function toOpenAIToolChoice(chatOptions?: ChatOptions): ChatCompletionToolChoiceOption | undefined {
  const mode = chatOptions?.toolMode;
  if (!mode) {
    return undefined;
  }
  if (mode.mode === "auto") {
    return "auto";
  }
  if (mode.mode === "none") {
    return "none";
  }
  if (mode.requiredFunctionName) {
    return { type: "function", function: { name: mode.requiredFunctionName } };
  }
  return "required";
}

/**
 * Native `ChatClient` backed by the official `openai` Node SDK Chat Completions API,
 * matching `.NET` `OpenAI.Chat.ChatClient` + `Microsoft.Agents.AI.OpenAI`.
 */
export class OpenAIChatCompletionsClient implements ChatClient {
  public readonly completions: OpenAIChatCompletionsResourceLike;
  public readonly baseURL?: string;
  public readonly defaultModelId?: string;
  private readonly metadata: ChatClientMetadata;

  public constructor(
    clientOrCompletions: OpenAI | OpenAIChatCompletionsLike | OpenAIChatCompletionsResourceLike,
    defaultModelId?: string,
  ) {
    const resolved = normalizeCompletionsTarget(clientOrCompletions);
    this.completions = resolved.completions;
    this.baseURL = resolved.baseURL;
    this.defaultModelId = defaultModelId;
    this.metadata = new ChatClientMetadata({
      providerName: "openai",
      providerUri: this.baseURL,
      defaultModelId,
    });
  }

  private resolveModel(chatOptions?: ChatOptions): string {
    const model = chatOptions?.modelId ?? this.defaultModelId;
    if (!model || model.trim().length === 0) {
      throw new RangeError(
        "A model ID must be supplied either to OpenAIChatCompletionsClient or via ChatOptions.modelId.",
      );
    }
    return model;
  }

  private buildBaseParams(
    messages: readonly ChatMessage[],
    chatOptions?: ChatOptions,
  ): Omit<ChatCompletionCreateParamsNonStreaming, "stream"> {
    const tools = toOpenAITools(chatOptions);
    const responseFormat =
      chatOptions?.responseFormat?.type === "json"
        ? chatOptions.responseFormat.schema
          ? {
              type: "json_schema" as const,
              json_schema: {
                name: chatOptions.responseFormat.schemaName ?? "structured_output",
                description: chatOptions.responseFormat.schemaDescription,
                schema: chatOptions.responseFormat.schema as Record<string, unknown>,
                strict: false,
              },
            }
          : { type: "json_object" as const }
        : chatOptions?.responseFormat?.type === "text"
          ? { type: "text" as const }
          : undefined;

    return {
      model: this.resolveModel(chatOptions),
      messages: toOpenAIMessages(messages, chatOptions?.instructions),
      ...(chatOptions?.temperature !== undefined ? { temperature: chatOptions.temperature } : {}),
      ...(chatOptions?.maxOutputTokens !== undefined
        ? { max_completion_tokens: chatOptions.maxOutputTokens }
        : {}),
      ...(chatOptions?.topP !== undefined ? { top_p: chatOptions.topP } : {}),
      ...(chatOptions?.frequencyPenalty !== undefined
        ? { frequency_penalty: chatOptions.frequencyPenalty }
        : {}),
      ...(chatOptions?.presencePenalty !== undefined
        ? { presence_penalty: chatOptions.presencePenalty }
        : {}),
      ...(chatOptions?.seed !== undefined ? { seed: chatOptions.seed } : {}),
      ...(chatOptions?.stopSequences ? { stop: [...chatOptions.stopSequences] } : {}),
      ...(tools ? { tools } : {}),
      ...(tools ? { tool_choice: toOpenAIToolChoice(chatOptions) } : {}),
      ...(chatOptions?.allowMultipleToolCalls !== undefined && tools
        ? { parallel_tool_calls: chatOptions.allowMultipleToolCalls }
        : {}),
      ...(responseFormat ? { response_format: responseFormat } : {}),
    };
  }

  public async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    FeatureUsage.markUsed(OPENAI_FEATURE_INDEX);
    options?.signal?.throwIfAborted();

    const params: ChatCompletionCreateParamsNonStreaming = {
      ...this.buildBaseParams(messages, options?.chatOptions),
      stream: false,
    };

    const headers = buildOpenAIRequestHeaders(this.baseURL);
    const completion = await this.completions.create(params, {
      signal: options?.signal,
      ...(headers ? { headers } : {}),
    });

    const choice = completion.choices[0];
    const contents: AIContent[] = [];

    if (choice?.message.content) {
      contents.push(textContent(choice.message.content, { rawRepresentation: choice.message }));
    }
    if (choice?.message.refusal) {
      contents.push({
        kind: "error",
        message: choice.message.refusal,
        errorCode: "refusal",
        rawRepresentation: choice.message,
      });
    }
    if (choice?.message.tool_calls) {
      for (const tc of choice.message.tool_calls) {
        if (tc.type === "function") {
          contents.push(
            functionCallContent(tc.id, tc.function.name, parseToolJson(tc.function.arguments), {
              rawRepresentation: tc,
            }),
          );
        }
      }
    }

    const createdAt = completion.created
      ? new Date(completion.created * 1000).toISOString()
      : undefined;

    return {
      messages: [
        {
          role: "assistant",
          contents,
          messageId: completion.id,
          createdAt,
          rawRepresentation: choice?.message,
        },
      ],
      responseId: completion.id,
      modelId: completion.model,
      createdAt,
      finishReason: mapChatFinishReason(choice?.finish_reason),
      usage: mapCompletionUsage(completion.usage),
      rawRepresentation: completion,
    };
  }

  public async *getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate> {
    FeatureUsage.markUsed(OPENAI_FEATURE_INDEX);
    options?.signal?.throwIfAborted();

    const params: ChatCompletionCreateParamsStreaming = {
      ...this.buildBaseParams(messages, options?.chatOptions),
      stream: true,
      stream_options: { include_usage: true },
    };

    const headers = buildOpenAIRequestHeaders(this.baseURL);
    const stream = await this.completions.create(params, {
      signal: options?.signal,
      ...(headers ? { headers } : {}),
    });

    const pendingTools = new Map<number, { callId: string; name: string; rawArgs: string }>();
    let toolsFlushed = false;

    for await (const chunk of stream) {
      const createdAt = chunk.created ? new Date(chunk.created * 1000).toISOString() : undefined;
      const choice = chunk.choices[0];

      if (choice?.delta?.content) {
        yield {
          role: "assistant",
          contents: [textContent(choice.delta.content, { rawRepresentation: chunk })],
          responseId: chunk.id,
          messageId: chunk.id,
          modelId: chunk.model,
          createdAt,
          rawRepresentation: chunk,
        };
      }

      if (choice?.delta?.tool_calls) {
        for (const tcDelta of choice.delta.tool_calls) {
          const entry = pendingTools.get(tcDelta.index) ?? {
            callId: tcDelta.id ?? `call_${tcDelta.index}`,
            name: tcDelta.function?.name ?? "",
            rawArgs: "",
          };
          if (tcDelta.id) {
            entry.callId = tcDelta.id;
          }
          if (tcDelta.function?.name) {
            entry.name = tcDelta.function.name;
          }
          if (tcDelta.function?.arguments) {
            entry.rawArgs += tcDelta.function.arguments;
          }
          pendingTools.set(tcDelta.index, entry);
        }
      }

      if (choice?.finish_reason && !toolsFlushed && pendingTools.size > 0) {
        toolsFlushed = true;
        const calls = [...pendingTools.entries()]
          .sort(([a], [b]) => a - b)
          .map(([, item]) =>
            functionCallContent(item.callId, item.name, parseToolJson(item.rawArgs)),
          );
        yield {
          role: "assistant",
          contents: calls,
          responseId: chunk.id,
          messageId: chunk.id,
          modelId: chunk.model,
          createdAt,
          finishReason: mapChatFinishReason(choice.finish_reason),
          rawRepresentation: chunk,
        };
      } else if (choice?.finish_reason) {
        yield {
          role: "assistant",
          contents: [],
          responseId: chunk.id,
          messageId: chunk.id,
          modelId: chunk.model,
          createdAt,
          finishReason: mapChatFinishReason(choice.finish_reason),
          rawRepresentation: chunk,
        };
      }

      if (chunk.usage) {
        const mappedUsage = mapCompletionUsage(chunk.usage);
        if (mappedUsage) {
          yield {
            role: "assistant",
            contents: [{ kind: "usage", details: mappedUsage, rawRepresentation: chunk }],
            responseId: chunk.id,
            modelId: chunk.model,
            createdAt,
            rawRepresentation: chunk,
          };
        }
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
