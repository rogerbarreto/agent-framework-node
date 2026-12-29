# 01. Foundational Ecosystem Mapping (`.NET` MEAI to TypeScript)

## Architectural Problem

In `.NET`, Microsoft Agent Framework (`Microsoft.Agents.AI.*`) does not define low-level chat messages, tool descriptors, or model client pipelines from scratch. Instead, it builds directly on `Microsoft.Extensions.AI` (`MEAI`) and standard `.NET` runtime primitives (`CancellationToken`, `IAsyncEnumerable<T>`, `AsyncLocal<T>`, `System.Diagnostics.ActivitySource`, and `IServiceProvider`).

In the TypeScript and Node.js ecosystem, Microsoft does not publish an official `Microsoft.Extensions.AI` package. However, the TypeScript community has converged on a small set of vendor-neutral, lightweight specification packages with massive ecosystem adoption.

## Verified Ecosystem Standards (December 2026 Baseline)

| Layer                            | TypeScript Standard Package                                                                  | Weekly npm Downloads | License    | Role in `agent-framework-node`                                                                                                                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------- | -------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema & Tool Validation         | `@standard-schema/spec` (`v1.1+`)                                                            | `~200.2M`            | MIT        | Universal schema contract (`StandardSchemaV1` + `StandardJSONSchemaV1`) implemented natively by Zod, Valibot, ArkType, MCP SDK, and Vercel AI SDK. Powers `createAIFunction` and structured output `AIAgent.run<T>`. |
| Distributed Tracing & Metrics    | `@opentelemetry/api` (`v1.10+`)                                                              | `~176.4M`            | Apache-2.0 | Standard tracing (`Tracer`, `Span`) and metrics (`Meter`) API. Powers `OpenTelemetryAgent`, `DeferredOpenTelemetryChatClient`, and `WorkflowTelemetryContext`.                                                       |
| Model Context Protocol           | `@modelcontextprotocol/sdk` (`v1.32+`)                                                       | `~101.7M`            | MIT        | Official MCP client/server SDK. Powers `@rogerbarreto/agents-ai-mcp` tools, tasks, and MCP skills.                                                                                                                   |
| Model & Embedding Transport Spec | `@ai-sdk/provider` (`v4.0+`)                                                                 | `~93.8M`             | Apache-2.0 | Pure TypeScript specification (`LanguageModelV3` / `LanguageModelV4`, `EmbeddingModelV3` / `EmbeddingModelV4`, `ProviderV4`) with `1,170+` model provider implementations and only `json-schema` as a dependency.    |
| Agent-User UI Protocol           | `@ag-ui/core` (`v1.0+`)                                                                      | `~9.0M`              | MIT        | Official AG-UI event and wire schema types. Powers `@rogerbarreto/agents-ai-agui` and hosting endpoints.                                                                                                             |
| Agent-to-Agent Protocol          | `@a2a-js/sdk` (`v1.3+`)                                                                      | `~7.4M`              | Apache-2.0 | Official Agent2Agent client/server SDK. Powers `@rogerbarreto/agents-ai-a2a` and `@rogerbarreto/agents-ai-hosting-a2a`.                                                                                              |
| Microsoft Foundry                | `@azure/ai-projects` (`v2.12+`) + `@azure/identity`                                          | `~920K`              | MIT        | Official Microsoft Foundry client SDK for Node.js. Powers `@rogerbarreto/agents-ai-foundry`.                                                                                                                         |
| GitHub & M365 Agents             | `@github/copilot-sdk`, `@microsoft/agents-hosting`, `@microsoft/agents-copilotstudio-client` | Official SDKs        | MIT        | Official Node.js SDKs for GitHub Copilot and Microsoft Copilot Studio / M365 Agents.                                                                                                                                 |

## Primitive-by-Primitive `.NET` to Node.js Mapping

| `.NET` Concept (`MEAI` / `BCL` / `ASP.NET Core`)                              | Node.js / TypeScript Equivalent in `agent-framework-node`                                                                                                                                                         | Why This Mapping Preserves Parity                                                                                                                                                                                         |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IChatClient` (`GetResponseAsync`, `GetStreamingResponseAsync`, `GetService`) | `ChatClient` interface (`getResponse`, `getStreamingResponse`, `getService`) + native `asChatClient(model)` accepting `@ai-sdk/provider` `LanguageModelV3` / `LanguageModelV4`                                    | Keeps composable MEAI middleware semantics while accepting any of the `1,170+` `@ai-sdk/*` models directly without extra wrappers.                                                                                        |
| `DelegatingChatClient`                                                        | `DelegatingChatClient` abstract class                                                                                                                                                                             | Enables exact port of `FunctionInvokingChatClient`, `PerServiceCallChatHistoryPersistingChatClient`, `ApprovalResponseBindingChatClient`, `AIContextProviderChatClient`, `AgentHooksChatClient`, and `PurviewChatClient`. |
| `IEmbeddingGenerator<TInput, TEmbedding>`                                     | `EmbeddingGenerator<TInput>` + `asEmbeddingGenerator(model)` accepting `@ai-sdk/provider` `EmbeddingModelV3` / `EmbeddingModelV4`                                                                                 | Bridges ecosystem embedding providers directly into memory and vector-search providers.                                                                                                                                   |
| `AIFunction` / `AIFunctionFactory.Create`                                     | `AIFunction<TInput, TOutput>` / `createAIFunction({ name, description, schema, execute })`                                                                                                                        | Uses `@standard-schema/spec` (`StandardSchemaV1` + `StandardJSONSchemaV1`) or plain `JSONSchema7` so users can bring Zod, Valibot, ArkType, or raw JSON Schema.                                                           |
| `ApprovalRequiredAIFunction`                                                  | `ApprovalRequiredAIFunction` wrapping any `AIFunction` (`requireApproval(fn)`)                                                                                                                                    | Preserves `.NET` human-in-the-loop tool approval semantics and mid-flow approval re-validation.                                                                                                                           |
| `AIContent` class hierarchy                                                   | Discriminated TypeScript union (`kind: "text" \| "reasoning" \| "data" \| "uri" \| "functionCall" \| "functionResult" \| "functionApprovalRequest" \| "functionApprovalResponse" \| ...`) + class/factory helpers | Enables exhaustive TypeScript type narrowing (`switch (content.kind)`) AND clean JSON serialization across sessions and checkpoints.                                                                                      |
| `CancellationToken`                                                           | Standard Web `AbortSignal` (`options?: { signal?: AbortSignal }`)                                                                                                                                                 | Native across `fetch`, Node streams, `openai`, `@anthropic-ai/sdk`, `@azure/core-rest-pipeline`, and `@ai-sdk/provider`.                                                                                                  |
| `IAsyncEnumerable<T>`                                                         | `AsyncIterable<T>` (with helpers to convert to Web `ReadableStream<T>` for SSE/HTTP)                                                                                                                              | Native `for await (const update of agent.runStream(...))` syntax in Node.js with zero library overhead.                                                                                                                   |
| `AsyncLocal<AgentRunContext?>`                                                | `AsyncLocalStorage<AgentRunContext>` from `node:async_hooks`                                                                                                                                                      | Propagates `AIAgent.currentRunContext` across `async`/`await` calls, tool executions, and context providers identically to `.NET`.                                                                                        |
| `IAsyncDisposable` / `IDisposable`                                            | `AsyncDisposable` (`[Symbol.asyncDispose](): Promise<void>`) / `Disposable` (`[Symbol.dispose](): void`)                                                                                                          | Supports TypeScript `await using` deterministic cleanup for MCP sessions, sandboxes, and workflow runs.                                                                                                                   |
| `GetService(Type, object? key)`                                               | `getService<T>(serviceToken: ServiceToken<T>, serviceKey?: unknown): T \| undefined` (supporting constructor functions and typed `Symbol` tokens)                                                                 | Because TypeScript interfaces erase at runtime, accepting both class constructors (`agent.getService(ChatClientMetadata)`) and typed symbols preserves full `.NET` `GetService` capability discovery.                     |
| `JsonElement` in `SerializeSessionAsync` / `AgentSessionStateBag`             | `JsonValue` / `JsonObject` (`Record<string, JsonValue>`) cloned via `structuredClone` / `JSON.parse(JSON.stringify(...))`                                                                                         | Prevents accidental in-memory reference sharing across concurrent session branches (`copy-on-read` guarantee).                                                                                                            |
| `ASP.NET Core IEndpointRouteBuilder`                                          | WinterTC Web Fetch handler `(request: Request) => Promise<Response>` + thin Node `http` / Hono / Express / Fastify adapters                                                                                       | Write each protocol handler (`/v1/responses`, `/v1/chat/completions`, A2A, AG-UI, Foundry `/invocations`) once against standard `Request` and `Response`, and run it on any Node server framework.                        |

## Why Hybrid (`@ai-sdk/provider` + Thin `ChatClient` Pipeline) Beats Either Extreme

`@ai-sdk/provider` (`LanguageModelV4`) intentionally models a **single stateless model generation turn** (`doGenerate` / `doStream`). It does not model:

1. Composable multi-turn client middleware (`DelegatingChatClient`) that intercepts each model round-trip inside a tool loop (`PerServiceCallChatHistoryPersistingChatClient`).
2. Suspending a tool loop to emit `FunctionApprovalRequestContent` items into `AgentSession`, serializing the session across process restarts, and binding `FunctionApprovalResponseContent` on a later HTTP request (`ApprovalResponseBindingChatClient`).
3. Server-owned conversation state where the upstream provider owns history via a `conversationId` or `previousResponseId` (Microsoft Foundry Agents and OpenAI Responses with `store: true`).

By making `ChatClient` accept any `@ai-sdk/provider` `LanguageModel` via `asChatClient(model)` (and letting `asAIAgent(model, options)` or `new ChatClientAgent(model, options)` bridge `LanguageModel` automatically), developers get a one-line experience with any `@ai-sdk/*` model while `agent-framework-node` retains 100% of `.NET`'s middleware, approval, session, and Foundry power:

```mermaid
sequenceDiagram
  participant Caller as Application / Host Endpoint
  participant Agent as ChatClientAgent
  participant History as ChatHistoryProvider
  participant Ctx as AIContextProvider
  participant Loop as FunctionInvokingChatClient
  participant Bridge as LanguageModelChatClient (@ai-sdk/provider) or Native SDK Client
  participant Model as Upstream LLM / Foundry Service

  Caller->>Agent: agent.run(messages, { session, signal })
  Agent->>History: invoking({ agent, session, requestMessages })
  History-->>Agent: priorMessages (stamped ChatHistory) + requestMessages
  Agent->>Ctx: invoking({ agent, session, aiContext })
  Ctx-->>Agent: merged instructions + context messages (stamped AIContextProvider) + tools
  Agent->>Loop: getResponse(messages, chatOptions, signal)
  loop Until no executable FunctionCallContent remains or approval required
    Loop->>Bridge: getResponse(turnMessages, turnOptions, signal)
    Bridge->>Model: doGenerate / doStream (or Foundry Responses API)
    Model-->>Bridge: model output + tool calls
    Bridge-->>Loop: ChatResponse
    alt Tool requires human approval
      Loop-->>Agent: ChatResponse with FunctionApprovalRequestContent
    else Executable AIFunction
      Loop->>Loop: Validate args via @standard-schema/spec & execute tool
    end
  end
  Loop-->>Agent: Final or paused ChatResponse
  Agent->>Ctx: invoked({ agent, session, requestMessages, responseMessages })
  Agent->>History: invoked({ agent, session, requestMessages, responseMessages })
  Agent-->>Caller: AgentResponse
```

## Policy on `node-api-dotnet` Interop

[`node-api-dotnet`](https://github.com/microsoft/node-api-dotnet) (`v0.9.47`) allows JavaScript and TypeScript in Node.js to call `.NET` assemblies in-process via Node-API.

- **Rule 1 (Core packages remain 100% pure TypeScript):** None of `@rogerbarreto/agents-ai-abstractions`, `@rogerbarreto/agents-ai`, `@rogerbarreto/agents-ai-workflows`, `@rogerbarreto/agents-ai-foundry*`, `@rogerbarreto/agents-ai-mcp`, or `@rogerbarreto/agents-ai-hosting*` may depend on `node-api-dotnet`. Requiring a local `.NET` runtime installation would defeat native Node.js adoption in containers, serverless functions, and frontend/fullstack TypeScript monorepos.
- **Rule 2 (Optional bridge package for `.NET`-only engines):** In Phase 8 (`@rogerbarreto/agents-ai-workflows-declarative`), `.NET` uses `Microsoft.PowerFx.Interpreter` and `Microsoft.Agents.ObjectModel` to evaluate PowerFx formulas in declarative YAML workflows. If a pure JavaScript PowerFx evaluator lacks full parity for specific formulas, we can provide an **optional** `@rogerbarreto/agents-ai-dotnet-bridge` plugin backed by `node-api-dotnet` while keeping a pure TypeScript expression evaluator as the default.
