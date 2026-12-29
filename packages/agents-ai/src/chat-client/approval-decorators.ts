import {
  type AgentSession,
  AIAgent,
  type AIContent,
  type AITool,
  type ChatClient,
  type ChatMessage,
  type ChatRequestOptions,
  type ChatResponse,
  type ChatResponseUpdate,
  createApprovalResponse,
  DelegatingChatClient,
  type FunctionApprovalRequestContent,
  type FunctionApprovalResponseContent,
  type FunctionCallContent,
  functionCallContent,
  isAIFunction,
  isApprovalRequiredAIFunction,
  type JsonObject,
  type JsonValue,
} from "@rogerbarreto/agents-ai-abstractions";

interface RecordedApprovalSnapshot {
  readonly id: string;
  readonly callId: string;
  readonly name: string;
  readonly arguments: JsonObject;
  readonly poisoned?: boolean;
}

const APPROVAL_BINDING_STATE_KEY = "ApprovalResponseBindingChatClient";
const APPROVAL_BYPASS_STATE_KEY = "ApprovalNotRequiredFunctionBypassingChatClient";
const INVOCABLE_BYPASS_STATE_KEY = "InvocableFunctionBypassingChatClient";

function sameCall(a: RecordedApprovalSnapshot, b: FunctionCallContent): boolean {
  return (
    a.callId === b.callId &&
    a.name === b.name &&
    JSON.stringify(a.arguments) === JSON.stringify(b.arguments)
  );
}

function readSnapshots(session: AgentSession, key: string): Map<string, RecordedApprovalSnapshot> {
  const raw = session.stateBag.getValue<RecordedApprovalSnapshot[]>(key);
  const map = new Map<string, RecordedApprovalSnapshot>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      map.set(item.id, item);
    }
  }
  return map;
}

function writeSnapshots(
  session: AgentSession,
  key: string,
  snapshots: ReadonlyMap<string, RecordedApprovalSnapshot>,
): void {
  if (snapshots.size === 0) {
    session.stateBag.tryRemoveValue(key);
    return;
  }
  session.stateBag.setValue(key, [...snapshots.values()] as unknown as JsonValue);
}

function recordRequestIntoMap(
  map: Map<string, RecordedApprovalSnapshot>,
  req: FunctionApprovalRequestContent,
): void {
  const existing = map.get(req.id);
  const serializedArgs = JSON.parse(JSON.stringify(req.functionCall.arguments ?? {})) as JsonObject;
  if (existing) {
    if (!sameCall(existing, req.functionCall)) {
      // Conflicting function calls sharing one approval ID poison that ID so neither executes.
      map.set(req.id, { ...existing, poisoned: true });
    }
    return;
  }
  map.set(req.id, {
    id: req.id,
    callId: req.functionCall.callId,
    name: req.functionCall.name,
    arguments: serializedArgs,
  });
}

/**
 * Validates and rebinds incoming `FunctionApprovalResponseContent` items against pending
 * approval snapshots recorded in `AgentSession.stateBag`, matching `.NET` `ApprovalResponseBindingChatClient`.
 */
export class ApprovalResponseBindingChatClient extends DelegatingChatClient {
  public constructor(innerClient: ChatClient) {
    super(innerClient);
  }

  private bindIncomingMessages(
    messages: readonly ChatMessage[],
    pending: ReadonlyMap<string, RecordedApprovalSnapshot>,
  ): {
    boundMessages: ChatMessage[];
    consumedIds: Set<string>;
  } {
    const consumedIds = new Set<string>();
    const settledCallIds = new Set<string>();
    for (const msg of messages) {
      for (const c of msg.contents) {
        if (c.kind === "functionResult") {
          settledCallIds.add(c.callId);
        }
      }
    }

    const boundMessages: ChatMessage[] = [];
    for (const msg of messages) {
      let hasApprovalResponse = false;
      const rewritten: AIContent[] = [];

      for (const content of msg.contents) {
        if (content.kind !== "functionApprovalResponse") {
          rewritten.push(content);
          continue;
        }
        hasApprovalResponse = true;

        // Drop unknown, already-consumed, or poisoned approval IDs.
        if (consumedIds.has(content.id)) {
          continue;
        }
        const recorded = pending.get(content.id);
        if (!recorded || recorded.poisoned) {
          continue;
        }

        consumedIds.add(content.id);
        settledCallIds.add(recorded.callId);

        // Rebind the function call to the recorded snapshot so caller-tampered arguments are ignored.
        rewritten.push({
          kind: "functionApprovalResponse",
          id: recorded.id,
          approved: content.approved,
          reason: content.reason,
          functionCall: functionCallContent(recorded.callId, recorded.name, recorded.arguments),
        });
      }

      if (!hasApprovalResponse || rewritten.length > 0) {
        boundMessages.push(hasApprovalResponse ? { ...msg, contents: rewritten } : msg);
      }
    }

    // Automatically reject any remaining unanswered pending requests not already settled by a FunctionResultContent.
    const autoRejections: FunctionApprovalResponseContent[] = [];
    for (const [id, snapshot] of pending.entries()) {
      if (!consumedIds.has(id) && !settledCallIds.has(snapshot.callId)) {
        consumedIds.add(id);
        autoRejections.push({
          kind: "functionApprovalResponse",
          id,
          approved: false,
          reason: snapshot.poisoned
            ? "Approval request ID was poisoned by conflicting calls."
            : "Pending tool approval request went unanswered.",
          functionCall: functionCallContent(snapshot.callId, snapshot.name, snapshot.arguments),
        });
      }
    }

    if (autoRejections.length > 0) {
      boundMessages.unshift({
        role: "tool",
        contents: autoRejections,
      });
    }

    return { boundMessages, consumedIds };
  }

  public override async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    const session = AIAgent.currentRunContext?.session;
    if (!session) {
      return await super.getResponse(messages, options);
    }

    const pending = readSnapshots(session, APPROVAL_BINDING_STATE_KEY);
    const { boundMessages, consumedIds } = this.bindIncomingMessages(messages, pending);

    const response = await super.getResponse(boundMessages, options);

    // Commit consumed removals and newly emitted requests only after the inner call succeeds.
    for (const id of consumedIds) {
      pending.delete(id);
    }
    for (const msg of response.messages) {
      for (const content of msg.contents) {
        if (content.kind === "functionApprovalRequest") {
          recordRequestIntoMap(pending, content);
        }
      }
    }
    writeSnapshots(session, APPROVAL_BINDING_STATE_KEY, pending);
    return response;
  }

  public override async *getStreamingResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): AsyncIterable<ChatResponseUpdate> {
    const session = AIAgent.currentRunContext?.session;
    if (!session) {
      yield* super.getStreamingResponse(messages, options);
      return;
    }

    const pending = readSnapshots(session, APPROVAL_BINDING_STATE_KEY);
    const { boundMessages, consumedIds } = this.bindIncomingMessages(messages, pending);

    const newlyEmitted = new Map<string, RecordedApprovalSnapshot>();
    let completed = false;

    try {
      for await (const update of super.getStreamingResponse(boundMessages, options)) {
        for (const content of update.contents) {
          if (content.kind === "functionApprovalRequest") {
            recordRequestIntoMap(newlyEmitted, content);
          }
        }
        yield update;
      }
      completed = true;
    } finally {
      if (completed) {
        for (const id of consumedIds) {
          pending.delete(id);
        }
      }
      // Always record approval requests already yielded to the consumer even on early stream exit.
      for (const [id, snap] of newlyEmitted.entries()) {
        const prev = pending.get(id);
        if (prev && prev.callId !== snap.callId) {
          pending.set(id, { ...prev, poisoned: true });
        } else {
          pending.set(id, snap);
        }
      }
      writeSnapshots(session, APPROVAL_BINDING_STATE_KEY, pending);
    }
  }
}

function buildValidatedToolMap(tools?: readonly AITool[]): Map<string, AITool> {
  const map = new Map<string, AITool>();
  if (!tools) {
    return map;
  }
  for (const tool of tools) {
    const existing = map.get(tool.name);
    if (existing) {
      const existingGated = isApprovalRequiredAIFunction(existing);
      const currentGated = isApprovalRequiredAIFunction(tool);
      if (existingGated !== currentGated) {
        throw new Error(
          `Conflicting approval requirements for duplicate tool name '${tool.name}'.`,
        );
      }
    }
    map.set(tool.name, tool);
  }
  return map;
}

/**
 * Strips `FunctionApprovalRequestContent` items for approval-free tools in mixed batches,
 * persisting them in session state and re-validating tool approval requirements on the next turn
 * (matching `.NET` `ApprovalNotRequiredFunctionBypassingChatClient`).
 */
export class ApprovalNotRequiredFunctionBypassingChatClient extends DelegatingChatClient {
  public constructor(innerClient: ChatClient) {
    super(innerClient);
  }

  private injectBypassedResponses(
    messages: readonly ChatMessage[],
    bypassed: ReadonlyMap<string, RecordedApprovalSnapshot>,
    toolMap: ReadonlyMap<string, AITool>,
  ): ChatMessage[] {
    if (bypassed.size === 0) {
      return [...messages];
    }

    const injected: FunctionApprovalResponseContent[] = [];
    for (const snap of bypassed.values()) {
      const currentTool = toolMap.get(snap.name);
      // Re-check current tool approval status: if upgraded to approval-required or removed, reject!
      const stillApprovalFree =
        currentTool !== undefined &&
        isAIFunction(currentTool) &&
        !isApprovalRequiredAIFunction(currentTool);

      injected.push({
        kind: "functionApprovalResponse",
        id: snap.id,
        approved: stillApprovalFree,
        reason: stillApprovalFree
          ? undefined
          : `Tool '${snap.name}' now requires human approval or is unavailable.`,
        functionCall: functionCallContent(snap.callId, snap.name, snap.arguments),
      });
    }

    return [{ role: "tool", contents: injected }, ...messages];
  }

  public override async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    const toolMap = buildValidatedToolMap(options?.chatOptions?.tools);
    const session = AIAgent.currentRunContext?.session;
    if (!session) {
      return await super.getResponse(messages, options);
    }

    const previousBypassed = readSnapshots(session, APPROVAL_BYPASS_STATE_KEY);
    const augmentedMessages = this.injectBypassedResponses(messages, previousBypassed, toolMap);
    const response = await super.getResponse(augmentedMessages, options);

    const nextBypassed = new Map<string, RecordedApprovalSnapshot>();
    const filteredMessages: ChatMessage[] = [];

    for (const msg of response.messages) {
      const hadContents = msg.contents.length > 0;
      const keptContents: AIContent[] = [];
      for (const content of msg.contents) {
        if (content.kind === "functionApprovalRequest") {
          const tool = toolMap.get(content.functionCall.name);
          if (tool && isAIFunction(tool) && !isApprovalRequiredAIFunction(tool)) {
            recordRequestIntoMap(nextBypassed, content);
            continue;
          }
        }
        keptContents.push(content);
      }
      if (!hadContents || keptContents.length > 0) {
        filteredMessages.push(hadContents ? { ...msg, contents: keptContents } : msg);
      }
    }

    writeSnapshots(session, APPROVAL_BYPASS_STATE_KEY, nextBypassed);
    return {
      ...response,
      messages: filteredMessages,
    };
  }
}

/**
 * Defers locally invocable `AIFunction` calls when mixed with frontend/declaration-only `AITool`
 * calls in the same turn, resuming them on the next turn via `ifbcc_<callId>` synthetic responses
 * (matching `.NET` `InvocableFunctionBypassingChatClient`).
 */
export class InvocableFunctionBypassingChatClient extends DelegatingChatClient {
  public constructor(innerClient: ChatClient) {
    super(innerClient);
  }

  public override async getResponse(
    messages: readonly ChatMessage[],
    options?: ChatRequestOptions,
  ): Promise<ChatResponse> {
    const toolMap = buildValidatedToolMap(options?.chatOptions?.tools);
    const session = AIAgent.currentRunContext?.session;
    if (!session) {
      return await super.getResponse(messages, options);
    }

    const deferred = readSnapshots(session, INVOCABLE_BYPASS_STATE_KEY);
    let workingMessages = [...messages];

    if (deferred.size > 0) {
      // Remove deferred state immediately before resuming to prevent duplicate side effects on partial failure.
      session.stateBag.tryRemoveValue(INVOCABLE_BYPASS_STATE_KEY);
      const syntheticResponses: FunctionApprovalResponseContent[] = [];
      for (const snap of deferred.values()) {
        const tool = toolMap.get(snap.name);
        const canAutoRun =
          tool !== undefined && isAIFunction(tool) && !isApprovalRequiredAIFunction(tool);
        syntheticResponses.push(
          createApprovalResponse(
            {
              kind: "functionApprovalRequest",
              id: `ifbcc_${snap.callId}`,
              functionCall: functionCallContent(snap.callId, snap.name, snap.arguments),
            },
            canAutoRun,
            canAutoRun
              ? undefined
              : `Deferred tool '${snap.name}' cannot execute without approval.`,
          ),
        );
      }
      workingMessages = [{ role: "tool", contents: syntheticResponses }, ...workingMessages];
    }

    const response = await super.getResponse(workingMessages, options);

    const allCalls: FunctionCallContent[] = [];
    for (const m of response.messages) {
      for (const c of m.contents) {
        if (c.kind === "functionCall") {
          allCalls.push(c);
        }
      }
    }

    const hasBackendCall = allCalls.some((c) => {
      const t = toolMap.get(c.name);
      return t !== undefined && (isAIFunction(t) || isApprovalRequiredAIFunction(t));
    });
    const hasFrontendDeclarationCall = allCalls.some((c) => {
      const t = toolMap.get(c.name);
      return t !== undefined && !isAIFunction(t) && !isApprovalRequiredAIFunction(t);
    });

    if (!hasBackendCall || !hasFrontendDeclarationCall) {
      return response;
    }

    const nextDeferred = new Map<string, RecordedApprovalSnapshot>();
    const rewrittenMessages = response.messages.map((msg) => ({
      ...msg,
      contents: msg.contents.filter((c) => {
        if (c.kind !== "functionCall") {
          return true;
        }
        const t = toolMap.get(c.name);
        if (t && (isAIFunction(t) || isApprovalRequiredAIFunction(t))) {
          nextDeferred.set(c.callId, {
            id: `ifbcc_${c.callId}`,
            callId: c.callId,
            name: c.name,
            arguments: JSON.parse(JSON.stringify(c.arguments ?? {})) as JsonObject,
          });
          return false;
        }
        return true;
      }),
    }));

    writeSnapshots(session, INVOCABLE_BYPASS_STATE_KEY, nextDeferred);
    return {
      ...response,
      messages: rewrittenMessages,
    };
  }
}
