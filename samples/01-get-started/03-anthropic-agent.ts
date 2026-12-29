import Anthropic from "@anthropic-ai/sdk";
import "@rogerbarreto/agents-ai-anthropic";

const agent = new Anthropic().asAIAgent({
  model: process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-6",
  instructions: "You are a concise assistant.",
});

const response = await agent.run("Explain TypeScript discriminated unions in two sentences.");
console.log(response.text);
