import { type AIContent, textContent } from "./contents.js";

export type ChatRole = "system" | "developer" | "user" | "assistant" | "tool";

/**
 * Identifies where a request message originated during an agent invocation.
 * Used by `ChatHistoryProvider` and `AIContextProvider` to avoid persisting
 * already-stored history messages or feeding injected context back into context retrieval.
 */
export type AgentRequestMessageSourceType =
  "external" | "chatHistory" | "aiContextProvider" | "middleware";

export interface AgentRequestMessageSourceAttribution {
  readonly sourceType: AgentRequestMessageSourceType;
  readonly sourceId?: string;
}

export const AGENT_REQUEST_MESSAGE_SOURCE_KEY = "agent_framework.message_source";

export interface ChatMessage {
  readonly role: ChatRole;
  readonly contents: readonly AIContent[];
  readonly authorName?: string;
  readonly messageId?: string;
  readonly createdAt?: string;
  readonly rawRepresentation?: unknown;
  readonly additionalProperties?: Readonly<Record<string, unknown>>;
}

export function createTextMessage(
  role: ChatRole,
  text: string,
  options?: Omit<ChatMessage, "role" | "contents">,
): ChatMessage {
  return {
    role,
    contents: [textContent(text)],
    ...options,
  };
}

export function getMessageText(message: ChatMessage): string {
  let result = "";
  for (const part of message.contents) {
    if (part.kind === "text") {
      result += part.text;
    }
  }
  return result;
}

export function getMessagesText(messages: readonly ChatMessage[]): string {
  const segments: string[] = [];
  for (const message of messages) {
    const text = getMessageText(message);
    if (text.length > 0) {
      segments.push(text);
    }
  }
  return segments.join("\n");
}

export function normalizeChatMessages(
  input: string | ChatMessage | readonly ChatMessage[],
): ChatMessage[] {
  if (typeof input === "string") {
    return [createTextMessage("user", input)];
  }
  if (Array.isArray(input)) {
    return [...input];
  }
  return [input as ChatMessage];
}

export function getAgentRequestMessageSourceType(
  message: ChatMessage,
): AgentRequestMessageSourceType {
  const attribution = message.additionalProperties?.[AGENT_REQUEST_MESSAGE_SOURCE_KEY] as
    | AgentRequestMessageSourceAttribution
    | undefined;
  return attribution?.sourceType ?? "external";
}

export function getAgentRequestMessageSourceId(message: ChatMessage): string | undefined {
  const attribution = message.additionalProperties?.[AGENT_REQUEST_MESSAGE_SOURCE_KEY] as
    | AgentRequestMessageSourceAttribution
    | undefined;
  return attribution?.sourceId;
}

/**
 * Returns a shallow copy of `message` stamped with source attribution.
 * Never mutates `message.additionalProperties` in place because the caller may reuse
 * the same message instance across runs or branches.
 */
export function withAgentRequestMessageSource(
  message: ChatMessage,
  sourceType: AgentRequestMessageSourceType,
  sourceId?: string,
): ChatMessage {
  const attribution: AgentRequestMessageSourceAttribution = {
    sourceType,
    ...(sourceId !== undefined ? { sourceId } : {}),
  };
  return {
    ...message,
    additionalProperties: {
      ...message.additionalProperties,
      [AGENT_REQUEST_MESSAGE_SOURCE_KEY]: attribution,
    },
  };
}
