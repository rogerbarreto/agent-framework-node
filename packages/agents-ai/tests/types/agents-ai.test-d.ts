import type { LanguageModelV4 } from "@ai-sdk/provider";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  AIAgentBuilder,
  asAIAgent,
  asChatClient,
  type ChatClient,
  ChatClientAgent,
  type StructuredAgentResponse,
  toLanguageModel,
} from "../../src/index.js";

describe("compile-time type inference for @rogerbarreto/agents-ai", () => {
  it("accepts LanguageModelV4 or ChatClient in ChatClientAgent and preserves generic structured types", () => {
    function verifyTypes(model: LanguageModelV4, client: ChatClient) {
      const fromModel = new ChatClientAgent(model, { name: "ModelAgent" });
      const fromClient = asAIAgent(client, { name: "ClientAgent" });
      const built = new AIAgentBuilder(fromModel).build();
      const roundTrippedClient = asChatClient(built);
      const roundTrippedLm = toLanguageModel(roundTrippedClient);

      expectTypeOf(fromClient).toEqualTypeOf<ChatClientAgent>();
      expectTypeOf(roundTrippedLm).toEqualTypeOf<LanguageModelV4>();

      const primitivePromise = built.runStructured("15 + 27", z.number());
      expectTypeOf(primitivePromise).toEqualTypeOf<Promise<StructuredAgentResponse<number>>>();
    }

    expectTypeOf(verifyTypes).toBeFunction();
  });
});
