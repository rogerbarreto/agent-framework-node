import { describe, expect, it } from "vitest";
import {
  type AgentResponse,
  type AgentResponseUpdate,
  AgentSession,
  AgentSessionStateBag,
  AgentSessionStore,
  AgentSessionStoreKey,
  type AIAgent,
  createTextMessage,
  formatSessionStoreKey,
  type JsonObject,
  ProviderSessionState,
  setInMemoryChatHistory,
  tryGetInMemoryChatHistory,
} from "../../src/index.js";

class TestSession extends AgentSession {
  public constructor(bag?: AgentSessionStateBag) {
    super(bag);
  }
}

class TestSessionStore extends AgentSessionStore {
  public saved = new Map<string, JsonObject>();

  public override async saveSession(
    agent: AIAgent,
    key: AgentSessionStoreKey,
    session: AgentSession,
  ): Promise<void> {
    this.saved.set(formatSessionStoreKey(key), await agent.serializeSession(session));
  }

  public override async getSession(
    agent: AIAgent,
    key: AgentSessionStoreKey,
  ): Promise<AgentSession | undefined> {
    const data = this.saved.get(formatSessionStoreKey(key));
    return data ? await agent.deserializeSession(data) : undefined;
  }

  public override async deleteSession(_agent: AIAgent, key: AgentSessionStoreKey): Promise<void> {
    this.saved.delete(formatSessionStoreKey(key));
  }
}

describe("session, stateBag, ProviderSessionState, and runtime JS boundaries", () => {
  it("supports getValue, tryGetValue, setValue, tryRemoveValue, clear, and serialize/deserialize", () => {
    // Arrange
    const bag = new AgentSessionStateBag({ initialKey: "v1" });
    const mutable = { items: [1, 2, 3] };

    // Act
    bag.setValue("obj", mutable);
    mutable.items.push(999);
    const found = bag.tryGetValue<{ items: number[] }>("obj");
    const missing = bag.tryGetValue("doesNotExist");

    // Assert
    expect(bag.count).toBe(2);
    expect(bag.has("initialKey")).toBe(true);
    expect(found).toEqual({ found: true, value: { items: [1, 2, 3] } });
    expect(missing).toEqual({ found: false, value: undefined });

    const roundTripped = AgentSessionStateBag.deserialize(bag.serialize());
    expect(roundTripped.getValue("obj")).toEqual({ items: [1, 2, 3] });
    expect(AgentSessionStateBag.fromJSON(null).count).toBe(0);
    expect(AgentSessionStateBag.fromJSON([1, 2]).count).toBe(0);

    expect(bag.tryRemoveValue("initialKey")).toBe(true);
    expect(bag.delete("initialKey")).toBe(false);
    bag.clear();
    expect(bag.count).toBe(0);
  });

  it("blocks prototype-pollution keys and throws on non-JSON-serializable values", () => {
    // Arrange
    const maliciousJson = JSON.parse(
      '{"__proto__":{"polluted":"yes"},"constructor":{"bad":1},"safe":{"__proto__":{"polluted":"nested"},"ok":42}}',
    ) as JsonObject;

    // Act
    const bag = AgentSessionStateBag.deserialize(maliciousJson);

    // Assert
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(bag.has("__proto__")).toBe(false);
    expect(bag.has("constructor")).toBe(false);
    expect(bag.getValue("__proto__")).toBeUndefined();
    expect(bag.tryRemoveValue("prototype")).toBe(false);
    expect(bag.getValue("safe")).toEqual({ ok: 42 });

    expect(() => bag.setValue("__proto__", "bad")).toThrow(RangeError);
    expect(() => bag.setValue("bigint", 10n as unknown as string)).toThrow(TypeError);

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => bag.setValue("circular", circular as unknown as JsonObject)).toThrow(TypeError);
  });

  it("manages typed ProviderSessionState and session chat-history helpers", () => {
    // Arrange
    const session = new TestSession();
    const providerState = new ProviderSessionState(() => ({ turnCount: 0 }), "TurnTracker");

    // Act
    const initial = providerState.getOrInitializeState(session);
    providerState.saveState(session, { turnCount: initial.turnCount + 1 });
    const updated = providerState.getOrInitializeState(session);
    const ephemeral = providerState.getOrInitializeState(undefined);

    setInMemoryChatHistory(session, [createTextMessage("user", "Persisted")]);
    const historyLookup = tryGetInMemoryChatHistory(session);

    // Assert
    expect(updated).toEqual({ turnCount: 1 });
    expect(ephemeral).toEqual({ turnCount: 0 });
    expect(historyLookup.found).toBe(true);
    expect(historyLookup.messages).toHaveLength(1);
    expect(tryGetInMemoryChatHistory(session, "MissingKey").found).toBe(false);
    expect(() => new ProviderSessionState(() => ({}), "   ")).toThrow(RangeError);
    expect(session.getService(TestSession)).toBe(session);
  });

  it("normalizes AgentSessionStoreKey partitions deterministically regardless of insertion order", async () => {
    // Arrange
    const k1 = new AgentSessionStoreKey("s-1", { tenant: "t1", agentId: "a1" });
    const k2 = new AgentSessionStoreKey("s-1")
      .withPartition("agentId", "a1")
      .withPartition("tenant", "t1");
    const k3 = AgentSessionStoreKey.from({
      conversationId: "s-1",
      agentId: "a1",
      isolationKey: "t1",
    });

    // Assert
    expect(k1.equals(k2)).toBe(true);
    expect(k1.equals(k3)).toBe(false);
    expect(formatSessionStoreKey(k1)).toBe(formatSessionStoreKey(k2));
    expect(() => new AgentSessionStoreKey("")).toThrow(RangeError);
    expect(() => k1.withPartition("__proto__", "x")).toThrow(RangeError);
    expect(() => AgentSessionStoreKey.from({})).toThrow(RangeError);

    const store = new TestSessionStore();
    expect(store.getService(TestSessionStore)).toBe(store);

    const fakeAgent = {
      createSession: async () => new TestSession(),
      serializeSession: async (s: AgentSession) => ({ stateBag: s.stateBag.toJSON() }),
      deserializeSession: async (d: JsonObject) =>
        new TestSession(AgentSessionStateBag.fromJSON(d.stateBag)),
    } as unknown as AIAgent & {
      runCore(): Promise<AgentResponse>;
      runCoreStreaming(): AsyncIterable<AgentResponseUpdate>;
    };

    const created = await store.getOrCreateSession(fakeAgent, k1);
    created.stateBag.setValue("k", "v");
    await store.saveSession(fakeAgent, k1, created);
    const loaded = await store.getOrCreateSession(fakeAgent, k2);
    expect(loaded.stateBag.getValue("k")).toBe("v");
  });
});
