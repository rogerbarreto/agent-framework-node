import type { ChatMessage, ChatResponseUpdate } from "@rogerbarreto/agents-ai-abstractions";

export const CHAT_CLIENT_AGENT_CONTINUATION_TOKEN_TYPE = "chatClientAgentContinuationToken";

interface WireContinuationPayload {
  readonly type: string;
  readonly innerToken: string;
  readonly inputMessages?: string;
  readonly responseUpdates?: string;
}

/**
 * Serializable continuation token wrapper for resumable/background `ChatClientAgent` runs,
 * matching `.NET` `ChatClientAgentContinuationToken` JSON wire representation.
 */
export class ChatClientAgentContinuationToken {
  public readonly innerToken: string;
  public readonly inputMessages?: readonly ChatMessage[];
  public readonly responseUpdates?: readonly ChatResponseUpdate[];

  public constructor(init: {
    innerToken: string;
    inputMessages?: readonly ChatMessage[];
    responseUpdates?: readonly ChatResponseUpdate[];
  }) {
    if (!init.innerToken || init.innerToken.trim().length === 0) {
      throw new RangeError("innerToken must be a non-empty string.");
    }
    this.innerToken = init.innerToken;
    this.inputMessages =
      init.inputMessages && init.inputMessages.length > 0 ? [...init.inputMessages] : undefined;
    this.responseUpdates =
      init.responseUpdates && init.responseUpdates.length > 0
        ? [...init.responseUpdates]
        : undefined;
  }

  public serialize(): string {
    // Keep "type" as the first serialized property to match the .NET wire contract.
    const payload: Record<string, string> = {
      type: CHAT_CLIENT_AGENT_CONTINUATION_TOKEN_TYPE,
      innerToken: this.innerToken,
    };
    if (this.inputMessages && this.inputMessages.length > 0) {
      payload.inputMessages = JSON.stringify(this.inputMessages);
    }
    if (this.responseUpdates && this.responseUpdates.length > 0) {
      payload.responseUpdates = JSON.stringify(this.responseUpdates);
    }
    return JSON.stringify(payload);
  }

  public toString(): string {
    return this.serialize();
  }

  public static deserialize(
    token: string | ChatClientAgentContinuationToken,
  ): ChatClientAgentContinuationToken {
    if (token instanceof ChatClientAgentContinuationToken) {
      return token;
    }
    if (typeof token !== "string" || token.trim().length === 0) {
      throw new RangeError("Continuation token must be a non-empty JSON string.");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(token);
    } catch {
      throw new RangeError("Malformed continuation token JSON.");
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new RangeError("Continuation token JSON must be an object.");
    }

    const record = parsed as Partial<WireContinuationPayload> & Record<string, unknown>;
    if (record.type !== CHAT_CLIENT_AGENT_CONTINUATION_TOKEN_TYPE) {
      throw new RangeError(
        `Unexpected continuation token type '${String(record.type)}'; expected '${CHAT_CLIENT_AGENT_CONTINUATION_TOKEN_TYPE}'.`,
      );
    }
    if (typeof record.innerToken !== "string" || record.innerToken.trim().length === 0) {
      throw new RangeError("Continuation token is missing a valid 'innerToken' string.");
    }

    let inputMessages: ChatMessage[] | undefined;
    if ("inputMessages" in record && record.inputMessages !== undefined) {
      if (typeof record.inputMessages !== "string") {
        throw new RangeError("Continuation token 'inputMessages' field must be a JSON string.");
      }
      const decoded = JSON.parse(record.inputMessages) as unknown;
      if (!Array.isArray(decoded)) {
        throw new RangeError("Decoded 'inputMessages' must be an array.");
      }
      inputMessages = decoded as ChatMessage[];
    }

    let responseUpdates: ChatResponseUpdate[] | undefined;
    if ("responseUpdates" in record && record.responseUpdates !== undefined) {
      if (typeof record.responseUpdates !== "string") {
        throw new RangeError("Continuation token 'responseUpdates' field must be a JSON string.");
      }
      const decoded = JSON.parse(record.responseUpdates) as unknown;
      if (!Array.isArray(decoded)) {
        throw new RangeError("Decoded 'responseUpdates' must be an array.");
      }
      responseUpdates = decoded as ChatResponseUpdate[];
    }

    return new ChatClientAgentContinuationToken({
      innerToken: record.innerToken,
      inputMessages,
      responseUpdates,
    });
  }
}
