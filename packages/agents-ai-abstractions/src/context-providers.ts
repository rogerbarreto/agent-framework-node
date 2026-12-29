import type { AIAgent } from "./agent.js";
import { isInstanceOfToken, type JsonValue, type ServiceToken } from "./json.js";
import {
  type ChatMessage,
  getAgentRequestMessageSourceType,
  withAgentRequestMessageSource,
} from "./messages.js";
import type { AgentSession } from "./session.js";
import type { AITool } from "./tools.js";

export interface AIContext {
  readonly instructions?: string;
  readonly messages?: readonly ChatMessage[];
  readonly tools?: readonly AITool[];
}

export interface AIContextInvokingContext {
  readonly agent: AIAgent;
  readonly session?: AgentSession;
  readonly aiContext: AIContext;
  readonly signal?: AbortSignal;
}

export interface AIContextInvokedContext {
  readonly agent: AIAgent;
  readonly session?: AgentSession;
  readonly requestMessages: readonly ChatMessage[];
  readonly responseMessages?: readonly ChatMessage[];
  readonly error?: unknown;
  readonly signal?: AbortSignal;
}

export type ChatMessageFilter = (messages: readonly ChatMessage[]) => readonly ChatMessage[];

const defaultExternalOnlyFilter: ChatMessageFilter = (messages) =>
  messages.filter((m) => getAgentRequestMessageSourceType(m) === "external");

const defaultExcludeChatHistoryFilter: ChatMessageFilter = (messages) =>
  messages.filter((m) => getAgentRequestMessageSourceType(m) !== "chatHistory");

const defaultNoopFilter: ChatMessageFilter = (messages) => messages;

export interface AIContextProviderOptions {
  readonly stateKey?: string;
  readonly provideInputMessageFilter?: ChatMessageFilter;
  readonly storeInputRequestMessageFilter?: ChatMessageFilter;
  readonly storeInputResponseMessageFilter?: ChatMessageFilter;
}

/**
 * Participates in the agent invocation lifecycle by supplying extra instructions,
 * messages, or tools before model invocation and optionally storing state afterward.
 */
export abstract class AIContextProvider {
  protected readonly provideInputMessageFilter: ChatMessageFilter;
  protected readonly storeInputRequestMessageFilter: ChatMessageFilter;
  protected readonly storeInputResponseMessageFilter: ChatMessageFilter;
  private readonly customStateKey?: string;

  protected constructor(options?: AIContextProviderOptions) {
    this.customStateKey = options?.stateKey;
    this.provideInputMessageFilter =
      options?.provideInputMessageFilter ?? defaultExternalOnlyFilter;
    this.storeInputRequestMessageFilter =
      options?.storeInputRequestMessageFilter ?? defaultExternalOnlyFilter;
    this.storeInputResponseMessageFilter =
      options?.storeInputResponseMessageFilter ?? defaultNoopFilter;
  }

  public get stateKeys(): readonly string[] {
    return [this.customStateKey ?? this.constructor.name];
  }

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && isInstanceOfToken(this, serviceType)) {
      return this;
    }
    return undefined;
  }

  public async invoking(context: AIContextInvokingContext): Promise<AIContext> {
    const inputContext = context.aiContext;
    const filteredContext: AIContextInvokingContext = {
      agent: context.agent,
      session: context.session,
      signal: context.signal,
      aiContext: {
        instructions: inputContext.instructions,
        messages: inputContext.messages
          ? this.provideInputMessageFilter(inputContext.messages)
          : undefined,
        tools: inputContext.tools,
      },
    };

    const provided = await this.provideAIContext(filteredContext);

    const mergedInstructions =
      inputContext.instructions && provided.instructions
        ? `${inputContext.instructions}\n${provided.instructions}`
        : (inputContext.instructions ?? provided.instructions);

    // Stamp provider-injected messages so downstream providers and ChatHistoryProvider know
    // they came from an AIContextProvider rather than external user input.
    const stampedMessages = provided.messages?.map((m) =>
      withAgentRequestMessageSource(m, "aiContextProvider", this.constructor.name),
    );

    const mergedMessages =
      inputContext.messages && stampedMessages
        ? [...inputContext.messages, ...stampedMessages]
        : (inputContext.messages ?? stampedMessages);

    const mergedTools =
      inputContext.tools && provided.tools
        ? [...inputContext.tools, ...provided.tools]
        : (inputContext.tools ?? provided.tools);

    return {
      instructions: mergedInstructions,
      messages: mergedMessages,
      tools: mergedTools,
    };
  }

  public async invoked(context: AIContextInvokedContext): Promise<void> {
    if (context.error !== undefined) {
      return;
    }
    await this.storeAIContext({
      ...context,
      requestMessages: this.storeInputRequestMessageFilter(context.requestMessages),
      responseMessages: context.responseMessages
        ? this.storeInputResponseMessageFilter(context.responseMessages)
        : undefined,
    });
  }

  protected async provideAIContext(_context: AIContextInvokingContext): Promise<AIContext> {
    return {};
  }

  protected async storeAIContext(_context: AIContextInvokedContext): Promise<void> {}
}

export interface MessageAIContextInvokingContext {
  readonly agent: AIAgent;
  readonly session?: AgentSession;
  readonly requestMessages: readonly ChatMessage[];
  readonly signal?: AbortSignal;
}

/**
 * Convenience `AIContextProvider` base class for providers that only inject additional
 * `ChatMessage` items without modifying instructions or tools, matching `.NET` `MessageAIContextProvider`.
 */
export abstract class MessageAIContextProvider extends AIContextProvider {
  protected constructor(options?: AIContextProviderOptions) {
    super(options);
  }

  public override invoking(context: AIContextInvokingContext): Promise<AIContext>;
  public override invoking(
    context: MessageAIContextInvokingContext,
  ): Promise<readonly ChatMessage[]>;
  public override async invoking(
    context: AIContextInvokingContext | MessageAIContextInvokingContext,
  ): Promise<AIContext | readonly ChatMessage[]> {
    if ("aiContext" in context) {
      return await super.invoking(context);
    }
    const filteredContext: MessageAIContextInvokingContext = {
      agent: context.agent,
      session: context.session,
      requestMessages: this.provideInputMessageFilter(context.requestMessages),
      signal: context.signal,
    };
    const provided = await this.provideMessages(filteredContext);
    const stamped = provided.map((m) =>
      withAgentRequestMessageSource(m, "aiContextProvider", this.constructor.name),
    );
    return [...context.requestMessages, ...stamped];
  }

  protected override async provideAIContext(context: AIContextInvokingContext): Promise<AIContext> {
    const messages = await this.provideMessages({
      agent: context.agent,
      session: context.session,
      requestMessages: context.aiContext.messages ?? [],
      signal: context.signal,
    });
    return { messages };
  }

  protected async provideMessages(
    _context: MessageAIContextInvokingContext,
  ): Promise<readonly ChatMessage[]> {
    return [];
  }
}

export interface ChatHistoryInvokingContext {
  readonly agent: AIAgent;
  readonly session?: AgentSession;
  readonly requestMessages: readonly ChatMessage[];
  readonly signal?: AbortSignal;
}

export interface ChatHistoryInvokedContext {
  readonly agent: AIAgent;
  readonly session?: AgentSession;
  readonly requestMessages: readonly ChatMessage[];
  readonly responseMessages?: readonly ChatMessage[];
  readonly error?: unknown;
  readonly signal?: AbortSignal;
}

export interface ChatHistoryProviderOptions {
  readonly stateKey?: string;
  readonly provideOutputMessageFilter?: ChatMessageFilter;
  readonly storeInputRequestMessageFilter?: ChatMessageFilter;
  readonly storeInputResponseMessageFilter?: ChatMessageFilter;
}

/**
 * Loads prior chronological conversation messages before an agent turn and stores newly
 * produced request and response messages after the turn succeeds.
 */
export abstract class ChatHistoryProvider {
  private readonly customStateKey?: string;
  private readonly provideOutputMessageFilter?: ChatMessageFilter;
  private readonly storeInputRequestMessageFilter: ChatMessageFilter;
  private readonly storeInputResponseMessageFilter: ChatMessageFilter;

  protected constructor(options?: ChatHistoryProviderOptions) {
    this.customStateKey = options?.stateKey;
    this.provideOutputMessageFilter = options?.provideOutputMessageFilter;
    this.storeInputRequestMessageFilter =
      options?.storeInputRequestMessageFilter ?? defaultExcludeChatHistoryFilter;
    this.storeInputResponseMessageFilter =
      options?.storeInputResponseMessageFilter ?? defaultNoopFilter;
  }

  public get stateKeys(): readonly string[] {
    return [this.customStateKey ?? this.constructor.name];
  }

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && isInstanceOfToken(this, serviceType)) {
      return this;
    }
    return undefined;
  }

  public async invoking(context: ChatHistoryInvokingContext): Promise<readonly ChatMessage[]> {
    let history = await this.provideChatHistory(context);
    if (this.provideOutputMessageFilter) {
      history = this.provideOutputMessageFilter(history);
    }

    // Stamp retrieved history messages with 'chatHistory' so `invoked` does not append
    // already-stored messages a second time at the end of the turn.
    const stampedHistory = history.map((m) =>
      withAgentRequestMessageSource(m, "chatHistory", this.constructor.name),
    );
    return [...stampedHistory, ...context.requestMessages];
  }

  public async invoked(context: ChatHistoryInvokedContext): Promise<void> {
    if (context.error !== undefined) {
      return;
    }
    const filteredRequests = this.storeInputRequestMessageFilter(context.requestMessages);
    const filteredResponses = context.responseMessages
      ? this.storeInputResponseMessageFilter(context.responseMessages)
      : [];
    await this.storeChatHistory({
      ...context,
      requestMessages: filteredRequests,
      responseMessages: filteredResponses,
    });
  }

  protected async provideChatHistory(
    _context: ChatHistoryInvokingContext,
  ): Promise<readonly ChatMessage[]> {
    return [];
  }

  protected async storeChatHistory(_context: ChatHistoryInvokedContext): Promise<void> {}
}

export interface ChatReducer {
  reduce(
    messages: readonly ChatMessage[],
    options?: { signal?: AbortSignal },
  ): Promise<readonly ChatMessage[]> | readonly ChatMessage[];
}

export type ChatReducerTriggerEvent = "afterMessageAdded" | "beforeMessagesRetrieval";

export interface InMemoryChatHistoryProviderOptions extends ChatHistoryProviderOptions {
  readonly maxMessages?: number;
  readonly chatReducer?: ChatReducer;
  readonly reducerTriggerEvent?: ChatReducerTriggerEvent;
  readonly stateInitializer?: (session?: AgentSession) => ChatMessage[];
}

/**
 * Default in-memory chat history provider that persists messages inside `session.stateBag`
 * so sessions remain serializable and isolated across concurrent conversations.
 */
export class InMemoryChatHistoryProvider extends ChatHistoryProvider {
  public readonly chatReducer?: ChatReducer;
  public readonly reducerTriggerEvent: ChatReducerTriggerEvent;

  private readonly maxMessages?: number;
  private readonly storageKey: string;
  private readonly stateInitializer?: (session?: AgentSession) => ChatMessage[];

  public constructor(options?: InMemoryChatHistoryProviderOptions) {
    super(options);
    this.maxMessages = options?.maxMessages;
    this.chatReducer = options?.chatReducer;
    this.reducerTriggerEvent = options?.reducerTriggerEvent ?? "afterMessageAdded";
    this.stateInitializer = options?.stateInitializer;
    this.storageKey = this.stateKeys[0] ?? "InMemoryChatHistoryProvider";
  }

  public getMessages(session?: AgentSession): ChatMessage[] {
    if (!session) {
      return [];
    }
    const stored = session.stateBag.getValue(this.storageKey);
    if (Array.isArray(stored)) {
      return stored as unknown as ChatMessage[];
    }
    if (this.stateInitializer) {
      const initialized = [...this.stateInitializer(session)];
      session.stateBag.setValue(this.storageKey, initialized as unknown as JsonValue);
      return initialized;
    }
    return [];
  }

  public setMessages(session: AgentSession | undefined, messages: readonly ChatMessage[]): void {
    if (!session) {
      return;
    }
    session.stateBag.setValue(this.storageKey, [...messages] as unknown as JsonValue);
  }

  protected override async provideChatHistory(
    context: ChatHistoryInvokingContext,
  ): Promise<readonly ChatMessage[]> {
    const current = this.getMessages(context.session);
    if (this.chatReducer && this.reducerTriggerEvent === "beforeMessagesRetrieval") {
      return await this.chatReducer.reduce(current, { signal: context.signal });
    }
    return current;
  }

  protected override async storeChatHistory(context: ChatHistoryInvokedContext): Promise<void> {
    if (!context.session) {
      return;
    }
    const existing = this.getMessages(context.session);
    let combined: readonly ChatMessage[] = [
      ...existing,
      ...context.requestMessages,
      ...(context.responseMessages ?? []),
    ];

    if (this.chatReducer && this.reducerTriggerEvent === "afterMessageAdded") {
      combined = await this.chatReducer.reduce(combined, { signal: context.signal });
    }

    const bounded =
      this.maxMessages !== undefined && combined.length > this.maxMessages
        ? combined.slice(combined.length - this.maxMessages)
        : combined;

    this.setMessages(context.session, bounded);
  }
}
