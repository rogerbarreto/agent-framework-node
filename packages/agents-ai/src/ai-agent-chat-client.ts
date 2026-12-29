import type { LanguageModelV4 } from "@ai-sdk/provider";
import {
  AIAgent,
  AIAgentMetadata,
  asChatClient as abstractionsAsChatClient,
  asChatResponse,
  asChatResponseUpdates,
  type ChatClient,
  ChatClientMetadata,
  type ChatMessage,
  type ChatRequestOptions,
  type ChatResponse,
  type ChatResponseUpdate,
  isInstanceOfToken,
  isLanguageModelV4,
  type LanguageModelChatClient,
  matchesServiceToken,
  type ServiceToken,
} from "@rogerbarreto/agents-ai-abstractions";

/**
 * Adapts any `AIAgent` as a `ChatClient`, matching `.NET` `AIAgentChatClient`.
 * Enables composing agents inside `ChatClient` pipelines or exposing an agent as a
 * `@ai-sdk/provider` `LanguageModelV4` via `asLanguageModel(agent.asChatClient())`.
 */
export class AIAgentChatClient implements ChatClient {
  public readonly agent: AIAgent;
  private readonly metadata: ChatClientMetadata;

  public constructor(agent: AIAgent) {
    this.agent = agent;
    const agentMeta = agent.getService(AIAgentMetadata);
    this.metadata = new ChatClientMetadata({
      providerName: agentMeta?.providerName ?? "agent-framework",
      defaultModelId: agent.name ?? agent.id,
    });
  }

  public async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    const response = await this.agent.run(messages, {
      chatOptions: options?.chatOptions,
      responseFormat: options?.chatOptions?.responseFormat,
      signal: options?.signal,
    });
    return asChatResponse(response);
  }

  public getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate> {
    return asChatResponseUpdates(
      this.agent.runStream(messages, {
        chatOptions: options?.chatOptions,
        responseFormat: options?.chatOptions?.responseFormat,
        signal: options?.signal,
      }),
    );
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
    return this.agent.getService(serviceType, serviceKey);
  }
}

export function asChatClient(source: AIAgent): AIAgentChatClient;
export function asChatClient(source: LanguageModelV4): LanguageModelChatClient;
export function asChatClient(source: ChatClient): ChatClient;
export function asChatClient(source: AIAgent | LanguageModelV4 | ChatClient): ChatClient {
  if (source instanceof AIAgent) {
    return new AIAgentChatClient(source);
  }
  if (isLanguageModelV4(source)) {
    return abstractionsAsChatClient(source);
  }
  return source;
}

declare module "@rogerbarreto/agents-ai-abstractions" {
  interface AIAgent {
    asChatClient(): AIAgentChatClient;
  }
}

if (!Object.hasOwn(AIAgent.prototype, "asChatClient")) {
  Object.defineProperty(AIAgent.prototype, "asChatClient", {
    value: function asChatClientMethod(this: AIAgent): AIAgentChatClient {
      return new AIAgentChatClient(this);
    },
    configurable: true,
    writable: true,
    enumerable: false,
  });
}
