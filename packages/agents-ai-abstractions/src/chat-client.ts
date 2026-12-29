import type { JSONSchema7 } from "@ai-sdk/provider";
import type { AIContent, UsageDetails } from "./contents.js";
import { isInstanceOfToken, type ServiceToken } from "./json.js";
import type { ChatMessage, ChatRole } from "./messages.js";
import type { AITool } from "./tools.js";

export type ChatFinishReason =
  "stop" | "length" | "toolCalls" | "contentFilter" | "error" | "interrupted" | "other";

export type ChatToolMode =
  | { readonly mode: "auto" }
  | { readonly mode: "none" }
  | { readonly mode: "required"; readonly requiredFunctionName?: string };

export type ChatResponseFormat =
  | { readonly type: "text" }
  | {
      readonly type: "json";
      readonly schema?: JSONSchema7;
      readonly schemaName?: string;
      readonly schemaDescription?: string;
    };

export interface ChatOptions {
  readonly conversationId?: string;
  readonly instructions?: string;
  readonly modelId?: string;
  readonly temperature?: number;
  readonly maxOutputTokens?: number;
  readonly topP?: number;
  readonly topK?: number;
  readonly frequencyPenalty?: number;
  readonly presencePenalty?: number;
  readonly seed?: number;
  readonly stopSequences?: readonly string[];
  readonly responseFormat?: ChatResponseFormat;
  readonly tools?: readonly AITool[];
  readonly toolMode?: ChatToolMode;
  readonly allowMultipleToolCalls?: boolean;
  readonly additionalProperties?: Record<string, unknown>;
}

export interface ChatRequestOptions {
  readonly chatOptions?: ChatOptions;
  readonly signal?: AbortSignal;
}

export interface ChatResponse {
  readonly messages: readonly ChatMessage[];
  readonly responseId?: string;
  readonly conversationId?: string;
  readonly modelId?: string;
  readonly createdAt?: string;
  readonly finishReason?: ChatFinishReason;
  readonly usage?: UsageDetails;
  readonly rawRepresentation?: unknown;
  readonly additionalProperties?: Record<string, unknown>;
}

export interface ChatResponseUpdate {
  readonly role?: ChatRole;
  readonly contents: readonly AIContent[];
  readonly authorName?: string;
  readonly responseId?: string;
  readonly messageId?: string;
  readonly conversationId?: string;
  readonly modelId?: string;
  readonly createdAt?: string;
  readonly finishReason?: ChatFinishReason;
  readonly rawRepresentation?: unknown;
  readonly additionalProperties?: Record<string, unknown>;
}

export class ChatClientMetadata {
  public readonly providerName?: string;
  public readonly providerUri?: string;
  public readonly defaultModelId?: string;

  public constructor(options?: {
    providerName?: string;
    providerUri?: string;
    defaultModelId?: string;
  }) {
    this.providerName = options?.providerName;
    this.providerUri = options?.providerUri;
    this.defaultModelId = options?.defaultModelId;
  }
}

export interface ChatClient {
  getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse>;

  getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate>;

  getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined;
}

export abstract class DelegatingChatClient implements ChatClient {
  public readonly innerClient: ChatClient;

  protected constructor(innerClient: ChatClient) {
    this.innerClient = innerClient;
  }

  public getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    return this.innerClient.getResponse(messages, options);
  }

  public getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate> {
    return this.innerClient.getStreamingResponse(messages, options);
  }

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && isInstanceOfToken(this, serviceType)) {
      return this;
    }
    return this.innerClient.getService(serviceType, serviceKey);
  }
}

export type ChatClientMiddleware = (innerClient: ChatClient) => ChatClient;

export class ChatClientBuilder {
  private readonly innerClient: ChatClient;
  private readonly middlewares: ChatClientMiddleware[] = [];

  public constructor(innerClient: ChatClient) {
    this.innerClient = innerClient;
  }

  public use(middleware: ChatClientMiddleware): this {
    this.middlewares.push(middleware);
    return this;
  }

  public build(): ChatClient {
    let current = this.innerClient;
    // Apply outermost-first registration order so the first registered middleware wraps the rest,
    // matching Microsoft.Extensions.AI.ChatClientBuilder.Build semantics.
    for (let i = this.middlewares.length - 1; i >= 0; i--) {
      const middleware = this.middlewares[i];
      if (middleware) {
        current = middleware(current);
      }
    }
    return current;
  }
}

export function asBuilder(innerClient: ChatClient): ChatClientBuilder {
  return new ChatClientBuilder(innerClient);
}
