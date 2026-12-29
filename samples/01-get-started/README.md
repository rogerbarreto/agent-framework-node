# Getting Started Samples (`01-get-started`)

Minimal runnable examples showing how TypeScript and Node.js developers invoke agents.

## Prerequisites

Set `OPENAI_API_KEY` (for `01` and `02`) or `ANTHROPIC_API_KEY` (for `03`), build the workspace (`npm run build`), and run any sample directly on Node.js 22.6+ native TypeScript stripping (`node samples/01-get-started/01-hello-agent.ts`):

- [01-hello-agent.ts](01-hello-agent.ts): Simplest 4-line OpenAI agent invocation.
- [02-tools-and-session.ts](02-tools-and-session.ts): Typed Zod tool calling, multi-turn `AgentSession`, and streaming.
- [03-anthropic-agent.ts](03-anthropic-agent.ts): Simplest 4-line Anthropic Claude agent invocation.
