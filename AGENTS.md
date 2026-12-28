# AGENTS.md

Instructions for AI coding agents and contributors working in `agent-framework-node`.

## Core Mission

Maintain component, lifecycle, and behavioral parity with the `.NET` implementation of Microsoft Agent Framework (`Microsoft.Agents.AI.*` and `Microsoft.Extensions.AI`) while writing idiomatic, ESM-first TypeScript built on widely adopted ecosystem specifications.

## Required Reading Before Changing Code

1. [docs/migration-plan/README.md](docs/migration-plan/README.md): Check the current phase, active step, and prerequisite checklist before starting work.
2. [docs/migration-plan/01-foundational-ecosystem-mapping.md](docs/migration-plan/01-foundational-ecosystem-mapping.md): Follow the established mappings for `@ai-sdk/provider`, `@standard-schema/spec`, `@opentelemetry/api`, `AbortSignal`, `AsyncIterable`, `AsyncLocalStorage`, and Web `Request` / `Response`.
3. [docs/migration-plan/04-wire-and-behavioral-contracts.md](docs/migration-plan/04-wire-and-behavioral-contracts.md): Preserve subtle runtime invariants (session copy-on-read isolation, `StateKeys` collision checks, `AgentRequestMessageSourceType` message filtering, approval re-validation, MCP skill URI ordinal preservation, and telemetry opt-out flags).

## Engineering Standards

- **Runtime Target:** Node.js `>=22.0.0`, pure ESM (`"type": "module"`), TypeScript strict mode (`NodeNext` module resolution).
- **Package Naming:** Workspace packages live under `packages/agents-ai-*` and publish as `@rogerbarreto/agents-ai-*`. Never introduce circular dependencies between workspace packages.
- **Foundational Boundaries:**
  - `@rogerbarreto/agents-ai-abstractions` may depend only on zero-bloat specification/type packages (`@ai-sdk/provider`, `@standard-schema/spec`, `@opentelemetry/api`). Never add heavy SDKs or HTTP server frameworks to `abstractions`.
  - Accept `AbortSignal` on every async operation that performs I/O or multi-step execution via options (`signal?: AbortSignal`).
  - Prefer options objects (`<ClassName>Options`) for optional constructor or method configuration that can grow over time. Boolean flags must default to `false` (use `disableX?: boolean` rather than `enableX = true` when a capability is on by default, matching `.NET` `HarnessAgentOptions` conventions).
- **Decision Comments:** Add concise comments at non-obvious decision points explaining why ordering, state isolation, security boundaries, or fallbacks exist and what breaks if changed. Do not add noisy comments for obvious mechanics.
- **Testing:** Place Vitest unit tests under `packages/<pkg>/tests/*.test.ts`. Structure each test clearly with `// Arrange`, `// Act`, and `// Assert` sections.
- **Validation Gate:** Run `npm run check` (`npm run build && npm run lint && npm test`) before marking any migration step complete.
- **Privacy:** Never commit private or corporate email addresses, credentials, or machine-local file paths.

## Pull Request and Commit Conventions

Use Conventional Commits scoped to the affected package:

```text
<type>(<package>)[!]: <description>
```

Examples:

- `feat(abstractions): add AIContextProvider source attribution filtering`
- `feat(workflows): implement SuperStep barrier and FanInEdgeRunner`
- `fix(mcp): preserve exact server skill resource URIs without normalization`
