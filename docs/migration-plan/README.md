# Microsoft Agent Framework to Node.js Migration Plan

This directory contains the master migration plan for bringing [Microsoft Agent Framework](https://github.com/microsoft/agent-framework) to Node.js environments in TypeScript with component parity against the `.NET` implementation (`Microsoft.Agents.AI.*` and `Microsoft.Extensions.AI`).

## Document Index

| Document                                                                     | Purpose                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [README.md](README.md) (this file)                                           | Master phase dependency graph, repeatable execution protocol, and step-by-step progress checklist.                                                                                                                      |
| [01-foundational-ecosystem-mapping.md](01-foundational-ecosystem-mapping.md) | How `.NET` BCL and `Microsoft.Extensions.AI` (`MEAI`) primitives map onto `@ai-sdk/provider`, `@standard-schema/spec`, `@opentelemetry/api`, and Web standards.                                                         |
| [02-dotnet-component-parity-matrix.md](02-dotnet-component-parity-matrix.md) | Complete 1-to-1 inventory of all 37 `.NET` projects in `microsoft/agent-framework/dotnet/src` and their target `@rogerbarreto/agents-ai-*` packages.                                                                    |
| [03-step-by-step-phases.md](03-step-by-step-phases.md)                       | Granular implementation specification for Phases 0 through 10 (objectives, `.NET` reference files, TypeScript contracts, edge cases, and exit gates).                                                                   |
| [04-wire-and-behavioral-contracts.md](04-wire-and-behavioral-contracts.md)   | Critical runtime invariants, serialization rules, security boundaries, and cross-language wire contracts that every package must preserve.                                                                              |
| [05-testing-and-coverage-parity.md](05-testing-and-coverage-parity.md)       | `.NET` Unit + Integration + Coverage parity floor (`>= 85%` V8 coverage, `AgentConformance` suite) plus TypeScript/Node-native type-level (`*.test-d.ts`), stream-lifecycle, boundary, and ESM export-map verification. |

## Execution Strategy: Released ("GA") Core-First, Preview Second

In `microsoft/agent-framework/dotnet/src/`, **9 `.csproj` projects** carry `<IsReleased>true</IsReleased>` with shipped `PublicAPI` baselines (mapping to **8 Node.js packages**, since `Workflows.Generators` is C# Roslyn codegen). All other `.NET` projects are marked `preview` or `alpha`.

To deliver a rock-solid production core without spreading effort across unstable preview surfaces, the migration executes in two strict tracks:

1. **Track A (Priority 1): Released / GA Packages (`IsReleased=true`), Strictly Core-First:**
   - **GA Phase 1:** `@rogerbarreto/agents-ai-abstractions` (`Microsoft.Agents.AI.Abstractions`) + full unit, type, and boundary tests.
   - **GA Phase 2:** `@rogerbarreto/agents-ai` (`Microsoft.Agents.AI`) + full unit, type, coverage, and `AgentConformance` integration suites.
   - **GA Phase 3:** `@rogerbarreto/agents-ai-openai` and `@rogerbarreto/agents-ai-anthropic` (`Microsoft.Agents.AI.OpenAI` and `Microsoft.Agents.AI.Anthropic`) + unit and live conformance integration tests.
   - **GA Phase 4:** `@rogerbarreto/agents-ai-workflows` (`Microsoft.Agents.AI.Workflows`) + all `111` `.NET` workflow unit/smoke scenarios and integration tests.
   - **GA Phase 5:** `@rogerbarreto/agents-ai-harness` (`Microsoft.Agents.AI.Harness`) + loop, file-store, todo, and tool-approval unit and integration tests.
   - **GA Phase 6:** `@rogerbarreto/agents-ai-workflows-declarative` and `@rogerbarreto/agents-ai-workflows-declarative-mcp` + unit and declarative integration suites.
2. **Track B (Priority 2, Starts After Track A Completes): Preview & Alpha Packages (`VersionSuffix=preview|alpha`):**
   - **Phase 7:** `@rogerbarreto/agents-ai-foundry`, `@rogerbarreto/agents-ai-mcp`, `@rogerbarreto/agents-ai-a2a`, and `@rogerbarreto/agents-ai-agui`.
   - **Phase 8:** Self-hosting and Foundry Hosted Agents (`@rogerbarreto/agents-ai-hosting*`, `@rogerbarreto/agents-ai-foundry-hosting*`).
   - **Phase 9:** Sandboxes, Declarative YAML Agents, Governance, Stores, Copilot, and DevUI (`tools-shell`, `local-codeact`, `declarative`, `agent-hooks`, `purview`, `cosmos`, `valkey`, `hosting-azure-storage`, `mem0`, `copilot`, `copilotstudio`, `devui`).
   - **Phase 10:** Progressive samples, cross-language golden-fixture conformance, Changesets publishing, and consumer skills.

## Phase Dependency Graph

```mermaid
flowchart TD
  P0["Phase 0: Repo, Tooling, CI & Coverage Gates"] --> P1["Track A / GA Phase 1: Core Abstractions\n(@rogerbarreto/agents-ai-abstractions)"]
  P1 --> P2["Track A / GA Phase 2: Core Runtime & AgentConformance Suite\n(@rogerbarreto/agents-ai)"]

  P2 --> P3["Track A / GA Phase 3: Released Providers\n(openai, anthropic)"]
  P2 --> P4["Track A / GA Phase 4: Released Graph Workflows\n(workflows)"]
  P2 --> P5["Track A / GA Phase 5: Released Harness Agent\n(harness)"]
  P4 --> P6["Track A / GA Phase 6: Released Declarative Workflows\n(workflows-declarative, workflows-declarative-mcp)"]

  P3 --> GATE{"Track A Gate:\nAll 8 GA Packages + Unit + Type +\nIntegration + >=85% Coverage Green"}
  P5 --> GATE
  P6 --> GATE

  GATE --> P7["Track B / Phase 7: Preview Providers & Protocols\n(foundry, mcp, a2a, agui)"]
  P7 --> P8["Track B / Phase 8: Self-Hosting & Foundry Hosted Agents\n(hosting*, foundry-hosting*)"]
  P7 --> P9["Track B / Phase 9: Sandboxes, Governance, Stores, Copilot & DevUI"]
  P8 --> P10["Phase 10: Progressive Samples, Golden Conformance & Release Pipeline"]
  P9 --> P10
```

## How Not to Get Lost: Repeatable Step Protocol

Every time you (or an AI coding agent) pick up work in this repository, follow these exact 6 steps:

1. **Locate the next unchecked item** in the [Master Progress Checklist](#master-progress-checklist) below whose prerequisite phase is complete.
2. **Read the step specification** in [03-step-by-step-phases.md](03-step-by-step-phases.md) and the matching invariant rules in [04-wire-and-behavioral-contracts.md](04-wire-and-behavioral-contracts.md).
3. **Inspect the cited `.NET` source files** in `microsoft/agent-framework/dotnet/src/` so method behaviors, edge cases, and options defaults match `.NET` semantics rather than guesswork.
4. **Implement only that bounded step** inside its target `packages/agents-ai-*` workspace package, adding `tsconfig.json` project references if creating a new package.
5. **Write all four verification layers** (`tests/unit/*.test.ts` porting `.NET` `UnitTests` plus JS runtime/stream/boundary cases, `tests/types/*.test-d.ts` compile-time type tests, `tests/integration/*.integration.test.ts` conformance/export/live tests, and `>= 85%` V8 coverage), then run `npm run check`.
6. **Check off the completed step** in this `README.md` in the same commit or pull request so repository state always reflects ground truth.

## Master Progress Checklist

### Phase 0: Repository, Workspace, Coverage, and CI Foundation

- [x] **Step 0.1:** Create public `rogerbarreto/agent-framework-node` repository with MIT license, anonymous author config, `.gitignore`, `.gitattributes`, `.npmrc`, and `.editorconfig`.
- [x] **Step 0.2:** Configure `npm workspaces`, `tsconfig.base.json` (`NodeNext`, strict ESM, composite project references), `biome.json`, `vitest.config.ts` (`@vitest/coverage-v8` `>= 85%` thresholds + Cobertura), `vitest.types.config.ts`, `vitest.integration.config.ts`, and GitHub Actions CI matrix (Node 22 and 24 on Ubuntu and Windows).
- [x] **Step 0.3:** Publish foundational ADRs (`0001`, `0002`) and this 5-part GA-first `.NET`-parity migration plan.

---

### Track A: Released ("GA", `IsReleased=true`) `.NET` Packages First (Core Outward)

#### GA Phase 1: Core Abstractions (`@rogerbarreto/agents-ai-abstractions` -> `Microsoft.Agents.AI.Abstractions`)

- [x] **Step 1.1:** `AIContent` discriminated union, `ChatRole`, `ChatMessage`, `getAgentRequestMessageSourceId` / `getAgentRequestMessageSourceType` / `withAgentRequestMessageSource`.
- [x] **Step 1.2:** `AITool`, `AIFunction`, `ApprovalRequiredAIFunction`, and `createAIFunction` supporting `@standard-schema/spec` (`StandardSchemaV1` and `StandardJSONSchemaV1`) and plain JSON Schema.
- [x] **Step 1.3:** `ChatClient`, `DelegatingChatClient`, `ChatClientBuilder`, `ChatOptions`, `ChatResponse`, `ChatResponseUpdate`, and `@ai-sdk/provider` (`LanguageModelV4`) bridge (`asChatClient` and `asLanguageModel`).
- [x] **Step 1.4:** `EmbeddingGenerator` and `asEmbeddingGenerator` (`EmbeddingModelV4` bridge).
- [x] **Step 1.5:** `AgentSession`, `AgentSessionStateBag` (prototype-pollution safe, deep-cloned `getValue` / `tryGetValue` / `setValue` / `tryRemoveValue` / `serialize` / `deserialize`), `ProviderSessionState<TState>`, `setInMemoryChatHistory` / `tryGetInMemoryChatHistory`, `AgentSessionStore`, and partitioned `AgentSessionStoreKey`.
- [x] **Step 1.6:** `AIAgent` (`AsyncLocalStorage<AgentRunContext>`, `getService`, session lifecycle, `run`, `runStream`), `DelegatingAIAgent`, `AgentResponse` (`toAgentResponseUpdates`, `asChatResponse`, `toAgentResponse`, `toAgentResponseAsync`), `AIContextProvider`, `MessageAIContextProvider`, `ChatHistoryProvider`, and `InMemoryChatHistoryProvider` (with `ChatReducer` and `getMessages` / `setMessages`).
- [x] **Step 1.7:** Structured output `AIAgent.run<T>(messages, schema, options)` and `StructuredAgentResponse<T>` with automatic `{ "data": ... }` object-schema wrapping and unwrapping for non-object schemas (`isWrappedInObject`).
- [x] **Step 1.8:** 128-bit monotonic `FeatureUsage` (`markFeatureUsed`, `getFeatureToken`, `applyToUserAgent`) and `OpenTelemetryConsts` + full `.NET` `Abstractions.UnitTests` parity, TypeScript `*.test-d.ts` type tests, JS boundary tests, and ESM export integration tests.

#### GA Phase 2: Core Agent Runtime (`@rogerbarreto/agents-ai` -> `Microsoft.Agents.AI`)

- [x] **Step 2.1 (Core Baseline):** `ChatClientAgent`, `ChatClientAgentSession`, `FunctionInvokingChatClient` (with human-in-the-loop approval pause/resume and non-orphaned tool results), `InMemoryAgentSessionStore`, `DelegatingAgentSessionStore`, `AIAgentChatClient`, `AIAgentBuilder`, `OpenTelemetryAgent`, `LoggingAgent`, and reusable `AgentConformance` integration test suite (`MenuPlugin`, `RunTests`, `RunStreamingTests`, `ChatClientAgentRunTests`, `StructuredOutputRunTests`, plus env-gated live `@ai-sdk/openai` and `@ai-sdk/anthropic` runs).
- [x] **Step 2.2:** Complete remaining `ChatClient` decorators (`ApprovalNotRequiredFunctionBypassingChatClient`, `ApprovalResponseBindingChatClient`, `InvocableFunctionBypassingChatClient`, mid-flow tool approval upgrade rejection, `PerServiceCallChatHistoryPersistingChatClient`, `ChatClientAgentContinuationToken`, `RoutePersistingRoutingChatClient`, `MessageInjectingChatClient`, `AIContextProviderChatClient`, `MessageAIContextProviderAgent`, and `FunctionInvocationDelegatingAgent`) + unit, type, and boundary tests.
- [x] **Step 2.3:** Port Context Compaction subsystem (`CompactionStrategy`, `CompactionProvider`, `CompactionTriggers`, `CompactionMessageIndex` atomic tool-call grouping, `Truncation`, `SlidingWindow`, `ToolResult`, `Summarization`, `ContextWindow`, `Pipeline`, and `ChatReducer` strategies) + unit tests.
- [x] **Step 2.4:** Port `ChatHistoryMemoryProvider` (`VectorMemoryStore` + `InMemoryVectorMemoryStore`) and `TextSearchProvider` (RAG citation formatting + `beforeAIInvoke` and `onDemand` modes) + unit and integration tests.
- [x] **Step 2.5:** Port Agent Skills subsystem (`AgentSkill`, `AgentSkillFrontmatter`, `AgentFileSkillsSource` with symlink/path-traversal protection, `AgentInlineSkill`, `AgentInMemorySkillsSource`, `Caching`, `Filtering`, `Deduplicating`, `AgentSkillsProvider`, and `AgentSkillsProviderBuilder`) + unit and integration tests.
- [x] **Step 2.6:** Port Local Evaluation subsystem (`IAgentEvaluator`, `LocalEvaluator`, `FunctionEvaluator`, `EvalItem`, `ConversationSplitters`, `EvalChecks`, `ExpectedToolCall`, `RubricScore`, and `agent.evaluate` / `evaluate`) + unit and integration tests.

#### GA Phase 3: Released Model Providers (`@rogerbarreto/agents-ai-openai` & `@rogerbarreto/agents-ai-anthropic`)

- [x] **Step 3.1:** Create `@rogerbarreto/agents-ai-openai` (`Microsoft.Agents.AI.OpenAI` parity: `openai` Chat Completions + Responses API, `asChatClient`, `asChatClientWithStoredOutputDisabled`, `asAIAgent` on `OpenAI` / `client.chat.completions` / `client.responses`, Azure-only `feat=v1.<hex>` User-Agent policy, and `asOpenAIChatCompletion` / `asOpenAIResponse`) + unit, `*.test-d.ts`, coverage, and `OpenAIChatCompletion` / `OpenAIResponse` + live Microsoft Foundry `AgentConformance` integration suites.
- [x] **Step 3.2:** Create `@rogerbarreto/agents-ai-anthropic` (`Microsoft.Agents.AI.Anthropic` parity: `@anthropic-ai/sdk` Messages + Beta API, extended thinking signature round-trips, `AnthropicDefaults.defaultMaxTokens = 4096`, `asChatClient` and `asAIAgent` on `Anthropic` / `client.messages` / `client.beta`, and `asAnthropicMessage`) + unit, `*.test-d.ts`, coverage, and `AnthropicChatCompletion` + `AnthropicSkills` `AgentConformance` integration suites.

#### GA Phase 4: Released Graph Workflows (`@rogerbarreto/agents-ai-workflows` -> `Microsoft.Agents.AI.Workflows`)

- [ ] **Step 4.1:** Core workflow graph model (`Executor<TIn, TOut>`, `StatefulExecutor`, `FunctionExecutor`, `DirectEdgeData`, `FanOutEdgeData`, `FanInEdgeData`, `SwitchBuilder`, `RequestPort`, `Workflow`, `WorkflowBuilder`) + typed generic inference (`*.test-d.ts`).
- [ ] **Step 4.2:** Deterministic SuperStep execution engine (`InProcessRunner`, `SuperStep` barrier, `StateManager` scopes, `Run`, `StreamingRun`, `TurnToken`, `ExternalRequest` / `ExternalResponse`).
- [ ] **Step 4.3:** Checkpointing and recovery (`CheckpointManager`, `InMemoryCheckpointManager`, `FileSystemJsonCheckpointStore`, `PortableValue` envelopes, `WorkflowSession`).
- [ ] **Step 4.4:** `WorkflowHostAgent`, `AIAgentHostExecutor`, and multi-agent builders (`Sequential`, `Concurrent`, `Handoff`, `GroupChat`, `Magentic`), `WorkflowTelemetryContext`, and `WorkflowVisualizer` + all `111` `.NET` `Workflows.UnitTests` scenarios (including `Sample/01..14`) and integration tests.

#### GA Phase 5: Released Harness Agent (`@rogerbarreto/agents-ai-harness` -> `Microsoft.Agents.AI.Harness`)

- [ ] **Step 5.1:** Port `HarnessAgent`, `HarnessAgentOptions`, `LoopAgent` + all 4 `LoopEvaluator`s (`AIJudge`, `TodoCompletion`, `CompletionMarker`, `BackgroundTaskCompletion`), `TodoProvider`, `AgentFileStore` (`FileSystem` + `InMemory` + `FileEditor`), `FileAccessProvider`, `FileMemoryProvider`, `AgentModeProvider`, `BackgroundAgentsProvider`, and `ToolApprovalAgent` + all `27` `.NET` Harness unit test files and integration tests.

#### GA Phase 6: Released Declarative Workflows (`@rogerbarreto/agents-ai-workflows-declarative` & `-mcp`)

- [ ] **Step 6.1:** Port `@rogerbarreto/agents-ai-workflows-declarative` (`DeclarativeWorkflowBuilder`, `ConditionGroup`, `Foreach`, `HttpRequest`, `InvokeAzureAgent`, `InvokeFunctionTool`, `InvokeMcpTool`, variable/table executors, expression engine) + `92` unit test files + `20` `Workflows.Declarative.IntegrationTests` scenarios.
- [ ] **Step 6.2:** Port `@rogerbarreto/agents-ai-workflows-declarative-mcp` (`DefaultMcpToolHandler` and lifetime management) + `Workflows.Declarative.Mcp.UnitTests` and integration tests.

---

### Track B: Preview & Alpha `.NET` Packages (Starts After Track A Completes)

#### Phase 7: Preview Cloud Providers and Agent Protocols

- [ ] **Step 7.1:** `@rogerbarreto/agents-ai-foundry` (`@azure/ai-projects` + `@azure/identity`: `FoundryAgent`, `FoundryChatClient`, `FoundryMemoryProvider`, `FoundryEvals`, header/session policies, `feat=v1.<hex>` User-Agent stamping) + `Foundry.UnitTests` + `Foundry.IntegrationTests`.
- [ ] **Step 7.2:** `@rogerbarreto/agents-ai-mcp` (`@modelcontextprotocol/sdk`: `TaskAwareMcpClientAIFunction`, `AgentMcpSkillsSource`, `McpSkillsCatalog` with ordinal URI preservation) + `Mcp.UnitTests`.
- [ ] **Step 7.3:** `@rogerbarreto/agents-ai-a2a` (`@a2a-js/sdk`) and `@rogerbarreto/agents-ai-agui` (`@ag-ui/core`) + unit and protocol integration tests.

#### Phase 8: Self-Hosting and Foundry Hosted Agents

- [ ] **Step 8.1:** `@rogerbarreto/agents-ai-hosting` (WinterTC Fetch router, `IsolationKeyProvider`, Node `http` / Hono / Express / Fastify bindings) + `Hosting.UnitTests`.
- [ ] **Step 8.2:** `@rogerbarreto/agents-ai-hosting-openai`, `-hosting-a2a`, and `-hosting-agui` + `Hosting.OpenAI.UnitTests` + `Hosting.OpenAI.IntegrationTests` + `Hosting.AGUI.IntegrationTests`.
- [ ] **Step 8.3:** `@rogerbarreto/agents-ai-foundry-hosting`, `-responses`, and `-a2a` (Foundry AgentServer 2.0 container contract, Foundry hosted session store/checkpoint store, `FoundryToolboxService`, OAuth consent) + `Foundry.Hosting.UnitTests` + `Foundry.Hosting.IntegrationTests`.

#### Phase 9: Sandboxes, Declarative YAML Agents, Governance, Persistence Stores, Copilot, and DevUI

- [ ] **Step 9.1:** `@rogerbarreto/agents-ai-tools-shell` and `@rogerbarreto/agents-ai-local-codeact` + unit and integration tests.
- [ ] **Step 9.2:** `@rogerbarreto/agents-ai-declarative` (`PromptAgentFactory`, YAML `AgentSchema`) + `Declarative.UnitTests`.
- [ ] **Step 9.3:** `@rogerbarreto/agents-ai-agent-hooks` and `@rogerbarreto/agents-ai-purview` + unit tests.
- [ ] **Step 9.4:** `@rogerbarreto/agents-ai-cosmos`, `-valkey`, `-hosting-azure-storage`, `-mem0`, `-copilot`, `-copilotstudio`, and `-devui` + unit and integration tests.

#### Phase 10: Samples, Cross-Language Golden Conformance, Consumer Skills, and Release Automation

- [ ] **Step 10.1:** Progressive runnable sample catalog (`samples/01-get-started` through `05-end-to-end`).
- [ ] **Step 10.2:** Cross-language golden-fixture conformance suite against `.NET` serialized `AgentSession`, workflow `Checkpoint`, and SSE outputs.
- [ ] **Step 10.3:** Changesets automated npm provenance publishing and `agent-framework-builder-typescript` consumer skill.
