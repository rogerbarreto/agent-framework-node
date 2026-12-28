import type { AIAgent } from "./agent.js";
import type { JsonValue } from "./json.js";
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

export interface InMemoryChatHistoryProviderOptions extends ChatHistoryProviderOptions {
  readonly maxMessages?: number;
}

/**
 * Default in-memory chat history provider that persists messages inside `session.stateBag`
 * so sessions remain serializable and isolated across concurrent conversations.
 */
export class InMemoryChatHistoryProvider extends ChatHistoryProvider {
  private readonly maxMessages?: number;
  private readonly storageKey: string;

  public constructor(options?: InMemoryChatHistoryProviderOptions) {
    super(options);
    this.maxMessages = options?.maxMessages;
    this.storageKey = this.stateKeys[0] ?? "InMemoryChatHistoryProvider";
  }

  protected override async provideChatHistory(
    context: ChatHistoryInvokingContext,
  ): Promise<readonly ChatMessage[]> {
    if (!context.session) {
      return [];
    }
    const stored = context.session.stateBag.getValue(this.storageKey);
    if (!Array.isArray(stored)) {
      return [];
    }
    return stored as unknown as ChatMessage[];
  }

  protected override async storeChatHistory(context: ChatHistoryInvokedContext): Promise<void> {
    if (!context.session) {
      return;
    }
    const existingRaw = context.session.stateBag.getValue(this.storageKey);
    const existing = Array.isArray(existingRaw) ? (existingRaw as unknown as ChatMessage[]) : [];
    const combined = [...existing, ...context.requestMessages, ...(context.responseMessages ?? [])];

    const bounded =
      this.maxMessages !== undefined && combined.length > this.maxMessages
        ? combined.slice(combined.length - this.maxMessages)
        : combined;

    context.session.stateBag.setValue(this.storageKey, bounded as unknown as JsonValue);
  }
}
