import type Anthropic from "@anthropic-ai/sdk";
import { describe, expectTypeOf, it } from "vitest";
import {
  type AnthropicBetaChatClient,
  type AnthropicChatClient,
  asAIAgent,
  asAnthropicMessage,
  asChatClient,
} from "../../src/index.js";

describe("compile-time type tests for @rogerbarreto/agents-ai-anthropic", () => {
  it("exposes unified client.asAIAgent and client.asChatClient across Anthropic and Beta", () => {
    function check(client: Anthropic) {
      const a1 = client.asAIAgent({ model: "claude-sonnet-4-6" });
      const a2 = client.beta.asAIAgent({
        model: "claude-sonnet-4-6",
        betas: ["files-api-2025-04-14"],
      });
      const a3 = asAIAgent(client, { model: "claude-sonnet-4-6" });
      const c1 = client.asChatClient("claude-sonnet-4-6");
      const c2 = client.beta.asChatClient("claude-sonnet-4-6");
      const c3 = asChatClient(client, "claude-sonnet-4-6");

      expectTypeOf(a1.run).toBeFunction();
      expectTypeOf(a2.runStream).toBeFunction();
      expectTypeOf(a3.run).toBeFunction();
      expectTypeOf(c1).toEqualTypeOf<AnthropicChatClient>();
      expectTypeOf(c3).toEqualTypeOf<AnthropicChatClient>();
      expectTypeOf(c2).toEqualTypeOf<AnthropicBetaChatClient>();
      expectTypeOf(asAnthropicMessage).toBeFunction();
    }

    expectTypeOf(check).toBeFunction();
  });
});
