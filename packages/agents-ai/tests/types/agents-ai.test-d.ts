import type { LanguageModelV4 } from "@ai-sdk/provider";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  type AgentEvaluationResults,
  type AgentSkillsProvider,
  AgentSkillsProviderBuilder,
  AIAgentBuilder,
  asAIAgent,
  asChatClient,
  type ChatClient,
  ChatClientAgent,
  CompactionProvider,
  CompactionTriggers,
  evaluateAgent,
  LocalEvaluator,
  type StructuredAgentResponse,
  TextSearchProvider,
  TruncationCompactionStrategy,
  toLanguageModel,
} from "../../src/index.js";

describe("compile-time type inference for @rogerbarreto/agents-ai", () => {
  it("accepts LanguageModelV4 or ChatClient in ChatClientAgent and preserves generic structured and subsystem types", () => {
    function verifyTypes(model: LanguageModelV4, client: ChatClient) {
      const skillsProvider = new AgentSkillsProviderBuilder().build();
      const compactionProvider = new CompactionProvider(
        new TruncationCompactionStrategy(CompactionTriggers.messagesExceed(20)),
      );
      const searchProvider = new TextSearchProvider(async () => []);

      expectTypeOf(skillsProvider).toEqualTypeOf<AgentSkillsProvider>();

      const fromModel = new ChatClientAgent(model, {
        name: "ModelAgent",
        aiContextProviders: [skillsProvider, compactionProvider, searchProvider],
      });
      const fromClient = asAIAgent(client, { name: "ClientAgent" });
      const built = new AIAgentBuilder(fromModel).build();
      const roundTrippedClient = asChatClient(built);
      const roundTrippedLm = toLanguageModel(roundTrippedClient);

      expectTypeOf(fromClient).toEqualTypeOf<ChatClientAgent>();
      expectTypeOf(roundTrippedLm).toEqualTypeOf<LanguageModelV4>();

      const primitivePromise = built.runStructured("15 + 27", z.number());
      expectTypeOf(primitivePromise).toEqualTypeOf<Promise<StructuredAgentResponse<number>>>();

      const evalPromise = evaluateAgent(built, ["Hello"], new LocalEvaluator([]));
      expectTypeOf(evalPromise).toEqualTypeOf<Promise<readonly AgentEvaluationResults[]>>();
    }

    expectTypeOf(verifyTypes).toBeFunction();
  });
});
