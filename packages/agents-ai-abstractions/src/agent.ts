import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ChatOptions } from "./chat-client.js";
import type { AIContent, UsageDetails } from "./contents.js";
import { isInstanceOfToken, type JsonObject, type ServiceToken } from "./json.js";
import {
  type ChatMessage,
  type ChatRole,
  getMessagesText,
  normalizeChatMessages,
} from "./messages.js";
import type { AgentSession } from "./session.js";

export class AIAgentMetadata {
  public readonly providerName?: string;

  public constructor(providerName?: string) {
    this.providerName = providerName;
  }
}

export interface AgentRunOptions {
  readonly session?: AgentSession;
  readonly chatOptions?: ChatOptions;
  readonly additionalProperties?: Record<string, unknown>;
  readonly signal?: AbortSignal;
}

export interface AgentRunContext {
  readonly agent: AIAgent;
  readonly session?: AgentSession;
  readonly requestMessages: readonly ChatMessage[];
  readonly options?: AgentRunOptions;
}

export class AgentResponse {
  public readonly messages: readonly ChatMessage[];
  public readonly agentId?: string;
  public readonly responseId?: string;
  public readonly createdAt?: string;
  public readonly usage?: UsageDetails;
  public readonly rawRepresentation?: unknown;
  public readonly additionalProperties?: Record<string, unknown>;

  public constructor(init: {
    messages: readonly ChatMessage[];
    agentId?: string;
    responseId?: string;
    createdAt?: string;
    usage?: UsageDetails;
    rawRepresentation?: unknown;
    additionalProperties?: Record<string, unknown>;
  }) {
    this.messages = init.messages;
    this.agentId = init.agentId;
    this.responseId = init.responseId;
    this.createdAt = init.createdAt;
    this.usage = init.usage;
    this.rawRepresentation = init.rawRepresentation;
    this.additionalProperties = init.additionalProperties;
  }

  public get text(): string {
    return getMessagesText(this.messages);
  }
}

export interface AgentResponseUpdate {
  readonly role?: ChatRole;
  readonly contents: readonly AIContent[];
  readonly text: string;
  readonly authorName?: string;
  readonly agentId?: string;
  readonly responseId?: string;
  readonly messageId?: string;
  readonly createdAt?: string;
  readonly rawRepresentation?: unknown;
  readonly additionalProperties?: Record<string, unknown>;
}

const currentRunContextStorage = new AsyncLocalStorage<AgentRunContext>();

/**
 * Base abstraction for all AI agents, matching `.NET` `Microsoft.Agents.AI.AIAgent`.
 * Supports multi-session conversations, session JSON serialization, capability lookup
 * via `getService`, and async-context propagation via `AIAgent.currentRunContext`.
 */
export abstract class AIAgent {
  private readonly defaultId: string = randomUUID().replaceAll("-", "");

  public get id(): string {
    return this.idCore ?? this.defaultId;
  }

  protected get idCore(): string | undefined {
    return undefined;
  }

  public get name(): string | undefined {
    return undefined;
  }

  public get description(): string | undefined {
    return undefined;
  }

  public static get currentRunContext(): AgentRunContext | undefined {
    return currentRunContextStorage.getStore();
  }

  protected static runWithContext<T>(context: AgentRunContext, fn: () => Promise<T>): Promise<T> {
    return currentRunContextStorage.run(context, fn);
  }

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && isInstanceOfToken(this, serviceType)) {
      return this;
    }
    return undefined;
  }

  public createSession(options?: { signal?: AbortSignal }): Promise<AgentSession> {
    return this.createSessionCore(options);
  }

  protected abstract createSessionCore(options?: { signal?: AbortSignal }): Promise<AgentSession>;

  public serializeSession(
    session: AgentSession,
    options?: { signal?: AbortSignal },
  ): Promise<JsonObject> {
    return this.serializeSessionCore(session, options);
  }

  protected abstract serializeSessionCore(
    session: AgentSession,
    options?: { signal?: AbortSignal },
  ): Promise<JsonObject>;

  public deserializeSession(
    serializedState: JsonObject,
    options?: { signal?: AbortSignal },
  ): Promise<AgentSession> {
    return this.deserializeSessionCore(serializedState, options);
  }

  protected abstract deserializeSessionCore(
    serializedState: JsonObject,
    options?: { signal?: AbortSignal },
  ): Promise<AgentSession>;

  public async run(
    messages: string | ChatMessage | readonly ChatMessage[] = [],
    options?: AgentRunOptions,
  ): Promise<AgentResponse> {
    const normalized = normalizeChatMessages(messages);
    const runContext: AgentRunContext = {
      agent: this,
      session: options?.session,
      requestMessages: normalized,
      options,
    };
    return await AIAgent.runWithContext(runContext, () => this.runCore(normalized, options));
  }

  protected abstract runCore(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): Promise<AgentResponse>;

  public async *runStream(
    messages: string | ChatMessage | readonly ChatMessage[] = [],
    options?: AgentRunOptions,
  ): AsyncIterable<AgentResponseUpdate> {
    const normalized = normalizeChatMessages(messages);
    const runContext: AgentRunContext = {
      agent: this,
      session: options?.session,
      requestMessages: normalized,
      options,
    };
    // Enter AsyncLocalStorage across every yielded step so tools and context providers
    // observe `AIAgent.currentRunContext` during streaming just as in non-streaming runs.
    const iterator = await currentRunContextStorage.run(runContext, async () =>
      this.runCoreStreaming(normalized, options)[Symbol.asyncIterator](),
    );

    try {
      while (true) {
        const next = await currentRunContextStorage.run(runContext, () => iterator.next());
        if (next.done) {
          break;
        }
        yield next.value;
      }
    } finally {
      const returnFn = iterator.return;
      if (typeof returnFn === "function") {
        await currentRunContextStorage.run(runContext, () => returnFn.call(iterator));
      }
    }
  }

  protected abstract runCoreStreaming(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): AsyncIterable<AgentResponseUpdate>;
}

export abstract class DelegatingAIAgent extends AIAgent {
  protected readonly innerAgent: AIAgent;

  protected constructor(innerAgent: AIAgent) {
    super();
    this.innerAgent = innerAgent;
  }

  protected override get idCore(): string | undefined {
    return this.innerAgent.id;
  }

  public override get name(): string | undefined {
    return this.innerAgent.name;
  }

  public override get description(): string | undefined {
    return this.innerAgent.description;
  }

  public override getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && isInstanceOfToken(this, serviceType)) {
      return this;
    }
    return this.innerAgent.getService(serviceType, serviceKey);
  }

  protected override createSessionCore(options?: { signal?: AbortSignal }): Promise<AgentSession> {
    return this.innerAgent.createSession(options);
  }

  protected override serializeSessionCore(
    session: AgentSession,
    options?: { signal?: AbortSignal },
  ): Promise<JsonObject> {
    return this.innerAgent.serializeSession(session, options);
  }

  protected override deserializeSessionCore(
    serializedState: JsonObject,
    options?: { signal?: AbortSignal },
  ): Promise<AgentSession> {
    return this.innerAgent.deserializeSession(serializedState, options);
  }

  protected override runCore(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): Promise<AgentResponse> {
    return this.innerAgent.run(messages, options);
  }

  protected override runCoreStreaming(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): AsyncIterable<AgentResponseUpdate> {
    return this.innerAgent.runStream(messages, options);
  }
}
