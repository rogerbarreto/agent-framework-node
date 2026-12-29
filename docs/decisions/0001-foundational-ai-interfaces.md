# ADR-0001: Foundational AI Interfaces and Ecosystem Alignment

- **Status:** Accepted
- **Date:** 2026-12-28

## Context

In `.NET`, Microsoft Agent Framework (`Microsoft.Agents.AI.*`) builds on top of `Microsoft.Extensions.AI` (`MEAI`), which supplies standard interfaces (`IChatClient`, `DelegatingChatClient`, `FunctionInvokingChatClient`, `IEmbeddingGenerator`, `ChatMessage`, `AIContent`, `AITool`, and `AIFunction`) shared across the `.NET` ecosystem.

Microsoft does not publish an official TypeScript equivalent of `Microsoft.Extensions.AI`. Inventing a closed, custom model interface from scratch would force `agent-framework-node` to maintain dozens of custom model adapters before developers could use existing TypeScript model packages. Conversely, delegating the entire agent loop directly to a third-party high-level SDK runtime would prevent exact `.NET` parity for mid-loop human-in-the-loop tool approvals, per-service-call chat history persistence, stateful server sessions (such as Microsoft Foundry `conversationId` and OpenAI `previous_response_id`), `AgentHooks`, and `Purview` governance.

## Options Considered

### Option 1: Hybrid `@ai-sdk/provider` + `@standard-schema/spec` + `@opentelemetry/api` with a thin MEAI-style `ChatClient` middleware pipeline (Chosen)

- Adopt `@ai-sdk/provider` (`LanguageModelV3` / `LanguageModelV4`, `EmbeddingModelV3` / `EmbeddingModelV4`) as a native leaf model and embedding specification (`~94M` weekly npm downloads, Apache-2.0 license, no runtime bloat, `1,170+` provider packages).
- Adopt `@standard-schema/spec` (`StandardSchemaV1` and `StandardJSONSchemaV1`, `~200M` weekly npm downloads) for `AIFunction` tool parameter validation and structured output schemas so Zod, Valibot, ArkType, and raw JSON Schema all work seamlessly.
- Adopt `@opentelemetry/api` (`~176M` weekly npm downloads) for tracing and metrics, and WinterTC Web `Request` / `Response`, `AbortSignal`, `ReadableStream`, and Node `AsyncLocalStorage` for runtime and HTTP hosting contracts.
- Layer a thin `ChatClient` + `DelegatingChatClient` + `AIContent` pipeline on top that accepts any `@ai-sdk/provider` model directly (`asChatClient` / `asAIAgent` or passing the model straight to `new ChatClientAgent(model, options)`) as well as first-party provider clients (`@azure/ai-projects`, `openai`, `@anthropic-ai/sdk`).

### Option 2: Delegate execution directly to the Vercel `ai` runtime package (`generateText` / `streamText`)

- Pros: Less loop code in Phase 2.
- Cons: Couples core framework semantics to an external opinionated runtime (`~48M` weekly downloads, heavy dependency graph) and cannot faithfully express `.NET` `ChatClientAgent` middleware ordering, `ApprovalRequiredAIFunction` continuation state, Foundry server-side session storage, or `PerServiceCallChatHistoryPersistingChatClient`.

### Option 3: Zero-external-spec standalone MEAI port in core

- Pros: Zero external specification dependencies in `abstractions`.
- Cons: Breaks immediate ecosystem compatibility; users cannot pass `@ai-sdk/openai`, `@ai-sdk/azure`, `@ai-sdk/anthropic`, `@ai-sdk/google`, or `@ai-sdk/amazon-bedrock` models directly without installing extra wrapper packages.

## Decision

Adopt **Option 1**. `@rogerbarreto/agents-ai-abstractions` depends only on lightweight specification packages (`@ai-sdk/provider`, `@standard-schema/spec`, and `@opentelemetry/api`), provides native bidirectional bridges for `@ai-sdk/provider` models, and exposes the composable `ChatClient` / `DelegatingChatClient` / `AIContent` pipeline required for full `.NET` Agent Framework parity.

Keep `node-api-dotnet` out of core packages so `agent-framework-node` runs in any Node.js 22+ environment without requiring a `.NET` runtime installation, reserving `node-api-dotnet` strictly as an optional bridge package (`@rogerbarreto/agents-ai-dotnet-bridge`) if exact `.NET` `Microsoft.PowerFx.Interpreter` evaluation is needed for declarative workflows.
