import type { JsonObject, JsonValue } from "./json.js";

export interface BaseAIContent {
  readonly additionalProperties?: Record<string, unknown>;
  readonly rawRepresentation?: unknown;
}

export interface TextContent extends BaseAIContent {
  readonly kind: "text";
  readonly text: string;
}

export interface TextReasoningContent extends BaseAIContent {
  readonly kind: "reasoning";
  readonly text: string;
  readonly protectedData?: string;
}

export interface DataContent extends BaseAIContent {
  readonly kind: "data";
  readonly mediaType: string;
  /** Base64-encoded string or raw bytes. */
  readonly data: string | Uint8Array;
  readonly name?: string;
}

export interface UriContent extends BaseAIContent {
  readonly kind: "uri";
  readonly uri: string;
  readonly mediaType: string;
}

export interface HostedFileContent extends BaseAIContent {
  readonly kind: "hostedFile";
  readonly fileId: string;
  readonly mediaType?: string;
  readonly name?: string;
}

export interface FunctionCallContent extends BaseAIContent {
  readonly kind: "functionCall";
  readonly callId: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

export interface FunctionResultContent extends BaseAIContent {
  readonly kind: "functionResult";
  readonly callId: string;
  readonly name?: string;
  readonly result: unknown;
  readonly isError?: boolean;
}

export interface FunctionApprovalRequestContent extends BaseAIContent {
  readonly kind: "functionApprovalRequest";
  readonly id: string;
  readonly functionCall: FunctionCallContent;
}

export interface FunctionApprovalResponseContent extends BaseAIContent {
  readonly kind: "functionApprovalResponse";
  readonly id: string;
  readonly approved: boolean;
  readonly functionCall: FunctionCallContent;
  readonly reason?: string;
}

export interface McpServerToolCallContent extends BaseAIContent {
  readonly kind: "mcpServerToolCall";
  readonly callId: string;
  readonly serverName: string;
  readonly toolName: string;
  readonly arguments?: JsonObject;
}

export interface McpServerToolResultContent extends BaseAIContent {
  readonly kind: "mcpServerToolResult";
  readonly callId: string;
  readonly output?: JsonValue;
  readonly isError?: boolean;
}

export interface ErrorContent extends BaseAIContent {
  readonly kind: "error";
  readonly message: string;
  readonly errorCode?: string;
  readonly details?: string;
}

export interface UsageDetails {
  readonly inputTokenCount?: number;
  readonly outputTokenCount?: number;
  readonly totalTokenCount?: number;
  readonly cachedInputTokenCount?: number;
  readonly reasoningTokenCount?: number;
  readonly additionalCounts?: Record<string, number>;
}

export interface UsageContent extends BaseAIContent {
  readonly kind: "usage";
  readonly details: UsageDetails;
}

export type AIContent =
  | TextContent
  | TextReasoningContent
  | DataContent
  | UriContent
  | HostedFileContent
  | FunctionCallContent
  | FunctionResultContent
  | FunctionApprovalRequestContent
  | FunctionApprovalResponseContent
  | McpServerToolCallContent
  | McpServerToolResultContent
  | ErrorContent
  | UsageContent;

export function textContent(
  text: string,
  options?: Omit<TextContent, "kind" | "text">,
): TextContent {
  return { kind: "text", text, ...options };
}

export function functionCallContent(
  callId: string,
  name: string,
  args: Record<string, unknown>,
  options?: Omit<FunctionCallContent, "kind" | "callId" | "name" | "arguments">,
): FunctionCallContent {
  return { kind: "functionCall", callId, name, arguments: args, ...options };
}

export function functionResultContent(
  callId: string,
  result: unknown,
  options?: Omit<FunctionResultContent, "kind" | "callId" | "result">,
): FunctionResultContent {
  return { kind: "functionResult", callId, result, ...options };
}

export function createApprovalResponse(
  request: FunctionApprovalRequestContent,
  approved: boolean,
  reason?: string,
): FunctionApprovalResponseContent {
  return {
    kind: "functionApprovalResponse",
    id: request.id,
    approved,
    functionCall: request.functionCall,
    reason,
  };
}
