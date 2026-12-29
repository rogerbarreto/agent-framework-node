import {
  type AIContext,
  type AIContextInvokingContext,
  AIContextProvider,
  type ChatClient,
  type ChatMessage,
  type ChatReducer,
  createTextMessage,
  getMessageText,
} from "@rogerbarreto/agents-ai-abstractions";
import { ChatClientAgentSession } from "../chat-client-agent.js";
import {
  CompactionMessageGroup,
  CompactionMessageIndex,
  type CompactionTokenizer,
  SUMMARY_PROPERTY_KEY,
} from "./message-index.js";
import { type CompactionTrigger, CompactionTriggers } from "./triggers.js";

export abstract class CompactionStrategy {
  public readonly trigger: CompactionTrigger;
  public readonly target: CompactionTrigger;

  protected constructor(trigger: CompactionTrigger, target?: CompactionTrigger) {
    this.trigger = trigger;
    this.target = target ?? ((index) => !this.trigger(index));
  }

  public async compact(
    index: CompactionMessageIndex,
    options?: { signal?: AbortSignal },
  ): Promise<boolean> {
    options?.signal?.throwIfAborted();
    if (index.includedNonSystemGroupCount <= 1) {
      return false;
    }
    if (!this.trigger(index)) {
      return false;
    }
    return await this.compactCore(index, options);
  }

  protected abstract compactCore(
    index: CompactionMessageIndex,
    options?: { signal?: AbortSignal },
  ): Promise<boolean>;

  public asChatReducer(tokenizer?: CompactionTokenizer): ChatReducer {
    return asChatReducer(this, tokenizer);
  }
}

/**
 * Excludes oldest non-system atomic groups until the target condition is reached or
 * `minimumPreservedGroups` remain, matching `.NET` `TruncationCompactionStrategy`.
 */
export class TruncationCompactionStrategy extends CompactionStrategy {
  public readonly minimumPreservedGroups: number;

  public constructor(
    trigger: CompactionTrigger,
    options?: { minimumPreservedGroups?: number; target?: CompactionTrigger },
  ) {
    super(trigger, options?.target);
    this.minimumPreservedGroups = options?.minimumPreservedGroups ?? 32;
  }

  protected override async compactCore(index: CompactionMessageIndex): Promise<boolean> {
    let changed = false;
    for (const group of index.groups) {
      if (this.target(index) || index.includedNonSystemGroupCount <= this.minimumPreservedGroups) {
        break;
      }
      if (!group.isExcluded && group.kind !== "system") {
        group.exclude("truncated");
        changed = true;
      }
    }
    return changed;
  }
}

/**
 * Excludes complete oldest user turns while preserving system messages, turn 0, and
 * the most recent `minimumPreservedTurns` turns, matching `.NET` `SlidingWindowCompactionStrategy`.
 */
export class SlidingWindowCompactionStrategy extends CompactionStrategy {
  public readonly minimumPreservedTurns: number;

  public constructor(
    trigger: CompactionTrigger,
    options?: { minimumPreservedTurns?: number; target?: CompactionTrigger },
  ) {
    super(trigger, options?.target);
    this.minimumPreservedTurns = Math.max(0, options?.minimumPreservedTurns ?? 1);
  }

  protected override async compactCore(index: CompactionMessageIndex): Promise<boolean> {
    let changed = false;

    while (!this.target(index)) {
      const activeTurns = [
        ...new Set(
          index.includedGroups
            .map((g) => g.turnIndex)
            .filter((t): t is number => t !== undefined && t > 0),
        ),
      ].sort((a, b) => a - b);

      if (activeTurns.length <= this.minimumPreservedTurns) {
        break;
      }

      const oldestTurn = activeTurns[0];
      if (oldestTurn === undefined) {
        break;
      }

      for (const group of index.groups) {
        if (!group.isExcluded && group.turnIndex === oldestTurn) {
          group.exclude("sliding_window");
          changed = true;
        }
      }
    }

    return changed;
  }
}

export type ToolCallFormatter = (group: CompactionMessageGroup) => string;

export function defaultFormatToolCallGroup(group: CompactionMessageGroup): string {
  const resultsByCallId = new Map<string, string[]>();
  const orderedToolNames: string[] = [];
  const resultsByToolName = new Map<string, string[]>();

  for (const msg of group.messages) {
    if (msg.role === "tool") {
      for (const content of msg.contents) {
        if (content.kind === "functionResult") {
          const rendered =
            typeof content.result === "string"
              ? content.result
              : JSON.stringify(content.result ?? "");
          const list = resultsByCallId.get(content.callId) ?? [];
          list.push(rendered);
          resultsByCallId.set(content.callId, list);
        }
      }
    }
  }

  for (const msg of group.messages) {
    if (msg.role === "assistant") {
      for (const content of msg.contents) {
        if (content.kind === "functionCall") {
          if (!resultsByToolName.has(content.name)) {
            orderedToolNames.push(content.name);
            resultsByToolName.set(content.name, []);
          }
          const matched = resultsByCallId.get(content.callId) ?? ["(no output)"];
          resultsByToolName.get(content.name)?.push(...matched);
        }
      }
    }
  }

  const lines = ["[Tool Calls]"];
  for (const name of orderedToolNames) {
    lines.push(`${name}:`);
    for (const item of resultsByToolName.get(name) ?? []) {
      lines.push(`  - ${item}`);
    }
  }
  return lines.join("\n");
}

/**
 * Collapses older `toolCall` groups into compact assistant summary notes while keeping recent
 * groups intact, matching `.NET` `ToolResultCompactionStrategy`.
 */
export class ToolResultCompactionStrategy extends CompactionStrategy {
  public readonly minimumPreservedGroups: number;
  public readonly toolCallFormatter: ToolCallFormatter;

  public constructor(
    trigger: CompactionTrigger,
    options?: {
      minimumPreservedGroups?: number;
      target?: CompactionTrigger;
      toolCallFormatter?: ToolCallFormatter;
    },
  ) {
    super(trigger, options?.target);
    this.minimumPreservedGroups = options?.minimumPreservedGroups ?? 16;
    this.toolCallFormatter = options?.toolCallFormatter ?? defaultFormatToolCallGroup;
  }

  protected override async compactCore(index: CompactionMessageIndex): Promise<boolean> {
    const nonSystemIncluded = index.includedGroups.filter((g) => g.kind !== "system");
    const eligibleCutoff = Math.max(0, nonSystemIncluded.length - this.minimumPreservedGroups);
    const eligibleSet = new Set(nonSystemIncluded.slice(0, eligibleCutoff));

    let changed = false;
    for (let pos = 0; pos < index.groups.length; pos++) {
      if (this.target(index)) {
        break;
      }
      const group = index.groups[pos];
      if (!group || group.isExcluded || group.kind !== "toolCall" || !eligibleSet.has(group)) {
        continue;
      }

      const formatted = this.toolCallFormatter(group);
      group.exclude("tool_result_collapsed");
      const summaryMsg = createTextMessage("assistant", formatted, {
        additionalProperties: { [SUMMARY_PROPERTY_KEY]: true },
      });
      index.insertGroup(
        pos + 1,
        new CompactionMessageGroup({
          kind: "summary",
          messages: [summaryMsg],
          turnIndex: group.turnIndex,
          tokenizer: index.tokenizer,
        }),
      );
      pos++;
      changed = true;
    }

    return changed;
  }
}

export const DEFAULT_SUMMARIZATION_PROMPT =
  "Summarize the preceding conversation concisely, preserving key facts, decisions, user preferences, and unresolved tasks.";

/**
 * Summarizes older non-system groups via a `ChatClient` and inserts `[Summary]\n...` at the
 * first compacted position. Non-cancellation failures restore all excluded groups cleanly
 * (matching `.NET` `SummarizationCompactionStrategy`).
 */
export class SummarizationCompactionStrategy extends CompactionStrategy {
  public readonly chatClient: ChatClient;
  public readonly minimumPreservedGroups: number;
  public readonly summarizationPrompt: string;

  public constructor(
    chatClient: ChatClient,
    trigger: CompactionTrigger,
    options?: {
      minimumPreservedGroups?: number;
      summarizationPrompt?: string;
      target?: CompactionTrigger;
    },
  ) {
    super(trigger, options?.target);
    this.chatClient = chatClient;
    this.minimumPreservedGroups = options?.minimumPreservedGroups ?? 8;
    this.summarizationPrompt = options?.summarizationPrompt ?? DEFAULT_SUMMARIZATION_PROMPT;
  }

  protected override async compactCore(
    index: CompactionMessageIndex,
    options?: { signal?: AbortSignal },
  ): Promise<boolean> {
    const nonSystem = index.includedGroups.filter((g) => g.kind !== "system");
    if (nonSystem.length <= this.minimumPreservedGroups) {
      return false;
    }

    const candidateCount = nonSystem.length - this.minimumPreservedGroups;
    const toSummarize: CompactionMessageGroup[] = [];
    let firstInsertPos = -1;

    for (let i = 0; i < candidateCount; i++) {
      if (this.target(index)) {
        break;
      }
      const group = nonSystem[i];
      if (!group) {
        continue;
      }
      if (firstInsertPos === -1) {
        firstInsertPos = index.groups.indexOf(group);
      }
      group.exclude("summarized");
      toSummarize.push(group);
    }

    if (toSummarize.length === 0) {
      return false;
    }

    try {
      const promptMessages: ChatMessage[] = [
        createTextMessage("system", this.summarizationPrompt),
        ...toSummarize.flatMap((g) => g.messages),
      ];
      const response = await this.chatClient.getResponse(promptMessages, {
        signal: options?.signal,
      });
      const rawText = response.messages
        .map((m) => getMessageText(m))
        .join("\n")
        .trim();
      const body = rawText.length > 0 ? rawText : "[Summary unavailable]";
      const summaryMessage = createTextMessage("assistant", `[Summary]\n${body}`, {
        additionalProperties: { [SUMMARY_PROPERTY_KEY]: true },
      });

      index.insertGroup(
        firstInsertPos,
        new CompactionMessageGroup({
          kind: "summary",
          messages: [summaryMessage],
          turnIndex: toSummarize[0]?.turnIndex,
          tokenizer: index.tokenizer,
        }),
      );
      return true;
    } catch (error) {
      if (options?.signal?.aborted) {
        throw error;
      }
      // Restore every excluded group on transient LLM failure so no context is lost.
      for (const group of toSummarize) {
        group.restore();
      }
      return false;
    }
  }
}

/**
 * Runs multiple `CompactionStrategy` stages sequentially on the same index, matching `.NET`
 * `PipelineCompactionStrategy`.
 */
export class PipelineCompactionStrategy extends CompactionStrategy {
  public readonly strategies: readonly CompactionStrategy[];

  public constructor(...strategies: readonly CompactionStrategy[]) {
    super(CompactionTriggers.always(), CompactionTriggers.never());
    this.strategies = [...strategies];
  }

  public override async compact(
    index: CompactionMessageIndex,
    options?: { signal?: AbortSignal },
  ): Promise<boolean> {
    let anyChanged = false;
    for (const strategy of this.strategies) {
      const changed = await strategy.compact(index, options);
      if (changed) {
        anyChanged = true;
      }
    }
    return anyChanged;
  }

  protected override async compactCore(): Promise<boolean> {
    return false;
  }
}

/**
 * Token-budget compaction strategy that collapses old tool calls above `toolEvictionThreshold`
 * and truncates oldest groups above `truncationThreshold`, matching `.NET` `ContextWindowCompactionStrategy`.
 */
export class ContextWindowCompactionStrategy extends CompactionStrategy {
  public readonly maxContextWindowTokens: number;
  public readonly maxOutputTokens: number;
  public readonly toolEvictionThreshold: number;
  public readonly truncationThreshold: number;
  private readonly pipeline: PipelineCompactionStrategy;

  public constructor(options: {
    maxContextWindowTokens: number;
    maxOutputTokens: number;
    toolEvictionThreshold?: number;
    truncationThreshold?: number;
  }) {
    const budget = options.maxContextWindowTokens - options.maxOutputTokens;
    if (budget <= 0) {
      throw new RangeError("maxContextWindowTokens must exceed maxOutputTokens.");
    }
    const toolThreshold = options.toolEvictionThreshold ?? 0.5;
    const truncThreshold = options.truncationThreshold ?? 0.8;
    if (
      toolThreshold <= 0 ||
      toolThreshold > 1 ||
      truncThreshold <= 0 ||
      truncThreshold > 1 ||
      truncThreshold < toolThreshold
    ) {
      throw new RangeError(
        "Thresholds must be in (0, 1] with truncationThreshold >= toolEvictionThreshold.",
      );
    }

    const toolTokenCeiling = Math.floor(budget * toolThreshold);
    const truncTokenCeiling = Math.floor(budget * truncThreshold);

    super(CompactionTriggers.tokensExceed(toolTokenCeiling));
    this.maxContextWindowTokens = options.maxContextWindowTokens;
    this.maxOutputTokens = options.maxOutputTokens;
    this.toolEvictionThreshold = toolThreshold;
    this.truncationThreshold = truncThreshold;

    this.pipeline = new PipelineCompactionStrategy(
      new ToolResultCompactionStrategy(CompactionTriggers.tokensExceed(toolTokenCeiling), {
        minimumPreservedGroups: 2,
      }),
      new TruncationCompactionStrategy(CompactionTriggers.tokensExceed(truncTokenCeiling), {
        minimumPreservedGroups: 2,
      }),
    );
  }

  protected override async compactCore(
    index: CompactionMessageIndex,
    options?: { signal?: AbortSignal },
  ): Promise<boolean> {
    return await this.pipeline.compact(index, options);
  }
}

/**
 * Adapts a `ChatReducer` as a `CompactionStrategy`, rebuilding atomic tool-call groups
 * when the reducer shortens the message list (matching `.NET` `ChatReducerCompactionStrategy`).
 */
export class ChatReducerCompactionStrategy extends CompactionStrategy {
  public readonly reducer: ChatReducer;

  public constructor(reducer: ChatReducer, trigger: CompactionTrigger) {
    super(trigger);
    this.reducer = reducer;
  }

  protected override async compactCore(
    index: CompactionMessageIndex,
    options?: { signal?: AbortSignal },
  ): Promise<boolean> {
    const current = index.includedMessages;
    const reduced = await this.reducer.reduce(current, options);
    if (reduced.length >= current.length) {
      return false;
    }
    const rebuilt = CompactionMessageIndex.fromMessages(reduced, index.tokenizer);
    index.groups.splice(0, index.groups.length, ...rebuilt.groups);
    return true;
  }
}

export function asChatReducer(
  strategy: CompactionStrategy,
  tokenizer?: CompactionTokenizer,
): ChatReducer {
  return {
    async reduce(messages, options) {
      const index = CompactionMessageIndex.fromMessages(messages, tokenizer);
      await strategy.compact(index, options);
      return index.includedMessages;
    },
  };
}

/**
 * `AIContextProvider` that compacts locally managed conversation messages before model invocation,
 * skipping remote service-managed sessions (`session.conversationId !== undefined`).
 */
export class CompactionProvider extends AIContextProvider {
  public readonly strategy: CompactionStrategy;
  public readonly tokenizer?: CompactionTokenizer;

  public constructor(
    strategy: CompactionStrategy,
    options?: { stateKey?: string; tokenizer?: CompactionTokenizer },
  ) {
    super({ stateKey: options?.stateKey ?? strategy.constructor.name });
    this.strategy = strategy;
    this.tokenizer = options?.tokenizer;
  }

  public override async invoking(context: AIContextInvokingContext): Promise<AIContext> {
    if (
      context.session instanceof ChatClientAgentSession &&
      context.session.conversationId !== undefined
    ) {
      return context.aiContext;
    }

    const inputMessages = context.aiContext.messages;
    if (!inputMessages || inputMessages.length === 0) {
      return context.aiContext;
    }

    const compacted = await CompactionProvider.compact(this.strategy, inputMessages, {
      tokenizer: this.tokenizer,
      signal: context.signal,
    });

    return {
      ...context.aiContext,
      messages: compacted,
    };
  }

  public static async compact(
    strategy: CompactionStrategy,
    messages: readonly ChatMessage[],
    options?: { tokenizer?: CompactionTokenizer; signal?: AbortSignal },
  ): Promise<ChatMessage[]> {
    const index = CompactionMessageIndex.fromMessages(messages, options?.tokenizer);
    await strategy.compact(index, { signal: options?.signal });
    return index.includedMessages;
  }
}
