import { expect, it } from "vitest";
import { z } from "zod";
import {
  type AgentSession,
  type AIAgent,
  type AITool,
  type ChatClientAgent,
  type ChatMessage,
  createAIFunction,
  createTextMessage,
  tryGetInMemoryChatHistory,
} from "../../src/index.js";

/**
 * Port of `dotnet/tests/AgentConformance.IntegrationTests/MenuPlugin.cs`.
 */
export const MenuPlugin = {
  getSpecials: createAIFunction({
    name: "get_specials",
    description: "Provides a list of specials from the menu.",
    execute: () =>
      ["Special Soup: Clam Chowder", "Special Salad: Cobb Salad", "Special Drink: Chai Tea"].join(
        "\n",
      ),
  }),
  getItemPrice: createAIFunction({
    name: "get_item_price",
    description: "Provides the price of the requested menu item.",
    schema: z.object({
      menuItem: z.string().describe("The name of the menu item."),
    }),
    execute: () => "$9.99",
  }),
};

export interface AgentConformanceFixture {
  createAgent(options?: {
    instructions?: string;
    tools?: readonly AITool[];
  }): Promise<ChatClientAgent>;
  getChatHistory(agent: AIAgent, session: AgentSession): Promise<readonly ChatMessage[]>;
}

export interface AgentConformanceOptions {
  /**
   * Matches `.NET` `OpenAIResponseRunTests` (`"ResponseResult does not support empty messages"`).
   * Defaults to `true`.
   */
  supportsEmptyMessages?: boolean;
}

/**
 * Registers the shared `.NET` `AgentConformance.IntegrationTests` scenarios (`RunTests`,
 * `RunStreamingTests`, `ChatClientAgentRunTests`, and `StructuredOutputRunTests`) against
 * any `AgentConformanceFixture` (simulated transport or live OpenAI / Anthropic / Foundry).
 */
export function registerAgentConformanceSuite(
  createFixture: () => AgentConformanceFixture,
  options?: AgentConformanceOptions,
): void {
  const emptyMessageTest = options?.supportsEmptyMessages === false ? it.skip : it;
  emptyMessageTest("RunTests: RunWithNoMessageDoesNotFail", async () => {
    const fixture = createFixture();
    const agent = await fixture.createAgent({
      instructions: "Respond with 'Ready' when no user message is provided.",
    });
    const session = await agent.createSession();

    const response = await agent.run({ session });
    expect(response).toBeDefined();
  });

  it("RunTests: RunWithString, RunWithChatMessage, and RunWithChatMessages return Paris", async () => {
    const fixture = createFixture();
    const agent = await fixture.createAgent({
      instructions: "Answer geography questions concisely.",
    });

    const rString = await agent.run("What is the capital of France?");
    expect(rString.messages.length).toBeGreaterThanOrEqual(1);
    expect(rString.text).toContain("Paris");
    expect(rString.agentId).toBe(agent.id);

    const rMsg = await agent.run(createTextMessage("user", "What is the capital of France?"));
    expect(rMsg.text).toContain("Paris");

    const rMsgs = await agent.run([
      createTextMessage("user", "Hello."),
      createTextMessage("user", "What is the capital of France?"),
    ]);
    expect(rMsgs.text).toContain("Paris");
  });

  it("RunTests: SessionMaintainsHistory across France -> Austria turns", async () => {
    const fixture = createFixture();
    const agent = await fixture.createAgent({
      instructions: "Answer capital city questions concisely.",
    });
    const session = await agent.createSession();

    const q1 = "What is the capital of France?";
    const q2 = "And Austria?";
    const r1 = await agent.run(q1, { session });
    const r2 = await agent.run(q2, { session });

    expect(r1.text).toContain("Paris");
    expect(r2.text).toContain("Vienna");

    const history = await fixture.getChatHistory(agent, session);
    expect(history).toHaveLength(4);
    expect(history.filter((m) => m.role === "user")).toHaveLength(2);
    expect(history.filter((m) => m.role === "assistant")).toHaveLength(2);
  });

  it("RunStreamingTests: streams chunks and maintains session history across France -> Austria", async () => {
    const fixture = createFixture();
    const agent = await fixture.createAgent({
      instructions: "Answer capital city questions concisely.",
    });
    const session = await agent.createSession();

    let text1 = "";
    for await (const update of agent.runStream("What is the capital of France?", { session })) {
      text1 += update.text;
    }

    let text2 = "";
    for await (const update of agent.runStream("And Austria?", { session })) {
      text2 += update.text;
    }

    expect(text1).toContain("Paris");
    expect(text2).toContain("Vienna");

    const history = await fixture.getChatHistory(agent, session);
    expect(history).toHaveLength(4);
  });

  it("ChatClientAgentRunTests: invokes MenuPlugin tools across multi-turn session", async () => {
    const fixture = createFixture();
    const agent = await fixture.createAgent({
      instructions: "Use menu tools to answer questions about restaurant specials and prices.",
      tools: [MenuPlugin.getSpecials, MenuPlugin.getItemPrice],
    });
    const session = await agent.createSession();

    const soup = await agent.run("What is the special soup?", { session });
    expect(soup.text).toContain("Clam Chowder");

    const drink = await agent.run("What is the special drink?", { session });
    expect(drink.text).toContain("Chai Tea");

    const price = await agent.run("How much does the Clam Chowder cost?", { session });
    expect(price.text).toContain("9.99");
  });

  it("StructuredOutputRunTests: handles object CityInfo and primitive <number> { data } wrapping", async () => {
    const fixture = createFixture();
    const agent = await fixture.createAgent({
      instructions: "Return accurate JSON matching the requested schema.",
    });

    const citySchema = z.object({ name: z.string() });
    const cityResponse = await agent.run("Provide the capital of France.", citySchema);
    expect(cityResponse.isWrappedInObject).toBe(false);
    expect(cityResponse.result.name).toContain("Paris");

    const sumResponse = await agent.run("What is the sum of 15 and 27?", z.number());
    expect(sumResponse.isWrappedInObject).toBe(true);
    expect(sumResponse.result).toBe(42);
  });
}

export async function readDefaultSessionHistory(
  _agent: AIAgent,
  session: AgentSession,
): Promise<readonly ChatMessage[]> {
  return tryGetInMemoryChatHistory(session).messages;
}
