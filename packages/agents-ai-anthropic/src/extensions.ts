import Anthropic, { type ClientOptions as AnthropicClientOptions } from "@anthropic-ai/sdk";
import type { Message as AnthropicMessage } from "@anthropic-ai/sdk/resources/messages/messages.js";
import {
  type AgentResponse,
  type ChatClient,
  ChatClientAgent,
  type ChatClientAgentOptions,
} from "@rogerbarreto/agents-ai";
import {
  AnthropicBetaChatClient,
  type AnthropicBetaMessagesLike,
  AnthropicChatClient,
  type AnthropicMessagesLike,
} from "./anthropic-chat-client.js";

export interface AnthropicAgentOptions extends ChatClientAgentOptions {
  readonly model?: string;
  readonly defaultMaxTokens?: number;
  readonly clientFactory?: (innerClient: ChatClient) => ChatClient;
}

export interface AnthropicBetaAgentOptions extends AnthropicAgentOptions {
  readonly betas?: readonly string[];
}

export interface CreateAnthropicAgentOptions extends AnthropicAgentOptions {
  readonly model: string;
  readonly apiKey?: string;
  readonly baseURL?: string;
  readonly clientOptions?: AnthropicClientOptions;
}

export function asAnthropicChatClient(
  client: Anthropic | AnthropicMessagesLike,
  options?: { defaultModelId?: string; defaultMaxTokens?: number },
): AnthropicChatClient {
  return new AnthropicChatClient(client, options);
}

export function asAnthropicBetaChatClient(
  betaService: Anthropic["beta"] | AnthropicBetaMessagesLike,
  options?: { defaultModelId?: string; defaultMaxTokens?: number; betas?: readonly string[] },
): AnthropicBetaChatClient {
  return new AnthropicBetaChatClient(betaService, options);
}

/**
 * Wraps an `Anthropic` client instance as a `ChatClientAgent`, matching `.NET`
 * `AnthropicClientExtensions.AsAIAgent`.
 */
export function asAIAgent(
  client: Anthropic | AnthropicMessagesLike,
  options?: AnthropicAgentOptions,
): ChatClientAgent {
  let chatClient: ChatClient = new AnthropicChatClient(client, {
    defaultModelId: options?.model,
    defaultMaxTokens: options?.defaultMaxTokens,
  });

  if (options?.clientFactory) {
    chatClient = options.clientFactory(chatClient);
  }

  return new ChatClientAgent(chatClient, options);
}

/**
 * Wraps `anthropic.beta` as a `ChatClientAgent`, matching `.NET`
 * `AnthropicBetaServiceExtensions.AsAIAgent`.
 */
export function asBetaAIAgent(
  betaOrClient: Anthropic | Anthropic["beta"] | AnthropicBetaMessagesLike,
  options?: AnthropicBetaAgentOptions,
): ChatClientAgent {
  const betaService: AnthropicBetaMessagesLike =
    "beta" in betaOrClient && typeof betaOrClient.beta === "object" && betaOrClient.beta !== null
      ? (betaOrClient.beta as AnthropicBetaMessagesLike)
      : (betaOrClient as AnthropicBetaMessagesLike);

  let chatClient: ChatClient = new AnthropicBetaChatClient(betaService, {
    defaultModelId: options?.model,
    defaultMaxTokens: options?.defaultMaxTokens,
    betas: options?.betas,
  });

  if (options?.clientFactory) {
    chatClient = options.clientFactory(chatClient);
  }

  return new ChatClientAgent(chatClient, options);
}

/**
 * Simplest one-step factory for creating an Anthropic Claude `ChatClientAgent`.
 * Reads `ANTHROPIC_API_KEY` automatically when not passed explicitly.
 */
export function createAnthropicAgent(options: CreateAnthropicAgentOptions): ChatClientAgent {
  const client = new Anthropic({
    ...options.clientOptions,
    ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
    ...(options.baseURL !== undefined ? { baseURL: options.baseURL } : {}),
  });
  return asAIAgent(client, options);
}

export function asAnthropicMessage(response: AgentResponse): AnthropicMessage {
  const raw = response.rawRepresentation as { rawRepresentation?: unknown } | undefined;
  const candidate = (
    raw && "content" in raw && "stop_reason" in raw ? raw : raw?.rawRepresentation
  ) as Partial<AnthropicMessage> | undefined;

  if (candidate && Array.isArray(candidate.content) && typeof candidate.id === "string") {
    return candidate as AnthropicMessage;
  }
  throw new TypeError("AgentResponse does not carry an Anthropic Message representation.");
}
