import type { ChatMessage } from "@rogerbarreto/agents-ai-abstractions";

export const SUMMARY_PROPERTY_KEY = "_is_summary";

export type CompactionGroupKind = "system" | "user" | "assistantText" | "toolCall" | "summary";

export type CompactionTokenizer = (text: string) => number;

function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function estimateMessageMetrics(
  messages: readonly ChatMessage[],
  tokenizer?: CompactionTokenizer,
): { byteCount: number; tokenCount: number } {
  let byteCount = 0;
  let tokenCount = 0;

  for (const msg of messages) {
    for (const content of msg.contents) {
      if (content.kind === "text" || content.kind === "reasoning") {
        const bytes = utf8ByteLength(content.text);
        byteCount += bytes;
        tokenCount += tokenizer ? tokenizer(content.text) : Math.ceil(bytes / 4);
      } else {
        const serialized = JSON.stringify(content);
        const bytes = utf8ByteLength(serialized);
        byteCount += bytes;
        tokenCount += Math.ceil(bytes / 4);
      }
    }
  }

  return { byteCount, tokenCount };
}

function isReasoningOnlyAssistant(msg: ChatMessage): boolean {
  return (
    msg.role === "assistant" &&
    msg.contents.length > 0 &&
    msg.contents.every((c) => c.kind === "reasoning")
  );
}

function hasFunctionCalls(msg: ChatMessage): boolean {
  return msg.role === "assistant" && msg.contents.some((c) => c.kind === "functionCall");
}

function isSummaryMessage(msg: ChatMessage): boolean {
  return msg.role === "assistant" && msg.additionalProperties?.[SUMMARY_PROPERTY_KEY] === true;
}

/**
 * Atomic group of `ChatMessage` items inside a `CompactionMessageIndex`, matching `.NET`
 * `CompactionMessageGroup`. Tool-call assistant turns and their tool results stay grouped
 * together so compaction never orphans a `FunctionCallContent` from its `FunctionResultContent`.
 */
export class CompactionMessageGroup {
  public readonly kind: CompactionGroupKind;
  public readonly messages: readonly ChatMessage[];
  public readonly messageCount: number;
  public readonly utf8ByteCount: number;
  public readonly tokenCount: number;
  public readonly turnIndex?: number;
  private excluded = false;
  private reason?: string;

  public constructor(init: {
    kind: CompactionGroupKind;
    messages: readonly ChatMessage[];
    turnIndex?: number;
    tokenizer?: CompactionTokenizer;
    isExcluded?: boolean;
    excludeReason?: string;
  }) {
    this.kind = init.kind;
    this.messages = [...init.messages];
    this.messageCount = this.messages.length;
    const metrics = estimateMessageMetrics(this.messages, init.tokenizer);
    this.utf8ByteCount = metrics.byteCount;
    this.tokenCount = metrics.tokenCount;
    this.turnIndex = init.turnIndex;
    this.excluded = init.isExcluded ?? false;
    this.reason = init.excludeReason;
  }

  public get isExcluded(): boolean {
    return this.excluded;
  }

  public get excludeReason(): string | undefined {
    return this.reason;
  }

  public exclude(reason?: string): void {
    this.excluded = true;
    this.reason = reason;
  }

  public restore(): void {
    this.excluded = false;
    this.reason = undefined;
  }
}

/**
 * Indexes conversation messages into atomic `CompactionMessageGroup` units and computes
 * aggregate group, message, byte, token, and turn counts across included groups.
 */
export class CompactionMessageIndex {
  public readonly groups: CompactionMessageGroup[];
  public readonly tokenizer?: CompactionTokenizer;

  public constructor(groups: CompactionMessageGroup[] = [], tokenizer?: CompactionTokenizer) {
    this.groups = [...groups];
    this.tokenizer = tokenizer;
  }

  public static fromMessages(
    messages: readonly ChatMessage[],
    tokenizer?: CompactionTokenizer,
  ): CompactionMessageIndex {
    const groups: CompactionMessageGroup[] = [];
    let currentTurn = 0;
    let i = 0;

    while (i < messages.length) {
      const msg = messages[i];
      if (!msg) {
        i++;
        continue;
      }

      if (msg.role === "system" || msg.role === "developer") {
        groups.push(
          new CompactionMessageGroup({
            kind: "system",
            messages: [msg],
            turnIndex: undefined,
            tokenizer,
          }),
        );
        i++;
        continue;
      }

      if (msg.role === "user") {
        currentTurn++;
        groups.push(
          new CompactionMessageGroup({
            kind: "user",
            messages: [msg],
            turnIndex: currentTurn,
            tokenizer,
          }),
        );
        i++;
        continue;
      }

      if (isSummaryMessage(msg)) {
        groups.push(
          new CompactionMessageGroup({
            kind: "summary",
            messages: [msg],
            turnIndex: currentTurn,
            tokenizer,
          }),
        );
        i++;
        continue;
      }

      // Look ahead across consecutive reasoning-only assistant messages to see if they lead into a tool-call turn.
      if (isReasoningOnlyAssistant(msg)) {
        const prefixReasoning: ChatMessage[] = [];
        let cursor = i;
        while (cursor < messages.length) {
          const candidate = messages[cursor];
          if (!candidate || !isReasoningOnlyAssistant(candidate)) {
            break;
          }
          prefixReasoning.push(candidate);
          cursor++;
        }

        const afterReasoning = messages[cursor];
        if (afterReasoning && hasFunctionCalls(afterReasoning)) {
          const atomicToolMessages: ChatMessage[] = [...prefixReasoning, afterReasoning];
          cursor++;
          while (cursor < messages.length) {
            const next = messages[cursor];
            if (next && (next.role === "tool" || isReasoningOnlyAssistant(next))) {
              atomicToolMessages.push(next);
              cursor++;
            } else {
              break;
            }
          }
          groups.push(
            new CompactionMessageGroup({
              kind: "toolCall",
              messages: atomicToolMessages,
              turnIndex: currentTurn,
              tokenizer,
            }),
          );
          i = cursor;
          continue;
        }

        for (const rMsg of prefixReasoning) {
          groups.push(
            new CompactionMessageGroup({
              kind: "assistantText",
              messages: [rMsg],
              turnIndex: currentTurn,
              tokenizer,
            }),
          );
        }
        i = cursor;
        continue;
      }

      if (hasFunctionCalls(msg)) {
        const atomicToolMessages: ChatMessage[] = [msg];
        let cursor = i + 1;
        while (cursor < messages.length) {
          const next = messages[cursor];
          if (next && (next.role === "tool" || isReasoningOnlyAssistant(next))) {
            atomicToolMessages.push(next);
            cursor++;
          } else {
            break;
          }
        }
        groups.push(
          new CompactionMessageGroup({
            kind: "toolCall",
            messages: atomicToolMessages,
            turnIndex: currentTurn,
            tokenizer,
          }),
        );
        i = cursor;
        continue;
      }

      groups.push(
        new CompactionMessageGroup({
          kind: "assistantText",
          messages: [msg],
          turnIndex: currentTurn,
          tokenizer,
        }),
      );
      i++;
    }

    return new CompactionMessageIndex(groups, tokenizer);
  }

  public get includedGroups(): CompactionMessageGroup[] {
    return this.groups.filter((g) => !g.isExcluded);
  }

  public get includedGroupCount(): number {
    return this.includedGroups.length;
  }

  public get includedNonSystemGroupCount(): number {
    let count = 0;
    for (const g of this.groups) {
      if (!g.isExcluded && g.kind !== "system") {
        count++;
      }
    }
    return count;
  }

  public get includedMessageCount(): number {
    let total = 0;
    for (const g of this.groups) {
      if (!g.isExcluded) {
        total += g.messageCount;
      }
    }
    return total;
  }

  public get includedByteCount(): number {
    let total = 0;
    for (const g of this.groups) {
      if (!g.isExcluded) {
        total += g.utf8ByteCount;
      }
    }
    return total;
  }

  public get includedTokenCount(): number {
    let total = 0;
    for (const g of this.groups) {
      if (!g.isExcluded) {
        total += g.tokenCount;
      }
    }
    return total;
  }

  public get includedTurnCount(): number {
    const turns = new Set<number>();
    for (const g of this.groups) {
      if (!g.isExcluded && g.turnIndex !== undefined && g.turnIndex > 0) {
        turns.add(g.turnIndex);
      }
    }
    return turns.size;
  }

  public get includedMessages(): ChatMessage[] {
    const out: ChatMessage[] = [];
    for (const g of this.groups) {
      if (!g.isExcluded) {
        out.push(...g.messages);
      }
    }
    return out;
  }

  public insertGroup(position: number, group: CompactionMessageGroup): void {
    this.groups.splice(position, 0, group);
  }
}
