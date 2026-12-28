import type { AIAgent } from "./agent.js";
import {
  cloneJsonValue,
  isInstanceOfToken,
  type JsonObject,
  type JsonValue,
  type ServiceToken,
} from "./json.js";

/**
 * Serializable key-value container owned by an `AgentSession`.
 * Values are deep-cloned on write and read so concurrent callers or providers
 * cannot corrupt stored session state via shared object references.
 */
export class AgentSessionStateBag {
  private readonly entries = new Map<string, JsonValue>();

  public constructor(initial?: Readonly<JsonObject>) {
    if (initial) {
      for (const [key, value] of Object.entries(initial)) {
        if (value !== undefined) {
          this.entries.set(key, cloneJsonValue(value));
        }
      }
    }
  }

  public get count(): number {
    return this.entries.size;
  }

  public has(key: string): boolean {
    return this.entries.has(key);
  }

  public getValue<T extends JsonValue = JsonValue>(key: string): T | undefined {
    const stored = this.entries.get(key);
    return stored === undefined ? undefined : (cloneJsonValue(stored) as T);
  }

  public setValue(key: string, value: JsonValue): void {
    this.entries.set(key, cloneJsonValue(value));
  }

  public delete(key: string): boolean {
    return this.entries.delete(key);
  }

  public clear(): void {
    this.entries.clear();
  }

  public toJSON(): JsonObject {
    const output: JsonObject = {};
    for (const [key, value] of this.entries.entries()) {
      output[key] = cloneJsonValue(value);
    }
    return output;
  }

  public static fromJSON(serialized: unknown): AgentSessionStateBag {
    if (typeof serialized !== "object" || serialized === null || Array.isArray(serialized)) {
      return new AgentSessionStateBag();
    }
    return new AgentSessionStateBag(serialized as JsonObject);
  }
}

export abstract class AgentSession {
  public stateBag: AgentSessionStateBag;

  protected constructor(stateBag?: AgentSessionStateBag) {
    this.stateBag = stateBag ?? new AgentSessionStateBag();
  }

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && isInstanceOfToken(this, serviceType)) {
      return this;
    }
    return undefined;
  }
}

export const AGENT_ID_PARTITION_NAME = "agentId";

export interface AgentSessionStoreKey {
  readonly conversationId: string;
  readonly agentId?: string;
  readonly isolationKey?: string;
}

export function formatSessionStoreKey(key: AgentSessionStoreKey): string {
  const isolation = key.isolationKey ?? "";
  const agent = key.agentId ?? "";
  return `${encodeURIComponent(isolation)}:${encodeURIComponent(agent)}:${encodeURIComponent(key.conversationId)}`;
}

/**
 * Contract for persisting and restoring `AgentSession` instances across HTTP requests,
 * process restarts, or multi-instance hosts.
 */
export abstract class AgentSessionStore {
  public abstract saveSession(
    agent: AIAgent,
    key: AgentSessionStoreKey,
    session: AgentSession,
    options?: { signal?: AbortSignal },
  ): Promise<void>;

  /**
   * Restores a stored session or returns `undefined` if none exists.
   * Implementations MUST return an independent session copy on every call so concurrent
   * branches never share mutable state.
   */
  public abstract getSession(
    agent: AIAgent,
    key: AgentSessionStoreKey,
    options?: { signal?: AbortSignal },
  ): Promise<AgentSession | undefined>;

  public async getOrCreateSession(
    agent: AIAgent,
    key: AgentSessionStoreKey,
    options?: { signal?: AbortSignal },
  ): Promise<AgentSession> {
    const existing = await this.getSession(agent, key, options);
    if (existing) {
      return existing;
    }
    return await agent.createSession(options);
  }

  public abstract deleteSession(
    agent: AIAgent,
    key: AgentSessionStoreKey,
    options?: { signal?: AbortSignal },
  ): Promise<void>;

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && isInstanceOfToken(this, serviceType)) {
      return this;
    }
    return undefined;
  }
}
