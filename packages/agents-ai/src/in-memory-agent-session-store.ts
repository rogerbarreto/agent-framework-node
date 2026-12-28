import {
  type AgentSession,
  AgentSessionStore,
  type AgentSessionStoreKey,
  type AIAgent,
  CoreFeatureIndex,
  cloneJsonValue,
  formatSessionStoreKey,
  type JsonObject,
  markFeatureUsed,
} from "@rogerbarreto/agents-ai-abstractions";

/**
 * In-memory implementation of `AgentSessionStore` matching `.NET` `InMemoryAgentSessionStore`.
 * Serializes on save and deserializes a fresh copy on every `getSession` call so concurrent
 * branches from the same session key never share mutable in-memory state.
 */
export class InMemoryAgentSessionStore extends AgentSessionStore {
  private readonly store = new Map<string, JsonObject>();

  public get size(): number {
    return this.store.size;
  }

  public override async saveSession(
    agent: AIAgent,
    key: AgentSessionStoreKey,
    session: AgentSession,
    options?: { signal?: AbortSignal },
  ): Promise<void> {
    markFeatureUsed(CoreFeatureIndex.InMemoryAgentSessionStore);
    options?.signal?.throwIfAborted();
    const serialized = await agent.serializeSession(session, options);
    this.store.set(formatSessionStoreKey(key), cloneJsonValue(serialized));
  }

  public override async getSession(
    agent: AIAgent,
    key: AgentSessionStoreKey,
    options?: { signal?: AbortSignal },
  ): Promise<AgentSession | undefined> {
    markFeatureUsed(CoreFeatureIndex.InMemoryAgentSessionStore);
    options?.signal?.throwIfAborted();
    const stored = this.store.get(formatSessionStoreKey(key));
    if (!stored) {
      return undefined;
    }
    return await agent.deserializeSession(cloneJsonValue(stored), options);
  }

  public override async deleteSession(
    _agent: AIAgent,
    key: AgentSessionStoreKey,
    options?: { signal?: AbortSignal },
  ): Promise<void> {
    markFeatureUsed(CoreFeatureIndex.InMemoryAgentSessionStore);
    options?.signal?.throwIfAborted();
    this.store.delete(formatSessionStoreKey(key));
  }
}
