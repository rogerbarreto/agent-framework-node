import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  type AIAgent,
  type AIContent,
  createAIFunction,
  type StructuredAgentResponse,
} from "../../src/index.js";

describe("compile-time type inference for @rogerbarreto/agents-ai-abstractions", () => {
  it("infers execute input and output types from StandardSchemaV1 (Zod)", () => {
    const searchTool = createAIFunction({
      name: "search_docs",
      schema: z.object({
        query: z.string(),
        limit: z.number().optional(),
      }),
      execute: (input) => {
        expectTypeOf(input).toEqualTypeOf<{ query: string; limit?: number | undefined }>();
        return { matches: [input.query] };
      },
    });

    expectTypeOf(searchTool.invoke).returns.toEqualTypeOf<Promise<{ matches: string[] }>>();
  });

  it("infers StructuredAgentResponse<T> from AIAgent.runStructured", () => {
    const citySchema = z.object({
      name: z.string(),
      country: z.string(),
    });

    type RunReturn = ReturnType<typeof runCityQuery>;
    function runCityQuery(agent: AIAgent) {
      return agent.runStructured("Capital of France", citySchema);
    }

    expectTypeOf<RunReturn>().toEqualTypeOf<
      Promise<StructuredAgentResponse<{ name: string; country: string }>>
    >();
  });

  it("narrows AIContent discriminated union exhaustively", () => {
    function inspectContent(item: AIContent): string {
      if (item.kind === "text") {
        expectTypeOf(item.text).toBeString();
        return item.text;
      }
      if (item.kind === "functionCall") {
        expectTypeOf(item.arguments).toEqualTypeOf<Record<string, unknown>>();
        return item.name;
      }
      return item.kind;
    }

    expectTypeOf(inspectContent).returns.toBeString();
  });
});
