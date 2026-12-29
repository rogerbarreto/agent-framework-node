# `@rogerbarreto/agents-ai-openai`

OpenAI and Azure OpenAI provider for Agent Framework on Node.js (`ChatCompletions` and `Responses` APIs), matching `.NET` `Microsoft.Agents.AI.OpenAI`.

## Quickstart

```ts
import OpenAI from "openai";
import "@rogerbarreto/agents-ai-openai";

const agent = new OpenAI().asAIAgent({
  model: "gpt-5.4-mini",
  instructions: "You are a concise assistant.",
});

const response = await agent.run("Write a haiku about TypeScript.");
console.log(response.text);
```
