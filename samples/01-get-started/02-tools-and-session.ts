import { createAIFunction } from "@rogerbarreto/agents-ai";
import "@rogerbarreto/agents-ai-openai";
import OpenAI from "openai";
import { z } from "zod";

const getWeather = createAIFunction({
  name: "get_weather",
  description: "Gets the current weather for a city.",
  schema: z.object({
    city: z.string().describe("City name"),
  }),
  execute: async ({ city }) => `72F and sunny in ${city}`,
});

const agent = new OpenAI().asAIAgent({
  name: "WeatherAgent",
  model: process.env.OPENAI_MODEL ?? "gpt-5.4-mini",
  instructions: "You are a helpful weather assistant.",
  tools: [getWeather],
});

const session = await agent.createSession();

const turn1 = await agent.run("What is the weather in Seattle?", { session });
console.log("Turn 1:", turn1.text);

process.stdout.write("Turn 2: ");
for await (const update of agent.runStream("Should I bring a jacket there?", { session })) {
  process.stdout.write(update.text);
}
process.stdout.write("\n");
