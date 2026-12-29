import type {
  JSONValue,
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4FinishReason,
  LanguageModelV4FunctionTool,
  LanguageModelV4Message,
  LanguageModelV4Prompt,
  LanguageModelV4ToolApprovalResponsePart,
  LanguageModelV4ToolCallPart,
  LanguageModelV4ToolChoice,
  LanguageModelV4ToolResultOutput,
  LanguageModelV4ToolResultPart,
  LanguageModelV4Usage,
} from "@ai-sdk/provider";
import {
  type ChatClient,
  ChatClientMetadata,
  type ChatFinishReason,
  type ChatOptions,
  type ChatRequestOptions,
  type ChatResponse,
  type ChatResponseUpdate,
} from "./chat-client.js";
import {
  type AIContent,
  type FunctionCallContent,
  functionCallContent,
  functionResultContent,
  textContent,
  type UsageDetails,
} from "./contents.js";
import { isInstanceOfToken, matchesServiceToken, type ServiceToken } from "./json.js";
import type { ChatMessage } from "./messages.js";
import { isAIFunction, isApprovalRequiredAIFunction } from "./tools.js";

export function isLanguageModelV4(value: unknown): value is LanguageModelV4 {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<LanguageModelV4>;
  return (
    candidate.specificationVersion === "v4" &&
    typeof candidate.provider === "string" &&
    typeof candidate.modelId === "string" &&
    typeof candidate.doGenerate === "function" &&
    typeof candidate.doStream === "function"
  );
}

function parseJsonArguments(raw: string): Record<string, unknown> {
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

function toToolResultOutput(result: unknown, isError?: boolean): LanguageModelV4ToolResultOutput {
  if (isError) {
    return {
      type: "error-text",
      value:
        typeof result === "string" ? result : JSON.stringify(result ?? "Tool execution failed"),
    };
  }
  if (typeof result === "string") {
    return { type: "text", value: result };
  }
  return {
    type: "json",
    value: (result === undefined ? null : JSON.parse(JSON.stringify(result))) as JSONValue,
  };
}

function toLanguageModelPrompt(
  messages: readonly ChatMessage[],
  instructions?: string,
): LanguageModelV4Prompt {
  const prompt: LanguageModelV4Prompt = [];

  if (instructions && instructions.trim().length > 0) {
    prompt.push({ role: "system", content: instructions });
  }

  for (const message of messages) {
    if (message.role === "system" || message.role === "developer") {
      const text = message.contents
        .filter((c) => c.kind === "text")
        .map((c) => c.text)
        .join("\n");
      if (text.length > 0) {
        prompt.push({ role: "system", content: text });
      }
      continue;
    }

    if (message.role === "user") {
      const parts: Extract<LanguageModelV4Message, { role: "user" }>["content"] = [];
      for (const content of message.contents) {
        if (content.kind === "text") {
          parts.push({ type: "text", text: content.text });
        } else if (content.kind === "data") {
          parts.push({
            type: "file",
            mediaType: content.mediaType,
            filename: content.name,
            data: { type: "data", data: content.data },
          });
        } else if (content.kind === "uri") {
          parts.push({
            type: "file",
            mediaType: content.mediaType,
            data: { type: "url", url: new URL(content.uri), originalUrl: content.uri },
          });
        }
      }
      if (parts.length > 0) {
        prompt.push({ role: "user", content: parts });
      }
      continue;
    }

    if (message.role === "assistant") {
      const parts: Extract<LanguageModelV4Message, { role: "assistant" }>["content"] = [];
      for (const content of message.contents) {
        if (content.kind === "text") {
          parts.push({ type: "text", text: content.text });
        } else if (content.kind === "reasoning") {
          parts.push({ type: "reasoning", text: content.text });
        } else if (content.kind === "functionCall") {
          const callPart: LanguageModelV4ToolCallPart = {
            type: "tool-call",
            toolCallId: content.callId,
            toolName: content.name,
            input: content.arguments,
          };
          parts.push(callPart);
        }
      }
      if (parts.length > 0) {
        prompt.push({ role: "assistant", content: parts });
      }
      continue;
    }

    if (message.role === "tool") {
      const parts: Array<LanguageModelV4ToolResultPart | LanguageModelV4ToolApprovalResponsePart> =
        [];
      for (const content of message.contents) {
        if (content.kind === "functionResult") {
          parts.push({
            type: "tool-result",
            toolCallId: content.callId,
            toolName: content.name ?? "unknown_tool",
            output: toToolResultOutput(content.result, content.isError),
          });
        } else if (content.kind === "functionApprovalResponse") {
          parts.push({
            type: "tool-approval-response",
            approvalId: content.id,
            approved: content.approved,
            reason: content.reason,
          });
        }
      }
      if (parts.length > 0) {
        prompt.push({ role: "tool", content: parts });
      }
    }
  }

  return prompt;
}

function toLanguageModelTools(
  chatOptions?: ChatOptions,
): LanguageModelV4FunctionTool[] | undefined {
  if (!chatOptions?.tools || chatOptions.tools.length === 0) {
    return undefined;
  }

  const tools: LanguageModelV4FunctionTool[] = [];
  for (const tool of chatOptions.tools) {
    if (isAIFunction(tool) || isApprovalRequiredAIFunction(tool)) {
      tools.push({
        type: "function",
        name: tool.name,
        description: tool.description,
        inputSchema: tool.jsonSchema,
      });
    }
  }
  return tools.length > 0 ? tools : undefined;
}

function toLanguageModelToolChoice(
  chatOptions?: ChatOptions,
): LanguageModelV4ToolChoice | undefined {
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
    return { type: "tool", toolName: mode.requiredFunctionName };
  }
  return { type: "required" };
}

function buildCallOptions(
  messages: readonly ChatMessage[],
  requestOptions?: ChatRequestOptions,
): LanguageModelV4CallOptions {
  const chatOptions = requestOptions?.chatOptions;
  return {
    prompt: toLanguageModelPrompt(messages, chatOptions?.instructions),
    maxOutputTokens: chatOptions?.maxOutputTokens,
    temperature: chatOptions?.temperature,
    topP: chatOptions?.topP,
    topK: chatOptions?.topK,
    frequencyPenalty: chatOptions?.frequencyPenalty,
    presencePenalty: chatOptions?.presencePenalty,
    seed: chatOptions?.seed,
    stopSequences: chatOptions?.stopSequences ? [...chatOptions.stopSequences] : undefined,
    responseFormat:
      chatOptions?.responseFormat?.type === "json"
        ? {
            type: "json",
            schema: chatOptions.responseFormat.schema,
            name: chatOptions.responseFormat.schemaName,
            description: chatOptions.responseFormat.schemaDescription,
          }
        : chatOptions?.responseFormat?.type === "text"
          ? { type: "text" }
          : undefined,
    tools: toLanguageModelTools(chatOptions),
    toolChoice: toLanguageModelToolChoice(chatOptions),
    abortSignal: requestOptions?.signal,
  };
}

function mapFinishReason(reason: LanguageModelV4FinishReason): ChatFinishReason {
  switch (reason.unified) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "tool-calls":
      return "toolCalls";
    case "content-filter":
      return "contentFilter";
    case "error":
      return "error";
    case "interrupted":
      return "interrupted";
    default:
      return "other";
  }
}

function mapUsage(usage: LanguageModelV4Usage): UsageDetails {
  const inputTokenCount = usage.inputTokens.total;
  const outputTokenCount = usage.outputTokens.total;
  return {
    inputTokenCount,
    outputTokenCount,
    totalTokenCount:
      inputTokenCount !== undefined && outputTokenCount !== undefined
        ? inputTokenCount + outputTokenCount
        : undefined,
    cachedInputTokenCount: usage.inputTokens.cacheRead,
    reasoningTokenCount: usage.outputTokens.reasoning,
  };
}

function mapGeneratedContent(items: readonly LanguageModelV4Content[]): AIContent[] {
  const mapped: AIContent[] = [];
  const callsById = new Map<string, FunctionCallContent>();

  for (const item of items) {
    switch (item.type) {
      case "text":
        mapped.push(textContent(item.text, { rawRepresentation: item }));
        break;
      case "reasoning":
        mapped.push({
          kind: "reasoning",
          text: item.text,
          rawRepresentation: item,
        });
        break;
      case "file":
        if (item.data.type === "data") {
          mapped.push({
            kind: "data",
            mediaType: item.mediaType,
            data: item.data.data,
            rawRepresentation: item,
          });
        } else {
          mapped.push({
            kind: "uri",
            mediaType: item.mediaType,
            uri: item.data.originalUrl ?? item.data.url.toString(),
            rawRepresentation: item,
          });
        }
        break;
      case "tool-call": {
        const call = functionCallContent(
          item.toolCallId,
          item.toolName,
          parseJsonArguments(item.input),
          { rawRepresentation: item },
        );
        callsById.set(call.callId, call);
        mapped.push(call);
        break;
      }
      case "tool-result":
        mapped.push(
          functionResultContent(item.toolCallId, item.result, {
            name: item.toolName,
            isError: item.isError,
            rawRepresentation: item,
          }),
        );
        break;
      case "tool-approval-request": {
        const linkedCall =
          callsById.get(item.toolCallId) ??
          functionCallContent(item.toolCallId, "provider_tool", {});
        mapped.push({
          kind: "functionApprovalRequest",
          id: item.approvalId,
          functionCall: linkedCall,
          rawRepresentation: item,
        });
        break;
      }
      default:
        break;
    }
  }

  return mapped;
}

/**
 * Wraps any `@ai-sdk/provider` `LanguageModelV4` instance as an Agent Framework `ChatClient`.
 * Enables immediate compatibility with `@ai-sdk/openai`, `@ai-sdk/azure`, `@ai-sdk/anthropic`,
 * `@ai-sdk/google`, `@ai-sdk/amazon-bedrock`, and over 1,170 community model providers.
 */
export class LanguageModelChatClient implements ChatClient {
  public readonly model: LanguageModelV4;
  private readonly metadata: ChatClientMetadata;

  public constructor(model: LanguageModelV4) {
    this.model = model;
    this.metadata = new ChatClientMetadata({
      providerName: model.provider,
      defaultModelId: model.modelId,
    });
  }

  public async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    options?.signal?.throwIfAborted();
    const result = await this.model.doGenerate(buildCallOptions(messages, options));
    const contents = mapGeneratedContent(result.content);
    const createdAt = result.response?.timestamp?.toISOString();

    return {
      messages: [
        {
          role: "assistant",
          contents,
          messageId: result.response?.id,
          createdAt,
          rawRepresentation: result,
        },
      ],
      responseId: result.response?.id,
      modelId: result.response?.modelId ?? this.model.modelId,
      createdAt,
      finishReason: mapFinishReason(result.finishReason),
      usage: mapUsage(result.usage),
      rawRepresentation: result,
    };
  }

  public async *getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate> {
    options?.signal?.throwIfAborted();
    const { stream } = await this.model.doStream(buildCallOptions(messages, options));
    const reader = stream.getReader();

    let responseId: string | undefined;
    let modelId: string | undefined = this.model.modelId;
    let createdAt: string | undefined;
    let streamCompleted = false;
    const callsById = new Map<string, FunctionCallContent>();

    try {
      while (true) {
        const { done, value: part } = await reader.read();
        if (done) {
          streamCompleted = true;
          break;
        }

        switch (part.type) {
          case "response-metadata":
            responseId = part.id ?? responseId;
            modelId = part.modelId ?? modelId;
            createdAt = part.timestamp?.toISOString() ?? createdAt;
            break;

          case "text-delta":
            yield {
              role: "assistant",
              contents: [textContent(part.delta, { rawRepresentation: part })],
              responseId,
              modelId,
              createdAt,
              rawRepresentation: part,
            };
            break;

          case "reasoning-delta":
            yield {
              role: "assistant",
              contents: [{ kind: "reasoning", text: part.delta, rawRepresentation: part }],
              responseId,
              modelId,
              createdAt,
              rawRepresentation: part,
            };
            break;

          case "tool-call": {
            const call = functionCallContent(
              part.toolCallId,
              part.toolName,
              parseJsonArguments(part.input),
              { rawRepresentation: part },
            );
            callsById.set(call.callId, call);
            yield {
              role: "assistant",
              contents: [call],
              responseId,
              modelId,
              createdAt,
              rawRepresentation: part,
            };
            break;
          }

          case "tool-approval-request": {
            const linkedCall =
              callsById.get(part.toolCallId) ??
              functionCallContent(part.toolCallId, "provider_tool", {});
            yield {
              role: "assistant",
              contents: [
                {
                  kind: "functionApprovalRequest",
                  id: part.approvalId,
                  functionCall: linkedCall,
                  rawRepresentation: part,
                },
              ],
              responseId,
              modelId,
              createdAt,
              rawRepresentation: part,
            };
            break;
          }

          case "finish":
            yield {
              role: "assistant",
              contents: [{ kind: "usage", details: mapUsage(part.usage), rawRepresentation: part }],
              responseId,
              modelId,
              createdAt,
              finishReason: mapFinishReason(part.finishReason),
              rawRepresentation: part,
            };
            break;

          case "error":
            throw part.error instanceof Error ? part.error : new Error(String(part.error));

          default:
            break;
        }
      }
    } finally {
      if (!streamCompleted) {
        // Cancel the upstream ReadableStream when a caller breaks early out of `for await`
        // so underlying HTTP sockets and stream locks do not leak.
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
    }
  }

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined) {
      if (matchesServiceToken(serviceType, ChatClientMetadata)) {
        return this.metadata as T;
      }
      if (isInstanceOfToken(this, serviceType)) {
        return this;
      }
    }
    return undefined;
  }
}

export function asChatClient(source: LanguageModelV4): LanguageModelChatClient;
export function asChatClient(source: ChatClient): ChatClient;
export function asChatClient(source: LanguageModelV4 | ChatClient): ChatClient;
export function asChatClient(source: LanguageModelV4 | ChatClient): ChatClient {
  if (isLanguageModelV4(source)) {
    return new LanguageModelChatClient(source);
  }
  return source;
}

function fromLanguageModelPrompt(prompt: LanguageModelV4Prompt): {
  instructions?: string;
  messages: ChatMessage[];
} {
  const systemLines: string[] = [];
  const messages: ChatMessage[] = [];

  for (const item of prompt) {
    if (item.role === "system") {
      systemLines.push(item.content);
      continue;
    }
    if (item.role === "user") {
      const contents: AIContent[] = [];
      for (const part of item.content) {
        if (part.type === "text") {
          contents.push(textContent(part.text));
        }
      }
      messages.push({ role: "user", contents });
      continue;
    }
    if (item.role === "assistant") {
      const contents: AIContent[] = [];
      for (const part of item.content) {
        if (part.type === "text") {
          contents.push(textContent(part.text));
        } else if (part.type === "reasoning") {
          contents.push({ kind: "reasoning", text: part.text });
        } else if (part.type === "tool-call") {
          const args =
            typeof part.input === "object" && part.input !== null
              ? (part.input as Record<string, unknown>)
              : {};
          contents.push(functionCallContent(part.toolCallId, part.toolName, args));
        }
      }
      messages.push({ role: "assistant", contents });
      continue;
    }
    if (item.role === "tool") {
      const contents: AIContent[] = [];
      for (const part of item.content) {
        if (part.type === "tool-result") {
          const val =
            part.output.type === "text" || part.output.type === "error-text"
              ? part.output.value
              : part.output.type === "json" || part.output.type === "error-json"
                ? part.output.value
                : part.output;
          contents.push(
            functionResultContent(part.toolCallId, val, {
              name: part.toolName,
              isError: part.output.type === "error-text" || part.output.type === "error-json",
            }),
          );
        }
      }
      messages.push({ role: "tool", contents });
    }
  }

  return {
    instructions: systemLines.length > 0 ? systemLines.join("\n") : undefined,
    messages,
  };
}

function mapToV4FinishReason(reason?: ChatFinishReason): LanguageModelV4FinishReason {
  switch (reason) {
    case "length":
      return { unified: "length", raw: "length" };
    case "toolCalls":
      return { unified: "tool-calls", raw: "tool_calls" };
    case "contentFilter":
      return { unified: "content-filter", raw: "content_filter" };
    case "error":
      return { unified: "error", raw: "error" };
    case "interrupted":
      return { unified: "interrupted", raw: "interrupted" };
    case "other":
      return { unified: "other", raw: "other" };
    default:
      return { unified: "stop", raw: "stop" };
  }
}

function mapToV4Usage(usage?: UsageDetails): LanguageModelV4Usage {
  return {
    inputTokens: {
      total: usage?.inputTokenCount,
      noCache: usage?.inputTokenCount,
      cacheRead: usage?.cachedInputTokenCount,
      cacheWrite: undefined,
    },
    outputTokens: {
      total: usage?.outputTokenCount,
      text: usage?.outputTokenCount,
      reasoning: usage?.reasoningTokenCount,
    },
  };
}

/**
 * Exposes any Agent Framework `ChatClient` as a standard `@ai-sdk/provider` `LanguageModelV4`
 * so existing Vercel AI SDK UI / ecosystem consumers can call Agent Framework clients or agents directly.
 */
export function asLanguageModel(
  client: ChatClient,
  options?: { provider?: string; modelId?: string },
): LanguageModelV4 {
  const meta = client.getService(ChatClientMetadata);
  const provider = options?.provider ?? meta?.providerName ?? "agent-framework";
  const modelId = options?.modelId ?? meta?.defaultModelId ?? "agent-framework-model";

  return {
    specificationVersion: "v4",
    provider,
    modelId,
    supportedUrls: {},
    async doGenerate(callOptions) {
      const { instructions, messages } = fromLanguageModelPrompt(callOptions.prompt);
      const response = await client.getResponse(messages, {
        signal: callOptions.abortSignal,
        chatOptions: {
          instructions,
          maxOutputTokens: callOptions.maxOutputTokens,
          temperature: callOptions.temperature,
          topP: callOptions.topP,
          topK: callOptions.topK,
          frequencyPenalty: callOptions.frequencyPenalty,
          presencePenalty: callOptions.presencePenalty,
          seed: callOptions.seed,
          stopSequences: callOptions.stopSequences,
        },
      });

      const content: LanguageModelV4Content[] = [];
      for (const msg of response.messages) {
        for (const item of msg.contents) {
          if (item.kind === "text") {
            content.push({ type: "text", text: item.text });
          } else if (item.kind === "reasoning") {
            content.push({ type: "reasoning", text: item.text });
          } else if (item.kind === "functionCall") {
            content.push({
              type: "tool-call",
              toolCallId: item.callId,
              toolName: item.name,
              input: JSON.stringify(item.arguments),
            });
          }
        }
      }

      return {
        content,
        finishReason: mapToV4FinishReason(response.finishReason),
        usage: mapToV4Usage(response.usage),
        warnings: [],
      };
    },
    async doStream(callOptions) {
      const { instructions, messages } = fromLanguageModelPrompt(callOptions.prompt);
      const iterator = client
        .getStreamingResponse(messages, {
          signal: callOptions.abortSignal,
          chatOptions: {
            instructions,
            maxOutputTokens: callOptions.maxOutputTokens,
            temperature: callOptions.temperature,
          },
        })
        [Symbol.asyncIterator]();

      let textBlockOpen = false;
      const textId = "text_0";
      let lastFinish: ChatFinishReason | undefined;
      let lastUsage: UsageDetails | undefined;

      const stream = new ReadableStream({
        async pull(controller) {
          const next = await iterator.next();
          if (next.done) {
            if (textBlockOpen) {
              controller.enqueue({ type: "text-end" as const, id: textId });
              textBlockOpen = false;
            }
            controller.enqueue({
              type: "finish" as const,
              finishReason: mapToV4FinishReason(lastFinish),
              usage: mapToV4Usage(lastUsage),
            });
            controller.close();
            return;
          }

          const update = next.value;
          if (update.finishReason) {
            lastFinish = update.finishReason;
          }
          for (const item of update.contents) {
            if (item.kind === "text") {
              if (!textBlockOpen) {
                controller.enqueue({ type: "text-start" as const, id: textId });
                textBlockOpen = true;
              }
              controller.enqueue({
                type: "text-delta" as const,
                id: textId,
                delta: item.text,
              });
            } else if (item.kind === "usage") {
              lastUsage = item.details;
            }
          }
        },
        async cancel() {
          await iterator.return?.();
        },
      });

      return { stream };
    },
  };
}
