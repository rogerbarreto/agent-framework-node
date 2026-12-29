import { FeatureUsage, isUserAgentTelemetryEnabled } from "@rogerbarreto/agents-ai-abstractions";

export const OPENAI_FEATURE_INDEX = 54;
export const PACKAGE_VERSION = "0.1.0";
export const BASE_USER_AGENT = `agent-framework-node/${PACKAGE_VERSION}`;

export const APPROVED_AZURE_OPENAI_HOST_SUFFIXES = [
  "cognitiveservices.azure.com",
  "openai.azure.com",
  "services.ai.azure.com",
] as const;

/**
 * Checks whether `baseUrl` points to an approved first-party Azure OpenAI or Microsoft Foundry
 * origin eligible for `User-Agent` and `(feat=v1.<hex>)` telemetry, matching `.NET`
 * `OpenAIUserAgentPolicies.Registration`.
 */
export function isApprovedAzureOpenAIOrigin(baseUrl?: string | null): boolean {
  if (!baseUrl) {
    return false;
  }
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return APPROVED_AZURE_OPENAI_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`),
    );
  } catch {
    return false;
  }
}

export function buildOpenAIRequestHeaders(
  baseUrl?: string | null,
  existingHeaders?: Readonly<Record<string, string>>,
): Record<string, string> | undefined {
  if (!isUserAgentTelemetryEnabled() || !isApprovedAzureOpenAIOrigin(baseUrl)) {
    return existingHeaders ? { ...existingHeaders } : undefined;
  }

  const stampedUa = FeatureUsage.applyToUserAgent(BASE_USER_AGENT, true);
  return {
    ...existingHeaders,
    "User-Agent": existingHeaders?.["User-Agent"]
      ? `${stampedUa} ${existingHeaders["User-Agent"]}`
      : stampedUa,
  };
}
