export const OpenTelemetryConsts = {
  DefaultSourceName: "Experimental.Microsoft.Agents.AI",
  GenAI: {
    InvokeAgent: "invoke_agent",
    Agent: {
      Id: "gen_ai.agent.id",
      Name: "gen_ai.agent.name",
      Description: "gen_ai.agent.description",
    },
    Operation: {
      Name: "gen_ai.operation.name",
    },
    Provider: {
      Name: "gen_ai.provider.name",
    },
  },
} as const;

export const USER_AGENT_DISABLED_ENV_VAR = "AGENT_FRAMEWORK_USER_AGENT_DISABLED";
export const FEATURE_MASK_DISABLED_ENV_VAR = "AGENT_FRAMEWORK_FEATURE_MASK_DISABLED";
export const FEATURE_REGISTRY_VERSION = 1;

export const CoreFeatureIndex = {
  ChatClientAgent: 0,
  FunctionInvokingChatClient: 1,
  InMemoryChatHistoryProvider: 2,
  AIContextProvider: 3,
  InMemoryAgentSessionStore: 4,
} as const;

let featureMask = 0n;

function isEnvFlagTrue(name: string): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

export function isUserAgentTelemetryEnabled(): boolean {
  return !isEnvFlagTrue(USER_AGENT_DISABLED_ENV_VAR);
}

export function isFeatureMaskEnabled(): boolean {
  return isUserAgentTelemetryEnabled() && !isEnvFlagTrue(FEATURE_MASK_DISABLED_ENV_VAR);
}

/**
 * Records a feature index in the process-global 128-bit monotonic feature mask.
 * Must only be called when a feature is actively exercised at runtime, never at module import time.
 */
export function markFeatureUsed(index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= 128) {
    throw new RangeError(`Feature index must be an integer between 0 and 127, got ${index}.`);
  }
  if (!isFeatureMaskEnabled()) {
    return;
  }
  featureMask |= 1n << BigInt(index);
}

/**
 * Returns the `v1.<hex>` token for eligible first-party Foundry/Azure client pipelines,
 * or `undefined` when no features have been marked or telemetry is disabled.
 */
export function getFeatureToken(): string | undefined {
  if (!isFeatureMaskEnabled() || featureMask === 0n) {
    return undefined;
  }
  return `v${FEATURE_REGISTRY_VERSION}.${featureMask.toString(16)}`;
}

/** Internal test helper to reset process-global mask state between unit tests. */
export function resetFeatureMaskForTesting(): void {
  featureMask = 0n;
}
