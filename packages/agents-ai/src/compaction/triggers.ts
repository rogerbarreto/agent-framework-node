import type { CompactionMessageIndex } from "./message-index.js";

export type CompactionTrigger = (index: CompactionMessageIndex) => boolean;

export const CompactionTriggers = {
  always: (): CompactionTrigger => () => true,
  never: (): CompactionTrigger => () => false,
  tokensBelow:
    (threshold: number): CompactionTrigger =>
    (index) =>
      index.includedTokenCount < threshold,
  tokensExceed:
    (threshold: number): CompactionTrigger =>
    (index) =>
      index.includedTokenCount > threshold,
  messagesExceed:
    (threshold: number): CompactionTrigger =>
    (index) =>
      index.includedMessageCount > threshold,
  turnsExceed:
    (threshold: number): CompactionTrigger =>
    (index) =>
      index.includedTurnCount > threshold,
  groupsExceed:
    (threshold: number): CompactionTrigger =>
    (index) =>
      index.includedGroupCount > threshold,
  hasToolCalls: (): CompactionTrigger => (index) =>
    index.includedGroups.some((g) => g.kind === "toolCall"),
  all:
    (...triggers: readonly CompactionTrigger[]): CompactionTrigger =>
    (index) =>
      triggers.every((t) => t(index)),
  any:
    (...triggers: readonly CompactionTrigger[]): CompactionTrigger =>
    (index) =>
      triggers.some((t) => t(index)),
} as const;
