import { AsyncLocalStorage } from "node:async_hooks";
import {
  type AgentResponse,
  type AgentResponseUpdate,
  type AgentRunOptions,
  type AgentSession,
  AIAgent,
  type AIContext,
  type AIContextProvider,
  type AIFunction,
  type AIFunctionExecutionContext,
  type AITool,
  type ApprovalRequiredAIFunction,
  type ChatClient,
  type ChatMessage,
  type ChatRequestOptions,
  type ChatResponse,
  type ChatResponseUpdate,
  DelegatingAIAgent,
  DelegatingChatClient,
  isAIFunction,
  isApprovalRequiredAIFunction,
  isInstanceOfToken,
  type JsonValue,
  type MessageAIContextProvider,
  type ServiceToken,
} from "@rogerbarreto/agents-ai-abstractions";
import { ChatClientAgent, ChatClientAgentSession } from "../chat-client-agent.js";

export const LOCAL_HISTORY_CONVERSATION_ID = "_agent_local_chat_history";

/**
 * Persists locally-managed chat history after every individual service round-trip inside a
 * multi-turn tool loop, matching `.NET` `PerServiceCallChatHistoryPersistingChatClient`.
 */
export class PerServiceCallChatHistoryPersistingChatClient extends DelegatingChatClient {
  public constructor(innerClient: ChatClient) {
    super(innerClient);
  }

  public override async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    const runCtx = AIAgent.currentRunContext;
    if (!runCtx || !(runCtx.agent instanceof ChatClientAgent)) {
      throw new Error(
        "PerServiceCallChatHistoryPersistingChatClient requires an active ChatClientAgent run context.",
      );
    }
    const session = runCtx.session;
    if (!(session instanceof ChatClientAgentSession)) {
      throw new Error(
        "PerServiceCallChatHistoryPersistingChatClient requires a ChatClientAgentSession.",
      );
    }

    const agent = runCtx.agent;
    const rawConvId = options?.chatOptions?.conversationId ?? session.conversationId;
    const isSimulatedLocal = rawConvId === undefined || rawConvId === LOCAL_HISTORY_CONVERSATION_ID;

    // Strip the sentinel conversation ID before forwarding to the leaf service.
    const forwardedOptions: ChatRequestOptions | undefined =
      options?.chatOptions?.conversationId === LOCAL_HISTORY_CONVERSATION_ID
        ? {
            ...options,
            chatOptions: {
              ...options.chatOptions,
              conversationId: undefined,
            },
          }
        : options;

    const preparedMessages = isSimulatedLocal
      ? await agent.chatHistoryProvider.invoking({
          agent,
          session,
          requestMessages: messages,
          signal: options?.signal,
        })
      : messages;

    const response = await super.getResponse(preparedMessages, forwardedOptions);

    if (
      response.conversationId !== undefined &&
      response.conversationId !== LOCAL_HISTORY_CONVERSATION_ID
    ) {
      session.conversationId = response.conversationId;
    } else if (isSimulatedLocal) {
      await agent.chatHistoryProvider.invoked({
        agent,
        session,
        requestMessages: messages,
        responseMessages: response.messages,
        signal: options?.signal,
      });
    }

    return response;
  }
}

export interface RoutePersistingRoutingChatClientOptions {
  readonly defaultRoute?: string;
  readonly stateKey?: string;
  readonly ownsInnerClients?: boolean;
}

/**
 * Routes chat requests across named `ChatClient` instances while persisting the selected
 * route per session inside `AgentSession.stateBag`, matching `.NET` `RoutePersistingRoutingChatClient`.
 */
export class RoutePersistingRoutingChatClient implements ChatClient, AsyncDisposable {
  public readonly routes: Map<string, ChatClient>;
  public readonly defaultRoute?: string;
  public readonly stateKey: string;
  public readonly ownsInnerClients: boolean;

  public constructor(
    routes: Readonly<Record<string, ChatClient>> | ReadonlyMap<string, ChatClient>,
    options?: RoutePersistingRoutingChatClientOptions,
  ) {
    this.routes =
      routes instanceof Map ? new Map(routes.entries()) : new Map(Object.entries(routes));
    this.defaultRoute = options?.defaultRoute;
    this.stateKey = options?.stateKey ?? "RoutePersistingRoutingChatClient";
    this.ownsInnerClients = options?.ownsInnerClients ?? false;
  }

  public getActiveRouteName(session?: AgentSession): string | undefined {
    const stored = session?.stateBag.getValue<string>(this.stateKey);
    if (stored !== undefined) {
      return stored;
    }
    if (this.defaultRoute !== undefined) {
      return this.defaultRoute;
    }
    const firstKey = this.routes.keys().next();
    return firstKey.done ? undefined : firstKey.value;
  }

  public setActiveRouteName(session: AgentSession, routeName: string): void {
    session.stateBag.setValue(this.stateKey, routeName);
  }

  private resolveTargetClient(): ChatClient {
    const runCtx = AIAgent.currentRunContext;
    if (!runCtx?.session) {
      throw new Error(
        "RoutePersistingRoutingChatClient requires an active AgentRunContext with an AgentSession.",
      );
    }

    const routeName = this.getActiveRouteName(runCtx.session);
    if (!routeName) {
      throw new Error("No route configured on RoutePersistingRoutingChatClient.");
    }
    const client = this.routes.get(routeName);
    if (!client) {
      throw new Error(
        `Route '${routeName}' is not registered in RoutePersistingRoutingChatClient.`,
      );
    }
    runCtx.session.stateBag.setValue(this.stateKey, routeName);
    return client;
  }

  public async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    return await this.resolveTargetClient().getResponse(messages, options);
  }

  public getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate> {
    return this.resolveTargetClient().getStreamingResponse(messages, options);
  }

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && isInstanceOfToken(this, serviceType)) {
      return this as unknown as T;
    }
    const session = AIAgent.currentRunContext?.session;
    const targetName = this.getActiveRouteName(session);
    const target = targetName ? this.routes.get(targetName) : undefined;
    return target?.getService(serviceType, serviceKey);
  }

  public async [Symbol.asyncDispose](): Promise<void> {
    if (!this.ownsInnerClients) {
      return;
    }
    const uniqueClients = new Set(this.routes.values());
    for (const client of uniqueClients) {
      const disposable = client as Partial<AsyncDisposable>;
      const disposeFn = disposable[Symbol.asyncDispose];
      if (typeof disposeFn === "function") {
        await disposeFn.call(disposable);
      }
    }
  }
}

const MESSAGE_INJECTION_STATE_KEY = "MessageInjectingChatClient.Queue";

/**
 * Drains queued out-of-band messages from `AgentSession.stateBag` into the conversation
 * before forwarding to the inner `ChatClient`, matching `.NET` `MessageInjectingChatClient`.
 */
export class MessageInjectingChatClient extends DelegatingChatClient {
  public constructor(innerClient: ChatClient) {
    super(innerClient);
  }

  public enqueueMessages(session: AgentSession, messages: readonly ChatMessage[]): void {
    const existing = session.stateBag.getValue<ChatMessage[]>(MESSAGE_INJECTION_STATE_KEY) ?? [];
    session.stateBag.setValue(MESSAGE_INJECTION_STATE_KEY, [
      ...existing,
      ...messages,
    ] as unknown as JsonValue);
  }

  private drainQueue(session?: AgentSession): ChatMessage[] {
    if (!session) {
      return [];
    }
    const queued = session.stateBag.getValue<ChatMessage[]>(MESSAGE_INJECTION_STATE_KEY) ?? [];
    if (queued.length > 0) {
      session.stateBag.tryRemoveValue(MESSAGE_INJECTION_STATE_KEY);
    }
    return queued;
  }

  public override async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    const session = AIAgent.currentRunContext?.session;
    const queued = this.drainQueue(session);
    const combined = queued.length > 0 ? [...messages, ...queued] : messages;
    return await super.getResponse(combined, options);
  }

  public override async *getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate> {
    const session = AIAgent.currentRunContext?.session;
    const queued = this.drainQueue(session);
    const combined = queued.length > 0 ? [...messages, ...queued] : messages;
    yield* super.getStreamingResponse(combined, options);
  }
}

/**
 * Decorator `ChatClient` that runs a sequence of `AIContextProvider` instances around
 * `ChatClient` calls, matching `.NET` `AIContextProviderChatClient`.
 */
export class AIContextProviderChatClient extends DelegatingChatClient {
  private readonly providers: readonly AIContextProvider[];

  public constructor(innerClient: ChatClient, providers: readonly AIContextProvider[]) {
    super(innerClient);
    this.providers = [...providers];
  }

  public override async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    const runCtx = AIAgent.currentRunContext;
    if (!runCtx) {
      return await super.getResponse(messages, options);
    }

    let ctx: AIContext = {
      instructions: options?.chatOptions?.instructions,
      messages,
      tools: options?.chatOptions?.tools,
    };
    for (const provider of this.providers) {
      ctx = await provider.invoking({
        agent: runCtx.agent,
        session: runCtx.session,
        aiContext: ctx,
        signal: options?.signal,
      });
    }

    const updatedOptions: ChatRequestOptions = {
      ...options,
      chatOptions: {
        ...options?.chatOptions,
        instructions: ctx.instructions,
        tools: ctx.tools,
      },
    };

    try {
      const response = await super.getResponse(ctx.messages ?? messages, updatedOptions);
      for (const provider of this.providers) {
        await provider.invoked({
          agent: runCtx.agent,
          session: runCtx.session,
          requestMessages: messages,
          responseMessages: response.messages,
          signal: options?.signal,
        });
      }
      return response;
    } catch (error) {
      for (const provider of this.providers) {
        await provider.invoked({
          agent: runCtx.agent,
          session: runCtx.session,
          requestMessages: messages,
          error,
          signal: options?.signal,
        });
      }
      throw error;
    }
  }
}

/**
 * Decorator `AIAgent` that invokes `MessageAIContextProvider` instances before and after
 * agent runs, matching `.NET` `MessageAIContextProviderAgent`.
 */
export class MessageAIContextProviderAgent extends DelegatingAIAgent {
  private readonly providers: readonly MessageAIContextProvider[];

  public constructor(innerAgent: AIAgent, providers: readonly MessageAIContextProvider[]) {
    super(innerAgent);
    this.providers = [...providers];
  }

  protected override async runCore(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): Promise<AgentResponse> {
    let working: readonly ChatMessage[] = messages;
    for (const provider of this.providers) {
      working = await provider.invokingMessages({
        agent: this,
        session: options?.session,
        requestMessages: working,
        signal: options?.signal,
      });
    }

    try {
      const response = await super.runCore(working, options);
      for (const provider of this.providers) {
        await provider.invoked({
          agent: this,
          session: options?.session,
          requestMessages: messages,
          responseMessages: response.messages,
          signal: options?.signal,
        });
      }
      return response;
    } catch (error) {
      for (const provider of this.providers) {
        await provider.invoked({
          agent: this,
          session: options?.session,
          requestMessages: messages,
          error,
          signal: options?.signal,
        });
      }
      throw error;
    }
  }
}

export interface FunctionInvocationMiddlewareContext {
  readonly agent: AIAgent;
  readonly session?: AgentSession;
  readonly function: AIFunction<unknown, unknown>;
  readonly arguments: unknown;
  readonly callContext: AIFunctionExecutionContext;
}

export type FunctionInvocationMiddleware = (
  context: FunctionInvocationMiddlewareContext,
  next: (rawArgs: unknown) => Promise<unknown>,
) => Promise<unknown>;

const activeFunctionMiddlewaresStorage = new AsyncLocalStorage<
  readonly FunctionInvocationMiddleware[]
>();

export function getActiveFunctionInvocationMiddlewares(): readonly FunctionInvocationMiddleware[] {
  return activeFunctionMiddlewaresStorage.getStore() ?? [];
}

export function wrapToolWithMiddleware(
  tool: AITool,
  agent: AIAgent,
  session: AgentSession | undefined,
  middleware: FunctionInvocationMiddleware,
): AITool {
  if (isAIFunction(tool)) {
    const wrappedFn: AIFunction<unknown, unknown> = {
      ...tool,
      invoke: (rawArguments: unknown, callContext: AIFunctionExecutionContext = {}) =>
        middleware(
          {
            agent,
            session,
            function: tool,
            arguments: rawArguments,
            callContext,
          },
          (nextArgs) => tool.invoke(nextArgs, callContext),
        ),
    };
    return wrappedFn;
  }
  if (isApprovalRequiredAIFunction(tool)) {
    const wrappedGated: ApprovalRequiredAIFunction<unknown, unknown> = {
      ...tool,
      innerFunction: wrapToolWithMiddleware(
        tool.innerFunction,
        agent,
        session,
        middleware,
      ) as AIFunction<unknown, unknown>,
    };
    return wrappedGated;
  }
  return tool;
}

/**
 * Intercepts `AIFunction` tool invocations executed during an agent run (across agent-level,
 * context-provider, and per-run tools) using `AsyncLocalStorage`, matching `.NET`
 * `FunctionInvocationDelegatingAgent`.
 */
export class FunctionInvocationDelegatingAgent extends DelegatingAIAgent {
  private readonly middleware: FunctionInvocationMiddleware;

  public constructor(innerAgent: AIAgent, middleware: FunctionInvocationMiddleware) {
    super(innerAgent);
    this.middleware = middleware;
  }

  protected override runCore(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): Promise<AgentResponse> {
    const outerChain = getActiveFunctionInvocationMiddlewares();
    const nextChain = [...outerChain, this.middleware];
    return activeFunctionMiddlewaresStorage.run(nextChain, () => super.runCore(messages, options));
  }

  protected override async *runCoreStreaming(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): AsyncIterable<AgentResponseUpdate> {
    const outerChain = getActiveFunctionInvocationMiddlewares();
    const nextChain = [...outerChain, this.middleware];
    const iterator = await activeFunctionMiddlewaresStorage.run(nextChain, async () =>
      super.runCoreStreaming(messages, options)[Symbol.asyncIterator](),
    );
    try {
      while (true) {
        const step = await activeFunctionMiddlewaresStorage.run(nextChain, () => iterator.next());
        if (step.done) {
          break;
        }
        yield step.value;
      }
    } finally {
      const returnFn = iterator.return;
      if (typeof returnFn === "function") {
        await activeFunctionMiddlewaresStorage.run(nextChain, () => returnFn.call(iterator));
      }
    }
  }
}
