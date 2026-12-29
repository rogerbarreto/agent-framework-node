import {
  type AgentResponse,
  type ChatClient,
  ChatClientAgent,
  type ChatClientAgentOptions,
} from "@rogerbarreto/agents-ai";
import OpenAI, { type ClientOptions as OpenAIClientOptions } from "openai";
import type { ChatCompletion } from "openai/resources/chat/completions/completions.js";
import type { Response as OpenAIResponse } from "openai/resources/responses/responses.js";
import {
  OpenAIChatCompletionsClient,
  type OpenAIChatCompletionsLike,
} from "./chat-completions-client.js";
import {
  OpenAIResponsesChatClient,
  type OpenAIResponsesClientOptions,
  type OpenAIResponsesLike,
} from "./responses-client.js";

export type OpenAIAgentApiMode = "chatCompletions" | "responses";

export interface OpenAIAgentOptions extends ChatClientAgentOptions {
  readonly model?: string;
  readonly api?: OpenAIAgentApiMode;
  readonly disableStoredOutput?: boolean;
  readonly disableReasoningEncryptedContent?: boolean;
  readonly clientFactory?: (innerClient: ChatClient) => ChatClient;
}

export interface CreateOpenAIAgentOptions extends OpenAIAgentOptions {
  readonly model: string;
  readonly apiKey?: string;
  readonly baseURL?: string;
  readonly clientOptions?: OpenAIClientOptions;
}

export function asOpenAIChatClient(
  client: OpenAI | OpenAIChatCompletionsLike,
  model?: string,
): OpenAIChatCompletionsClient {
  return new OpenAIChatCompletionsClient(client, model);
}

export function asOpenAIResponsesChatClient(
  client: OpenAI | OpenAIResponsesLike,
  options?: OpenAIResponsesClientOptions,
): OpenAIResponsesChatClient {
  return new OpenAIResponsesChatClient(client, options);
}

/**
 * Wraps an `OpenAI` client instance as a `ChatClientAgent`, matching `.NET`
 * `OpenAIChatClientExtensions.AsAIAgent` and `OpenAIResponseClientExtensions.AsAIAgent`.
 */
export function asAIAgent(
  client: OpenAI | (OpenAIChatCompletionsLike & Partial<OpenAIResponsesLike>),
  options?: OpenAIAgentOptions,
): ChatClientAgent {
  const mode = options?.api ?? "chatCompletions";
  let chatClient: ChatClient;

  if (mode === "responses") {
    if (!("responses" in client) || !client.responses) {
      throw new TypeError("Supplied OpenAI client does not expose a 'responses' resource.");
    }
    chatClient = new OpenAIResponsesChatClient(client as OpenAIResponsesLike, {
      defaultModelId: options?.model,
      disableStoredOutput: options?.disableStoredOutput,
      disableReasoningEncryptedContent: options?.disableReasoningEncryptedContent,
    });
  } else {
    chatClient = new OpenAIChatCompletionsClient(client, options?.model);
  }

  if (options?.clientFactory) {
    chatClient = options.clientFactory(chatClient);
  }

  return new ChatClientAgent(chatClient, options);
}

export function asResponsesAIAgent(
  client: OpenAI | OpenAIResponsesLike,
  options?: Omit<OpenAIAgentOptions, "api">,
): ChatClientAgent {
  let chatClient: ChatClient = new OpenAIResponsesChatClient(client, {
    defaultModelId: options?.model,
    disableStoredOutput: options?.disableStoredOutput,
    disableReasoningEncryptedContent: options?.disableReasoningEncryptedContent,
  });

  if (options?.clientFactory) {
    chatClient = options.clientFactory(chatClient);
  }

  return new ChatClientAgent(chatClient, options);
}

/**
 * Simplest one-step factory for creating an OpenAI-backed `ChatClientAgent`.
 * Reads `OPENAI_API_KEY` and `OPENAI_BASE_URL` automatically when not passed explicitly.
 */
export function createOpenAIAgent(options: CreateOpenAIAgentOptions): ChatClientAgent {
  const client = new OpenAI({
    ...options.clientOptions,
    ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
    ...(options.baseURL !== undefined ? { baseURL: options.baseURL } : {}),
  });
  return asAIAgent(client, options);
}

/**
 * Extracts the underlying native `OpenAI.ChatCompletion` from an `AgentResponse`,
 * matching `.NET` `AgentResponseExtensions.AsOpenAIChatCompletion`.
 */
export function asOpenAIChatCompletion(response: AgentResponse): ChatCompletion {
  const raw = response.rawRepresentation as { rawRepresentation?: unknown } | undefined;
  const candidate = (raw && "choices" in raw ? raw : raw?.rawRepresentation) as
    | Partial<ChatCompletion>
    | undefined;

  if (candidate && Array.isArray(candidate.choices) && typeof candidate.id === "string") {
    return candidate as ChatCompletion;
  }
  throw new TypeError("AgentResponse does not carry an OpenAI ChatCompletion representation.");
}

/**
 * Extracts the underlying native `OpenAI.Responses.Response` from an `AgentResponse`,
 * matching `.NET` `AgentResponseExtensions.AsOpenAIResponse`.
 */
export function asOpenAIResponse(response: AgentResponse): OpenAIResponse {
  const raw = response.rawRepresentation as { rawRepresentation?: unknown } | undefined;
  const candidate = (raw && "output" in raw ? raw : raw?.rawRepresentation) as
    | Partial<OpenAIResponse>
    | undefined;

  if (candidate && Array.isArray(candidate.output) && typeof candidate.id === "string") {
    return candidate as OpenAIResponse;
  }
  throw new TypeError("AgentResponse does not carry an OpenAI Response representation.");
}
