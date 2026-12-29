# `@rogerbarreto/agents-ai-anthropic`

Anthropic Claude Messages and Beta Messages provider for Agent Framework on Node.js, matching `.NET` `Microsoft.Agents.AI.Anthropic`.

## Quickstart

```ts
import Anthropic from "@anthropic-ai/sdk";
import "@rogerbarreto/agents-ai-anthropic";

const agent = new Anthropic().asAIAgent({
  model: "claude-sonnet-4-6",
  instructions: "You are a concise assistant.",
});

const response = await agent.run("Write a haiku about TypeScript.");
console.log(response.text);
```
