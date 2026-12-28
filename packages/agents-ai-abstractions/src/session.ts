import type { AIAgent } from "./agent.js";
import {
  cloneJsonValue,
  isInstanceOfToken,
  isSafeObjectKey,
  type JsonObject,
  type JsonValue,
  type ServiceToken,
} from "./json.js";
import type { ChatMessage } from "./messages.js";

/**
 * Serializable key-value container owned by an `AgentSession`.
 * Values are deep-cloned on write and read and guarded against prototype-polluting keys
 * so concurrent callers or untrusted payloads cannot corrupt stored session state.
 */
export class AgentSessionStateBag {
  private readonly entries = new Map<string, JsonValue>();

  public constructor(initial?: Readonly<JsonObject>) {
    if (initial) {
      for (const [key, value] of Object.entries(initial)) {
        if (value !== undefined && isSafeObjectKey(key)) {
          this.entries.set(key, cloneJsonValue(value));
        }
      }
    }
  }

  public get count(): number {
    return this.entries.size;
  }

  public has(key: string): boolean {
    return isSafeObjectKey(key) && this.entries.has(key);
  }

  public getValue<T extends JsonValue = JsonValue>(key: string): T | undefined {
    if (!isSafeObjectKey(key)) {
      return undefined;
    }
    const stored = this.entries.get(key);
    return stored === undefined ? undefined : (cloneJsonValue(stored) as T);
  }

  public tryGetValue<T extends JsonValue = JsonValue>(
    key: string,
  ):
    | { readonly found: true; readonly value: T }
    | { readonly found: false; readonly value: undefined } {
    if (!isSafeObjectKey(key) || !this.entries.has(key)) {
      return { found: false, value: undefined };
    }
    const stored = this.entries.get(key);
    if (stored === undefined) {
      return { found: false, value: undefined };
    }
    return { found: true, value: cloneJsonValue(stored) as T };
  }

  public setValue(key: string, value: JsonValue): void {
    if (!isSafeObjectKey(key)) {
      throw new RangeError(`Unsafe session state key '${key}' is not permitted.`);
    }
    this.entries.set(key, cloneJsonValue(value));
  }

  public tryRemoveValue(key: string): boolean {
    if (!isSafeObjectKey(key)) {
      return false;
    }
    return this.entries.delete(key);
  }

  public delete(key: string): boolean {
    return this.tryRemoveValue(key);
  }

  public clear(): void {
    this.entries.clear();
  }

  public serialize(): JsonObject {
    const output: JsonObject = {};
    for (const [key, value] of this.entries.entries()) {
      output[key] = cloneJsonValue(value);
    }
    return output;
  }

  public toJSON(): JsonObject {
    return this.serialize();
  }

  public static deserialize(serialized: unknown): AgentSessionStateBag {
    if (typeof serialized !== "object" || serialized === null || Array.isArray(serialized)) {
      return new AgentSessionStateBag();
    }
    return new AgentSessionStateBag(serialized as JsonObject);
  }

  public static fromJSON(serialized: unknown): AgentSessionStateBag {
    return AgentSessionStateBag.deserialize(serialized);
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

/**
 * Strongly-typed session state helper for `AIContextProvider` and `ChatHistoryProvider`
 * implementations, matching `.NET` `ProviderSessionState<TState>`.
 */
export class ProviderSessionState<TState extends JsonValue> {
  public readonly stateKey: string;
  private readonly stateInitializer: (session?: AgentSession) => TState;

  public constructor(stateInitializer: (session?: AgentSession) => TState, stateKey: string) {
    const trimmed = stateKey.trim();
    if (trimmed.length === 0 || !isSafeObjectKey(trimmed)) {
      throw new RangeError("ProviderSessionState requires a non-empty, safe stateKey.");
    }
    this.stateInitializer = stateInitializer;
    this.stateKey = trimmed;
  }

  public getOrInitializeState(session?: AgentSession): TState {
    if (session) {
      const lookup = session.stateBag.tryGetValue<TState>(this.stateKey);
      if (lookup.found) {
        return lookup.value;
      }
    }

    const initialized = this.stateInitializer(session);
    if (session) {
      session.stateBag.setValue(this.stateKey, initialized);
    }
    return initialized;
  }

  public saveState(session: AgentSession | undefined, state: TState): void {
    if (session) {
      session.stateBag.setValue(this.stateKey, state);
    }
  }
}

export const DEFAULT_IN_MEMORY_CHAT_HISTORY_KEY = "InMemoryChatHistoryProvider";

export function setInMemoryChatHistory(
  session: AgentSession,
  messages: readonly ChatMessage[],
  stateKey: string = DEFAULT_IN_MEMORY_CHAT_HISTORY_KEY,
): void {
  session.stateBag.setValue(stateKey, messages as unknown as JsonValue);
}

export function tryGetInMemoryChatHistory(
  session: AgentSession,
  stateKey: string = DEFAULT_IN_MEMORY_CHAT_HISTORY_KEY,
):
  | { readonly found: true; readonly messages: ChatMessage[] }
  | { readonly found: false; readonly messages: [] } {
  const lookup = session.stateBag.tryGetValue(stateKey);
  if (!lookup.found || !Array.isArray(lookup.value)) {
    return { found: false, messages: [] };
  }
  return { found: true, messages: lookup.value as unknown as ChatMessage[] };
}

export const AGENT_ID_PARTITION_NAME = "agentId";
export const ISOLATION_KEY_PARTITION_NAME = "isolationKey";

export interface AgentSessionStoreKeyObject {
  readonly conversationId?: string;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly isolationKey?: string;
  readonly partitions?: Readonly<Record<string, string>>;
}

export class AgentSessionStoreKey {
  public readonly sessionId: string;
  public readonly partitions?: Readonly<Record<string, string>>;

  public constructor(sessionId: string, partitions?: Readonly<Record<string, string>>) {
    if (sessionId.trim().length === 0) {
      throw new RangeError("sessionId must be a non-empty string.");
    }
    this.sessionId = sessionId;
    if (partitions && Object.keys(partitions).length > 0) {
      const copied: Record<string, string> = {};
      for (const [k, v] of Object.entries(partitions)) {
        if (isSafeObjectKey(k)) {
          copied[k] = v;
        }
      }
      this.partitions = Object.freeze(copied);
    }
  }

  public get conversationId(): string {
    return this.sessionId;
  }

  public withPartition(name: string, value: string): AgentSessionStoreKey {
    if (!isSafeObjectKey(name) || name.trim().length === 0) {
      throw new RangeError(`Invalid partition name '${name}'.`);
    }
    return new AgentSessionStoreKey(this.sessionId, {
      ...this.partitions,
      [name]: value,
    });
  }

  public equals(other: AgentSessionStoreKey | undefined): boolean {
    if (!other || this.sessionId !== other.sessionId) {
      return false;
    }
    const leftEntries = Object.entries(this.partitions ?? {});
    const rightMap = other.partitions ?? {};
    const rightKeys = Object.keys(rightMap);
    if (leftEntries.length !== rightKeys.length) {
      return false;
    }
    for (const [k, v] of leftEntries) {
      if (rightMap[k] !== v) {
        return false;
      }
    }
    return true;
  }

  public static from(input: AgentSessionStoreKeyInput): AgentSessionStoreKey {
    if (input instanceof AgentSessionStoreKey) {
      return input;
    }
    const resolvedId = input.sessionId ?? input.conversationId;
    if (!resolvedId) {
      throw new RangeError(
        "Either sessionId or conversationId is required on AgentSessionStoreKey.",
      );
    }
    const mergedPartitions: Record<string, string> = {
      ...input.partitions,
    };
    if (input.agentId !== undefined) {
      mergedPartitions[AGENT_ID_PARTITION_NAME] = input.agentId;
    }
    if (input.isolationKey !== undefined) {
      mergedPartitions[ISOLATION_KEY_PARTITION_NAME] = input.isolationKey;
    }
    return new AgentSessionStoreKey(resolvedId, mergedPartitions);
  }
}

export type AgentSessionStoreKeyInput = AgentSessionStoreKey | AgentSessionStoreKeyObject;

export function formatSessionStoreKey(keyInput: AgentSessionStoreKeyInput): string {
  const key = AgentSessionStoreKey.from(keyInput);
  const partitionEntries = Object.entries(key.partitions ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const encodedPartitions = partitionEntries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return `${encodedPartitions}|${encodeURIComponent(key.sessionId)}`;
}

/**
 * Contract for persisting and restoring `AgentSession` instances across HTTP requests,
 * process restarts, or multi-instance hosts.
 */
export abstract class AgentSessionStore {
  public abstract saveSession(
    agent: AIAgent,
    key: AgentSessionStoreKeyInput,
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
    key: AgentSessionStoreKeyInput,
    options?: { signal?: AbortSignal },
  ): Promise<AgentSession | undefined>;

  public async getOrCreateSession(
    agent: AIAgent,
    key: AgentSessionStoreKeyInput,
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
    key: AgentSessionStoreKeyInput,
    options?: { signal?: AbortSignal },
  ): Promise<void>;

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined && isInstanceOfToken(this, serviceType)) {
      return this;
    }
    return undefined;
  }
}
