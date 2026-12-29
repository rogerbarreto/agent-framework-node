export {
  OpenAIChatCompletionsClient,
  type OpenAIChatCompletionsLike,
} from "./chat-completions-client.js";
export {
  asAIAgent,
  asOpenAIChatClient,
  asOpenAIChatCompletion,
  asOpenAIResponse,
  asOpenAIResponsesChatClient,
  asResponsesAIAgent,
  type CreateOpenAIAgentOptions,
  createOpenAIAgent,
  type OpenAIAgentApiMode,
  type OpenAIAgentOptions,
} from "./extensions.js";
export {
  asChatClientWithStoredOutputDisabled,
  OpenAIResponsesChatClient,
  type OpenAIResponsesClientOptions,
  type OpenAIResponsesLike,
} from "./responses-client.js";
export {
  APPROVED_AZURE_OPENAI_HOST_SUFFIXES,
  BASE_USER_AGENT,
  buildOpenAIRequestHeaders,
  isApprovedAzureOpenAIOrigin,
  OPENAI_FEATURE_INDEX,
} from "./user-agent-policy.js";
