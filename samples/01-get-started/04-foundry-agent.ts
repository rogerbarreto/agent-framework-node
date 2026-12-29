import { AzureCliCredential, getBearerTokenProvider } from "@azure/identity";
import { createAIFunction } from "@rogerbarreto/agents-ai";
import "@rogerbarreto/agents-ai-openai";
import OpenAI from "openai";
import { z } from "zod";

const endpoint = process.env.FOUNDRY_OPENAI_ENDPOINT ?? process.env.AZURE_OPENAI_ENDPOINT;
if (!endpoint) {
  throw new Error(
    "Set FOUNDRY_OPENAI_ENDPOINT (for example https://<resource>.cognitiveservices.azure.com) before running this sample.",
  );
}

const model = process.env.FOUNDRY_MODEL ?? "gpt-5.4-mini";
const baseURL = `${endpoint.replace(/\/+$/, "")}/openai/v1/`;
const tokenProvider = getBearerTokenProvider(
  new AzureCliCredential(),
  "https://cognitiveservices.azure.com/.default",
);

const client = new OpenAI({
  baseURL,
  apiKey: tokenProvider,
});

const getWeather = createAIFunction({
  name: "get_weather",
  description: "Returns the current weather for a city.",
  schema: z.object({
    city: z.string().describe("City name"),
  }),
  execute: async ({ city }) => `68F and clear skies in ${city}`,
});

// 1. Chat Completions Agent (non-streaming + streaming + structured output)
const chatAgent = client.asAIAgent({
  name: "FoundryChatAgent",
  model,
  instructions: "You are a concise assistant. Use tools when asked about weather.",
  tools: [getWeather],
});

const chatSession = await chatAgent.createSession();
const chatTurn1 = await chatAgent.run("What is the weather in Vancouver?", {
  session: chatSession,
});
console.log("[ChatCompletions Non-Streaming]:", chatTurn1.text);

process.stdout.write("[ChatCompletions Streaming]: ");
for await (const chunk of chatAgent.runStream("And what should I wear for that weather?", {
  session: chatSession,
})) {
  process.stdout.write(chunk.text);
}
process.stdout.write("\n");

const structuredCity = await chatAgent.run(
  "Return the capital of Canada.",
  z.object({ city: z.string(), province: z.string() }),
);
console.log("[ChatCompletions Structured]:", structuredCity.result);

// 2. Responses API Agent (non-streaming + streaming)
const responsesAgent = client.responses.asAIAgent({
  name: "FoundryResponsesAgent",
  model,
  disableStoredOutput: true,
  instructions: "You are a concise assistant. Use tools when asked about weather.",
  tools: [getWeather],
});

const respSession = await responsesAgent.createSession();
const respTurn1 = await responsesAgent.run("What is the weather in Toronto?", {
  session: respSession,
});
console.log("[Responses API Non-Streaming]:", respTurn1.text);

process.stdout.write("[Responses API Streaming]: ");
for await (const chunk of responsesAgent.runStream("Give a one-sentence tip for Toronto today.", {
  session: respSession,
})) {
  process.stdout.write(chunk.text);
}
process.stdout.write("\n");
