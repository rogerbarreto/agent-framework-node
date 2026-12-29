import type { LanguageModelV4 } from "@ai-sdk/provider";
import {
  AgentResponse,
  type AgentResponseUpdate,
  type AgentRunOptions,
  AgentSession,
  AgentSessionStateBag,
  AIAgent,
  AIAgentMetadata,
  type AIContent,
  type AIContext,
  type AIContextProvider,
  type AITool,
  asChatClient as abstractionsAsChatClient,
  type ChatClient,
  ChatClientMetadata,
  type ChatHistoryProvider,
  type ChatMessage,
  type ChatOptions,
  CoreFeatureIndex,
  getMessageText,
  InMemoryChatHistoryProvider,
  isLanguageModelV4,
  type JsonObject,
  markFeatureUsed,
  matchesServiceToken,
  type ServiceToken,
  textContent,
} from "@rogerbarreto/agents-ai-abstractions";
import {
  ApprovalNotRequiredFunctionBypassingChatClient,
  ApprovalResponseBindingChatClient,
} from "./chat-client/approval-decorators.js";
import { FunctionInvokingChatClient } from "./function-invoking-chat-client.js";

export const PARTIAL_RESPONSE_MESSAGE_MARKER_KEY = "agent_framework.partial_response_message";

export class ChatClientAgentSession extends AgentSession {
  public conversationId?: string;

  public constructor(init?: { conversationId?: string; stateBag?: AgentSessionStateBag }) {
    super(init?.stateBag);
    this.conversationId = init?.conversationId;
  }
}

export interface ChatClientAgentOptions {
  readonly id?: string;
  readonly name?: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly tools?: readonly AITool[];
  readonly chatOptions?: ChatOptions;
  readonly chatHistoryProvider?: ChatHistoryProvider;
  readonly aiContextProviders?: readonly AIContextProvider[];
  readonly useProvidedChatClientAsIs?: boolean;
  readonly disableApprovalResponseBinding?: boolean;
  readonly disableApprovalNotRequiredFunctionBypassing?: boolean;
  readonly allowConcurrentInvocation?: boolean;
  readonly persistPartialMessagesOnCancellation?: boolean;
  readonly maximumIterationsPerRequest?: number;
}

export interface ChatClientAgentRunOptions extends AgentRunOptions {
  readonly persistPartialMessagesOnCancellation?: boolean;
}

function validateUniqueProviderStateKeys(
  chatHistoryProvider: ChatHistoryProvider,
  aiContextProviders: readonly AIContextProvider[],
): void {
  const seen = new Set<string>();
  for (const key of chatHistoryProvider.stateKeys) {
    if (seen.has(key)) {
      throw new Error(
        `Duplicate session state key '${key}' detected on ChatHistoryProvider '${chatHistoryProvider.constructor.name}'.`,
      );
    }
    seen.add(key);
  }
  for (const provider of aiContextProviders) {
    for (const key of provider.stateKeys) {
      if (seen.has(key)) {
        throw new Error(
          `Duplicate session state key '${key}' detected on AIContextProvider '${provider.constructor.name}'. Configure unique stateKey values so providers do not overwrite each other in AgentSession.stateBag.`,
        );
      }
      seen.add(key);
    }
  }
}

/**
 * Core `AIAgent` implementation backed by a `ChatClient` or any `@ai-sdk/provider`
 * `LanguageModelV4`, matching `.NET` `Microsoft.Agents.AI.ChatClientAgent`.
 */
export class ChatClientAgent extends AIAgent {
  public readonly chatClient: ChatClient;
  public readonly chatHistoryProvider: ChatHistoryProvider;
  public readonly aiContextProviders: readonly AIContextProvider[];

  private readonly customId?: string;
  private readonly agentName?: string;
  private readonly agentDescription?: string;
  private readonly baseChatOptions?: ChatOptions;
  private readonly persistPartialByDefault: boolean;
  private readonly metadata: AIAgentMetadata;

  public constructor(
    clientOrModel: ChatClient | LanguageModelV4,
    options?: ChatClientAgentOptions,
  ) {
    super();

    const resolvedClient: ChatClient = isLanguageModelV4(clientOrModel)
      ? abstractionsAsChatClient(clientOrModel)
      : clientOrModel;

    this.customId = options?.id;
    this.agentName = options?.name;
    this.agentDescription = options?.description;
    this.persistPartialByDefault = options?.persistPartialMessagesOnCancellation ?? false;

    const mergedBaseInstructions = options?.instructions ?? options?.chatOptions?.instructions;
    const mergedBaseTools = options?.tools ?? options?.chatOptions?.tools;
    this.baseChatOptions =
      options?.chatOptions || mergedBaseInstructions || mergedBaseTools
        ? {
            ...options?.chatOptions,
            instructions: mergedBaseInstructions,
            tools: mergedBaseTools,
          }
        : undefined;

    this.chatHistoryProvider = options?.chatHistoryProvider ?? new InMemoryChatHistoryProvider();
    this.aiContextProviders = options?.aiContextProviders ? [...options.aiContextProviders] : [];

    validateUniqueProviderStateKeys(this.chatHistoryProvider, this.aiContextProviders);

    if (options?.useProvidedChatClientAsIs === true) {
      this.chatClient = resolvedClient;
    } else {
      const existingLoop = resolvedClient.getService(FunctionInvokingChatClient);
      let stack: ChatClient =
        existingLoop !== undefined
          ? resolvedClient
          : new FunctionInvokingChatClient(resolvedClient, {
              maximumIterationsPerRequest: options?.maximumIterationsPerRequest,
              allowConcurrentInvocation: options?.allowConcurrentInvocation,
            });

      if (options?.disableApprovalNotRequiredFunctionBypassing !== true) {
        stack = new ApprovalNotRequiredFunctionBypassingChatClient(stack);
      }
      if (options?.disableApprovalResponseBinding !== true) {
        stack = new ApprovalResponseBindingChatClient(stack);
      }
      this.chatClient = stack;
    }

    const clientMeta = resolvedClient.getService(ChatClientMetadata);
    this.metadata = new AIAgentMetadata(clientMeta?.providerName);
  }

  protected override get idCore(): string | undefined {
    return this.customId;
  }

  public override get name(): string | undefined {
    return this.agentName;
  }

  public override get description(): string | undefined {
    return this.agentDescription;
  }

  public override getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && matchesServiceToken(serviceType, AIAgentMetadata)) {
      return this.metadata as T;
    }
    return (
      super.getService(serviceType, serviceKey) ??
      this.chatClient.getService(serviceType, serviceKey)
    );
  }

  public override createSession(options?: {
    signal?: AbortSignal;
  }): Promise<ChatClientAgentSession> {
    return this.createSessionCore(options);
  }

  protected override async createSessionCore(_options?: {
    signal?: AbortSignal;
  }): Promise<ChatClientAgentSession> {
    return new ChatClientAgentSession();
  }

  protected override async serializeSessionCore(session: AgentSession): Promise<JsonObject> {
    if (!(session instanceof ChatClientAgentSession)) {
      throw new TypeError("Unsupported session type passed to ChatClientAgent.serializeSession.");
    }
    return {
      ...(session.conversationId !== undefined ? { conversationId: session.conversationId } : {}),
      stateBag: session.stateBag.toJSON(),
    };
  }

  public override deserializeSession(
    serializedState: JsonObject,
    options?: { signal?: AbortSignal },
  ): Promise<ChatClientAgentSession> {
    return this.deserializeSessionCore(serializedState, options);
  }

  protected override async deserializeSessionCore(
    serializedState: JsonObject,
    _options?: { signal?: AbortSignal },
  ): Promise<ChatClientAgentSession> {
    const conversationId =
      typeof serializedState.conversationId === "string"
        ? serializedState.conversationId
        : undefined;
    const stateBag = AgentSessionStateBag.fromJSON(serializedState.stateBag);
    return new ChatClientAgentSession({ conversationId, stateBag });
  }

  private async prepareInvocation(
    requestMessages: readonly ChatMessage[],
    options?: ChatClientAgentRunOptions,
  ): Promise<{
    session?: ChatClientAgentSession;
    preparedMessages: readonly ChatMessage[];
    effectiveChatOptions: ChatOptions;
  }> {
    const rawSession = options?.session;
    if (rawSession !== undefined && !(rawSession instanceof ChatClientAgentSession)) {
      throw new TypeError("Session must be created by ChatClientAgent.");
    }
    const session = rawSession as ChatClientAgentSession | undefined;
    const conversationId = options?.chatOptions?.conversationId ?? session?.conversationId;

    // Only load local chat history when the backing service is not managing conversation history server-side.
    let messagesWithHistory: readonly ChatMessage[] = requestMessages;
    if (session && conversationId === undefined) {
      if (this.chatHistoryProvider instanceof InMemoryChatHistoryProvider) {
        markFeatureUsed(CoreFeatureIndex.InMemoryChatHistoryProvider);
      }
      messagesWithHistory = await this.chatHistoryProvider.invoking({
        agent: this,
        session,
        requestMessages,
        signal: options?.signal,
      });
    }

    const baseInstructions =
      options?.chatOptions?.instructions ?? this.baseChatOptions?.instructions;
    const combinedTools = [
      ...(this.baseChatOptions?.tools ?? []),
      ...(options?.chatOptions?.tools ?? []),
    ];

    let aiContext: AIContext = {
      instructions: baseInstructions,
      messages: messagesWithHistory,
      tools: combinedTools.length > 0 ? combinedTools : undefined,
    };

    if (this.aiContextProviders.length > 0) {
      markFeatureUsed(CoreFeatureIndex.AIContextProvider);
      for (const provider of this.aiContextProviders) {
        aiContext = await provider.invoking({
          agent: this,
          session,
          aiContext,
          signal: options?.signal,
        });
      }
    }

    const effectiveResponseFormat =
      options?.responseFormat ??
      options?.chatOptions?.responseFormat ??
      this.baseChatOptions?.responseFormat;

    const effectiveChatOptions: ChatOptions = {
      ...this.baseChatOptions,
      ...options?.chatOptions,
      conversationId,
      instructions: aiContext.instructions,
      tools: aiContext.tools,
      ...(effectiveResponseFormat ? { responseFormat: effectiveResponseFormat } : {}),
    };

    return {
      session,
      preparedMessages: aiContext.messages ?? messagesWithHistory,
      effectiveChatOptions,
    };
  }

  private async finalizeInvocation(params: {
    session?: ChatClientAgentSession;
    requestMessages: readonly ChatMessage[];
    responseMessages?: readonly ChatMessage[];
    serviceConversationId?: string;
    error?: unknown;
    signal?: AbortSignal;
  }): Promise<void> {
    const { session, requestMessages, responseMessages, serviceConversationId, error, signal } =
      params;

    if (session && serviceConversationId !== undefined) {
      session.conversationId = serviceConversationId;
    }

    // Persist locally only when history is not owned by a remote conversation ID.
    if (session && session.conversationId === undefined) {
      await this.chatHistoryProvider.invoked({
        agent: this,
        session,
        requestMessages,
        responseMessages,
        error,
        signal,
      });
    }

    for (const provider of this.aiContextProviders) {
      await provider.invoked({
        agent: this,
        session,
        requestMessages,
        responseMessages,
        error,
        signal,
      });
    }
  }

  protected override async runCore(
    messages: readonly ChatMessage[],
    options?: ChatClientAgentRunOptions,
  ): Promise<AgentResponse> {
    markFeatureUsed(CoreFeatureIndex.ChatClientAgent);

    const { session, preparedMessages, effectiveChatOptions } = await this.prepareInvocation(
      messages,
      options,
    );

    try {
      const chatResponse = await this.chatClient.getResponse(preparedMessages, {
        chatOptions: effectiveChatOptions,
        signal: options?.signal,
      });

      const stampedMessages = this.agentName
        ? chatResponse.messages.map((m) =>
            m.authorName === undefined ? { ...m, authorName: this.agentName } : m,
          )
        : chatResponse.messages;

      await this.finalizeInvocation({
        session,
        requestMessages: messages,
        responseMessages: stampedMessages,
        serviceConversationId: chatResponse.conversationId,
        signal: options?.signal,
      });

      return new AgentResponse({
        messages: stampedMessages,
        agentId: this.id,
        responseId: chatResponse.responseId,
        createdAt: chatResponse.createdAt,
        finishReason: chatResponse.finishReason,
        usage: chatResponse.usage,
        rawRepresentation: chatResponse,
        additionalProperties: chatResponse.additionalProperties,
      });
    } catch (error) {
      await this.finalizeInvocation({
        session,
        requestMessages: messages,
        error,
        signal: options?.signal,
      });
      throw error;
    }
  }

  protected override async *runCoreStreaming(
    messages: readonly ChatMessage[],
    options?: ChatClientAgentRunOptions,
  ): AsyncIterable<AgentResponseUpdate> {
    markFeatureUsed(CoreFeatureIndex.ChatClientAgent);

    const { session, preparedMessages, effectiveChatOptions } = await this.prepareInvocation(
      messages,
      options,
    );

    const persistPartial =
      options?.persistPartialMessagesOnCancellation ?? this.persistPartialByDefault;

    let accumulatedText = "";
    const nonTextContents: AIContent[] = [];
    let serviceConversationId: string | undefined;

    try {
      for await (const update of this.chatClient.getStreamingResponse(preparedMessages, {
        chatOptions: effectiveChatOptions,
        signal: options?.signal,
      })) {
        if (update.conversationId !== undefined) {
          serviceConversationId = update.conversationId;
        }

        let deltaText = "";
        for (const content of update.contents) {
          if (content.kind === "text") {
            deltaText += content.text;
            accumulatedText += content.text;
          } else if (content.kind !== "usage") {
            nonTextContents.push(content);
          }
        }

        yield {
          role: update.role ?? "assistant",
          contents: update.contents,
          text: deltaText,
          authorName: update.authorName ?? this.agentName,
          agentId: this.id,
          responseId: update.responseId,
          messageId: update.messageId,
          createdAt: update.createdAt,
          rawRepresentation: update.rawRepresentation,
          additionalProperties: update.additionalProperties,
        };
      }

      const assembledContents: AIContent[] = [
        ...(accumulatedText.length > 0 ? [textContent(accumulatedText)] : []),
        ...nonTextContents,
      ];
      const responseMessages: ChatMessage[] =
        assembledContents.length > 0
          ? [
              {
                role: "assistant",
                contents: assembledContents,
                authorName: this.agentName,
              },
            ]
          : [];

      await this.finalizeInvocation({
        session,
        requestMessages: messages,
        responseMessages,
        serviceConversationId,
        signal: options?.signal,
      });
    } catch (error) {
      const isCancelled = options?.signal?.aborted === true;
      if (
        isCancelled &&
        persistPartial &&
        (accumulatedText.length > 0 || nonTextContents.length > 0)
      ) {
        const partialMessage: ChatMessage = {
          role: "assistant",
          contents: [
            ...(accumulatedText.length > 0 ? [textContent(accumulatedText)] : []),
            ...nonTextContents,
          ],
          authorName: this.agentName,
          additionalProperties: {
            [PARTIAL_RESPONSE_MESSAGE_MARKER_KEY]: true,
          },
        };
        await this.finalizeInvocation({
          session,
          requestMessages: messages,
          responseMessages: [partialMessage],
          serviceConversationId,
        });
      } else {
        await this.finalizeInvocation({
          session,
          requestMessages: messages,
          error,
          serviceConversationId,
        });
      }
      throw error;
    }
  }
}

export function asAIAgent(
  clientOrModel: ChatClient | LanguageModelV4,
  options?: ChatClientAgentOptions,
): ChatClientAgent {
  return new ChatClientAgent(clientOrModel, options);
}

export function getResponseMessageText(message: ChatMessage): string {
  return getMessageText(message);
}
