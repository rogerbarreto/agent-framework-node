# 03. Step-by-Step Phase Execution Guide

This document defines the exact implementation sequence from **Phase 0** through **Phase 10**. Each step names its `.NET` reference source files, target TypeScript files, required public contracts, edge cases to test, and completion gate.

---

## Phase 0: Repository, Workspace, and Tooling Foundation

- **Objective:** Establish a zero-friction TypeScript monorepo that compiles, lints, formats, and runs unit tests cleanly on Node.js 22+ LTS.
- **Steps:**
  - **Step 0.1:** Initialize public GitHub repository `rogerbarreto/agent-framework-node` under MIT license with `.gitignore`, `.gitattributes`, and `.editorconfig`.
  - **Step 0.2:** Configure `npm workspaces` (`packages/*`), `tsconfig.base.json` (`NodeNext`, `ES2023`, `composite: true`, `strict: true`, `verbatimModuleSyntax: true`), `biome.json`, `vitest.config.ts`, and `.github/workflows/ci.yml` across Node 22 and 24 on Linux and Windows.
  - **Step 0.3:** Record ADRs (`0001`, `0002`) and this migration plan.
- **Exit Gate:** `npm run check` passes with zero warnings or errors.

---

## Phase 1: Foundational AI and Agent Abstractions (`@rogerbarreto/agents-ai-abstractions`)

- **Objective:** Deliver full parity with `Microsoft.Agents.AI.Abstractions` plus the foundational `Microsoft.Extensions.AI.Abstractions` primitives bridged natively onto `@ai-sdk/provider`, `@standard-schema/spec`, and `@opentelemetry/api`.
- **`.NET` Source References:** `dotnet/src/Microsoft.Agents.AI.Abstractions/*.cs` (`33` files).
- **Target Workspace:** `packages/agents-ai-abstractions`

### Step 1.1: `AIContent`, `ChatMessage`, and Message Source Attribution

- **`.NET` References:** `AIContentExtensions.cs`, `ChatMessageExtensions.cs`, `AgentRequestMessageSourceAttribution.cs`, `AgentRequestMessageSourceType.cs`.
- **Target Files:** `src/contents.ts`, `src/messages.ts`.
- **Deliverables:**
  - Discriminated union `AIContent` covering `TextContent`, `TextReasoningContent`, `DataContent`, `UriContent`, `FunctionCallContent`, `FunctionResultContent`, `FunctionApprovalRequestContent`, `FunctionApprovalResponseContent`, `HostedFileContent`, `McpServerToolCallContent`, `McpServerToolResultContent`, `ErrorContent`, and `UsageContent`.
  - `ChatMessage` (`role`, `contents`, `authorName`, `messageId`, `createdAt`, `rawRepresentation`, `additionalProperties`) with convenience `.text` getter.
  - `AgentRequestMessageSourceType` (`"external" | "chatHistory" | "aiContextProvider" | "middleware"`) plus `getAgentRequestMessageSourceType(msg)` and `withAgentRequestMessageSource(msg, type, sourceId)`.
- **Edge Cases to Test:** Preserving `additionalProperties` immutability when cloning/stamping messages so tagging a history message does not mutate caller-owned message objects.

### Step 1.2: `AITool`, `AIFunction`, `ApprovalRequiredAIFunction`, and `@standard-schema/spec`

- **`.NET` References:** `Microsoft.Extensions.AI.AITool`, `AIFunction`, `ApprovalRequiredAIFunction`, ADR-0002, ADR-0006.
- **Target Files:** `src/tools.ts`.
- **Deliverables:**
  - `AITool` base contract, `AIFunction<TInput, TOutput>`, and `createAIFunction({ name, description, schema, jsonSchema, execute, approvalRequired })`.
  - Native support for `@standard-schema/spec` (`StandardSchemaV1` for runtime input parsing and `StandardJSONSchemaV1` for JSON Schema generation, with fallback to explicit `jsonSchema`).
  - `ApprovalRequiredAIFunction` and `requireApproval(fn)` wrapper.
- **Edge Cases to Test:** Validation failures return structured errors without throwing unhandled host crashes; async Standard Schema validators resolve before `execute` runs; `AbortSignal` passes into `execute(input, { signal, callId })`.

### Step 1.3: `ChatClient`, `DelegatingChatClient`, `ChatClientBuilder`, and `@ai-sdk/provider` Bridge

- **`.NET` References:** `Microsoft.Extensions.AI.IChatClient`, `DelegatingChatClient`, `ChatClientBuilder`.
- **Target Files:** `src/chat-client.ts`, `src/ai-sdk-bridge.ts`.
- **Deliverables:**
  - `ChatClient` (`getResponse`, `getStreamingResponse`, `getService`), `DelegatingChatClient`, and `ChatClientBuilder` (`use(...)` middleware pipeline builder).
  - `asChatClient(model)` and `isLanguageModel(value)` bridging `@ai-sdk/provider` (`LanguageModelV3` / `LanguageModelV4`) `doGenerate` and `doStream` into `ChatClient`.
- **Edge Cases to Test:** Mapping assistant tool-call turns and `tool` role `FunctionResultContent` messages cleanly into `@ai-sdk/provider` prompt arrays; forwarding `AbortSignal`; streaming incremental text, reasoning, and tool-call chunks into `ChatResponseUpdate`.

### Step 1.4: Embeddings, Bidirectional `@ai-sdk/provider` Export, and Multimodal Chunks

- **Target Files:** `src/embeddings.ts`, `src/ai-sdk-bridge.ts`.
- **Deliverables:**
  - `EmbeddingGenerator<TValue>` + `asEmbeddingGenerator(model)` supporting `EmbeddingModelV3` / `EmbeddingModelV4`.
  - `asLanguageModel(chatClient)` exposing any `ChatClient` (or `asChatClient(agent)`) as a `@ai-sdk/provider` `LanguageModelV4` so existing Vercel AI UI apps can call Agent Framework agents directly.
  - Multimodal `DataContent` / `UriContent` mapping for images, PDFs, and audio parts.

### Step 1.5: `AgentSession`, `AgentSessionStateBag`, and `AgentSessionStore`

- **`.NET` References:** `AgentSession.cs`, `AgentSessionStateBag.cs`, `AgentSessionStore.cs`, `AgentSessionStoreKey.cs`, `ProviderSessionState{TState}.cs`.
- **Target Files:** `src/session.ts`.
- **Deliverables:**
  - `AgentSession` owning `stateBag: AgentSessionStateBag` and `getService`.
  - `AgentSessionStateBag` storing JSON-serializable state per key with deep-copy isolation so reading/writing mutable objects cannot leak across runs.
  - `AgentSessionStore` (`saveSession`, `getSession`, `getOrCreateSession`, `deleteSession`, `getService`) and `AgentSessionStoreKey` (`conversationId`, `agentId`, `isolationKey`).
- **Edge Cases to Test:** `getSession` must always return an independent deserialized session instance (`copy-on-read`), never a shared mutable reference.

### Step 1.6: `AIAgent`, `DelegatingAIAgent`, `AIContextProvider`, and `ChatHistoryProvider`

- **`.NET` References:** `AIAgent.cs`, `DelegatingAIAgent.cs`, `AgentRunContext.cs`, `AIContextProvider.cs`, `ChatHistoryProvider.cs`, `InMemoryChatHistoryProvider.cs`.
- **Target Files:** `src/agent.ts`, `src/context-providers.ts`.
- **Deliverables:**
  - `AIAgent` abstract class with `id`, `name`, `description`, `AIAgent.currentRunContext` backed by Node `AsyncLocalStorage`, `getService`, `createSession`, `serializeSession`, `deserializeSession`, `run`, and `runStream`.
  - `DelegatingAIAgent` decorator base class.
  - `AIContextProvider` (`stateKeys`, `invoking`, `invoked`, `provideAIContext`, `storeAIContext`, default `external`-only input filter).
  - `ChatHistoryProvider` (`stateKeys`, `invoking`, `invoked`, `provideChatHistory`, `storeChatHistory`, default exclude-`chatHistory` store filter) and `InMemoryChatHistoryProvider` storing messages inside `session.stateBag`.

### Step 1.7: Structured Output (`AIAgent.run<T>`) and `ProviderSessionState<T>`

- **`.NET` References:** `AIAgentStructuredOutput.cs`, `ProviderSessionState{TState}.cs`, ADR-0029.
- **Target Files:** `src/structured-output.ts`, `src/session.ts`.
- **Deliverables:**
  - `agent.run<T>(messages, schema, options)` setting JSON Schema response format on `ChatOptions`, parsing the assistant JSON output, and validating it via `StandardSchemaV1`.
  - `ProviderSessionState<TState>` helper binding typed state initialization and serialization to `session.stateBag`.

### Step 1.8: Cross-Language Feature-Usage Telemetry and OpenTelemetry Constants

- **`.NET` References:** `FeatureUsage.cs`, `FeatureIndex.cs`, `OpenTelemetryConsts.cs`, `docs/specs/004-feature-usage-telemetry.md`.
- **Target Files:** `src/telemetry.ts`.
- **Deliverables:**
  - 128-bit monotonic `BigInt` accumulator (`markFeatureUsed(index)`, `getFeatureToken()` returning `v1.<hex>`), honoring `AGENT_FRAMEWORK_FEATURE_MASK_DISABLED` and `AGENT_FRAMEWORK_USER_AGENT_DISABLED`.
  - `OpenTelemetryConsts` (`Experimental.Microsoft.Agents.AI`, `invoke_agent`, `gen_ai.agent.id`, `gen_ai.agent.name`, `gen_ai.agent.description`, `gen_ai.operation.name`, `gen_ai.provider.name`).

- **Phase 1 Exit Gate:** All abstractions compile cleanly with zero runtime framework bloat and 100% unit test coverage of session isolation, source attribution, schema validation, and `@ai-sdk/provider` bridging.

---

## Phase 2: Core Agent Runtime (`@rogerbarreto/agents-ai`)

- **Objective:** Port `Microsoft.Agents.AI` core runtime (`ChatClientAgent`, function-calling loop and tool approvals, middleware builders, telemetry, context compaction, skills, memory, and local evaluation).
- **`.NET` Source References:** `dotnet/src/Microsoft.Agents.AI/**/*.cs` (`164` files) + `docs/specs/004-python-function-calling-loop.md` + ADR-0006, ADR-0019, ADR-0030, ADR-0049.
- **Target Workspace:** `packages/agents-ai`

### Step 2.1 & 2.2: `FunctionInvokingChatClient` and Tool Approval Pipeline

- **`.NET` References:** `ChatClient/ApprovalNotRequiredFunctionBypassingChatClient.cs`, `ApprovalResponseBindingChatClient.cs`, `InvocableFunctionBypassingChatClient.cs`, `ToolApprovalHelpers.cs`.
- **Deliverables:**
  - Multi-iteration tool loop supporting both `getResponse` and `getStreamingResponse`.
  - Configurable `maximumIterationsPerRequest` (default `40`), `allowConcurrentInvocation` (`false` by default for deterministic ordering, optional `Promise.all` parallel mode), and `terminateOnUnknownCalls`.
  - Full human-in-the-loop approval lifecycle: when an `ApprovalRequiredAIFunction` is called, pause execution and emit `FunctionApprovalRequestContent`; on the next turn, match incoming `FunctionApprovalResponseContent` by request ID, re-verify current tool approval requirements (so a tool upgraded to approval-required mid-flow never inherits stale auto-approval), execute if approved or emit rejection `FunctionResultContent` if denied, and resume model generation.

### Step 2.3: `ChatClientAgent`, `PerServiceCallChatHistoryPersistingChatClient`, and Partial Stream Persistence

- **`.NET` References:** `ChatClient/ChatClientAgent.cs`, `ChatClientAgentSession.cs`, `ChatClientAgentOptions.cs`, `ChatClientAgentRunOptions.cs`, `PerServiceCallChatHistoryPersistingChatClient.cs`, `InMemoryAgentSessionStore.cs`.
- **Deliverables:**
  - Constructor accepting either a `ChatClient` OR any `@ai-sdk/provider` `LanguageModel` directly.
  - Validation at construction that no two `AIContextProvider`s or `ChatHistoryProvider` share any `stateKeys` entry (throws immediately to prevent silent session state corruption).
  - Automatic detection of server-managed conversation IDs (`ChatResponse.conversationId`): when null, persist messages locally via `ChatHistoryProvider`; when set by the service (such as Foundry `store: true`), track `conversationId` on `ChatClientAgentSession`.
  - `persistPartialMessagesOnCancellation`: when enabled and `AbortSignal` aborts mid-stream, stamp accumulated message with `additionalProperties["agent_framework.partial_response_message"] = true` and persist it cleanly.
  - `AIAgentBuilder` (`use(...)`, `useLogging(...)`, `useOpenTelemetry(...)`, `useFunctionInvocation(...)`, `build()`).

### Step 2.4: `OpenTelemetryAgent`, `DeferredOpenTelemetryChatClient`, and `LoggingAgent`

- **`.NET` References:** `OpenTelemetryAgent.cs`, `DeferredOpenTelemetryChatClient.cs`, `LoggingAgent.cs`.
- **Deliverables:** `@opentelemetry/api` span lifecycle around `run` and `runStream` (closing spans only after async iterators complete or throw), recording `gen_ai.*` attributes and token usage metrics.

### Step 2.5: Context Compaction (`Compaction/*`)

- **`.NET` References:** `dotnet/src/Microsoft.Agents.AI/Compaction/*.cs` (`18` files), ADR-0019.
- **Deliverables:** `CompactionMessageGroup` (preserving atomic tool-call + tool-result groups so compaction never orphans a `FunctionCallContent` from its `FunctionResultContent`!), `CompactionProvider`, `TruncationCompactionStrategy`, `SlidingWindowCompactionStrategy`, `ToolResultCompactionStrategy`, `SummarizationCompactionStrategy`, `ContextWindowCompactionStrategy`, and `PipelineCompactionStrategy`.

### Step 2.6: `ChatHistoryMemoryProvider` and `TextSearchProvider`

- **`.NET` References:** `Memory/ChatHistoryMemoryProvider.cs`, `TextSearchProvider.cs`.
- **Deliverables:** Context providers for semantic vector search and RAG citation injection.

### Step 2.7: Agent Skills (`Skills/*`)

- **`.NET` References:** `dotnet/src/Microsoft.Agents.AI/Skills/**/*.cs` (`32` files), ADR-0030.
- **Deliverables:** `SKILL.md` YAML frontmatter parser, `AgentFileSkillsSource` with strict `AgentFileSkillPathValidator` preventing `..` symlink/path-traversal escapes, `AgentInlineSkill`, `AgentInMemorySkillsSource`, `CachingAgentSkillsSource`, `FilteringAgentSkillsSource`, `DeduplicatingAgentSkillsSource`, and `AgentSkillsProvider` exposingprogressive disclosure tools (`load_skill`, `read_skill_resource`, `run_skill_script`).

### Step 2.8: Local Evaluation (`Evaluation/*`)

- **`.NET` References:** `dotnet/src/Microsoft.Agents.AI/Evaluation/*.cs` (`15` files).
- **Deliverables:** `IAgentEvaluator`, `LocalEvaluator`, `FunctionEvaluator`, `EvalChecks` (keyword, tool-call match, rubric LLM judge), and batch `evaluate(...)` / `agent.evaluate(...)` runner.

---

## Phase 3: First-Party Model Providers (`openai`, `anthropic`, `foundry`)

- **Objective:** Unlock all `1,170+` `@ai-sdk/*` providers with verified integration suites while shipping dedicated first-party packages for provider-specific capabilities that generic model specs do not expose (OpenAI stateful Responses, Anthropic beta/caching/thinking, and Microsoft Foundry Agents/Memory/Evals/Toolbox headers).
- **Steps:**
  - **Step 3.1:** Integration test suite in `packages/agents-ai` verifying `@ai-sdk/openai`, `@ai-sdk/azure`, `@ai-sdk/anthropic`, `@ai-sdk/google`, and `@ai-sdk/amazon-bedrock`.
  - **Step 3.2 (`@rogerbarreto/agents-ai-openai`):** Wrap official `openai` Node SDK (`ChatCompletions` and `Responses` client), including `asIChatClientWithStoredOutputDisabled` (`store: false` + `reasoning.encrypted_content` inclusion) and `asAIAgent` helpers.
  - **Step 3.3 (`@rogerbarreto/agents-ai-anthropic`):** Wrap official `@anthropic-ai/sdk` (`messages` and `beta.messages`), thinking blocks, prompt-cache breakpoints, and `asAIAgent`.
  - **Step 3.4 (`@rogerbarreto/agents-ai-foundry`):** Wrap `@azure/ai-projects` and `@azure/identity`. Port `FoundryAgent`, `FoundryChatClient`, `FoundryHostedRequestAgent`, `FoundryMemoryProvider`, `FoundryEvals`, `ClientHeadersPolicy`, `HostedSessionIdCapturePolicy`, `ServedModelPolicy`, `UserIdentityPolicy`, and `AgentFrameworkUserAgentPolicy` stamping `agent-framework-node/<version>` + `feat=v1.<hex>` ONLY on eligible first-party Foundry/Azure pipelines.

---

## Phase 4: Graph Workflows and Multi-Agent Orchestrations (`@rogerbarreto/agents-ai-workflows`)

- **Objective:** Port `Microsoft.Agents.AI.Workflows` (`228` `.NET` files) to TypeScript with deterministic Pregel-inspired SuperStep execution, typed edges, checkpointing, human-in-the-loop `RequestPort`s, and all 5 multi-agent orchestration builders.
- **Steps:**
  - **Step 4.1 (Graph Model):** `Executor<TIn, TOut>`, `StatefulExecutor`, `FunctionExecutor`, `DirectEdgeData`, `FanOutEdgeData`, `FanInEdgeData`, `SwitchBuilder`, `RequestPort<TReq, TRes>`, `Workflow`, `WorkflowBuilder`.
  - **Step 4.2 (SuperStep Engine):** `InProcessRunner`, `SuperStep` barrier synchronization, `StateManager` (`ScopeId` / `ScopeKey`), `Run` and `StreamingRun` emitting `WorkflowStartedEvent`, `SuperStepStartedEvent`, `ExecutorInvokedEvent`, `AgentResponseUpdateEvent`, `ExecutorCompletedEvent`, `RequestInfoEvent`, `WorkflowOutputEvent`, and `TurnToken`.
  - **Step 4.3 (Checkpointing & Recovery):** `CheckpointManager`, `InMemoryCheckpointManager`, `FileSystemJsonCheckpointStore`, `PortableValue` JSON envelopes, `WorkflowSession`, and time-travel resume from any saved `CheckpointInfo`.
  - **Step 4.4 (Agent-Workflow Bridge):** `WorkflowHostAgent` (`workflow.asAgent()`) and `AIAgentHostExecutor` (embedding any `AIAgent` as a workflow node).
  - **Step 4.5 (Multi-Agent Builders):** `SequentialWorkflowBuilder`, `ConcurrentWorkflowBuilder`, `HandoffWorkflowBuilder` (with `HandoffToolCallFilteringBehavior`), `GroupChatWorkflowBuilder` (`GroupChatManager`, `RoundRobinGroupChatManager`), and `MagenticWorkflowBuilder` (`MagenticOrchestrator`, `MagenticProgressLedger`, `MagenticPlanReviewRequest`).
  - **Step 4.6 (Telemetry & Visualization):** `WorkflowTelemetryContext` spans and `WorkflowVisualizer` (Mermaid and Graphviz DOT output).

---

## Phase 5: MCP, Skills over MCP, A2A, and AG-UI Protocols

- **Objective:** Port `Microsoft.Agents.AI.Mcp`, `Microsoft.Agents.AI.A2A`, and `Microsoft.Agents.AI.AGUI`.
- **Steps:**
  - **Step 5.1 (`@rogerbarreto/agents-ai-mcp`):** Build on `@modelcontextprotocol/sdk`. Port `TaskAwareMcpClientAIFunction`, invocation-owned and workflow-owned MCP client lifecycle (ADR-0050, ADR-0052, ADR-0053), and `AgentMcpSkillsSource` / `McpSkillsCatalog` (preserving exact server resource URIs with ordinal comparison and zero URI normalization).
  - **Step 5.2 (`@rogerbarreto/agents-ai-a2a`):** Build on `@a2a-js/sdk`. Port `A2AAgent`, `A2AAgentSession`, `A2AContinuationToken`, AgentCard discovery, and streaming task/artifact updates.
  - **Step 5.3 (`@rogerbarreto/agents-ai-agui`):** Build on `@ag-ui/core`. Port AG-UI client agent and bidirectional message/tool/state delta converters.

---

## Phase 6: Self-Hosting and Foundry Hosted Agents

- **Objective:** Port `Microsoft.Agents.AI.Hosting.*` and `Microsoft.Agents.AI.Foundry.Hosting.*` on top of standard WinterTC Web Fetch (`(request: Request) => Promise<Response>`) with first-class adapters for Node `node:http`, Hono, Express, and Fastify.
- **Steps:**
  - **Step 6.1 (`@rogerbarreto/agents-ai-hosting`):** `AgentHostBuilder`, `WorkflowHostBuilder`, `IsolationKeyProvider` (including JWT/header claim extraction so multi-tenant users never read one another's sessions, ADR-0035), and Node `http` / Hono / Express / Fastify server bindings.
  - **Step 6.2 (`@rogerbarreto/agents-ai-hosting-openai`):** OpenAI Chat Completions and OpenAI Responses HTTP + SSE servers (`/v1/chat/completions`, `/v1/responses`, `/v1/conversations`) including all 11 streaming event generators (assistant text, reasoning, audio, file, hosted file, image, function call, function result, approval request, approval response, and MCP call).
  - **Step 6.3 (`@rogerbarreto/agents-ai-hosting-a2a` & `-agui`):** Server handlers for A2A JSON-RPC/SSE and AG-UI SSE with `IsolationKeyScopedTaskStore`.
  - **Step 6.4 (`@rogerbarreto/agents-ai-foundry-hosting*`):** Foundry AgentServer 2.0 container hosting (`/responses`, `/invocations`, health probes), Foundry hosted session identity propagation (ADR-0026, ADR-0034), `FoundryAgentSessionStore`, `FoundryJsonCheckpointStore`, `FoundryToolboxService` with bearer token forwarding and OAuth consent link policies, and `StoredOutputProbeChatClient`.

---

## Phase 7: Harness Agents, Shell Tools, and Sandboxed Execution

- **Objective:** Port autonomous multi-step coding/task agent capabilities (`Microsoft.Agents.AI.Harness`, `Tools.Shell`, `LocalCodeAct`).
- **Steps:**
  - **Step 7.1 (`@rogerbarreto/agents-ai-harness`):** `HarnessAgent` (`asHarnessAgent(chatClient, options)`), `LoopAgent` + `AIJudgeLoopEvaluator` / `TodoCompletionLoopEvaluator` / `CompletionMarkerLoopEvaluator` / `BackgroundTaskCompletionLoopEvaluator`, `TodoProvider`, `AgentFileStore` (`FileSystemAgentFileStore`, `InMemoryAgentFileStore`), `FileAccessProvider`, `FileMemoryProvider`, `AgentModeProvider`, `BackgroundAgentsProvider`, and `ToolApprovalAgent`.
  - **Step 7.2 (`@rogerbarreto/agents-ai-tools-shell` & `-local-codeact`):** `LocalShellExecutor`, `DockerShellExecutor`, `EnvironmentSanitizer` (stripping secrets/tokens before child-process spawn), `HeadTailBuffer`, `ShellPolicy`, and `LocalCodeActProvider` / WebAssembly sandboxed CodeAct.

---

## Phase 8: Declarative Agents and Declarative Workflows

- **Objective:** Port YAML-defined agents and workflows (`Microsoft.Agents.AI.Declarative` and `Microsoft.Agents.AI.Workflows.Declarative*`).
- **Steps:**
  - **Step 8.1 (`@rogerbarreto/agents-ai-declarative`):** YAML `AgentSchema` parser, `PromptAgentFactory`, `ChatClientPromptAgentFactory`, tool/MCP bindings, and allowed-host validation (ADR-0049, ADR-0055, ADR-0056).
  - **Step 8.2 (`@rogerbarreto/agents-ai-workflows-declarative*`):** `DeclarativeWorkflowBuilder`, all declarative action executors (`ConditionGroup`, `Foreach`, `HttpRequest` with explicit host allowlist, `InvokeAzureAgent`, `InvokeFunctionTool`, `InvokeMcpTool` with approval fingerprinter, variable/table mutations), pure TypeScript formula evaluator, plus optional `@rogerbarreto/agents-ai-dotnet-bridge` (`node-api-dotnet`) if exact `.NET` `Microsoft.PowerFx.Interpreter` parity is opted into.

---

## Phase 9: Enterprise Governance, Persistence Stores, Copilot, and DevUI

- **Objective:** Complete enterprise and ecosystem integrations.
- **Steps:**
  - **Step 9.1:** `@rogerbarreto/agents-ai-agent-hooks` (ADR-0040 enforcement codecs and `RunPersistenceGate`) and `@rogerbarreto/agents-ai-purview` (Microsoft Purview DLP content/activity governance).
  - **Step 9.2:** `@rogerbarreto/agents-ai-cosmos` (`@azure/cosmos`), `@rogerbarreto/agents-ai-valkey` (`@valkey/valkey-glide`), `@rogerbarreto/agents-ai-hosting-azure-storage` (`@azure/storage-blob`), and `@rogerbarreto/agents-ai-mem0`.
  - **Step 9.3:** `@rogerbarreto/agents-ai-copilot` (`@github/copilot-sdk`) and `@rogerbarreto/agents-ai-copilotstudio` (`@microsoft/agents-copilotstudio-client`).
  - **Step 9.4:** `@rogerbarreto/agents-ai-devui` (`/v1/entities`, `/meta`, SSE run inspector compatible with MAF DevUI).

---

## Phase 10: Samples, Conformance Suite, Consumer Skills, and Release Pipeline

- **Objective:** Production readiness, developer onboarding, and cross-language verification.
- **Steps:**
  - **Step 10.1:** Progressive runnable samples under `samples/01-get-started`, `02-agents`, `03-workflows`, `04-hosting`, and `05-end-to-end`.
  - **Step 10.2:** Golden-fixture conformance test suite verifying serialized `AgentSession` JSON, workflow `Checkpoint` JSON, OpenAI Responses SSE frames, and Foundry hosted session headers against `.NET`.
  - **Step 10.3:** Automated Changesets versioning and npm provenance publishing for `@rogerbarreto/agents-ai-*`.
  - **Step 10.4:** Installable `agent-framework-builder-typescript` skill for AI coding agents.
