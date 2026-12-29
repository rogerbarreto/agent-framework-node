import { describe, expect, it } from "vitest";
import {
  type AIFunction,
  ChatClientAgent,
  ChatHistoryMemoryProvider,
  createTextMessage,
  type EmbeddingGenerator,
  InMemoryVectorMemoryStore,
  isAIFunction,
  TextSearchProvider,
} from "../../src/index.js";

const dummyClient = {
  async getResponse() {
    return { messages: [createTextMessage("assistant", "ok")] };
  },
  async *getStreamingResponse() {
    yield* [];
  },
  getService: () => undefined,
};

describe("Step 2.4: ChatHistoryMemoryProvider and TextSearchProvider", () => {
  it("stores, scopes, and retrieves semantic memories in both beforeAIInvoke and onDemand modes", async () => {
    // Arrange: custom embedding generator encoding keyword presence into 2D vectors
    const embedGen: EmbeddingGenerator<string, number[]> = {
      async generate(values) {
        return {
          embeddings: values.map((v) => ({
            vector: [
              v.toLowerCase().includes("typescript") ? 1 : 0,
              v.toLowerCase().includes("seattle") ? 1 : 0,
            ],
          })),
        };
      },
      getService: () => undefined,
    };

    const store = new InMemoryVectorMemoryStore({ embeddingGenerator: embedGen });
    const memoryProvider = new ChatHistoryMemoryProvider(store, "user-memories", 2, () => ({
      storageScope: { userId: "u-1", applicationId: "app-1" },
    }));

    const agent = new ChatClientAgent(dummyClient, {
      aiContextProviders: [memoryProvider],
    });
    const session = await agent.createSession();

    // Act 1: Store memory on Turn 1 (and verify failed turns are NOT stored)
    await memoryProvider.invoked({
      agent,
      session,
      requestMessages: [createTextMessage("user", "Secret error turn")],
      error: new Error("Failed"),
    });
    await memoryProvider.invoked({
      agent,
      session,
      requestMessages: [createTextMessage("user", "I love building agents in TypeScript.")],
      responseMessages: [createTextMessage("assistant", "Noted!")],
    });

    // Act 2: Retrieve relevant memory for same user scope
    const provided = await memoryProvider.invoking({
      agent,
      session,
      aiContext: {
        messages: [createTextMessage("user", "Tell me about TypeScript")],
      },
    });

    // Different user scope sees zero hits
    const otherUserProvider = new ChatHistoryMemoryProvider(
      store,
      "user-memories",
      2,
      () => ({ storageScope: { userId: "u-2", applicationId: "app-1" } }),
      { stateKey: "OtherUserMem" },
    );
    const isolated = await otherUserProvider.invoking({
      agent,
      session,
      aiContext: { messages: [createTextMessage("user", "TypeScript")] },
    });

    // On-demand mode exposes "Search" tool
    const onDemandProvider = new ChatHistoryMemoryProvider(
      new InMemoryVectorMemoryStore(),
      "lexical-mem",
      2,
      () => ({ storageScope: { userId: "u-1" } }),
      { stateKey: "OnDemandMem", searchTime: "onDemand" },
    );
    await onDemandProvider.invoked({
      agent,
      session,
      requestMessages: [createTextMessage("user", "Deployment uses Node 24 LTS")],
    });
    const toolCtx = await onDemandProvider.invoking({
      agent,
      session,
      aiContext: { messages: [createTextMessage("user", "What Node version?")] },
    });
    const searchTool = toolCtx.tools?.[0] as AIFunction<unknown, string> | undefined;
    expect(searchTool && isAIFunction(searchTool)).toBe(true);
    const toolOut = await searchTool?.invoke({ query: "Node" });

    // Assert
    expect(JSON.stringify(provided.messages)).toContain("## Memories");
    expect(JSON.stringify(provided.messages)).toContain("TypeScript");
    expect(JSON.stringify(provided.messages)).not.toContain("Secret error turn");
    expect(isolated.messages).toHaveLength(1);
    expect(toolOut).toContain("Node 24 LTS");
  });

  it("formats RAG citations, recent message window, custom formatter, and onDemand Search in TextSearchProvider", async () => {
    // Arrange
    const seenQueries: string[] = [];
    const ragProvider = new TextSearchProvider(
      async (query) => {
        seenQueries.push(query);
        return [
          {
            sourceName: "Architecture Spec",
            sourceLink: "https://example.com/spec",
            text: "Agent Framework supports Node.js 22+.",
          },
        ];
      },
      { recentMessageMemoryLimit: 2 },
    );

    const agent = new ChatClientAgent(dummyClient);
    const session = await agent.createSession();

    // Act 1: Turn 1 search + store recent user query
    const ctx1 = await ragProvider.invoking({
      agent,
      session,
      aiContext: { messages: [createTextMessage("user", "Node support")] },
    });
    await ragProvider.invoked({
      agent,
      session,
      requestMessages: [createTextMessage("user", "Node support")],
      responseMessages: [createTextMessage("assistant", "Node 22+ is supported.")],
    });

    // Act 2: Turn 2 includes retained user query in search input
    await ragProvider.invoking({
      agent,
      session,
      aiContext: { messages: [createTextMessage("user", "What about LTS?")] },
    });

    // Act 3: Custom formatter + onDemand mode
    const customOnDemand = new TextSearchProvider(async () => [{ text: "Custom body" }], {
      stateKey: "CustomSearch",
      searchTime: "onDemand",
      contextFormatter: (results) => `CUSTOM:${results.map((r) => r.text).join(",")}`,
    });
    const onDemandCtx = await customOnDemand.invoking({
      agent,
      session,
      aiContext: { messages: [createTextMessage("user", "Ask")] },
    });
    const fn = onDemandCtx.tools?.[0] as AIFunction<unknown, string>;
    const customOut = await fn.invoke({ query: "anything" });

    // Assert
    const injectedText = JSON.stringify(ctx1.messages);
    expect(injectedText).toContain("## Additional Context");
    expect(injectedText).toContain("SourceDocName: Architecture Spec");
    expect(injectedText).toContain("SourceDocLink: https://example.com/spec");
    expect(injectedText).toContain("Contents: Agent Framework supports Node.js 22+.");
    expect(injectedText).toContain("Include citations to the source document");
    expect(seenQueries[1]).toBe("Node support\nWhat about LTS?");
    expect(customOut).toBe("CUSTOM:Custom body");
  });
});
