# Microsoft Agent Framework to Node.js Migration Plan

This directory contains the master migration plan for bringing [Microsoft Agent Framework](https://github.com/microsoft/agent-framework) to Node.js environments in TypeScript with component parity against the `.NET` implementation (`Microsoft.Agents.AI.*` and `Microsoft.Extensions.AI`).

## Document Index

| Document                                                                     | Purpose                                                                                                                                                         |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [README.md](README.md) (this file)                                           | Master phase dependency graph, repeatable execution protocol, and step-by-step progress checklist.                                                              |
| [01-foundational-ecosystem-mapping.md](01-foundational-ecosystem-mapping.md) | How `.NET` BCL and `Microsoft.Extensions.AI` (`MEAI`) primitives map onto `@ai-sdk/provider`, `@standard-schema/spec`, `@opentelemetry/api`, and Web standards. |
| [02-dotnet-component-parity-matrix.md](02-dotnet-component-parity-matrix.md) | Complete 1-to-1 inventory of all 37 `.NET` projects in `microsoft/agent-framework/dotnet/src` and their target `@rogerbarreto/agents-ai-*` packages.            |
| [03-step-by-step-phases.md](03-step-by-step-phases.md)                       | Granular implementation specification for Phases 0 through 10 (objectives, `.NET` reference files, TypeScript contracts, edge cases, and exit gates).           |
| [04-wire-and-behavioral-contracts.md](04-wire-and-behavioral-contracts.md)   | Critical runtime invariants, serialization rules, security boundaries, and cross-language wire contracts that every package must preserve.                      |

## Phase Dependency Graph

Follow this dependency graph to see which phases must happen sequentially and which streams can run in parallel once Phase 2 completes:

```mermaid
flowchart TD
  P0["Phase 0: Repo, Monorepo & CI Foundation"] --> P1["Phase 1: Foundational AI & Agent Abstractions\n(@rogerbarreto/agents-ai-abstractions)"]
  P1 --> P2["Phase 2: Core Agent Runtime, Function Loop, Middleware, Compaction & Skills\n(@rogerbarreto/agents-ai)"]

  P2 --> P3["Phase 3: First-Party Model Providers\n(openai, anthropic, foundry)"]
  P2 --> P4["Phase 4: Graph Workflows & Multi-Agent Orchestrations\n(workflows)"]
  P2 --> P5["Phase 5: MCP, Skills over MCP, A2A & AG-UI Protocols\n(mcp, a2a, agui)"]
  P2 --> P7["Phase 7: Harness Agents, Shell Tools & CodeAct\n(harness, tools-shell, local-codeact)"]

  P3 --> P6["Phase 6: Self-Hosting & Foundry Hosted Agents\n(hosting*, foundry-hosting*)"]
  P4 --> P6
  P5 --> P6

  P3 --> P8["Phase 8: Declarative Agents & Declarative Workflows\n(declarative, workflows-declarative)"]
  P4 --> P8
  P5 --> P8

  P2 --> P9["Phase 9: Governance, Persistence Stores, Copilot & DevUI\n(agent-hooks, purview, cosmos, valkey, mem0, copilot, devui)"]
  P4 --> P9
  P6 --> P9

  P6 --> P10["Phase 10: Progressive Samples, Conformance Suite & Release Automation"]
  P7 --> P10
  P8 --> P10
  P9 --> P10
```

## How Not to Get Lost: Repeatable Step Protocol

Every time you (or an AI coding agent) pick up work in this repository, follow these exact 6 steps:

1. **Locate the next unchecked item** in the [Master Progress Checklist](#master-progress-checklist) below whose prerequisite phase is complete.
2. **Read the step specification** in [03-step-by-step-phases.md](03-step-by-step-phases.md) and the matching invariant rules in [04-wire-and-behavioral-contracts.md](04-wire-and-behavioral-contracts.md).
3. **Inspect the cited `.NET` source files** in `microsoft/agent-framework/dotnet/src/` so method behaviors, edge cases, and options defaults match `.NET` semantics rather than guesswork.
4. **Implement only that bounded step** inside its target `packages/agents-ai-*` workspace package, adding `tsconfig.json` project references if creating a new package.
5. **Write Vitest unit and conformance tests** covering both the happy path and the edge cases listed for that step, then run `npm run check` (`npm run build && npm run lint && npm test`).
6. **Check off the completed step** in this `README.md` in the same commit or pull request so repository state always reflects ground truth.

## Master Progress Checklist

### Phase 0: Repository, Workspace, and Tooling Foundation

- [x] **Step 0.1:** Create public `rogerbarreto/agent-framework-node` repository with MIT license, anonymous author config, `.gitignore`, `.gitattributes`, and `.editorconfig`.
- [x] **Step 0.2:** Configure `npm workspaces`, `tsconfig.base.json` (`NodeNext`, strict ESM, composite project references), `biome.json`, `vitest.config.ts`, and GitHub Actions CI matrix (Node 22 and 24 on Ubuntu and Windows).
- [x] **Step 0.3:** Publish foundational ADRs (`0001`, `0002`) and this 4-part `.NET`-parity migration plan.

### Phase 1: Foundational AI and Agent Abstractions (`@rogerbarreto/agents-ai-abstractions`)

- [x] **Step 1.1 (Baseline):** Define `AIContent` discriminated union (`TextContent`, `TextReasoningContent`, `DataContent`, `UriContent`, `FunctionCallContent`, `FunctionResultContent`, `FunctionApprovalRequestContent`, `FunctionApprovalResponseContent`, `HostedFileContent`, `McpServerToolCallContent`, `McpServerToolResultContent`, `ErrorContent`, `UsageContent`), `ChatRole`, `ChatMessage`, and `AgentRequestMessageSourceType` attribution helpers.
- [x] **Step 1.2 (Baseline):** Define `AITool`, `AIFunction`, `ApprovalRequiredAIFunction`, and `createAIFunction` supporting `@standard-schema/spec` (`StandardSchemaV1` and `StandardJSONSchemaV1`) and plain JSON Schema.
- [x] **Step 1.3 (Baseline):** Define `ChatClient`, `DelegatingChatClient`, `ChatClientBuilder`, `ChatOptions`, `ChatResponse`, `ChatResponseUpdate`, and native `@ai-sdk/provider` (`LanguageModelV3` / `LanguageModelV4`) adapter (`fromLanguageModel`).
- [ ] **Step 1.4:** Expand `@ai-sdk/provider` parity to include `EmbeddingGenerator` (`fromEmbeddingModel` for `EmbeddingModelV3` / `EmbeddingModelV4`), bidirectional `toLanguageModel(agentOrClient)` export, multimodal file/image stream chunks, and provider-defined tool pass-through.
- [x] **Step 1.5 (Baseline):** Implement `AgentSession`, `AgentSessionStateBag` (JSON-isolated per-key storage), `AgentSessionStore`, and `AgentSessionStoreKey`.
- [x] **Step 1.6 (Baseline):** Implement `AIAgent` (with `AsyncLocalStorage<AgentRunContext>` for `AIAgent.currentRunContext`, `getService`, session create/serialize/deserialize, `run`, `runStream`), `DelegatingAIAgent`, `AIContextProvider`, `ChatHistoryProvider`, and `InMemoryChatHistoryProvider`.
- [ ] **Step 1.7:** Complete structured output `AIAgent.run<T>(messages, schema, options)` with `StandardSchemaV1` validation and automatic `ChatResponseFormatJson` schema wiring, plus `ProviderSessionState<TState>` helper.
- [x] **Step 1.8 (Baseline):** Implement 128-bit monotonic `FeatureUsage` accumulator (`v1.<hex>`) and `OpenTelemetryConsts` GenAI semantic conventions.

### Phase 2: Core Agent Runtime, Function Loop, Middleware, Compaction, Skills, and Evaluation (`@rogerbarreto/agents-ai`)

- [x] **Step 2.1 (Baseline):** Implement initial `FunctionInvokingChatClient`, `ChatClientAgent`, `ChatClientAgentSession`, `InMemoryAgentSessionStore`, and `AIAgentBuilder` with end-to-end unit tests.
- [ ] **Step 2.2:** Harden `FunctionInvokingChatClient` and approval pipeline (`ApprovalNotRequiredFunctionBypassingChatClient`, `ApprovalResponseBindingChatClient`, `InvocableFunctionBypassingChatClient`, mid-flow tool approval upgrade rejection, parallel vs sequential tool execution, iteration budgets, and orphaned call/result protection).
- [ ] **Step 2.3:** Implement `PerServiceCallChatHistoryPersistingChatClient`, `ChatClientAgentContinuationToken`, `RoutePersistingRoutingChatClient`, and `PersistPartialMessagesOnCancellation` (`agent_framework.partial_response_message`).
- [ ] **Step 2.4:** Implement `OpenTelemetryAgent`, `DeferredOpenTelemetryChatClient`, and `LoggingAgent` using `@opentelemetry/api` spans, events, and histograms.
- [ ] **Step 2.5:** Port Context Compaction subsystem (`CompactionStrategy`, `CompactionProvider`, `CompactionTriggers`, `TruncationCompactionStrategy`, `SlidingWindowCompactionStrategy`, `ToolResultCompactionStrategy`, `SummarizationCompactionStrategy`, `ContextWindowCompactionStrategy`, `PipelineCompactionStrategy`).
- [ ] **Step 2.6:** Port `ChatHistoryMemoryProvider` and `TextSearchProvider`.
- [ ] **Step 2.7:** Port Agent Skills subsystem (`AgentSkill`, `AgentSkillFrontmatter`, `AgentSkillResource`, `AgentSkillScript`, `AgentInMemorySkillsSource`, `AgentFileSkillsSource` with path-traversal protection, `AgentInlineSkill`, `CachingAgentSkillsSource`, `FilteringAgentSkillsSource`, `DeduplicatingAgentSkillsSource`, `AgentSkillsProvider`).
- [ ] **Step 2.8:** Port Local Evaluation subsystem (`IAgentEvaluator`, `LocalEvaluator`, `FunctionEvaluator`, `EvalItem`, `EvalChecks`, `ExpectedToolCall`, `RubricScore`).

### Phase 3: First-Party Model Providers

- [ ] **Step 3.1:** Add ecosystem integration test matrix verifying `@ai-sdk/openai`, `@ai-sdk/azure`, `@ai-sdk/anthropic`, `@ai-sdk/google`, and `@ai-sdk/amazon-bedrock` directly with `ChatClientAgent`.
- [ ] **Step 3.2:** Create `@rogerbarreto/agents-ai-openai` wrapping official `openai` SDK (Chat Completions + stateful/stateless Responses API, `store: false` encrypted reasoning items, `asAIAgent` factory helpers, and OpenAI response conversions).
- [ ] **Step 3.3:** Create `@rogerbarreto/agents-ai-anthropic` wrapping official `@anthropic-ai/sdk` (Messages API, Beta API, extended thinking blocks, prompt caching, and `asAIAgent` helpers).
- [ ] **Step 3.4:** Create `@rogerbarreto/agents-ai-foundry` wrapping `@azure/ai-projects` and `@azure/identity` (`FoundryAgent`, `FoundryChatClient`, `FoundryHostedRequestAgent`, `FoundryMemoryProvider`, `FoundryEvals`, `ClientHeadersPolicy`, `HostedSessionIdCapturePolicy`, `ServedModelPolicy`, `UserIdentityPolicy`, and first-party User-Agent `feat=v1.<hex>` stamping).

### Phase 4: Graph Workflows and Multi-Agent Orchestrations (`@rogerbarreto/agents-ai-workflows`)

- [ ] **Step 4.1:** Implement core workflow graph model (`Executor`, `StatefulExecutor`, `FunctionExecutor`, `ExecutorBinding`, `DirectEdgeData`, `FanOutEdgeData`, `FanInEdgeData`, `SwitchBuilder`, `RequestPort`, `Workflow`, `WorkflowBuilder`).
- [ ] **Step 4.2:** Implement deterministic SuperStep execution engine (`InProcessRunner`, `SuperStep` join barrier, `StateManager` scoped state, `MessageRouter`, `Run`, `StreamingRun`, `TurnToken`, and `ExternalRequest` / `ExternalResponse` human-in-the-loop pause/resume).
- [ ] **Step 4.3:** Implement workflow checkpointing and time-travel (`Checkpoint`, `CheckpointManager`, `InMemoryCheckpointManager`, `JsonCheckpointStore`, `FileSystemJsonCheckpointStore`, `PortableValue` envelopes, `WorkflowSession`, and `WorkflowSessionCheckpointRecovery`).
- [ ] **Step 4.4:** Implement bidirectional Agent-Workflow bridge (`WorkflowHostAgent` wrapping any `Workflow` as an `AIAgent`, and `AIAgentHostExecutor` running any `AIAgent` inside a workflow).
- [ ] **Step 4.5:** Implement specialized multi-agent builders (`SequentialWorkflowBuilder`, `ConcurrentWorkflowBuilder`, `HandoffWorkflowBuilder` with tool-call filtering, `GroupChatWorkflowBuilder` + `RoundRobinGroupChatManager`, and `MagenticWorkflowBuilder` + `MagenticOrchestrator` + `MagenticProgressLedger` + plan review).
- [ ] **Step 4.6:** Implement workflow OpenTelemetry tracing (`WorkflowTelemetryContext`) and Mermaid/DOT graph export (`WorkflowVisualizer`).

### Phase 5: MCP, Skills over MCP, A2A, and AG-UI Protocols

- [ ] **Step 5.1:** Create `@rogerbarreto/agents-ai-mcp` on `@modelcontextprotocol/sdk` (`TaskAwareMcpClientAIFunction`, session-scoped and workflow-scoped MCP client lifecycles, `AgentMcpSkillsSource`, and `McpSkillsCatalog` with exact non-normalized URI handling).
- [ ] **Step 5.2:** Create `@rogerbarreto/agents-ai-a2a` on `@a2a-js/sdk` (`A2AAgent`, `A2AAgentSession`, `A2AContinuationToken`, AgentCard resolution, and task/artifact streaming).
- [ ] **Step 5.3:** Create `@rogerbarreto/agents-ai-agui` on `@ag-ui/core` (AG-UI client agent and bidirectional event converters).

### Phase 6: Self-Hosting and Foundry Hosted Agents

- [ ] **Step 6.1:** Create `@rogerbarreto/agents-ai-hosting` (`AgentHostBuilder`, `WorkflowHostBuilder`, per-user `IsolationKeyProvider`, JWT/Claims isolation, and universal WinterTC Fetch `Request` to `Response` router plus Node `http`, Hono, Express, and Fastify adapters).
- [ ] **Step 6.2:** Create `@rogerbarreto/agents-ai-hosting-openai` (`/v1/chat/completions`, `/v1/responses` with full SSE streaming event generators for text, reasoning, audio, files, images, tool calls, tool approvals, and MCP calls, plus `/v1/conversations` storage).
- [ ] **Step 6.3:** Create `@rogerbarreto/agents-ai-hosting-a2a` and `@rogerbarreto/agents-ai-hosting-agui` (server protocol endpoints with isolation-scoped task stores).
- [ ] **Step 6.4:** Create `@rogerbarreto/agents-ai-foundry-hosting`, `@rogerbarreto/agents-ai-foundry-hosting-responses`, and `@rogerbarreto/agents-ai-foundry-hosting-a2a` (Foundry AgentServer protocol 2.0 endpoints, Foundry hosted session identity context, `FoundryAgentSessionStore`, `FoundryJsonCheckpointStore`, `FoundryToolboxService`, OAuth consent link propagation, and health/compatibility checks).

### Phase 7: Harness Agents, Shell Tools, and Sandboxed Execution

- [ ] **Step 7.1:** Create `@rogerbarreto/agents-ai-harness` (`HarnessAgent`, `LoopAgent` + judge/todo/marker/background loop evaluators, `TodoProvider`, `AgentFileStore` / `FileSystemAgentFileStore` / `InMemoryAgentFileStore`, `FileAccessProvider`, `FileMemoryProvider`, `AgentModeProvider`, `BackgroundAgentsProvider`, and `ToolApprovalAgent`).
- [ ] **Step 7.2:** Create `@rogerbarreto/agents-ai-tools-shell` (`LocalShellExecutor`, `DockerShellExecutor`, `EnvironmentSanitizer`, `HeadTailBuffer`, `ShellPolicy`) and `@rogerbarreto/agents-ai-local-codeact` (isolated subprocess and WebAssembly/sandbox CodeAct execution).

### Phase 8: Declarative Agents and Declarative Workflows

- [ ] **Step 8.1:** Create `@rogerbarreto/agents-ai-declarative` (`PromptAgentFactory`, YAML schema loading aligned with `microsoft/AgentSchema`, model/tool/MCP binding, and allowed-host enforcement).
- [ ] **Step 8.2:** Create `@rogerbarreto/agents-ai-workflows-declarative` (+ `-foundry` and `-mcp` extensions: `DeclarativeWorkflowBuilder`, `ConditionGroup`, `Foreach`, `HttpRequest` with host allowlists, `InvokeAzureAgent`, `InvokeFunctionTool`, `InvokeMcpTool` with approval fingerprinting, variable/table actions, expression engine, and optional `@rogerbarreto/agents-ai-dotnet-bridge` for exact `.NET` PowerFx evaluation).

### Phase 9: Enterprise Governance, Persistence Stores, Copilot, and DevUI

- [ ] **Step 9.1:** Create `@rogerbarreto/agents-ai-agent-hooks` (pre/post input, model, and tool codecs with persistence gating) and `@rogerbarreto/agents-ai-purview` (Microsoft Purview DLP content/activity processor and background job runner).
- [ ] **Step 9.2:** Create persistence store packages: `@rogerbarreto/agents-ai-cosmos` (`@azure/cosmos` chat history + workflow checkpoint store), `@rogerbarreto/agents-ai-valkey` (`@valkey/valkey-glide` / Redis chat history), `@rogerbarreto/agents-ai-hosting-azure-storage` (`@azure/storage-blob` session store), and `@rogerbarreto/agents-ai-mem0`.
- [ ] **Step 9.3:** Create `@rogerbarreto/agents-ai-copilot` (`@github/copilot-sdk`) and `@rogerbarreto/agents-ai-copilotstudio` (`@microsoft/agents-copilotstudio-client`).
- [ ] **Step 9.4:** Create `@rogerbarreto/agents-ai-devui` (HTTP/SSE developer inspection API and interactive UI middleware compatible with the Agent Framework DevUI frontend).

### Phase 10: Samples, Conformance Suite, Consumer Skills, and Release Automation

- [ ] **Step 10.1:** Author progressive sample catalog (`samples/01-get-started`, `02-agents`, `03-workflows`, `04-hosting`, `05-end-to-end`) mirroring `.NET` and Python sample structure.
- [ ] **Step 10.2:** Build cross-language JSON/SSE conformance test suite validating serialized `AgentSession`, workflow `Checkpoint`, OpenAI Responses SSE events, and Foundry hosted session headers against `.NET` golden fixtures.
- [ ] **Step 10.3:** Configure Changesets release automation for publishing `@rogerbarreto/agents-ai-*` packages to npm with provenance.
- [ ] **Step 10.4:** Author public `agent-framework-builder-typescript` consumer skill for coding agents building Node.js applications with Agent Framework.
