import { randomUUID } from "node:crypto";
import type { ChatMessage } from "@rogerbarreto/agents-ai-abstractions";
import {
  AIAgent,
  type AIFunction,
  type AITool,
  type ChatClient,
  type ChatOptions,
  type ChatRequestOptions,
  type ChatResponse,
  type ChatResponseUpdate,
  CoreFeatureIndex,
  DelegatingChatClient,
  type FunctionApprovalRequestContent,
  type FunctionApprovalResponseContent,
  type FunctionCallContent,
  type FunctionResultContent,
  functionResultContent,
  isAIFunction,
  isApprovalRequiredAIFunction,
  markFeatureUsed,
  type UsageDetails,
} from "@rogerbarreto/agents-ai-abstractions";
import {
  getActiveFunctionInvocationMiddlewares,
  wrapToolWithMiddleware,
} from "./chat-client/routing-and-injection.js";

export interface FunctionInvokingChatClientOptions {
  readonly maximumIterationsPerRequest?: number;
  readonly allowConcurrentInvocation?: boolean;
}

const DEFAULT_MAX_ITERATIONS = 40;

function mergeUsage(first?: UsageDetails, second?: UsageDetails): UsageDetails | undefined {
  if (!first) {
    return second;
  }
  if (!second) {
    return first;
  }
  const add = (a?: number, b?: number): number | undefined =>
    a !== undefined || b !== undefined ? (a ?? 0) + (b ?? 0) : undefined;
  return {
    inputTokenCount: add(first.inputTokenCount, second.inputTokenCount),
    outputTokenCount: add(first.outputTokenCount, second.outputTokenCount),
    totalTokenCount: add(first.totalTokenCount, second.totalTokenCount),
    cachedInputTokenCount: add(first.cachedInputTokenCount, second.cachedInputTokenCount),
    reasoningTokenCount: add(first.reasoningTokenCount, second.reasoningTokenCount),
  };
}

function buildToolMap(tools?: readonly AITool[]): Map<string, AITool> {
  const map = new Map<string, AITool>();
  if (!tools) {
    return map;
  }
  const middlewares = getActiveFunctionInvocationMiddlewares();
  const runCtx = AIAgent.currentRunContext;

  for (const rawTool of tools) {
    let effectiveTool = rawTool;
    if (middlewares.length > 0 && runCtx) {
      for (let i = middlewares.length - 1; i >= 0; i--) {
        const mw = middlewares[i];
        if (mw) {
          effectiveTool = wrapToolWithMiddleware(effectiveTool, runCtx.agent, runCtx.session, mw);
        }
      }
    }
    map.set(effectiveTool.name, effectiveTool);
  }
  return map;
}

async function invokeSingleFunction(
  fn: AIFunction<unknown, unknown>,
  call: FunctionCallContent,
  signal?: AbortSignal,
): Promise<FunctionResultContent> {
  try {
    const output = await fn.invoke(call.arguments, { callId: call.callId, signal });
    return functionResultContent(call.callId, output, { name: call.name });
  } catch (error) {
    // Always emit a matching FunctionResultContent even on failure so upstream model APIs
    // never receive an orphaned FunctionCallContent without a corresponding tool result.
    const message = error instanceof Error ? error.message : String(error);
    return functionResultContent(call.callId, message, {
      name: call.name,
      isError: true,
    });
  }
}

async function resolveApprovalResponses(
  messages: readonly ChatMessage[],
  toolMap: ReadonlyMap<string, AITool>,
  signal?: AbortSignal,
): Promise<ChatMessage[]> {
  const resolved: ChatMessage[] = [];

  for (const message of messages) {
    const approvalResponses = message.contents.filter(
      (c): c is FunctionApprovalResponseContent => c.kind === "functionApprovalResponse",
    );
    if (approvalResponses.length === 0) {
      resolved.push(message);
      continue;
    }

    const resultContents: FunctionResultContent[] = [];
    for (const response of approvalResponses) {
      const call = response.functionCall;
      if (!response.approved) {
        resultContents.push(
          functionResultContent(
            call.callId,
            response.reason ?? `Execution of tool '${call.name}' was denied by user.`,
            { name: call.name, isError: true },
          ),
        );
        continue;
      }

      const registeredTool = toolMap.get(call.name);
      if (!registeredTool) {
        resultContents.push(
          functionResultContent(call.callId, `Tool '${call.name}' is no longer registered.`, {
            name: call.name,
            isError: true,
          }),
        );
        continue;
      }

      const executable = isApprovalRequiredAIFunction(registeredTool)
        ? registeredTool.innerFunction
        : isAIFunction(registeredTool)
          ? registeredTool
          : undefined;

      if (!executable) {
        resultContents.push(
          functionResultContent(call.callId, `Tool '${call.name}' is not locally invocable.`, {
            name: call.name,
            isError: true,
          }),
        );
        continue;
      }

      resultContents.push(await invokeSingleFunction(executable, call, signal));
    }

    resolved.push({
      role: "tool",
      contents: resultContents,
    });
  }

  return resolved;
}

/**
 * Middleware `ChatClient` that executes `AIFunction` tool calls in a bounded loop and
 * pauses cleanly with `FunctionApprovalRequestContent` when an `ApprovalRequiredAIFunction`
 * is invoked, matching `.NET` `FunctionInvokingChatClient`.
 */
export class FunctionInvokingChatClient extends DelegatingChatClient {
  public readonly maximumIterationsPerRequest: number;
  public readonly allowConcurrentInvocation: boolean;

  public constructor(innerClient: ChatClient, options?: FunctionInvokingChatClientOptions) {
    super(innerClient);
    this.maximumIterationsPerRequest =
      options?.maximumIterationsPerRequest ?? DEFAULT_MAX_ITERATIONS;
    this.allowConcurrentInvocation = options?.allowConcurrentInvocation ?? false;
  }

  public override async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    markFeatureUsed(CoreFeatureIndex.FunctionInvokingChatClient);

    const chatOptions: ChatOptions | undefined = options?.chatOptions;
    const toolMap = buildToolMap(chatOptions?.tools);
    const workingMessages = await resolveApprovalResponses(messages, toolMap, options?.signal);
    const generatedMessages: ChatMessage[] = [];
    let accumulatedUsage: UsageDetails | undefined;
    let lastResponse: ChatResponse | undefined;

    for (let iteration = 0; iteration < this.maximumIterationsPerRequest; iteration++) {
      options?.signal?.throwIfAborted();
      const response = await super.getResponse(workingMessages, options);
      lastResponse = response;
      accumulatedUsage = mergeUsage(accumulatedUsage, response.usage);

      const functionCalls: FunctionCallContent[] = [];
      for (const msg of response.messages) {
        for (const content of msg.contents) {
          if (content.kind === "functionCall") {
            functionCalls.push(content);
          }
        }
      }

      if (functionCalls.length === 0 || toolMap.size === 0) {
        generatedMessages.push(...response.messages);
        return {
          ...response,
          messages: generatedMessages,
          usage: accumulatedUsage,
        };
      }

      // Check whether any requested call requires explicit human approval before executing.
      const approvalRequests: FunctionApprovalRequestContent[] = [];
      for (const call of functionCalls) {
        const tool = toolMap.get(call.name);
        if (tool && isApprovalRequiredAIFunction(tool)) {
          approvalRequests.push({
            kind: "functionApprovalRequest",
            id: `approval_${randomUUID().replaceAll("-", "")}`,
            functionCall: call,
          });
        }
      }

      if (approvalRequests.length > 0) {
        const pausedMessages = response.messages.map((msg, idx) =>
          idx === response.messages.length - 1
            ? { ...msg, contents: [...msg.contents, ...approvalRequests] }
            : msg,
        );
        generatedMessages.push(...pausedMessages);
        return {
          ...response,
          messages: generatedMessages,
          usage: accumulatedUsage,
        };
      }

      generatedMessages.push(...response.messages);
      workingMessages.push(...response.messages);

      const executeCall = async (call: FunctionCallContent): Promise<FunctionResultContent> => {
        const tool = toolMap.get(call.name);
        if (!tool || !isAIFunction(tool)) {
          return functionResultContent(
            call.callId,
            `Unknown or non-executable tool '${call.name}'.`,
            {
              name: call.name,
              isError: true,
            },
          );
        }
        return await invokeSingleFunction(tool, call, options?.signal);
      };

      const toolResults: FunctionResultContent[] = [];
      if (this.allowConcurrentInvocation) {
        toolResults.push(...(await Promise.all(functionCalls.map(executeCall))));
      } else {
        for (const call of functionCalls) {
          toolResults.push(await executeCall(call));
        }
      }

      const toolMessage: ChatMessage = {
        role: "tool",
        contents: toolResults,
      };
      generatedMessages.push(toolMessage);
      workingMessages.push(toolMessage);
    }

    return {
      messages: generatedMessages,
      responseId: lastResponse?.responseId,
      conversationId: lastResponse?.conversationId,
      modelId: lastResponse?.modelId,
      createdAt: lastResponse?.createdAt,
      finishReason: "length",
      usage: accumulatedUsage,
    };
  }

  public override async *getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate> {
    markFeatureUsed(CoreFeatureIndex.FunctionInvokingChatClient);

    const chatOptions = options?.chatOptions;
    const toolMap = buildToolMap(chatOptions?.tools);
    const workingMessages = await resolveApprovalResponses(messages, toolMap, options?.signal);

    for (let iteration = 0; iteration < this.maximumIterationsPerRequest; iteration++) {
      options?.signal?.throwIfAborted();
      const turnCalls: FunctionCallContent[] = [];
      const assistantContents: ChatMessage["contents"][number][] = [];

      for await (const update of super.getStreamingResponse(workingMessages, options)) {
        yield update;
        for (const content of update.contents) {
          if (content.kind !== "usage") {
            assistantContents.push(content);
          }
          if (content.kind === "functionCall") {
            turnCalls.push(content);
          }
        }
      }

      if (turnCalls.length === 0 || toolMap.size === 0) {
        return;
      }

      const approvalRequests: FunctionApprovalRequestContent[] = [];
      for (const call of turnCalls) {
        const tool = toolMap.get(call.name);
        if (tool && isApprovalRequiredAIFunction(tool)) {
          approvalRequests.push({
            kind: "functionApprovalRequest",
            id: `approval_${randomUUID().replaceAll("-", "")}`,
            functionCall: call,
          });
        }
      }

      if (approvalRequests.length > 0) {
        yield {
          role: "assistant",
          contents: approvalRequests,
        };
        return;
      }

      workingMessages.push({
        role: "assistant",
        contents: assistantContents,
      });

      const toolResults: FunctionResultContent[] = [];
      for (const call of turnCalls) {
        const tool = toolMap.get(call.name);
        if (!tool || !isAIFunction(tool)) {
          toolResults.push(
            functionResultContent(call.callId, `Unknown or non-executable tool '${call.name}'.`, {
              name: call.name,
              isError: true,
            }),
          );
        } else {
          toolResults.push(await invokeSingleFunction(tool, call, options?.signal));
        }
      }

      yield {
        role: "tool",
        contents: toolResults,
      };
      workingMessages.push({
        role: "tool",
        contents: toolResults,
      });
    }
  }
}
