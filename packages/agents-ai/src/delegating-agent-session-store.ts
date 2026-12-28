import {
  type AgentSession,
  AgentSessionStore,
  type AgentSessionStoreKeyInput,
  type AIAgent,
  isInstanceOfToken,
  type ServiceToken,
} from "@rogerbarreto/agents-ai-abstractions";

/**
 * Decorator base class for `AgentSessionStore`, matching `.NET` `DelegatingAgentSessionStore`.
 */
export abstract class DelegatingAgentSessionStore extends AgentSessionStore {
  public readonly innerStore: AgentSessionStore;

  protected constructor(innerStore: AgentSessionStore) {
    super();
    this.innerStore = innerStore;
  }

  public override saveSession(
    agent: AIAgent,
    key: AgentSessionStoreKeyInput,
    session: AgentSession,
    options?: { signal?: AbortSignal },
  ): Promise<void> {
    return this.innerStore.saveSession(agent, key, session, options);
  }

  public override getSession(
    agent: AIAgent,
    key: AgentSessionStoreKeyInput,
    options?: { signal?: AbortSignal },
  ): Promise<AgentSession | undefined> {
    return this.innerStore.getSession(agent, key, options);
  }

  public override getOrCreateSession(
    agent: AIAgent,
    key: AgentSessionStoreKeyInput,
    options?: { signal?: AbortSignal },
  ): Promise<AgentSession> {
    return this.innerStore.getOrCreateSession(agent, key, options);
  }

  public override deleteSession(
    agent: AIAgent,
    key: AgentSessionStoreKeyInput,
    options?: { signal?: AbortSignal },
  ): Promise<void> {
    return this.innerStore.deleteSession(agent, key, options);
  }

  public override getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && isInstanceOfToken(this, serviceType)) {
      return this;
    }
    return this.innerStore.getService(serviceType, serviceKey);
  }
}
