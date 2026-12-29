import type Anthropic from "@anthropic-ai/sdk";
import { describe, expectTypeOf, it } from "vitest";
import {
  type AnthropicBetaChatClient,
  asAIAgent,
  asAnthropicBetaChatClient,
  asAnthropicMessage,
  asBetaAIAgent,
  createAnthropicAgent,
} from "../../src/index.js";

describe("compile-time type tests for @rogerbarreto/agents-ai-anthropic", () => {
  it("exposes typed Anthropic and Beta agent factories", () => {
    function check(client: Anthropic) {
      const a1 = createAnthropicAgent({ model: "claude-sonnet-4-6" });
      const a2 = asAIAgent(client, { model: "claude-sonnet-4-6" });
      const a3 = asBetaAIAgent(client, {
        model: "claude-sonnet-4-6",
        betas: ["files-api-2025-04-14"],
      });
      const bClient = asAnthropicBetaChatClient(client.beta, {
        defaultModelId: "claude-sonnet-4-6",
      });

      expectTypeOf(a1.run).toBeFunction();
      expectTypeOf(a2.runStream).toBeFunction();
      expectTypeOf(a3.runStructured).toBeFunction();
      expectTypeOf(bClient).toEqualTypeOf<AnthropicBetaChatClient>();
      expectTypeOf(asAnthropicMessage).toBeFunction();
    }

    expectTypeOf(check).toBeFunction();
  });
});
