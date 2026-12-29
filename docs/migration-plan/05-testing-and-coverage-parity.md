# 05. Testing Strategy: `.NET` Parity Floor + TypeScript & Node.js Native Verification

Every package in `agent-framework-node` MUST treat `.NET` unit, integration, and coverage parity as the **minimum baseline (floor), never the ceiling**. Because TypeScript types erase at runtime and Node.js uses Web streams, `AbortSignal`, `AsyncLocalStorage`, and ESM export maps, every package also includes TypeScript-specific and Node.js-specific test layers that `.NET` never needed to write.

---

## 1. Four-Layer Package Test Layout

Each workspace package under `packages/agents-ai-*` organizes verification into explicit layers:

```text
packages/agents-ai-<name>/
├── src/
└── tests/
    ├── unit/                          # .NET UnitTests parity + JS runtime boundary/stream unit tests (*.test.ts)
    ├── types/                         # Compile-time TypeScript type-inference & @ts-expect-error tests (*.test-d.ts)
    └── integration/                   # AgentConformance, ESM package-export verification, & live provider tests (*.integration.test.ts)
```

---

## 2. TypeScript & Node.js Specific Testing Beyond `.NET`

In addition to porting every `.NET` `*.UnitTests` and `*.IntegrationTests` scenario, every package MUST test the following Node.js and TypeScript concerns:

### A. Compile-Time Type-Level Tests (`tests/types/*.test-d.ts` via `vitest --typecheck`)

- Verify `createAIFunction` infers exact strongly-typed `execute` parameter and return types from `@standard-schema/spec` schemas (such as Zod, Valibot, or ArkType) without manual type annotations.
- Verify `AIAgent.run<T>(messages, schema)` returns `StructuredAgentResponse<T>` with typed `.result: T`.
- Verify `AIContent` discriminated union exhaustiveness (`switch (content.kind)`) narrows every variant cleanly.
- Include negative compile-time assertions (`// @ts-expect-error`) ensuring invalid option shapes or mismatched schema types are rejected by `tsc`.

### B. Runtime Type-Erasure & Untrusted JavaScript Boundary Tests

- Because TypeScript types erase at runtime, plain JavaScript callers and external JSON payloads can pass values the C# compiler would block:
  - **Prototype-pollution defense:** Verify `AgentSessionStateBag`, session deserialization, and tool JSON argument parsers safely handle or strip `__proto__`, `constructor`, and `prototype` keys without polluting `Object.prototype`.
  - **Non-JSON / malformed values:** Verify clean, descriptive errors when unserializable values (`BigInt`, circular references) or malformed JSON tool arguments arrive at runtime.
  - **Cross-copy structural duck-typing:** Verify `isLanguageModelV4` and symbol/token `getService` lookups work even when two different copies/versions of `@ai-sdk/provider` exist in `node_modules` (where `instanceof` would fail).

### C. Node.js Event Loop, Web `ReadableStream`, and `AbortSignal` Lifecycle Tests

- **Early stream consumer exit (`break` / `return`):** When a caller breaks out of `for await (const update of agent.runStream(...))` after the first chunk, verify the underlying Web `ReadableStream` reader cancels cleanly and releases its lock (`reader.cancel()` + `reader.releaseLock()`) with zero leaked handles.
- **Pre-aborted and mid-stream `AbortSignal`:** Verify `AbortSignal.abort(reason)` and `AbortSignal.timeout(ms)` propagate abort reasons cleanly without triggering Node `UnhandledPromiseRejection` events.
- **`AsyncLocalStorage` continuity:** Verify `AIAgent.currentRunContext` survives across `Promise.all`, `setTimeout` / macrotasks, `queueMicrotask`, nested `async function*` generators, and tool callbacks.

### D. ESM Package Export Map & Declaration Resolution Tests

- Verify that compiled `dist/*.js` and `dist/*.d.ts` entrypoints declared in each package's `package.json` `"exports"` map resolve cleanly under Node.js ESM (`NodeNext`) without leaking `src/` paths or missing `.js` specifiers.

### E. Multi-Vendor `@standard-schema/spec` Interoperability Tests

- Test synchronous schemas (such as Zod v4 with `StandardJSONSchemaV1`), asynchronous `~standard.validate` schemas (custom async refinement validators), and `StandardSchemaV1`-only schemas without a built-in JSON Schema converter (verifying fallback to explicit `jsonSchema`).

---

## 3. Code Coverage Parity Contract (`.NET` `coverage.runsettings` & `dotnet-change-coverage`)

In `.NET`, `microsoft/agent-framework` enforces two coverage invariants:

1. Core assembly coverage gate (`>= 80%`).
2. Changed-line coverage must meet or exceed global repository line coverage (`dotnet-change-coverage`), producing Cobertura XML reports excluding sample and barrel/generated files.

`agent-framework-node` enforces equivalent or stricter gates in `vitest.config.ts` via `@vitest/coverage-v8`:

- **Reporters:** `text` (CLI table), `cobertura` (`coverage/cobertura-coverage.xml` for CI/PR diff-coverage tooling), and `lcov` (`coverage/lcov.info`).
- **Enforced Minimum Thresholds (Checked in `npm run check` and GitHub Actions CI):**
  - **Lines:** `>= 85%`
  - **Statements:** `>= 85%`
  - **Functions:** `>= 85%`
  - **Branches:** `>= 80%`
- **Changed-Line Rule:** Any pull request modifying `packages/*/src/**/*.ts` must keep changed executable lines at or above global workspace line coverage.

---

## 4. Dual-Tier Integration & Conformance Suite (`AgentConformance` + Ecosystem)

In `.NET`, `AgentConformance.IntegrationTests` defines a reusable contract suite inherited by `OpenAIChatCompletion.IntegrationTests`, `OpenAIResponse.IntegrationTests`, `AnthropicChatCompletion.IntegrationTests`, `AzureAI.IntegrationTests`, and `Foundry.IntegrationTests`.

In `agent-framework-node`, `@rogerbarreto/agents-ai` provides reusable conformance harness suites (`registerAgentConformanceSuite`) that run in two modes:

1. **Deterministic Transport Conformance (Always Runs in CI):** Exercises full end-to-end agent, session, tool, streaming, structured-output, and ESM export-map integration on every PR.
2. **Live Cloud Conformance (Env-Gated via `describe.runIf`):** Runs the exact same conformance suite against live `@ai-sdk/openai` / `openai` (`OPENAI_API_KEY`), `@ai-sdk/anthropic` / `@anthropic-ai/sdk` (`ANTHROPIC_API_KEY`), and Microsoft Foundry (`FOUNDRY_PROJECT_ENDPOINT`) endpoints whenever credentials are configured.

| `.NET` Conformance Class                                                           | Node.js Conformance Suite Section          | Verified Scenarios                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RunTests<TFixture>`                                                               | `registerRunConformanceTests`              | `run()` with no message, `string` input, single `ChatMessage`, multiple `ChatMessage[]`, `agentId` attribution, and multi-turn `AgentSession` history retention (`Q1` -> `Q2`).                                     |
| `RunStreamingTests<TFixture>`                                                      | `registerRunStreamingConformanceTests`     | `runStream()` with no message, `string` input, single `ChatMessage`, multiple `ChatMessage[]`, delta assembly, and multi-turn `AgentSession` history retention across streams.                                      |
| `ChatClientAgentRunTests<TFixture>` & `ChatClientAgentRunStreamingTests<TFixture>` | `registerChatClientAgentConformanceTests`  | System `instructions` with empty user input, multi-turn `MenuPlugin` (`get_specials`, `get_item_price`) tool invocation in both non-streaming and streaming modes.                                                  |
| `StructuredOutputRunTests<TFixture>`                                               | `registerStructuredOutputConformanceTests` | Explicit JSON Schema `responseFormat`, typed `agent.run<CityInfo>(messages, schema)` object schema, and primitive `agent.run<number>(messages, schema)` automatic `{ "data": ... }` schema wrapping and unwrapping. |

---

## 5. `.NET` Test Project Mapping for Track A (Released / GA Packages)

| GA Package                                          | `.NET` Unit Test Project (`dotnet/tests/`)                                                                                                                                                                                                                                                     | `.NET` Integration Test Project (`dotnet/tests/`)                                                   | Node.js Target Test Suites                                                                                                         |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `@rogerbarreto/agents-ai-abstractions`              | `Microsoft.Agents.AI.Abstractions.UnitTests` (`28` files) + `Microsoft.Agents.AI.FeatureRegistry.UnitTests` (`1` file)                                                                                                                                                                         | Exercised via `AgentConformance.IntegrationTests`                                                   | `packages/agents-ai-abstractions/tests/unit/*.test.ts` + `packages/agents-ai-abstractions/tests/integration/*.integration.test.ts` |
| `@rogerbarreto/agents-ai`                           | `Microsoft.Agents.AI.UnitTests` (`115` files: `ChatClient/*`, `Compaction/*`, `AgentSkills/*`, `AIContextProviderDecorators/*`, `Memory/*`, `Data/*`, `EvaluationTests`, `OpenTelemetryAgentTests`, `LoggingAgentTests`, `InMemoryAgentSessionStoreTests`, `DelegatingAgentSessionStoreTests`) | `AgentConformance.IntegrationTests` (`13` files)                                                    | `packages/agents-ai/tests/unit/*.test.ts` + `packages/agents-ai/tests/integration/*.integration.test.ts`                           |
| `@rogerbarreto/agents-ai-openai`                    | `Microsoft.Agents.AI.OpenAI.UnitTests` (`10` files)                                                                                                                                                                                                                                            | `OpenAIChatCompletion.IntegrationTests` (`6` files) + `OpenAIResponse.IntegrationTests` (`6` files) | `packages/agents-ai-openai/tests/{unit,integration}/`                                                                              |
| `@rogerbarreto/agents-ai-anthropic`                 | `Microsoft.Agents.AI.Anthropic.UnitTests` (`3` files)                                                                                                                                                                                                                                          | `AnthropicChatCompletion.IntegrationTests` (`6` files, incl. `AnthropicSkillsIntegrationTests`)     | `packages/agents-ai-anthropic/tests/{unit,integration}/`                                                                           |
| `@rogerbarreto/agents-ai-workflows`                 | `Microsoft.Agents.AI.Workflows.UnitTests` (`111` files, incl. `Sample/01..14` topologies and checkpoint compatibility)                                                                                                                                                                         | Live multi-agent workflow integration suites                                                        | `packages/agents-ai-workflows/tests/{unit,integration}/`                                                                           |
| `@rogerbarreto/agents-ai-harness`                   | `Microsoft.Agents.AI.Harness.UnitTests` (`3` files) + `Microsoft.Agents.AI.UnitTests/Harness/*` (`24` files)                                                                                                                                                                                   | End-to-end loop, file-store, todo, and approval harness integration tests                           | `packages/agents-ai-harness/tests/{unit,integration}/`                                                                             |
| `@rogerbarreto/agents-ai-workflows-declarative`     | `Microsoft.Agents.AI.Workflows.Declarative.UnitTests` (`92` files)                                                                                                                                                                                                                             | `Microsoft.Agents.AI.Workflows.Declarative.IntegrationTests` (`20` files)                           | `packages/agents-ai-workflows-declarative/tests/{unit,integration}/`                                                               |
| `@rogerbarreto/agents-ai-workflows-declarative-mcp` | `Microsoft.Agents.AI.Workflows.Declarative.Mcp.UnitTests` (`2` files)                                                                                                                                                                                                                          | Local stdio/SSE MCP declarative workflow integration tests                                          | `packages/agents-ai-workflows-declarative-mcp/tests/{unit,integration}/`                                                           |
