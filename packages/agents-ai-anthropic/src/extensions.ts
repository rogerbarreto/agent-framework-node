import Anthropic from "@anthropic-ai/sdk";
import { Beta } from "@anthropic-ai/sdk/resources/beta/beta";
import { Messages as BetaMessages } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import {
  type Message as AnthropicMessage,
  Messages,
} from "@anthropic-ai/sdk/resources/messages/messages";
import {
  AgentResponse,
  type ChatClient,
  ChatClientAgent,
  type ChatClientAgentOptions,
} from "@rogerbarreto/agents-ai";
import {
  AnthropicBetaChatClient,
  type AnthropicBetaChatClientOptions,
  type AnthropicBetaMessagesLike,
  type AnthropicBetaMessagesResourceLike,
  AnthropicChatClient,
  type AnthropicChatClientOptions,
  type AnthropicMessagesLike,
  type AnthropicMessagesResourceLike,
} from "./anthropic-chat-client.js";

export interface AnthropicAgentOptions extends ChatClientAgentOptions {
  readonly model?: string;
  readonly defaultMaxTokens?: number;
  readonly betas?: readonly string[];
  readonly clientFactory?: (innerClient: ChatClient) => ChatClient;
}

export type AnthropicTarget =
  | Anthropic
  | Messages
  | Beta
  | BetaMessages
  | AnthropicMessagesLike
  | AnthropicMessagesResourceLike
  | AnthropicBetaMessagesLike
  | AnthropicBetaMessagesResourceLike;

function isBetaTarget(target: AnthropicTarget, options?: { betas?: readonly string[] }): boolean {
  if (options?.betas !== undefined) {
    return true;
  }
  if (target instanceof Beta || target instanceof BetaMessages) {
    return true;
  }
  return false;
}

/**
 * Converts an `Anthropic` client, `client.messages`, `client.beta`, or `client.beta.messages`
 * resource into an Agent Framework `ChatClient`, matching `.NET` `AsIChatClient`.
 */
export function asChatClient(
  target: Beta | BetaMessages | AnthropicBetaMessagesResourceLike,
  optionsOrModel?: string | AnthropicBetaChatClientOptions,
): AnthropicBetaChatClient;
export function asChatClient(
  target: Anthropic | Messages | AnthropicMessagesLike | AnthropicMessagesResourceLike,
  optionsOrModel?: string | AnthropicChatClientOptions,
): AnthropicChatClient;
export function asChatClient(
  target: AnthropicTarget,
  optionsOrModel?: string | AnthropicBetaChatClientOptions,
): ChatClient;
export function asChatClient(
  target: AnthropicTarget,
  optionsOrModel?: string | AnthropicBetaChatClientOptions,
): ChatClient {
  const opts: AnthropicBetaChatClientOptions | undefined =
    typeof optionsOrModel === "string" ? { defaultModelId: optionsOrModel } : optionsOrModel;

  if (isBetaTarget(target, opts)) {
    return new AnthropicBetaChatClient(
      target as AnthropicBetaMessagesLike | AnthropicBetaMessagesResourceLike,
      opts,
    );
  }
  return new AnthropicChatClient(
    target as AnthropicMessagesLike | AnthropicMessagesResourceLike,
    opts,
  );
}

/**
 * Converts an `Anthropic` client, `client.messages`, `client.beta`, or `client.beta.messages`
 * resource into a `ChatClientAgent`, matching `.NET` `AsAIAgent`.
 */
export function asAIAgent(
  target: AnthropicTarget,
  options?: AnthropicAgentOptions,
): ChatClientAgent {
  let chatClient: ChatClient = isBetaTarget(target, options)
    ? new AnthropicBetaChatClient(
        target as AnthropicBetaMessagesLike | AnthropicBetaMessagesResourceLike,
        {
          defaultModelId: options?.model,
          defaultMaxTokens: options?.defaultMaxTokens,
          betas: options?.betas,
        },
      )
    : new AnthropicChatClient(target as AnthropicMessagesLike | AnthropicMessagesResourceLike, {
        defaultModelId: options?.model,
        defaultMaxTokens: options?.defaultMaxTokens,
      });

  if (options?.clientFactory) {
    chatClient = options.clientFactory(chatClient);
  }

  return new ChatClientAgent(chatClient, options);
}

export function asAnthropicMessage(response: AgentResponse): AnthropicMessage {
  const raw = response.rawRepresentation as { rawRepresentation?: unknown } | undefined;
  const candidate = (
    raw && "content" in raw && "stop_reason" in raw ? raw : raw?.rawRepresentation
  ) as Partial<AnthropicMessage> | undefined;

  if (candidate && Array.isArray(candidate.content) && typeof candidate.id === "string") {
    return candidate as AnthropicMessage;
  }
  throw new TypeError("AgentResponse does not carry an Anthropic Message representation.");
}

declare module "@anthropic-ai/sdk" {
  interface Anthropic {
    asAIAgent(options?: AnthropicAgentOptions): ChatClientAgent;
    asChatClient(optionsOrModel?: string | AnthropicChatClientOptions): AnthropicChatClient;
  }
}

declare module "@anthropic-ai/sdk/resources/messages/messages" {
  interface Messages {
    asAIAgent(options?: AnthropicAgentOptions): ChatClientAgent;
    asChatClient(optionsOrModel?: string | AnthropicChatClientOptions): AnthropicChatClient;
  }
}

declare module "@anthropic-ai/sdk/resources/beta/beta" {
  interface Beta {
    asAIAgent(options?: AnthropicAgentOptions): ChatClientAgent;
    asChatClient(optionsOrModel?: string | AnthropicBetaChatClientOptions): AnthropicBetaChatClient;
  }
}

declare module "@anthropic-ai/sdk/resources/beta/messages/messages" {
  interface Messages {
    asAIAgent(options?: AnthropicAgentOptions): ChatClientAgent;
    asChatClient(optionsOrModel?: string | AnthropicBetaChatClientOptions): AnthropicBetaChatClient;
  }
}

declare module "@rogerbarreto/agents-ai-abstractions" {
  interface AgentResponse {
    asAnthropicMessage(): AnthropicMessage;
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
  Anthropic.prototype,
  "asAIAgent",
  function asAnthropicAgentMethod(this: Anthropic, options?: AnthropicAgentOptions) {
    return asAIAgent(this, options);
  },
);
defineMethod(
  Anthropic.prototype,
  "asChatClient",
  function asAnthropicClientMethod(
    this: Anthropic,
    optionsOrModel?: string | AnthropicChatClientOptions,
  ) {
    return asChatClient(this, optionsOrModel);
  },
);

defineMethod(
  Messages.prototype,
  "asAIAgent",
  function asMessagesAgentMethod(this: Messages, options?: AnthropicAgentOptions) {
    return asAIAgent(this, options);
  },
);
defineMethod(
  Messages.prototype,
  "asChatClient",
  function asMessagesClientMethod(
    this: Messages,
    optionsOrModel?: string | AnthropicChatClientOptions,
  ) {
    return asChatClient(this, optionsOrModel);
  },
);

defineMethod(
  Beta.prototype,
  "asAIAgent",
  function asBetaAgentMethod(this: Beta, options?: AnthropicAgentOptions) {
    return asAIAgent(this, options);
  },
);
defineMethod(
  Beta.prototype,
  "asChatClient",
  function asBetaClientMethod(
    this: Beta,
    optionsOrModel?: string | AnthropicBetaChatClientOptions,
  ) {
    return new AnthropicBetaChatClient(
      this,
      typeof optionsOrModel === "string" ? { defaultModelId: optionsOrModel } : optionsOrModel,
    );
  },
);

defineMethod(
  BetaMessages.prototype,
  "asAIAgent",
  function asBetaMessagesAgentMethod(this: BetaMessages, options?: AnthropicAgentOptions) {
    return asAIAgent(this, options);
  },
);
defineMethod(
  BetaMessages.prototype,
  "asChatClient",
  function asBetaMessagesClientMethod(
    this: BetaMessages,
    optionsOrModel?: string | AnthropicBetaChatClientOptions,
  ) {
    return new AnthropicBetaChatClient(
      this,
      typeof optionsOrModel === "string" ? { defaultModelId: optionsOrModel } : optionsOrModel,
    );
  },
);

defineMethod(
  AgentResponse.prototype,
  "asAnthropicMessage",
  function asAnthropicMessageMethod(this: AgentResponse) {
    return asAnthropicMessage(this);
  },
);
