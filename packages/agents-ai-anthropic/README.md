# `@rogerbarreto/agents-ai-anthropic`

Anthropic Claude Messages and Beta Messages provider for Agent Framework on Node.js, matching `.NET` `Microsoft.Agents.AI.Anthropic`.

## Quickstart

```ts
import { createAnthropicAgent } from "@rogerbarreto/agents-ai-anthropic";

const agent = createAnthropicAgent({
  model: "claude-sonnet-4-6",
  instructions: "You are a concise assistant.",
});

const response = await agent.run("Write a haiku about TypeScript.");
console.log(response.text);
```
