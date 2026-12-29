import {
  type AgentResponse,
  type AgentResponseUpdate,
  type AgentRunOptions,
  AIAgent,
  asBuilder as abstractionsAsBuilder,
  type ChatClient,
  type ChatClientBuilder,
  type ChatMessage,
  DelegatingAIAgent,
  type MessageAIContextProvider,
} from "@rogerbarreto/agents-ai-abstractions";
import {
  FunctionInvocationDelegatingAgent,
  type FunctionInvocationMiddleware,
  MessageAIContextProviderAgent,
} from "./chat-client/routing-and-injection.js";
import {
  type AgentLogger,
  LoggingAgent,
  OpenTelemetryAgent,
  type OpenTelemetryAgentOptions,
} from "./telemetry-agents.js";

export type AgentRunMiddleware = (
  messages: readonly ChatMessage[],
  options: AgentRunOptions | undefined,
  next: (messages: readonly ChatMessage[], options?: AgentRunOptions) => Promise<AgentResponse>,
) => Promise<AgentResponse>;

export type AgentRunStreamingMiddleware = (
  messages: readonly ChatMessage[],
  options: AgentRunOptions | undefined,
  next: (
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ) => AsyncIterable<AgentResponseUpdate>,
) => AsyncIterable<AgentResponseUpdate>;

export class AnonymousDelegatingAIAgent extends DelegatingAIAgent {
  private readonly runHandler?: AgentRunMiddleware;
  private readonly runStreamingHandler?: AgentRunStreamingMiddleware;

  public constructor(
    innerAgent: AIAgent,
    handlers: {
      run?: AgentRunMiddleware;
      runStream?: AgentRunStreamingMiddleware;
    },
  ) {
    super(innerAgent);
    this.runHandler = handlers.run;
    this.runStreamingHandler = handlers.runStream;
  }

  protected override runCore(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): Promise<AgentResponse> {
    if (!this.runHandler) {
      return super.runCore(messages, options);
    }
    return this.runHandler(messages, options, (m, o) => super.runCore(m, o));
  }

  protected override runCoreStreaming(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): AsyncIterable<AgentResponseUpdate> {
    if (!this.runStreamingHandler) {
      return super.runCoreStreaming(messages, options);
    }
    return this.runStreamingHandler(messages, options, (m, o) => super.runCoreStreaming(m, o));
  }
}

export type AIAgentDecorator = (innerAgent: AIAgent) => AIAgent;

export class AIAgentBuilder {
  private readonly innerAgent: AIAgent;
  private readonly decorators: AIAgentDecorator[] = [];

  public constructor(innerAgent: AIAgent) {
    this.innerAgent = innerAgent;
  }

  public use(decorator: AIAgentDecorator): this {
    this.decorators.push(decorator);
    return this;
  }

  public useRunMiddleware(handlers: {
    run?: AgentRunMiddleware;
    runStream?: AgentRunStreamingMiddleware;
  }): this {
    return this.use((inner) => new AnonymousDelegatingAIAgent(inner, handlers));
  }

  public useOpenTelemetry(options?: OpenTelemetryAgentOptions): this {
    return this.use((inner) => new OpenTelemetryAgent(inner, options));
  }

  public useLogging(logger: AgentLogger): this {
    return this.use((inner) => new LoggingAgent(inner, logger));
  }

  public useFunctionInvocation(middleware: FunctionInvocationMiddleware): this {
    return this.use((inner) => new FunctionInvocationDelegatingAgent(inner, middleware));
  }

  public useMessageAIContextProviders(providers: readonly MessageAIContextProvider[]): this {
    return this.use((inner) => new MessageAIContextProviderAgent(inner, providers));
  }

  public build(): AIAgent {
    let current = this.innerAgent;
    for (let i = this.decorators.length - 1; i >= 0; i--) {
      const decorator = this.decorators[i];
      if (decorator) {
        current = decorator(current);
      }
    }
    return current;
  }
}

export function asBuilder(source: AIAgent): AIAgentBuilder;
export function asBuilder(source: ChatClient): ChatClientBuilder;
export function asBuilder(source: AIAgent | ChatClient): AIAgentBuilder | ChatClientBuilder {
  if (source instanceof AIAgent) {
    return new AIAgentBuilder(source);
  }
  return abstractionsAsBuilder(source);
}

declare module "@rogerbarreto/agents-ai-abstractions" {
  interface AIAgent {
    asBuilder(): AIAgentBuilder;
  }
}

if (!Object.hasOwn(AIAgent.prototype, "asBuilder")) {
  Object.defineProperty(AIAgent.prototype, "asBuilder", {
    value: function asBuilderMethod(this: AIAgent): AIAgentBuilder {
      return new AIAgentBuilder(this);
    },
    configurable: true,
    writable: true,
    enumerable: false,
  });
}
