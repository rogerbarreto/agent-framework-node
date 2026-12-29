import type OpenAI from "openai";
import { describe, expectTypeOf, it } from "vitest";
import {
  asAIAgent,
  asChatClientWithStoredOutputDisabled,
  asOpenAIChatCompletion,
  asOpenAIResponse,
  createOpenAIAgent,
  type OpenAIResponsesChatClient,
} from "../../src/index.js";

describe("compile-time type tests for @rogerbarreto/agents-ai-openai", () => {
  it("exposes typed OpenAI agent and client factories", () => {
    function check(client: OpenAI) {
      const a1 = createOpenAIAgent({ model: "gpt-5.4-mini" });
      const a2 = asAIAgent(client, { model: "gpt-5.4-mini", api: "responses" });
      const c1 = asChatClientWithStoredOutputDisabled(client, "gpt-5.4-mini");

      expectTypeOf(a1.run).toBeFunction();
      expectTypeOf(a2.runStream).toBeFunction();
      expectTypeOf(c1).toEqualTypeOf<OpenAIResponsesChatClient>();
      expectTypeOf(asOpenAIChatCompletion).toBeFunction();
      expectTypeOf(asOpenAIResponse).toBeFunction();
    }

    expectTypeOf(check).toBeFunction();
  });
});
