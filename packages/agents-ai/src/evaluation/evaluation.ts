import {
  type AgentResponse,
  type AgentRunOptions,
  AIAgent,
  type AITool,
  type ChatMessage,
  createTextMessage,
  type FunctionCallContent,
  getMessageText,
} from "@rogerbarreto/agents-ai-abstractions";

export interface ExpectedToolCall {
  readonly name: string;
  readonly arguments?: Readonly<Record<string, unknown>>;
}

export interface RubricScore {
  readonly id: string;
  readonly score?: number;
  readonly applicable: boolean;
  readonly weight: number;
  readonly reason: string;
}

export interface EvalCheckResult {
  readonly checkName: string;
  readonly passed: boolean;
  readonly reason: string;
}

export type EvalCheck = (item: EvalItem) => EvalCheckResult;

export interface ConversationSplitResult {
  readonly query: string;
  readonly response: string;
}

export interface ConversationSplitter {
  split(conversation: readonly ChatMessage[]): ConversationSplitResult;
}

export const ConversationSplitters = {
  lastTurn: {
    split(conversation: readonly ChatMessage[]): ConversationSplitResult {
      let lastUserIndex = -1;
      for (let i = conversation.length - 1; i >= 0; i--) {
        if (conversation[i]?.role === "user") {
          lastUserIndex = i;
          break;
        }
      }
      if (lastUserIndex === -1) {
        return {
          query: "",
          response: conversation
            .filter((m) => m.role === "assistant")
            .map(getMessageText)
            .filter(Boolean)
            .join(" "),
        };
      }
      const lastUserMsg = conversation[lastUserIndex];
      const query = lastUserMsg ? getMessageText(lastUserMsg) : "";
      const response = conversation
        .slice(lastUserIndex + 1)
        .filter((m) => m.role === "assistant")
        .map(getMessageText)
        .filter(Boolean)
        .join(" ");
      return { query, response };
    },
  } satisfies ConversationSplitter,

  full: {
    split(conversation: readonly ChatMessage[]): ConversationSplitResult {
      const firstUserIndex = conversation.findIndex((m) => m.role === "user");
      if (firstUserIndex === -1) {
        return {
          query: "",
          response: conversation
            .filter((m) => m.role === "assistant")
            .map(getMessageText)
            .filter(Boolean)
            .join(" "),
        };
      }
      const query = conversation
        .slice(0, firstUserIndex + 1)
        .map(getMessageText)
        .filter(Boolean)
        .join(" ");
      const response = conversation
        .slice(firstUserIndex + 1)
        .filter((m) => m.role === "assistant")
        .map(getMessageText)
        .filter(Boolean)
        .join(" ");
      return { query, response };
    },
  } satisfies ConversationSplitter,
} as const;

export class EvalItem {
  public readonly query: string;
  public readonly response: string;
  public readonly conversation: readonly ChatMessage[];
  public readonly tools?: readonly AITool[];
  public readonly context?: string;
  public readonly expectedOutput?: string;
  public readonly expectedToolCalls?: readonly ExpectedToolCall[];
  public readonly rawResponse?: AgentResponse;

  public constructor(init: {
    query: string;
    response: string;
    conversation?: readonly ChatMessage[];
    tools?: readonly AITool[];
    context?: string;
    expectedOutput?: string;
    expectedToolCalls?: readonly ExpectedToolCall[];
    rawResponse?: AgentResponse;
  }) {
    this.query = init.query;
    this.response = init.response;
    this.conversation = init.conversation ?? [
      createTextMessage("user", init.query),
      createTextMessage("assistant", init.response),
    ];
    this.tools = init.tools;
    this.context = init.context;
    this.expectedOutput = init.expectedOutput;
    this.expectedToolCalls = init.expectedToolCalls;
    this.rawResponse = init.rawResponse;
  }

  public get toolCalls(): FunctionCallContent[] {
    const calls: FunctionCallContent[] = [];
    for (const msg of this.conversation) {
      for (const content of msg.contents) {
        if (content.kind === "functionCall") {
          calls.push(content);
        }
      }
    }
    return calls;
  }

  public get hasImageContent(): boolean {
    for (const msg of this.conversation) {
      for (const content of msg.contents) {
        if (
          (content.kind === "data" || content.kind === "uri") &&
          content.mediaType.toLowerCase().startsWith("image/")
        ) {
          return true;
        }
      }
    }
    return false;
  }

  public static fromConversation(
    conversation: readonly ChatMessage[],
    options?: {
      splitter?: ConversationSplitter;
      tools?: readonly AITool[];
      context?: string;
      expectedOutput?: string;
      expectedToolCalls?: readonly ExpectedToolCall[];
      rawResponse?: AgentResponse;
    },
  ): EvalItem {
    const splitter = options?.splitter ?? ConversationSplitters.lastTurn;
    const { query, response } = splitter.split(conversation);
    return new EvalItem({
      query,
      response,
      conversation: [...conversation],
      tools: options?.tools,
      context: options?.context,
      expectedOutput: options?.expectedOutput,
      expectedToolCalls: options?.expectedToolCalls,
      rawResponse: options?.rawResponse,
    });
  }

  public static perTurnItems(
    conversation: readonly ChatMessage[],
    options?: { tools?: readonly AITool[]; context?: string },
  ): EvalItem[] {
    const items: EvalItem[] = [];
    const userIndices: number[] = [];
    for (let i = 0; i < conversation.length; i++) {
      if (conversation[i]?.role === "user") {
        userIndices.push(i);
      }
    }

    for (let u = 0; u < userIndices.length; u++) {
      const startIdx = userIndices[u];
      if (startIdx === undefined) {
        continue;
      }
      const nextUserIdx = userIndices[u + 1] ?? conversation.length;
      const slice = conversation.slice(0, nextUserIdx);
      const startMsg = conversation[startIdx];
      const query = startMsg ? getMessageText(startMsg) : "";
      const response = conversation
        .slice(startIdx + 1, nextUserIdx)
        .filter((m) => m.role === "assistant")
        .map(getMessageText)
        .filter(Boolean)
        .join(" ");

      items.push(
        new EvalItem({
          query,
          response,
          conversation: slice,
          tools: options?.tools,
          context: options?.context,
        }),
      );
    }

    return items;
  }
}

function normalizeComparableValue(value: unknown): string {
  if (value === null || value === undefined) {
    return String(value);
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * Built-in local evaluation checks matching `.NET` `EvalChecks`.
 */
export const EvalChecks = {
  keywordCheck(keywords: readonly string[], options?: { caseSensitive?: boolean }): EvalCheck {
    const caseSensitive = options?.caseSensitive ?? false;
    return (item) => {
      const haystack = caseSensitive ? item.response : item.response.toLowerCase();
      const missing = keywords.filter((kw) => {
        const needle = caseSensitive ? kw : kw.toLowerCase();
        return !haystack.includes(needle);
      });
      return {
        checkName: "KeywordCheck",
        passed: missing.length === 0,
        reason:
          missing.length === 0
            ? "All required keywords found."
            : `Missing keywords: ${missing.join(", ")}`,
      };
    };
  },

  toolCalledCheck(expectedTools: readonly string[], mode: "all" | "any" = "all"): EvalCheck {
    return (item) => {
      const actualLower = new Set(item.toolCalls.map((c) => c.name.toLowerCase()));
      const matches = expectedTools.filter((t) => actualLower.has(t.toLowerCase()));
      const passed =
        mode === "all"
          ? matches.length === expectedTools.length
          : expectedTools.length === 0 || matches.length > 0;
      return {
        checkName: "ToolCalledCheck",
        passed,
        reason: passed
          ? "Tool call expectations satisfied."
          : `Expected (${mode}) tools [${expectedTools.join(", ")}], saw [${[...actualLower].join(", ")}].`,
      };
    };
  },

  toolCallsPresent(): EvalCheck {
    return (item) => {
      const present = item.toolCalls.length > 0;
      return {
        checkName: "ToolCallsPresent",
        passed: present,
        reason: present ? "At least one tool call present." : "No tool calls were recorded.",
      };
    };
  },

  toolCallArgsMatch(): EvalCheck {
    return (item) => {
      const expected = item.expectedToolCalls ?? [];
      if (expected.length === 0) {
        return {
          checkName: "ToolCallArgsMatch",
          passed: true,
          reason: "No expected tool calls specified.",
        };
      }

      const actualCalls = item.toolCalls;
      for (const exp of expected) {
        const expNameLower = exp.name.toLowerCase();
        const candidate = actualCalls.find((actual) => {
          if (actual.name.toLowerCase() !== expNameLower) {
            return false;
          }
          if (!exp.arguments) {
            return true;
          }
          const actualLowerMap = new Map<string, unknown>();
          for (const [k, v] of Object.entries(actual.arguments)) {
            actualLowerMap.set(k.toLowerCase(), v);
          }
          for (const [ek, ev] of Object.entries(exp.arguments)) {
            const kLower = ek.toLowerCase();
            if (!actualLowerMap.has(kLower)) {
              return false;
            }
            if (
              normalizeComparableValue(actualLowerMap.get(kLower)) !== normalizeComparableValue(ev)
            ) {
              return false;
            }
          }
          return true;
        });

        if (!candidate) {
          return {
            checkName: "ToolCallArgsMatch",
            passed: false,
            reason: `Expected tool call '${exp.name}' with matching arguments was not found.`,
          };
        }
      }

      return {
        checkName: "ToolCallArgsMatch",
        passed: true,
        reason: "All expected tool calls and argument subsets matched.",
      };
    };
  },

  nonEmpty(minLength = 1): EvalCheck {
    return (item) => {
      const len = item.response.trim().length;
      const passed = len >= minLength;
      return {
        checkName: "NonEmpty",
        passed,
        reason: passed
          ? `Response length (${len}) >= ${minLength}.`
          : `Response length (${len}) < ${minLength}.`,
      };
    };
  },

  containsExpected(options?: { caseSensitive?: boolean }): EvalCheck {
    const caseSensitive = options?.caseSensitive ?? false;
    return (item) => {
      if (item.expectedOutput === undefined) {
        return {
          checkName: "ContainsExpected",
          passed: false,
          reason: "expectedOutput was not set on EvalItem.",
        };
      }
      const haystack = caseSensitive ? item.response : item.response.toLowerCase();
      const needle = caseSensitive ? item.expectedOutput : item.expectedOutput.toLowerCase();
      const passed = haystack.includes(needle);
      return {
        checkName: "ContainsExpected",
        passed,
        reason: passed
          ? "Response contains expected output."
          : `Response did not contain '${item.expectedOutput}'.`,
      };
    };
  },

  hasImageContent(): EvalCheck {
    return (item) => ({
      checkName: "HasImageContent",
      passed: item.hasImageContent,
      reason: item.hasImageContent
        ? "Image content found in conversation."
        : "No image content found.",
    });
  },
} as const;

export interface EvalItemResult {
  readonly item: EvalItem;
  readonly checkResults: readonly EvalCheckResult[];
  readonly passed: boolean;
}

export class AgentEvaluationResults {
  public readonly evaluatorName: string;
  public readonly evalName: string;
  public readonly items: readonly EvalItemResult[];

  public constructor(init: {
    evaluatorName: string;
    evalName: string;
    items: readonly EvalItemResult[];
  }) {
    this.evaluatorName = init.evaluatorName;
    this.evalName = init.evalName;
    this.items = [...init.items];
  }

  public get totalCount(): number {
    return this.items.length;
  }

  public get passedCount(): number {
    return this.items.filter((i) => i.passed).length;
  }

  public get failedCount(): number {
    return this.totalCount - this.passedCount;
  }

  public get passed(): boolean {
    return this.items.length > 0 && this.items.every((i) => i.passed);
  }

  public assertAllPassed(): void {
    if (!this.passed) {
      const failures = this.items
        .filter((i) => !i.passed)
        .flatMap((i) =>
          i.checkResults.filter((c) => !c.passed).map((c) => `[${c.checkName}] ${c.reason}`),
        );
      throw new Error(
        `Evaluation '${this.evalName}' (${this.evaluatorName}) failed (${this.failedCount}/${this.totalCount}): ${failures.join("; ") || "No metrics produced."}`,
      );
    }
  }
}

export interface IAgentEvaluator {
  readonly name: string;
  evaluate(
    items: readonly EvalItem[],
    evalName?: string,
    options?: { signal?: AbortSignal },
  ): Promise<AgentEvaluationResults>;
}

/**
 * Runs synchronous `EvalCheck` predicates across a batch of `EvalItem`s.
 * Zero checks produces zero metrics and counts as failure (matching `.NET` `LocalEvaluator`).
 */
export class LocalEvaluator implements IAgentEvaluator {
  public readonly name: string;
  public readonly checks: readonly EvalCheck[];

  public constructor(checks: readonly EvalCheck[], name = "LocalEvaluator") {
    this.checks = [...checks];
    this.name = name;
  }

  public async evaluate(
    items: readonly EvalItem[],
    evalName = "Agent Framework Eval",
    options?: { signal?: AbortSignal },
  ): Promise<AgentEvaluationResults> {
    const results: EvalItemResult[] = [];

    for (const item of items) {
      options?.signal?.throwIfAborted();
      const checkResults = this.checks.map((check) => check(item));
      // Require at least one check metric and all checks passing.
      const passed = checkResults.length > 0 && checkResults.every((c) => c.passed);
      results.push({ item, checkResults, passed });
    }

    return new AgentEvaluationResults({
      evaluatorName: this.name,
      evalName,
      items: results,
    });
  }
}

export const FunctionEvaluator = {
  create(
    checkName: string,
    predicate: (item: EvalItem) => boolean | EvalCheckResult,
  ): LocalEvaluator {
    return new LocalEvaluator(
      [
        (item) => {
          const outcome = predicate(item);
          if (typeof outcome === "boolean") {
            return {
              checkName,
              passed: outcome,
              reason: outcome ? "Passed" : "Failed",
            };
          }
          return outcome;
        },
      ],
      checkName,
    );
  },
} as const;

export interface EvaluateOptions {
  readonly evalName?: string;
  readonly repetitions?: number;
  readonly expectedOutputs?: readonly string[];
  readonly expectedToolCalls?: readonly (readonly ExpectedToolCall[])[];
  readonly splitter?: ConversationSplitter;
  readonly runOptions?: AgentRunOptions;
  readonly signal?: AbortSignal;
}

/**
 * Runs an `AIAgent` across `queries` (supporting `repetitions` and shared multi-evaluator
 * execution) and evaluates the resulting `EvalItem`s, matching `.NET` `AgentEvaluationExtensions.EvaluateAsync`.
 */
export async function evaluate(
  agent: AIAgent,
  queries: readonly string[],
  evaluators: IAgentEvaluator | readonly IAgentEvaluator[],
  options?: EvaluateOptions,
): Promise<readonly AgentEvaluationResults[]> {
  const evaluatorList = Array.isArray(evaluators) ? evaluators : [evaluators as IAgentEvaluator];
  const repetitions = options?.repetitions ?? 1;
  if (!Number.isInteger(repetitions) || repetitions < 1) {
    throw new RangeError("repetitions must be an integer >= 1.");
  }
  if (options?.expectedOutputs && options.expectedOutputs.length !== queries.length) {
    throw new RangeError("expectedOutputs length must match queries length.");
  }
  if (options?.expectedToolCalls && options.expectedToolCalls.length !== queries.length) {
    throw new RangeError("expectedToolCalls length must match queries length.");
  }

  const evalItems: EvalItem[] = [];
  for (let rep = 0; rep < repetitions; rep++) {
    for (let qIdx = 0; qIdx < queries.length; qIdx++) {
      options?.signal?.throwIfAborted();
      const query = queries[qIdx];
      if (query === undefined) {
        continue;
      }
      const userMsg = createTextMessage("user", query);
      const response = await agent.run([userMsg], {
        ...options?.runOptions,
        signal: options?.signal,
      });

      const conversation: ChatMessage[] = [userMsg, ...response.messages];
      evalItems.push(
        EvalItem.fromConversation(conversation, {
          splitter: options?.splitter,
          tools: options?.runOptions?.chatOptions?.tools,
          expectedOutput: options?.expectedOutputs?.[qIdx],
          expectedToolCalls: options?.expectedToolCalls?.[qIdx],
          rawResponse: response,
        }),
      );
    }
  }

  const evalName = options?.evalName ?? "AgentFrameworkEval";
  const allResults: AgentEvaluationResults[] = [];
  for (const evaluator of evaluatorList) {
    allResults.push(await evaluator.evaluate(evalItems, evalName, { signal: options?.signal }));
  }
  return allResults;
}

declare module "@rogerbarreto/agents-ai-abstractions" {
  interface AIAgent {
    evaluate(
      queries: readonly string[],
      evaluators: IAgentEvaluator | readonly IAgentEvaluator[],
      options?: EvaluateOptions,
    ): Promise<readonly AgentEvaluationResults[]>;
  }
}

if (!Object.hasOwn(AIAgent.prototype, "evaluate")) {
  Object.defineProperty(AIAgent.prototype, "evaluate", {
    value: function evaluateMethod(
      this: AIAgent,
      queries: readonly string[],
      evaluators: IAgentEvaluator | readonly IAgentEvaluator[],
      options?: EvaluateOptions,
    ): Promise<readonly AgentEvaluationResults[]> {
      return evaluate(this, queries, evaluators, options);
    },
    configurable: true,
    writable: true,
    enumerable: false,
  });
}
