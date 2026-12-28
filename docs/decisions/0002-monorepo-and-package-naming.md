# ADR-0002: Monorepo Layout and `@rogerbarreto/agents-ai-*` Package Naming

- **Status:** Accepted
- **Date:** 2026-12-28

## Context

`agent-framework-node` ports a multi-assembly `.NET` architecture (`Microsoft.Agents.AI.Abstractions`, `Microsoft.Agents.AI`, `Microsoft.Agents.AI.Workflows`, `Microsoft.Agents.AI.Foundry`, `Microsoft.Agents.AI.Mcp`, `Microsoft.Agents.AI.Hosting.*`, and related packages) to TypeScript for Node.js environments.

Before choosing an npm scope, we checked the public npm registry:

1. `https://registry.npmjs.org/-/org/agent-framework/package` returns HTTP `200`, confirming the `@agent-framework` npm scope is already claimed externally.
2. Community packages such as `@animalabs/agent-framework` and Microsoft's internal placeholder `@microsoft/agent-framework@0.0.1-beta` already exist on npm.
3. The `@rogerbarreto` npm scope is owned and active.

## Decision

1. **Package Scope (`@rogerbarreto/agents-ai-*`):**
   Name all workspace packages `@rogerbarreto/agents-ai-<component>` (with `@rogerbarreto/agents-ai` as the primary core package), matching `.NET` `Microsoft.Agents.AI.<Component>` 1-to-1. If the repository later transitions to an official `@microsoft` scope, every package name maps mechanically by replacing `@rogerbarreto/` with `@microsoft/`.
2. **Workspace Tooling (`npm workspaces` + TypeScript Project References):**
   Use built-in `npm workspaces` (`packages/*`) and `tsc --build` composite project references so contributors only need Node.js `>=22.0.0` with no global package manager prerequisites, while TypeScript enforces strict acyclic dependency boundaries at compile time.
3. **Module Format (ESM-first):**
   Publish NodeNext ES modules (`"type": "module"`, `"exports"` map with `.d.ts` and `.js` outputs) targeting `ES2023` on Node.js 22+ LTS.
