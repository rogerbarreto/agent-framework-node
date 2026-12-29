import { describe, expect, it } from "vitest";
import {
  asChatReducer,
  type ChatClient,
  ChatClientAgent,
  type ChatMessage,
  ChatReducerCompactionStrategy,
  CompactionMessageIndex,
  CompactionProvider,
  CompactionTriggers,
  ContextWindowCompactionStrategy,
  createTextMessage,
  functionCallContent,
  functionResultContent,
  PipelineCompactionStrategy,
  SlidingWindowCompactionStrategy,
  SUMMARY_PROPERTY_KEY,
  SummarizationCompactionStrategy,
  ToolResultCompactionStrategy,
  TruncationCompactionStrategy,
} from "../../src/index.js";

function buildRichConversation(): ChatMessage[] {
  return [
    createTextMessage("system", "System instruction"),
    createTextMessage("user", "Turn 1 user question about weather"),
    { role: "assistant", contents: [{ kind: "reasoning", text: "Thinking before tool..." }] },
    {
      role: "assistant",
      contents: [functionCallContent("call_w", "get_weather", { city: "Seattle" })],
    },
    {
      role: "tool",
      contents: [functionResultContent("call_w", "Rainy 55F", { name: "get_weather" })],
    },
    createTextMessage("assistant", "It is rainy and 55F in Seattle."),
    createTextMessage("user", "Turn 2 user question"),
    createTextMessage("assistant", "Turn 2 assistant answer"),
    createTextMessage("user", "Turn 3 user question"),
    createTextMessage("assistant", "Turn 3 assistant answer"),
  ];
}

describe("Step 2.3: Context Compaction subsystem", () => {
  it("groups reasoning + tool-call + tool-result atomically and evaluates CompactionTriggers", () => {
    // Arrange
    const messages = buildRichConversation();

    // Act
    const index = CompactionMessageIndex.fromMessages(messages, (txt) => txt.split(/\s+/).length);

    // Assert: system(1) + user1(1) + toolCall(3 msgs atomic!) + asst1(1) + user2(1) + asst2(1) + user3(1) + asst3(1) = 8 groups
    expect(index.includedGroupCount).toBe(8);
    expect(index.includedNonSystemGroupCount).toBe(7);
    expect(index.includedMessageCount).toBe(10);
    expect(index.includedTurnCount).toBe(3);
    expect(index.groups[2]?.kind).toBe("toolCall");
    expect(index.groups[2]?.messageCount).toBe(3);

    expect(CompactionTriggers.always()(index)).toBe(true);
    expect(CompactionTriggers.never()(index)).toBe(false);
    expect(CompactionTriggers.hasToolCalls()(index)).toBe(true);
    expect(CompactionTriggers.turnsExceed(2)(index)).toBe(true);
    expect(CompactionTriggers.messagesExceed(5)(index)).toBe(true);
    expect(CompactionTriggers.groupsExceed(5)(index)).toBe(true);
    expect(CompactionTriggers.tokensExceed(5)(index)).toBe(true);
    expect(CompactionTriggers.tokensBelow(10_000)(index)).toBe(true);
    expect(
      CompactionTriggers.all(
        CompactionTriggers.hasToolCalls(),
        CompactionTriggers.turnsExceed(2),
      )(index),
    ).toBe(true);
    expect(
      CompactionTriggers.any(CompactionTriggers.never(), CompactionTriggers.turnsExceed(2))(index),
    ).toBe(true);
  });

  it("executes Truncation, SlidingWindow, ToolResult, ContextWindow, Pipeline, and ChatReducer strategies", async () => {
    // 1. TruncationCompactionStrategy preserves system + atomic tool groups
    const truncIdx = CompactionMessageIndex.fromMessages(buildRichConversation());
    const trunc = new TruncationCompactionStrategy(CompactionTriggers.groupsExceed(5), {
      minimumPreservedGroups: 3,
    });
    expect(await trunc.compact(truncIdx)).toBe(true);
    expect(truncIdx.includedGroups[0]?.kind).toBe("system");
    expect(truncIdx.includedGroupCount).toBe(5);

    // 2. SlidingWindowCompactionStrategy keeps system and last N turns
    const slideIdx = CompactionMessageIndex.fromMessages(buildRichConversation());
    const slide = new SlidingWindowCompactionStrategy(CompactionTriggers.turnsExceed(1), {
      minimumPreservedTurns: 1,
    });
    expect(await slide.compact(slideIdx)).toBe(true);
    expect(slideIdx.includedTurnCount).toBe(1);
    expect(slideIdx.includedGroups[0]?.kind).toBe("system");

    // 3. ToolResultCompactionStrategy collapses old toolCall group into [Tool Calls] summary
    const toolIdx = CompactionMessageIndex.fromMessages(buildRichConversation());
    const toolStrat = new ToolResultCompactionStrategy(CompactionTriggers.hasToolCalls(), {
      minimumPreservedGroups: 2,
    });
    expect(await toolStrat.compact(toolIdx)).toBe(true);
    const summaryGroup = toolIdx.includedGroups.find((g) => g.kind === "summary");
    expect(summaryGroup).toBeDefined();
    expect(summaryGroup?.messages[0]?.additionalProperties?.[SUMMARY_PROPERTY_KEY]).toBe(true);
    expect(JSON.stringify(summaryGroup?.messages)).toContain("[Tool Calls]");
    expect(JSON.stringify(summaryGroup?.messages)).toContain("get_weather:");

    // 4. ContextWindowCompactionStrategy validates thresholds and runs pipeline
    expect(
      () =>
        new ContextWindowCompactionStrategy({ maxContextWindowTokens: 100, maxOutputTokens: 100 }),
    ).toThrow(RangeError);
    expect(
      () =>
        new ContextWindowCompactionStrategy({
          maxContextWindowTokens: 200,
          maxOutputTokens: 50,
          toolEvictionThreshold: 0.9,
          truncationThreshold: 0.5,
        }),
    ).toThrow(RangeError);

    const cwStrat = new ContextWindowCompactionStrategy({
      maxContextWindowTokens: 60,
      maxOutputTokens: 20,
      toolEvictionThreshold: 0.3,
      truncationThreshold: 0.6,
    });
    const cwReduced = await asChatReducer(cwStrat).reduce(buildRichConversation());
    expect(cwReduced.length).toBeLessThan(buildRichConversation().length);

    // 5. ChatReducerCompactionStrategy
    const reducerStrat = new ChatReducerCompactionStrategy(
      { reduce: (msgs) => msgs.slice(-3) },
      CompactionTriggers.always(),
    );
    const redIdx = CompactionMessageIndex.fromMessages(buildRichConversation());
    expect(await reducerStrat.compact(redIdx)).toBe(true);
    expect(redIdx.includedMessageCount).toBe(3);

    // 6. PipelineCompactionStrategy
    const pipe = new PipelineCompactionStrategy(toolStrat, trunc);
    const pipeOut = await CompactionProvider.compact(pipe, buildRichConversation());
    expect(pipeOut.length).toBeLessThan(buildRichConversation().length);
  });

  it("runs SummarizationCompactionStrategy, rolls back on LLM error, and skips remote sessions in CompactionProvider", async () => {
    // Arrange: working summarizer client
    let shouldFail = false;
    const sumClient: ChatClient = {
      async getResponse() {
        if (shouldFail) {
          throw new Error("Transient 500");
        }
        return { messages: [createTextMessage("assistant", "Condensed history.")] };
      },
      async *getStreamingResponse() {
        yield* [];
      },
      getService: () => undefined,
    };

    const sumStrat = new SummarizationCompactionStrategy(
      sumClient,
      CompactionTriggers.groupsExceed(4),
      { minimumPreservedGroups: 2 },
    );

    // Act 1: Transient LLM failure restores all groups without losing messages
    shouldFail = true;
    const failIdx = CompactionMessageIndex.fromMessages(buildRichConversation());
    expect(await sumStrat.compact(failIdx)).toBe(false);
    expect(failIdx.includedMessageCount).toBe(10);

    // Act 2: Successful summarization inserts [Summary]
    shouldFail = false;
    const okIdx = CompactionMessageIndex.fromMessages(buildRichConversation());
    expect(await sumStrat.compact(okIdx)).toBe(true);
    expect(JSON.stringify(okIdx.includedMessages)).toContain("[Summary]\\nCondensed history.");

    // Act 3: CompactionProvider inside ChatClientAgent (local vs remote conversationId)
    const provider = new CompactionProvider(
      new TruncationCompactionStrategy(CompactionTriggers.messagesExceed(3), {
        minimumPreservedGroups: 2,
      }),
    );
    const agent = new ChatClientAgent(sumClient, { aiContextProviders: [provider] });
    const localSession = await agent.createSession();
    const localCtx = await provider.invoking({
      agent,
      session: localSession,
      aiContext: { messages: buildRichConversation() },
    });
    expect((localCtx.messages ?? []).length).toBeLessThan(10);

    const remoteSession = await agent.createSession();
    remoteSession.conversationId = "remote_1";
    const remoteCtx = await provider.invoking({
      agent,
      session: remoteSession,
      aiContext: { messages: buildRichConversation() },
    });
    expect(remoteCtx.messages).toHaveLength(10);
  });
});
