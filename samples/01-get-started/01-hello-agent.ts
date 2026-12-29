import { createOpenAIAgent } from "@rogerbarreto/agents-ai-openai";

const agent = createOpenAIAgent({
  model: process.env.OPENAI_MODEL ?? "gpt-5.4-mini",
  instructions: "You are an upbeat assistant that writes beautifully.",
});

const response = await agent.run("Write a haiku about TypeScript and Node.js.");
console.log(response.text);
