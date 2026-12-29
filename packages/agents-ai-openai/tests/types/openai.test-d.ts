import type OpenAI from "openai";
import { describe, expectTypeOf, it } from "vitest";
import {
  asAIAgent,
  asChatClient,
  asChatClientWithStoredOutputDisabled,
  asOpenAIChatCompletion,
  asOpenAIResponse,
  type OpenAIChatCompletionsClient,
  type OpenAIResponsesChatClient,
} from "../../src/index.js";

describe("compile-time type tests for @rogerbarreto/agents-ai-openai", () => {
  it("exposes unified client.asAIAgent and client.asChatClient across OpenAI and Responses", () => {
    function check(client: OpenAI) {
      const a1 = client.asAIAgent({ model: "gpt-5.4-mini" });
      const a2 = client.responses.asAIAgent({ model: "gpt-5.4-mini" });
      const a3 = asAIAgent(client, { model: "gpt-5.4-mini", api: "responses" });
      const cChat = client.asChatClient("gpt-5.4-mini");
      const cResp = client.responses.asChatClient("gpt-5.4-mini");
      const cStateless = asChatClientWithStoredOutputDisabled(client.responses, "gpt-5.4-mini");
      const cFn = asChatClient(client, "gpt-5.4-mini");

      expectTypeOf(a1.run).toBeFunction();
      expectTypeOf(a2.runStream).toBeFunction();
      expectTypeOf(a3.run).toBeFunction();
      expectTypeOf(cChat).toEqualTypeOf<OpenAIChatCompletionsClient>();
      expectTypeOf(cFn).toEqualTypeOf<OpenAIChatCompletionsClient>();
      expectTypeOf(cResp).toEqualTypeOf<OpenAIResponsesChatClient>();
      expectTypeOf(cStateless).toEqualTypeOf<OpenAIResponsesChatClient>();
      expectTypeOf(asOpenAIChatCompletion).toBeFunction();
      expectTypeOf(asOpenAIResponse).toBeFunction();
    }

    expectTypeOf(check).toBeFunction();
  });
});
