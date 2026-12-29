import type Anthropic from "@anthropic-ai/sdk";
import type {
  BetaMessage,
  MessageCreateParamsNonStreaming as BetaMessageCreateParamsNonStreaming,
  MessageCreateParamsStreaming as BetaMessageCreateParamsStreaming,
  BetaRawMessageStreamEvent,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type {
  ContentBlockParam,
  Message,
  MessageCreateParamsNonStreaming,
  MessageCreateParamsStreaming,
  MessageParam,
  RawMessageStreamEvent,
  Tool,
  ToolChoice,
} from "@anthropic-ai/sdk/resources/messages/messages";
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

export const ANTHROPIC_FEATURE_INDEX = 55;
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 4096;

/**
 * Mutable process-level defaults matching `.NET` `AnthropicClientExtensions.DefaultMaxTokens`
 * and `AnthropicBetaServiceExtensions.DefaultMaxTokens`.
 */
export const AnthropicDefaults = {
  defaultMaxTokens: DEFAULT_ANTHROPIC_MAX_TOKENS,
  betaDefaultMaxTokens: DEFAULT_ANTHROPIC_MAX_TOKENS,
};

export interface AnthropicMessagesResourceLike {
  create(
    body: MessageCreateParamsNonStreaming,
    options?: { signal?: AbortSignal; headers?: Record<string, string> },
  ): PromiseLike<Message>;
  create(
    body: MessageCreateParamsStreaming,
    options?: { signal?: AbortSignal; headers?: Record<string, string> },
  ): PromiseLike<AsyncIterable<RawMessageStreamEvent>>;
}

export interface AnthropicMessagesLike {
  readonly baseURL?: string;
  readonly messages: AnthropicMessagesResourceLike;
}

export interface AnthropicBetaMessagesResourceLike {
  create(
    body: BetaMessageCreateParamsNonStreaming,
    options?: { signal?: AbortSignal; headers?: Record<string, string> },
  ): PromiseLike<BetaMessage>;
  create(
    body: BetaMessageCreateParamsStreaming,
    options?: { signal?: AbortSignal; headers?: Record<string, string> },
  ): PromiseLike<AsyncIterable<BetaRawMessageStreamEvent>>;
}

export interface AnthropicBetaMessagesLike {
  readonly messages: AnthropicBetaMessagesResourceLike;
}

function readInternalAnthropicBaseUrl(resource: unknown): string | undefined {
  if (typeof resource === "object" && resource !== null && "_client" in resource) {
    const inner = (resource as { _client?: { baseURL?: string } })._client;
    return inner?.baseURL;
  }
  return undefined;
}

type SupportedImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

function isSupportedImageMediaType(mediaType: string): mediaType is SupportedImageMediaType {
  return (
    mediaType === "image/jpeg" ||
    mediaType === "image/png" ||
    mediaType === "image/gif" ||
    mediaType === "image/webp"
  );
}

function parseJsonInput(raw: string): Record<string, unknown> {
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

function mapStopReason(reason?: string | null): ChatFinishReason | undefined {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "max_tokens":
      return "length";
    case "tool_use":
      return "toolCalls";
    case "refusal":
      return "contentFilter";
    case "pause_turn":
      return "interrupted";
    case null:
    case undefined:
      return undefined;
    default:
      return "other";
  }
}

function mapAnthropicUsage(usage?: {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
}): UsageDetails | undefined {
  if (!usage) {
    return undefined;
  }
  const input = usage.input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  return {
    inputTokenCount: input,
    outputTokenCount: output,
    totalTokenCount: input + output,
    cachedInputTokenCount: usage.cache_read_input_tokens ?? undefined,
  };
}

function toAnthropicPrompt(
  messages: readonly ChatMessage[],
  instructions?: string,
): { system?: string; messages: MessageParam[] } {
  const systemParts: string[] = [];
  if (instructions && instructions.trim().length > 0) {
    systemParts.push(instructions.trim());
  }

  const out: MessageParam[] = [];

  const appendBlocks = (role: "user" | "assistant", blocks: ContentBlockParam[]): void => {
    if (blocks.length === 0) {
      return;
    }
    const prev = out.at(-1);
    if (prev && prev.role === role) {
      // Merge consecutive same-role turns so Anthropic's alternating user/assistant rule holds.
      const prevBlocks: ContentBlockParam[] =
        typeof prev.content === "string"
          ? [{ type: "text", text: prev.content }]
          : [...prev.content];
      prevBlocks.push(...blocks);
      prev.content = prevBlocks;
      return;
    }
    out.push({ role, content: blocks });
  };

  for (const msg of messages) {
    if (msg.role === "system" || msg.role === "developer") {
      const text = getMessageText(msg).trim();
      if (text.length > 0) {
        systemParts.push(text);
      }
      continue;
    }

    if (msg.role === "user") {
      const blocks: ContentBlockParam[] = [];
      for (const c of msg.contents) {
        if (c.kind === "text" && c.text.length > 0) {
          blocks.push({ type: "text", text: c.text });
        } else if (c.kind === "data" && isSupportedImageMediaType(c.mediaType)) {
          const b64 = typeof c.data === "string" ? c.data : Buffer.from(c.data).toString("base64");
          blocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: c.mediaType,
              data: b64,
            },
          });
        } else if (c.kind === "uri" && c.mediaType.startsWith("image/")) {
          blocks.push({
            type: "image",
            source: {
              type: "url",
              url: c.uri,
            },
          });
        }
      }
      appendBlocks("user", blocks);
      continue;
    }

    if (msg.role === "assistant") {
      const blocks: ContentBlockParam[] = [];
      for (const c of msg.contents) {
        if (c.kind === "reasoning" && c.protectedData) {
          blocks.push({
            type: "thinking",
            thinking: c.text,
            signature: c.protectedData,
          });
        } else if (c.kind === "text" && c.text.length > 0) {
          blocks.push({ type: "text", text: c.text });
        } else if (c.kind === "functionCall") {
          blocks.push({
            type: "tool_use",
            id: c.callId,
            name: c.name,
            input: c.arguments,
          });
        }
      }
      appendBlocks("assistant", blocks);
      continue;
    }

    if (msg.role === "tool") {
      const blocks: ContentBlockParam[] = [];
      for (const c of msg.contents) {
        if (c.kind === "functionResult") {
          blocks.push({
            type: "tool_result",
            tool_use_id: c.callId,
            content: typeof c.result === "string" ? c.result : JSON.stringify(c.result ?? ""),
            ...(c.isError ? { is_error: true } : {}),
          });
        }
      }
      appendBlocks("user", blocks);
    }
  }

  return {
    system: systemParts.length > 0 ? systemParts.join("\n\n") : undefined,
    messages: out,
  };
}

function toAnthropicTools(chatOptions?: ChatOptions): Tool[] | undefined {
  if (!chatOptions?.tools || chatOptions.tools.length === 0) {
    return undefined;
  }
  const tools: Tool[] = [];
  for (const tool of chatOptions.tools) {
    if (isAIFunction(tool) || isApprovalRequiredAIFunction(tool)) {
      tools.push({
        name: tool.name,
        description: tool.description,
        input_schema: {
          type: "object",
          properties: tool.jsonSchema.properties ?? {},
          ...(tool.jsonSchema.required ? { required: [...tool.jsonSchema.required] } : {}),
        },
      });
    }
  }
  return tools.length > 0 ? tools : undefined;
}

function toAnthropicToolChoice(chatOptions?: ChatOptions): ToolChoice | undefined {
  const mode = chatOptions?.toolMode;
  if (!mode) {
    return undefined;
  }
  if (mode.mode === "auto") {
    return { type: "auto" };
  }
  if (mode.mode === "none") {
    return { type: "none" };
  }
  if (mode.requiredFunctionName) {
    return { type: "tool", name: mode.requiredFunctionName };
  }
  return { type: "any" };
}

function mapAnthropicBlocks(
  blocks: ReadonlyArray<{
    type: string;
    text?: string;
    thinking?: string;
    signature?: string;
    id?: string;
    name?: string;
    input?: unknown;
  }>,
): AIContent[] {
  const contents: AIContent[] = [];
  for (const block of blocks) {
    if (block.type === "text" && typeof block.text === "string") {
      contents.push(textContent(block.text, { rawRepresentation: block }));
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      contents.push({
        kind: "reasoning",
        text: block.thinking,
        protectedData: block.signature,
        rawRepresentation: block,
      });
    } else if (
      block.type === "tool_use" &&
      typeof block.id === "string" &&
      typeof block.name === "string"
    ) {
      const args =
        typeof block.input === "object" && block.input !== null && !Array.isArray(block.input)
          ? (block.input as Record<string, unknown>)
          : {};
      contents.push(functionCallContent(block.id, block.name, args, { rawRepresentation: block }));
    }
  }
  return contents;
}

export interface AnthropicChatClientOptions {
  readonly defaultModelId?: string;
  readonly defaultMaxTokens?: number;
}

/**
 * Native `ChatClient` backed by `@anthropic-ai/sdk` `client.messages`, matching `.NET`
 * `AnthropicClientExtensions`.
 */
export class AnthropicChatClient implements ChatClient {
  public readonly messages: AnthropicMessagesResourceLike;
  public readonly baseURL?: string;
  public readonly defaultModelId?: string;
  public readonly defaultMaxTokens: number;
  private readonly metadata: ChatClientMetadata;

  public constructor(
    clientOrMessages: Anthropic | AnthropicMessagesLike | AnthropicMessagesResourceLike,
    options?: AnthropicChatClientOptions,
  ) {
    if ("messages" in clientOrMessages && clientOrMessages.messages) {
      this.messages = clientOrMessages.messages;
      this.baseURL =
        clientOrMessages.baseURL ?? readInternalAnthropicBaseUrl(clientOrMessages.messages);
    } else {
      const resource = clientOrMessages as AnthropicMessagesResourceLike;
      this.messages = resource;
      this.baseURL = readInternalAnthropicBaseUrl(resource);
    }
    this.defaultModelId = options?.defaultModelId;
    this.defaultMaxTokens = options?.defaultMaxTokens ?? AnthropicDefaults.defaultMaxTokens;
    this.metadata = new ChatClientMetadata({
      providerName: "anthropic",
      providerUri: this.baseURL,
      defaultModelId: options?.defaultModelId,
    });
  }

  private resolveModel(chatOptions?: ChatOptions): string {
    const model = chatOptions?.modelId ?? this.defaultModelId;
    if (!model || model.trim().length === 0) {
      throw new RangeError(
        "A model ID must be supplied either to AnthropicChatClient or via ChatOptions.modelId.",
      );
    }
    return model;
  }

  private buildBaseParams(
    messages: readonly ChatMessage[],
    chatOptions?: ChatOptions,
  ): Omit<MessageCreateParamsNonStreaming, "stream"> {
    const { system, messages: anthropicMessages } = toAnthropicPrompt(
      messages,
      chatOptions?.instructions,
    );
    const tools = toAnthropicTools(chatOptions);
    const outputConfig =
      chatOptions?.responseFormat?.type === "json" && chatOptions.responseFormat.schema
        ? {
            format: {
              type: "json_schema" as const,
              schema: chatOptions.responseFormat.schema as Record<string, unknown>,
            },
          }
        : undefined;

    return {
      model: this.resolveModel(chatOptions),
      max_tokens: chatOptions?.maxOutputTokens ?? this.defaultMaxTokens,
      messages: anthropicMessages,
      ...(system ? { system } : {}),
      ...(chatOptions?.temperature !== undefined ? { temperature: chatOptions.temperature } : {}),
      ...(chatOptions?.topP !== undefined ? { top_p: chatOptions.topP } : {}),
      ...(chatOptions?.topK !== undefined ? { top_k: chatOptions.topK } : {}),
      ...(chatOptions?.stopSequences ? { stop_sequences: [...chatOptions.stopSequences] } : {}),
      ...(tools ? { tools } : {}),
      ...(tools ? { tool_choice: toAnthropicToolChoice(chatOptions) } : {}),
      ...(outputConfig ? { output_config: outputConfig } : {}),
    };
  }

  public async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    FeatureUsage.markUsed(ANTHROPIC_FEATURE_INDEX);
    options?.signal?.throwIfAborted();

    const message = await this.messages.create(
      {
        ...this.buildBaseParams(messages, options?.chatOptions),
        stream: false,
      },
      { signal: options?.signal },
    );

    const contents = mapAnthropicBlocks(
      message.content as unknown as Parameters<typeof mapAnthropicBlocks>[0],
    );

    return {
      messages: [
        {
          role: "assistant",
          contents,
          messageId: message.id,
          rawRepresentation: message,
        },
      ],
      responseId: message.id,
      modelId: message.model,
      finishReason: mapStopReason(message.stop_reason),
      usage: mapAnthropicUsage(message.usage),
      rawRepresentation: message,
    };
  }

  public async *getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate> {
    FeatureUsage.markUsed(ANTHROPIC_FEATURE_INDEX);
    options?.signal?.throwIfAborted();

    const stream = await this.messages.create(
      {
        ...this.buildBaseParams(messages, options?.chatOptions),
        stream: true,
      },
      { signal: options?.signal },
    );

    let responseId: string | undefined;
    let modelId: string | undefined = this.defaultModelId;
    let inputTokens = 0;
    const openToolBlocks = new Map<number, { id: string; name: string; rawJson: string }>();

    for await (const event of stream) {
      if (event.type === "message_start") {
        responseId = event.message.id;
        modelId = event.message.model;
        inputTokens = event.message.usage.input_tokens;
      } else if (event.type === "content_block_start") {
        if (event.content_block.type === "tool_use") {
          openToolBlocks.set(event.index, {
            id: event.content_block.id,
            name: event.content_block.name,
            rawJson: "",
          });
        }
      } else if (event.type === "content_block_delta") {
        if (event.delta.type === "text_delta") {
          yield {
            role: "assistant",
            contents: [textContent(event.delta.text, { rawRepresentation: event })],
            responseId,
            messageId: responseId,
            modelId,
            rawRepresentation: event,
          };
        } else if (event.delta.type === "thinking_delta") {
          yield {
            role: "assistant",
            contents: [{ kind: "reasoning", text: event.delta.thinking, rawRepresentation: event }],
            responseId,
            messageId: responseId,
            modelId,
            rawRepresentation: event,
          };
        } else if (event.delta.type === "input_json_delta") {
          const active = openToolBlocks.get(event.index);
          if (active) {
            active.rawJson += event.delta.partial_json;
          }
        }
      } else if (event.type === "content_block_stop") {
        const completedTool = openToolBlocks.get(event.index);
        if (completedTool) {
          openToolBlocks.delete(event.index);
          yield {
            role: "assistant",
            contents: [
              functionCallContent(
                completedTool.id,
                completedTool.name,
                parseJsonInput(completedTool.rawJson),
              ),
            ],
            responseId,
            messageId: responseId,
            modelId,
            rawRepresentation: event,
          };
        }
      } else if (event.type === "message_delta") {
        const outputTokens = event.usage.output_tokens;
        yield {
          role: "assistant",
          contents: [
            {
              kind: "usage",
              details: {
                inputTokenCount: inputTokens,
                outputTokenCount: outputTokens,
                totalTokenCount: inputTokens + outputTokens,
              },
              rawRepresentation: event,
            },
          ],
          responseId,
          messageId: responseId,
          modelId,
          finishReason: mapStopReason(event.delta.stop_reason),
          rawRepresentation: event,
        };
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

export interface AnthropicBetaChatClientOptions extends AnthropicChatClientOptions {
  readonly betas?: readonly string[];
}

/**
 * Experimental Beta `ChatClient` backed by `client.beta.messages`, matching `.NET`
 * `AnthropicBetaServiceExtensions`.
 */
export class AnthropicBetaChatClient implements ChatClient {
  public readonly betaMessages: AnthropicBetaMessagesResourceLike;
  public readonly defaultModelId?: string;
  public readonly defaultMaxTokens: number;
  public readonly betas?: readonly string[];
  private readonly innerAdapter: AnthropicChatClient;

  public constructor(
    betaOrMessages:
      | Anthropic["beta"]
      | AnthropicBetaMessagesLike
      | AnthropicBetaMessagesResourceLike,
    options?: AnthropicBetaChatClientOptions,
  ) {
    this.betaMessages =
      "messages" in betaOrMessages && betaOrMessages.messages
        ? betaOrMessages.messages
        : (betaOrMessages as AnthropicBetaMessagesResourceLike);
    this.defaultModelId = options?.defaultModelId;
    this.defaultMaxTokens = options?.defaultMaxTokens ?? AnthropicDefaults.betaDefaultMaxTokens;
    this.betas = options?.betas ? [...options.betas] : undefined;

    const bridgedMessages: AnthropicMessagesLike = {
      messages: {
        create: ((
          body: MessageCreateParamsNonStreaming | MessageCreateParamsStreaming,
          reqOpts?: { signal?: AbortSignal; headers?: Record<string, string> },
        ) => {
          const withBetas = this.betas ? { ...body, betas: [...this.betas] } : body;
          if (body.stream) {
            return this.betaMessages.create(withBetas as BetaMessageCreateParamsStreaming, reqOpts);
          }
          return this.betaMessages.create(
            withBetas as BetaMessageCreateParamsNonStreaming,
            reqOpts,
          );
        }) as unknown as AnthropicMessagesLike["messages"]["create"],
      },
    };

    this.innerAdapter = new AnthropicChatClient(bridgedMessages, {
      defaultModelId: this.defaultModelId,
      defaultMaxTokens: this.defaultMaxTokens,
    });
  }

  public getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    return this.innerAdapter.getResponse(messages, options);
  }

  public getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate> {
    return this.innerAdapter.getStreamingResponse(messages, options);
  }

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && isInstanceOfToken(this, serviceType)) {
      return this as unknown as T;
    }
    return this.innerAdapter.getService(serviceType, serviceKey);
  }
}
