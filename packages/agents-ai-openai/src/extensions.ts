import {
  AgentResponse,
  type ChatClient,
  ChatClientAgent,
  type ChatClientAgentOptions,
} from "@rogerbarreto/agents-ai";
import OpenAI from "openai";
import { type ChatCompletion, Completions } from "openai/resources/chat/completions/completions";
import { type Response as OpenAIResponse, Responses } from "openai/resources/responses/responses";
import {
  OpenAIChatCompletionsClient,
  type OpenAIChatCompletionsLike,
  type OpenAIChatCompletionsResourceLike,
} from "./chat-completions-client.js";
import {
  asChatClientWithStoredOutputDisabled,
  OpenAIResponsesChatClient,
  type OpenAIResponsesClientOptions,
  type OpenAIResponsesLike,
  type OpenAIResponsesResourceLike,
} from "./responses-client.js";

export type OpenAIAgentApiMode = "chatCompletions" | "responses";

export interface OpenAIAgentOptions extends ChatClientAgentOptions {
  readonly model?: string;
  readonly api?: OpenAIAgentApiMode;
  readonly disableStoredOutput?: boolean;
  readonly disableReasoningEncryptedContent?: boolean;
  readonly clientFactory?: (innerClient: ChatClient) => ChatClient;
}

export type OpenAITarget =
  | OpenAI
  | Completions
  | Responses
  | OpenAIChatCompletionsLike
  | OpenAIChatCompletionsResourceLike
  | OpenAIResponsesLike
  | OpenAIResponsesResourceLike;

function isResponsesTarget(target: OpenAITarget, requestedApi?: OpenAIAgentApiMode): boolean {
  if (requestedApi === "responses") {
    return true;
  }
  if (requestedApi === "chatCompletions") {
    return false;
  }
  if (target instanceof Responses) {
    return true;
  }
  if ("responses" in target && !("chat" in target)) {
    return true;
  }
  return false;
}

/**
 * Converts an `OpenAI` client, `client.chat.completions`, or `client.responses` resource
 * into an Agent Framework `ChatClient`, matching `.NET` `AsIChatClient`.
 */
export function asChatClient(
  target: OpenAIResponsesResourceLike,
  optionsOrModel?: string | OpenAIResponsesClientOptions,
): OpenAIResponsesChatClient;
export function asChatClient(
  target: OpenAI | OpenAIChatCompletionsLike | OpenAIChatCompletionsResourceLike,
  model?: string,
): OpenAIChatCompletionsClient;
export function asChatClient(
  target: OpenAITarget,
  optionsOrModel?: string | OpenAIResponsesClientOptions,
): ChatClient;
export function asChatClient(
  target: OpenAITarget,
  optionsOrModel?: string | OpenAIResponsesClientOptions,
): ChatClient {
  const opts: OpenAIResponsesClientOptions | undefined =
    typeof optionsOrModel === "string" ? { defaultModelId: optionsOrModel } : optionsOrModel;

  const isResponsesOptionsObject =
    !(target instanceof Completions) &&
    !("chat" in target) &&
    typeof optionsOrModel === "object" &&
    optionsOrModel !== null;

  if (isResponsesTarget(target) || isResponsesOptionsObject) {
    return new OpenAIResponsesChatClient(
      target as OpenAIResponsesLike | OpenAIResponsesResourceLike,
      opts,
    );
  }
  return new OpenAIChatCompletionsClient(
    target as OpenAIChatCompletionsLike | OpenAIChatCompletionsResourceLike,
    opts?.defaultModelId,
  );
}

/**
 * Converts an `OpenAI` client, `client.chat.completions`, or `client.responses` resource
 * into a `ChatClientAgent`, matching `.NET` `AsAIAgent`.
 */
export function asAIAgent(target: OpenAITarget, options?: OpenAIAgentOptions): ChatClientAgent {
  const useResponses = isResponsesTarget(target, options?.api);
  let chatClient: ChatClient;

  if (useResponses) {
    if ("chat" in target && !("responses" in target && target.responses)) {
      throw new TypeError("Supplied OpenAI client does not expose a 'responses' resource.");
    }
    chatClient = new OpenAIResponsesChatClient(
      target as OpenAIResponsesLike | OpenAIResponsesResourceLike,
      {
        defaultModelId: options?.model,
        disableStoredOutput: options?.disableStoredOutput,
        disableReasoningEncryptedContent: options?.disableReasoningEncryptedContent,
      },
    );
  } else {
    chatClient = new OpenAIChatCompletionsClient(
      target as OpenAIChatCompletionsLike | OpenAIChatCompletionsResourceLike,
      options?.model,
    );
  }

  if (options?.clientFactory) {
    chatClient = options.clientFactory(chatClient);
  }

  return new ChatClientAgent(chatClient, options);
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

declare module "openai" {
  interface OpenAI {
    asAIAgent(options?: OpenAIAgentOptions): ChatClientAgent;
    asChatClient(model?: string): OpenAIChatCompletionsClient;
  }
}

declare module "openai/resources/chat/completions/completions" {
  interface Completions {
    asAIAgent(options?: Omit<OpenAIAgentOptions, "api">): ChatClientAgent;
    asChatClient(model?: string): OpenAIChatCompletionsClient;
  }
}

declare module "openai/resources/responses/responses" {
  interface Responses {
    asAIAgent(options?: Omit<OpenAIAgentOptions, "api">): ChatClientAgent;
    asChatClient(optionsOrModel?: string | OpenAIResponsesClientOptions): OpenAIResponsesChatClient;
    asChatClientWithStoredOutputDisabled(
      model?: string,
      includeReasoningEncryptedContent?: boolean,
    ): OpenAIResponsesChatClient;
  }
}

declare module "@rogerbarreto/agents-ai-abstractions" {
  interface AgentResponse {
    asOpenAIChatCompletion(): ChatCompletion;
    asOpenAIResponse(): OpenAIResponse;
  }
}

function defineMethod<T extends object>(
  proto: T,
  name: string,
  fn: (...args: never[]) => unknown,
): void {
  if (!Object.hasOwn(proto, name)) {
    Object.defineProperty(proto, name, {
      value: fn,
      configurable: true,
      writable: true,
      enumerable: false,
    });
  }
}

defineMethod(
  OpenAI.prototype,
  "asAIAgent",
  function asAIAgentMethod(this: OpenAI, options?: OpenAIAgentOptions) {
    return asAIAgent(this, options);
  },
);
defineMethod(
  OpenAI.prototype,
  "asChatClient",
  function asChatClientMethod(this: OpenAI, model?: string) {
    return new OpenAIChatCompletionsClient(this, model);
  },
);

defineMethod(
  Completions.prototype,
  "asAIAgent",
  function asCompletionsAgentMethod(this: Completions, options?: Omit<OpenAIAgentOptions, "api">) {
    return asAIAgent(this, { ...options, api: "chatCompletions" });
  },
);
defineMethod(
  Completions.prototype,
  "asChatClient",
  function asCompletionsChatClientMethod(this: Completions, model?: string) {
    return new OpenAIChatCompletionsClient(this, model);
  },
);

defineMethod(
  Responses.prototype,
  "asAIAgent",
  function asResponsesAgentMethod(this: Responses, options?: Omit<OpenAIAgentOptions, "api">) {
    return asAIAgent(this, { ...options, api: "responses" });
  },
);
defineMethod(
  Responses.prototype,
  "asChatClient",
  function asResponsesChatClientMethod(
    this: Responses,
    optionsOrModel?: string | OpenAIResponsesClientOptions,
  ) {
    const opts =
      typeof optionsOrModel === "string" ? { defaultModelId: optionsOrModel } : optionsOrModel;
    return new OpenAIResponsesChatClient(this, opts);
  },
);
defineMethod(
  Responses.prototype,
  "asChatClientWithStoredOutputDisabled",
  function asStatelessMethod(
    this: Responses,
    model?: string,
    includeReasoningEncryptedContent = true,
  ) {
    return asChatClientWithStoredOutputDisabled(this, model, includeReasoningEncryptedContent);
  },
);

defineMethod(
  AgentResponse.prototype,
  "asOpenAIChatCompletion",
  function asCompletionMethod(this: AgentResponse) {
    return asOpenAIChatCompletion(this);
  },
);
defineMethod(
  AgentResponse.prototype,
  "asOpenAIResponse",
  function asRespMethod(this: AgentResponse) {
    return asOpenAIResponse(this);
  },
);
