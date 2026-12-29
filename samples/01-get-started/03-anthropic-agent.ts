import { createAnthropicAgent } from "@rogerbarreto/agents-ai-anthropic";

const agent = createAnthropicAgent({
  model: process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-6",
  instructions: "You are a concise assistant.",
});

const response = await agent.run("Explain TypeScript discriminated unions in two sentences.");
console.log(response.text);
