# Agent Framework for Node.js (`agent-framework-node`)

TypeScript and Node.js implementation of [Microsoft Agent Framework](https://github.com/microsoft/agent-framework), designed for component parity with the `.NET` (`Microsoft.Agents.AI.*`) architecture on top of widely adopted TypeScript ecosystem standards.

## Goals

1. **`.NET` Component Parity:** Mirror the layered architecture, lifecycle guarantees, session isolation, middleware pipelines, graph workflows, and hosting protocols of `.NET` Agent Framework (`Microsoft.Agents.AI.*`).
2. **Ecosystem-Standard Foundations:** Build on established, vendor-neutral TypeScript specifications rather than inventing isolated primitives:
   - **`@ai-sdk/provider` (`LanguageModelV3` / `LanguageModelV4`, `EmbeddingModelV3` / `EmbeddingModelV4`):** Immediate compatibility with over 1,170 npm model packages (`@ai-sdk/openai`, `@ai-sdk/azure`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/amazon-bedrock`, and more).
   - **`@standard-schema/spec` (`StandardSchemaV1` and `StandardJSONSchemaV1`):** Schema-library-agnostic tool parameters and structured outputs supporting Zod, Valibot, ArkType, and plain JSON Schema.
   - **`@opentelemetry/api`:** Standard distributed tracing and metrics aligned with OpenTelemetry GenAI semantic conventions.
   - **Protocol SDKs and Web Standards:** `@modelcontextprotocol/sdk` (MCP), `@a2a-js/sdk` (Agent2Agent), `@ag-ui/core` (AG-UI), `@azure/ai-projects` (Microsoft Foundry), and WinterTC Web `Request` / `Response`, `AbortSignal`, `ReadableStream`, and Node `AsyncLocalStorage`.
3. **Pure TypeScript Core:** Run natively on Node.js 22+ LTS with ESM exports, strict TypeScript types, and zero native runtime prerequisites.

## Architecture Overview

```mermaid
flowchart TB
  subgraph Ecosystem["Widely Adopted TypeScript Standards"]
    AISDK["@ai-sdk/provider\n(LanguageModelV3/V4, EmbeddingModelV3/V4)"]
    SS["@standard-schema/spec\n(Zod, Valibot, ArkType, JSON Schema)"]
    OTEL["@opentelemetry/api\n(Traces & Metrics)"]
    WEB["Node 22+ & Web Standards\n(Fetch Request/Response, AbortSignal, AsyncLocalStorage)"]
  end

  subgraph Foundation["Phase 1-2: Core Agent Framework (@rogerbarreto/agents-ai-*)"]
    ABS["@rogerbarreto/agents-ai-abstractions\nAIAgent, AgentSession, AIContent, ChatMessage,\nChatClient, DelegatingChatClient, AITool, AIContextProvider, ChatHistoryProvider"]
    CORE["@rogerbarreto/agents-ai\nChatClientAgent, FunctionInvokingChatClient, Approvals,\nCompaction, Skills, Memory, Telemetry, Evaluation"]
  end

  subgraph Extensions["Phase 3-9: Providers, Orchestration, Protocols & Hosting"]
    PROV["Model Providers\nopenai, anthropic, foundry"]
    WF["Graph Workflows\nworkflows, workflows-declarative"]
    PROTO["Protocols\nmcp, a2a, agui"]
    HOST["Hosting & Cloud\nhosting, hosting-openai, foundry-hosting"]
    HARNESS["Harness & Enterprise\nharness, tools-shell, agent-hooks, purview, stores"]
  end

  AISDK --> ABS
  SS --> ABS
  OTEL --> CORE
  WEB --> ABS
  ABS --> CORE
  CORE --> PROV
  CORE --> WF
  CORE --> PROTO
  CORE --> HOST
  CORE --> HARNESS
```

## Package Scope

Because the `@agent-framework` organization name is already claimed on the public npm registry, this monorepo publishes packages under `@rogerbarreto/agents-ai-*`, mirroring `.NET` assembly names (`Microsoft.Agents.AI.*` to `@rogerbarreto/agents-ai-*`):

| `.NET` Assembly                                                             | Node.js / TypeScript Package                                                                                             | Status                      |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| `Microsoft.Agents.AI.Abstractions` + `Microsoft.Extensions.AI.Abstractions` | `@rogerbarreto/agents-ai-abstractions`                                                                                   | Completed (GA Phase 1)      |
| `Microsoft.Agents.AI` + `Microsoft.Extensions.AI`                           | `@rogerbarreto/agents-ai`                                                                                                | Completed (GA Phase 2)      |
| `Microsoft.Agents.AI.OpenAI` / `Anthropic`                                  | `@rogerbarreto/agents-ai-openai`, `-anthropic`                                                                           | Completed (GA Phase 3)      |
| `Microsoft.Agents.AI.Foundry`                                               | `@rogerbarreto/agents-ai-foundry`                                                                                        | Planned (Track B / Phase 7) |
| `Microsoft.Agents.AI.Workflows`                                             | `@rogerbarreto/agents-ai-workflows`                                                                                      | Planned (Phase 4)           |
| `Microsoft.Agents.AI.Mcp` / `A2A` / `AGUI`                                  | `@rogerbarreto/agents-ai-mcp`, `-a2a`, `-agui`                                                                           | Planned (Phase 5)           |
| `Microsoft.Agents.AI.Hosting.*` / `Foundry.Hosting.*`                       | `@rogerbarreto/agents-ai-hosting*`, `-foundry-hosting*`                                                                  | Planned (Phase 6)           |
| `Microsoft.Agents.AI.Harness` / `Tools.Shell` / `LocalCodeAct`              | `@rogerbarreto/agents-ai-harness`, `-tools-shell`, `-local-codeact`                                                      | Planned (Phase 7)           |
| `Microsoft.Agents.AI.Declarative` / `Workflows.Declarative`                 | `@rogerbarreto/agents-ai-declarative`, `-workflows-declarative`                                                          | Planned (Phase 8)           |
| Governance, Storage, Copilot, DevUI                                         | `@rogerbarreto/agents-ai-agent-hooks`, `-purview`, `-cosmos`, `-valkey`, `-mem0`, `-copilot`, `-copilotstudio`, `-devui` | Planned (Phase 9)           |

## Quickstart

### Simplest Agent Invocation

```ts
import OpenAI from "openai";
import "@rogerbarreto/agents-ai-openai";

const agent = new OpenAI().asAIAgent({
  model: "gpt-5.4-mini",
  instructions: "You are an upbeat assistant.",
});

const response = await agent.run("Write a haiku about TypeScript.");
console.log(response.text);
```

The exact same `.asAIAgent(...)` API works across OpenAI Responses, Anthropic Claude, and `@ai-sdk/provider` models:

```ts
import Anthropic from "@anthropic-ai/sdk";
import "@rogerbarreto/agents-ai-anthropic";

const claude = new Anthropic().asAIAgent({
  model: "claude-sonnet-4-6",
  instructions: "You are a concise assistant.",
});

console.log((await claude.run("Hello Claude!")).text);
```

### Tools, Stateful Sessions, and Structured Output

```ts
import OpenAI from "openai";
import { z } from "zod";
import { createAIFunction } from "@rogerbarreto/agents-ai";
import "@rogerbarreto/agents-ai-openai";

const getWeather = createAIFunction({
  name: "get_weather",
  description: "Returns the current weather for a city.",
  schema: z.object({
    city: z.string().describe("City name"),
  }),
  execute: async ({ city }) => `72F and sunny in ${city}`,
});

const agent = new OpenAI().asAIAgent({
  name: "WeatherAgent",
  model: "gpt-5.4-mini",
  instructions: "You are a concise weather assistant.",
  tools: [getWeather],
});

const session = await agent.createSession();
const response = await agent.run("What is the weather in Seattle?", { session });
console.log(response.text);

// Typed structured output uses the same `agent.run(...)` method:
const forecast = await agent.run(
  "Summarize the Seattle forecast as JSON.",
  z.object({ city: z.string(), tempF: z.number() }),
  { session },
);
console.log(forecast.result);
```

See [samples/01-get-started/](samples/01-get-started/) for runnable OpenAI, Anthropic, Microsoft Foundry, tool-calling, and streaming examples.

## Migration Plan and Documentation

Start here to understand or execute the `.NET`-to-Node.js migration without losing track:

- **[Migration Plan Overview & Tracker](docs/migration-plan/README.md):** Master roadmap, phase dependency graph, step-by-step execution rules, and progress checklist.
- **[01. Foundational Ecosystem Mapping](docs/migration-plan/01-foundational-ecosystem-mapping.md):** How `.NET` `Microsoft.Extensions.AI` and BCL primitives map to `@ai-sdk/provider`, `@standard-schema/spec`, `@opentelemetry/api`, and Web standards.
- **[02. `.NET` Component Parity Matrix](docs/migration-plan/02-dotnet-component-parity-matrix.md):** Complete 1-to-1 mapping of all 37 `.NET` projects in `microsoft/agent-framework`.
- **[03. Step-by-Step Phase Guide](docs/migration-plan/03-step-by-step-phases.md):** Detailed implementation steps, target files, contracts, and exit gates from Phase 0 through Phase 10.
- **[04. Wire and Behavioral Contracts](docs/migration-plan/04-wire-and-behavioral-contracts.md):** Non-obvious invariants from `.NET` and Agent Framework ADRs (session state isolation, message source attribution, tool approvals, MCP skill URIs, telemetry, and Foundry hosting).
- **[05. Testing, Integration Conformance & Coverage Parity](docs/migration-plan/05-testing-and-coverage-parity.md):** `.NET` unit + `AgentConformance` integration + `>= 85%` V8 coverage floor, plus TypeScript compile-time `*.test-d.ts`, stream lifecycle, JS boundary, and ESM export verification.
- **[Architectural Decision Records](docs/decisions/):**
  - [ADR-0001: Foundational AI Interfaces](docs/decisions/0001-foundational-ai-interfaces.md)
  - [ADR-0002: Monorepo Layout and Package Naming](docs/decisions/0002-monorepo-and-package-naming.md)
  - [ADR-0003: Unified API Naming Parity](docs/decisions/0003-unified-api-naming-parity.md)

## Local Development

Requires **Node.js 22.0.0 or newer** and `npm`.

```bash
npm install
npm run build
npm run lint
npm run test:types
npm run test:coverage
npm run test:integration
```

Run `npm run check` to execute build, lint, compile-time type tests, V8 unit coverage gates, and integration tests in sequence.

## License

[MIT](LICENSE)
