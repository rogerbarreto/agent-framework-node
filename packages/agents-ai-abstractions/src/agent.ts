import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type {
  ChatFinishReason,
  ChatOptions,
  ChatResponse,
  ChatResponseFormat,
  ChatResponseUpdate,
} from "./chat-client.js";
import { type AIContent, textContent, type UsageDetails } from "./contents.js";
import { isInstanceOfToken, type JsonObject, type ServiceToken } from "./json.js";
import {
  type ChatMessage,
  type ChatRole,
  getMessagesText,
  getMessageText,
  normalizeChatMessages,
} from "./messages.js";
import type { AgentSession } from "./session.js";
import {
  normalizeStructuredOutputSpec,
  parseFirstTopLevelJson,
  resolveStructuredJsonSchema,
  type StructuredOutputSpec,
  unwrapResponseValue,
  validateStructuredValue,
  wrapNonObjectSchema,
} from "./structured-output.js";
import type { AnyStandardSchema } from "./tools.js";

export class AIAgentMetadata {
  public readonly providerName?: string;

  public constructor(providerName?: string) {
    this.providerName = providerName;
  }
}

export interface AgentRunOptions {
  readonly session?: AgentSession;
  readonly chatOptions?: ChatOptions;
  readonly responseFormat?: ChatResponseFormat;
  readonly allowBackgroundResponses?: boolean;
  readonly continuationToken?: string;
  readonly additionalProperties?: Record<string, unknown>;
  readonly signal?: AbortSignal;
}

export function cloneAgentRunOptions(options?: AgentRunOptions): AgentRunOptions {
  if (!options) {
    return {};
  }
  return {
    ...options,
    chatOptions: options.chatOptions ? { ...options.chatOptions } : undefined,
    additionalProperties: options.additionalProperties
      ? { ...options.additionalProperties }
      : undefined,
  };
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
  public readonly finishReason?: ChatFinishReason;
  public readonly continuationToken?: string;
  public readonly usage?: UsageDetails;
  public readonly rawRepresentation?: unknown;
  public readonly additionalProperties?: Record<string, unknown>;

  public constructor(init: {
    messages: readonly ChatMessage[];
    agentId?: string;
    responseId?: string;
    createdAt?: string;
    finishReason?: ChatFinishReason;
    continuationToken?: string;
    usage?: UsageDetails;
    rawRepresentation?: unknown;
    additionalProperties?: Record<string, unknown>;
  }) {
    this.messages = init.messages;
    this.agentId = init.agentId;
    this.responseId = init.responseId;
    this.createdAt = init.createdAt;
    this.finishReason = init.finishReason;
    this.continuationToken = init.continuationToken;
    this.usage = init.usage;
    this.rawRepresentation = init.rawRepresentation;
    this.additionalProperties = init.additionalProperties;
  }

  public get text(): string {
    return getMessagesText(this.messages);
  }

  public toAgentResponseUpdates(): AgentResponseUpdate[] {
    const updates: AgentResponseUpdate[] = [];
    for (const msg of this.messages) {
      updates.push({
        role: msg.role,
        contents: msg.contents,
        text: getMessageText(msg),
        authorName: msg.authorName,
        agentId: this.agentId,
        responseId: this.responseId,
        messageId: msg.messageId,
        createdAt: msg.createdAt ?? this.createdAt,
        finishReason: this.finishReason,
        continuationToken: this.continuationToken,
      });
    }
    if (this.usage) {
      updates.push({
        role: "assistant",
        contents: [{ kind: "usage", details: this.usage }],
        text: "",
        agentId: this.agentId,
        responseId: this.responseId,
        finishReason: this.finishReason,
        continuationToken: this.continuationToken,
      });
    }
    return updates;
  }

  public toString(): string {
    return this.text;
  }
}

/**
 * Strongly-typed structured response returned by `AIAgent.run(messages, schema, options)`,
 * matching `.NET` `AgentResponse<T>` including `isWrappedInObject` unwrapping.
 */
export class StructuredAgentResponse<T> extends AgentResponse {
  public readonly result: T;
  public readonly isWrappedInObject: boolean;

  public constructor(response: AgentResponse, result: T, isWrappedInObject = false) {
    super({
      messages: response.messages,
      agentId: response.agentId,
      responseId: response.responseId,
      createdAt: response.createdAt,
      finishReason: response.finishReason,
      continuationToken: response.continuationToken,
      usage: response.usage,
      rawRepresentation: response.rawRepresentation,
      additionalProperties: response.additionalProperties,
    });
    this.result = result;
    this.isWrappedInObject = isWrappedInObject;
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
  readonly finishReason?: ChatFinishReason;
  readonly continuationToken?: string;
  readonly rawRepresentation?: unknown;
  readonly additionalProperties?: Record<string, unknown>;
}

export function asChatResponse(response: AgentResponse): ChatResponse {
  return {
    messages: response.messages,
    responseId: response.responseId,
    createdAt: response.createdAt,
    finishReason: response.finishReason,
    usage: response.usage,
    rawRepresentation: response.rawRepresentation ?? response,
    additionalProperties: response.additionalProperties,
  };
}

export function asChatResponseUpdate(update: AgentResponseUpdate): ChatResponseUpdate {
  return {
    role: update.role,
    contents: update.contents,
    authorName: update.authorName,
    responseId: update.responseId,
    messageId: update.messageId,
    createdAt: update.createdAt,
    finishReason: update.finishReason,
    rawRepresentation: update.rawRepresentation ?? update,
    additionalProperties: update.additionalProperties,
  };
}

export async function* asChatResponseUpdates(
  updates: AsyncIterable<AgentResponseUpdate>,
): AsyncIterable<ChatResponseUpdate> {
  for await (const update of updates) {
    yield asChatResponseUpdate(update);
  }
}

function assembleUpdatesIntoResponse(updates: readonly AgentResponseUpdate[]): AgentResponse {
  let text = "";
  const nonTextContents: AIContent[] = [];
  let role: ChatRole = "assistant";
  let authorName: string | undefined;
  let agentId: string | undefined;
  let responseId: string | undefined;
  let messageId: string | undefined;
  let createdAt: string | undefined;
  let finishReason: ChatFinishReason | undefined;
  let continuationToken: string | undefined;
  let usage: UsageDetails | undefined;

  for (const update of updates) {
    role = update.role ?? role;
    authorName = update.authorName ?? authorName;
    agentId = update.agentId ?? agentId;
    responseId = update.responseId ?? responseId;
    messageId = update.messageId ?? messageId;
    createdAt = update.createdAt ?? createdAt;
    finishReason = update.finishReason ?? finishReason;
    continuationToken = update.continuationToken ?? continuationToken;

    for (const content of update.contents) {
      if (content.kind === "text") {
        text += content.text;
      } else if (content.kind === "usage") {
        usage = content.details;
      } else {
        nonTextContents.push(content);
      }
    }
  }

  const contents: AIContent[] = [
    ...(text.length > 0 ? [textContent(text)] : []),
    ...nonTextContents,
  ];

  return new AgentResponse({
    messages:
      contents.length > 0
        ? [
            {
              role,
              contents,
              authorName,
              messageId,
              createdAt,
            },
          ]
        : [],
    agentId,
    responseId,
    createdAt,
    finishReason,
    continuationToken,
    usage,
  });
}

export function toAgentResponse(updates: Iterable<AgentResponseUpdate>): AgentResponse {
  return assembleUpdatesIntoResponse([...updates]);
}

export async function toAgentResponseAsync(
  updates: AsyncIterable<AgentResponseUpdate>,
  options?: { signal?: AbortSignal },
): Promise<AgentResponse> {
  const collected: AgentResponseUpdate[] = [];
  for await (const update of updates) {
    options?.signal?.throwIfAborted();
    collected.push(update);
  }
  return assembleUpdatesIntoResponse(collected);
}

function isChatMessageInput(
  value: unknown,
): value is string | ChatMessage | readonly ChatMessage[] {
  if (typeof value === "string" || Array.isArray(value)) {
    return true;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "role" in value &&
    "contents" in value &&
    Array.isArray((value as { contents: unknown }).contents)
  ) {
    return true;
  }
  return false;
}

function isStructuredSpecOrSchema(
  value: unknown,
): value is AnyStandardSchema | StructuredOutputSpec<unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return "~standard" in value || "jsonSchema" in value || "schema" in value;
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

  public run(options?: AgentRunOptions): Promise<AgentResponse>;
  public run(
    messages: string | ChatMessage | readonly ChatMessage[],
    options?: AgentRunOptions,
  ): Promise<AgentResponse>;
  public run<TSchema extends AnyStandardSchema>(
    messages: string | ChatMessage | readonly ChatMessage[],
    schema: TSchema,
    options?: AgentRunOptions,
  ): Promise<StructuredAgentResponse<StandardSchemaV1.InferOutput<TSchema>>>;
  public run<T>(
    messages: string | ChatMessage | readonly ChatMessage[],
    spec: StructuredOutputSpec<T>,
    options?: AgentRunOptions,
  ): Promise<StructuredAgentResponse<T>>;
  public async run<T = unknown>(
    messagesOrOptions: string | ChatMessage | readonly ChatMessage[] | AgentRunOptions = [],
    optionsOrSchema?: AgentRunOptions | AnyStandardSchema<unknown, T> | StructuredOutputSpec<T>,
    maybeOptions?: AgentRunOptions,
  ): Promise<AgentResponse | StructuredAgentResponse<T>> {
    if (!isChatMessageInput(messagesOrOptions)) {
      const opts = messagesOrOptions as AgentRunOptions | undefined;
      const runContext: AgentRunContext = {
        agent: this,
        session: opts?.session,
        requestMessages: [],
        options: opts,
      };
      return await AIAgent.runWithContext(runContext, () => this.runCore([], opts));
    }

    const normalized = normalizeChatMessages(messagesOrOptions);

    if (isStructuredSpecOrSchema(optionsOrSchema)) {
      const spec = normalizeStructuredOutputSpec(
        optionsOrSchema as AnyStandardSchema<unknown, T> | StructuredOutputSpec<T>,
      );
      const rawSchema = resolveStructuredJsonSchema(spec);
      const { responseFormat, isWrappedInObject } = wrapNonObjectSchema({
        schema: rawSchema,
        schemaName: spec.schemaName,
        schemaDescription: spec.schemaDescription,
      });

      const clonedOptions: AgentRunOptions = {
        ...cloneAgentRunOptions(maybeOptions),
        responseFormat,
        chatOptions: {
          ...maybeOptions?.chatOptions,
          responseFormat,
        },
      };

      const runContext: AgentRunContext = {
        agent: this,
        session: clonedOptions.session,
        requestMessages: normalized,
        options: clonedOptions,
      };
      const baseResponse = await AIAgent.runWithContext(runContext, () =>
        this.runCore(normalized, clonedOptions),
      );
      const parsedJson = parseFirstTopLevelJson(baseResponse.text);
      const unwrapped = unwrapResponseValue(parsedJson, isWrappedInObject);
      const validated = await validateStructuredValue<T>(unwrapped, spec);
      return new StructuredAgentResponse<T>(baseResponse, validated, isWrappedInObject);
    }

    const opts = optionsOrSchema as AgentRunOptions | undefined;
    const runContext: AgentRunContext = {
      agent: this,
      session: opts?.session,
      requestMessages: normalized,
      options: opts,
    };
    return await AIAgent.runWithContext(runContext, () => this.runCore(normalized, opts));
  }

  protected abstract runCore(
    messages: readonly ChatMessage[],
    options?: AgentRunOptions,
  ): Promise<AgentResponse>;

  public runStream(options?: AgentRunOptions): AsyncIterable<AgentResponseUpdate>;
  public runStream(
    messages: string | ChatMessage | readonly ChatMessage[],
    options?: AgentRunOptions,
  ): AsyncIterable<AgentResponseUpdate>;
  public async *runStream(
    messagesOrOptions: string | ChatMessage | readonly ChatMessage[] | AgentRunOptions = [],
    maybeOptions?: AgentRunOptions,
  ): AsyncIterable<AgentResponseUpdate> {
    const hasMessages = isChatMessageInput(messagesOrOptions);
    const normalized = hasMessages ? normalizeChatMessages(messagesOrOptions) : [];
    const options = hasMessages ? maybeOptions : (messagesOrOptions as AgentRunOptions | undefined);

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
