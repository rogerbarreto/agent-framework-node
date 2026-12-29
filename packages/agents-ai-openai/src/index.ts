export {
  OpenAIChatCompletionsClient,
  type OpenAIChatCompletionsLike,
  type OpenAIChatCompletionsResourceLike,
} from "./chat-completions-client.js";
export {
  asAIAgent,
  asChatClient,
  asOpenAIChatCompletion,
  asOpenAIResponse,
  type OpenAIAgentApiMode,
  type OpenAIAgentOptions,
  type OpenAITarget,
} from "./extensions.js";
export {
  asChatClientWithStoredOutputDisabled,
  OpenAIResponsesChatClient,
  type OpenAIResponsesClientOptions,
  type OpenAIResponsesLike,
  type OpenAIResponsesResourceLike,
} from "./responses-client.js";
export {
  APPROVED_AZURE_OPENAI_HOST_SUFFIXES,
  BASE_USER_AGENT,
  buildOpenAIRequestHeaders,
  isApprovedAzureOpenAIOrigin,
  OPENAI_FEATURE_INDEX,
} from "./user-agent-policy.js";
