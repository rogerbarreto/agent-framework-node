import { SpanStatusCode, type Tracer, trace } from "@opentelemetry/api";
import {
  type AgentResponse,
  type AgentResponseUpdate,
  type AgentRunOptions,
  type AIAgent,
  AIAgentMetadata,
  type ChatMessage,
  DelegatingAIAgent,
  OpenTelemetryConsts,
} from "@rogerbarreto/agents-ai-abstractions";

export interface OpenTelemetryAgentOptions {
  readonly sourceName?: string;
  readonly tracer?: Tracer;
  readonly enableSensitiveData?: boolean;
}

/**
 * Wraps an `AIAgent` with OpenTelemetry GenAI spans (`invoke_agent`), matching `.NET` `OpenTelemetryAgent`.
 * Streaming spans remain open until the consumer finishes iterating, breaks early, or an error is thrown.
 */
export class OpenTelemetryAgent extends DelegatingAIAgent {
  private readonly tracer: Tracer;
  public readonly enableSensitiveData: boolean;

  public constructor(innerAgent: AIAgent, options?: OpenTelemetryAgentOptions) {
    super(innerAgent);
    this.tracer =
      options?.tracer ??
      trace.getTracer(options?.sourceName ?? OpenTelemetryConsts.DefaultSourceName);
    this.enableSensitiveData = options?.enableSensitiveData ?? false;
  }

  private buildSpanAttributes(): Record<string, string> {
    const attrs: Record<string, string> = {
      [OpenTelemetryConsts.GenAI.Operation.Name]: OpenTelemetryConsts.GenAI.InvokeAgent,
      [OpenTelemetryConsts.GenAI.Agent.Id]: this.id,
    };
    if (this.name !== undefined) {
      attrs[OpenTelemetryConsts.GenAI.Agent.Name] = this.name;
    }
    if (this.description !== undefined) {
      attrs[OpenTelemetryConsts.GenAI.Agent.Description] = this.description;
    }
    const provider = this.getService(AIAgentMetadata)?.providerName;
    if (provider !== undefined) {
      attrs[OpenTelemetryConsts.GenAI.Provider.Name] = provider;
    }
    return attrs;
  }

  protected override async runCore(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): Promise<AgentResponse> {
    const spanName = this.name
      ? `${OpenTelemetryConsts.GenAI.InvokeAgent} ${this.name}`
      : OpenTelemetryConsts.GenAI.InvokeAgent;

    return await this.tracer.startActiveSpan(
      spanName,
      { attributes: this.buildSpanAttributes() },
      async (span) => {
        try {
          const response = await super.runCore(messages, options);
          if (response.usage?.inputTokenCount !== undefined) {
            span.setAttribute("gen_ai.usage.input_tokens", response.usage.inputTokenCount);
          }
          if (response.usage?.outputTokenCount !== undefined) {
            span.setAttribute("gen_ai.usage.output_tokens", response.usage.outputTokenCount);
          }
          span.setStatus({ code: SpanStatusCode.OK });
          return response;
        } catch (error) {
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: error instanceof Error ? error.message : String(error),
          });
          if (error instanceof Error) {
            span.recordException(error);
          }
          throw error;
        } finally {
          span.end();
        }
      },
    );
  }

  protected override async *runCoreStreaming(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): AsyncIterable<AgentResponseUpdate> {
    const spanName = this.name
      ? `${OpenTelemetryConsts.GenAI.InvokeAgent} ${this.name}`
      : OpenTelemetryConsts.GenAI.InvokeAgent;

    const span = this.tracer.startSpan(spanName, {
      attributes: this.buildSpanAttributes(),
    });

    try {
      for await (const update of super.runCoreStreaming(messages, options)) {
        for (const content of update.contents) {
          if (content.kind === "usage") {
            if (content.details.inputTokenCount !== undefined) {
              span.setAttribute("gen_ai.usage.input_tokens", content.details.inputTokenCount);
            }
            if (content.details.outputTokenCount !== undefined) {
              span.setAttribute("gen_ai.usage.output_tokens", content.details.outputTokenCount);
            }
          }
        }
        yield update;
      }
      span.setStatus({ code: SpanStatusCode.OK });
    } catch (error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error),
      });
      if (error instanceof Error) {
        span.recordException(error);
      }
      throw error;
    } finally {
      span.end();
    }
  }
}

export interface AgentLogger {
  debug?(message: string, metadata?: Record<string, unknown>): void;
  info(message: string, metadata?: Record<string, unknown>): void;
  error(message: string, metadata?: Record<string, unknown>): void;
}

/**
 * Structured logging decorator for `AIAgent`, matching `.NET` `LoggingAgent`.
 */
export class LoggingAgent extends DelegatingAIAgent {
  private readonly logger: AgentLogger;

  public constructor(innerAgent: AIAgent, logger: AgentLogger) {
    super(innerAgent);
    this.logger = logger;
  }

  protected override async runCore(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): Promise<AgentResponse> {
    this.logger.info("Invoking agent run", {
      agentId: this.id,
      agentName: this.name,
      messageCount: messages.length,
    });
    try {
      const response = await super.runCore(messages, options);
      this.logger.info("Completed agent run", {
        agentId: this.id,
        agentName: this.name,
        responseId: response.responseId,
      });
      return response;
    } catch (error) {
      this.logger.error("Agent run failed", {
        agentId: this.id,
        agentName: this.name,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  protected override async *runCoreStreaming(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): AsyncIterable<AgentResponseUpdate> {
    this.logger.info("Invoking agent streaming run", {
      agentId: this.id,
      agentName: this.name,
      messageCount: messages.length,
    });
    try {
      yield* super.runCoreStreaming(messages, options);
      this.logger.info("Completed agent streaming run", {
        agentId: this.id,
        agentName: this.name,
      });
    } catch (error) {
      this.logger.error("Agent streaming run failed", {
        agentId: this.id,
        agentName: this.name,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}
