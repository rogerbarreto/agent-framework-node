import { randomUUID } from "node:crypto";
import {
  type AgentSession,
  type AIContext,
  type AIContextInvokedContext,
  type AIContextInvokingContext,
  AIContextProvider,
  type AIContextProviderOptions,
  type ChatMessage,
  createAIFunction,
  createTextMessage,
  type EmbeddingGenerator,
  getMessagesText,
  getMessageText,
  ProviderSessionState,
} from "@rogerbarreto/agents-ai-abstractions";

export interface ChatHistoryMemoryScope {
  readonly applicationId?: string;
  readonly agentId?: string;
  readonly sessionId?: string;
  readonly userId?: string;
}

export interface ChatHistoryMemoryState {
  readonly storageScope: ChatHistoryMemoryScope;
  readonly searchScope?: ChatHistoryMemoryScope;
}

export interface VectorMemoryRecord {
  readonly id: string;
  readonly role: string;
  readonly authorName?: string;
  readonly text: string;
  readonly createdAt: string;
  readonly scope: ChatHistoryMemoryScope;
  readonly vector?: readonly number[];
}

export interface VectorMemoryStore {
  ensureCollection(
    collectionName: string,
    dimensions: number,
    options?: { signal?: AbortSignal },
  ): Promise<void>;

  upsert(
    collectionName: string,
    records: readonly VectorMemoryRecord[],
    options?: { signal?: AbortSignal },
  ): Promise<void>;

  search(
    collectionName: string,
    query: string,
    scope: ChatHistoryMemoryScope,
    maxResults: number,
    options?: { signal?: AbortSignal },
  ): Promise<readonly VectorMemoryRecord[]>;
}

function matchesScope(
  recordScope: ChatHistoryMemoryScope,
  filter: ChatHistoryMemoryScope,
): boolean {
  if (filter.applicationId !== undefined && recordScope.applicationId !== filter.applicationId) {
    return false;
  }
  if (filter.agentId !== undefined && recordScope.agentId !== filter.agentId) {
    return false;
  }
  if (filter.sessionId !== undefined && recordScope.sessionId !== filter.sessionId) {
    return false;
  }
  if (filter.userId !== undefined && recordScope.userId !== filter.userId) {
    return false;
  }
  return true;
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function lexicalScore(query: string, text: string): number {
  const qWords = new Set(query.toLowerCase().split(/\W+/).filter(Boolean));
  if (qWords.size === 0) {
    return 0;
  }
  const tWords = text.toLowerCase().split(/\W+/).filter(Boolean);
  let hits = 0;
  for (const w of tWords) {
    if (qWords.has(w)) {
      hits++;
    }
  }
  return hits / qWords.size;
}

/**
 * In-memory `VectorMemoryStore` supporting either an `EmbeddingGenerator` (cosine similarity)
 * or deterministic lexical similarity for offline unit and integration tests.
 */
export class InMemoryVectorMemoryStore implements VectorMemoryStore {
  private readonly collections = new Map<string, Map<string, VectorMemoryRecord>>();
  private readonly embeddingGenerator?: EmbeddingGenerator<string, number[]>;

  public constructor(options?: { embeddingGenerator?: EmbeddingGenerator<string, number[]> }) {
    this.embeddingGenerator = options?.embeddingGenerator;
  }

  public async ensureCollection(collectionName: string): Promise<void> {
    if (!this.collections.has(collectionName)) {
      this.collections.set(collectionName, new Map());
    }
  }

  public async upsert(
    collectionName: string,
    records: readonly VectorMemoryRecord[],
    options?: { signal?: AbortSignal },
  ): Promise<void> {
    await this.ensureCollection(collectionName);
    let bucket = this.collections.get(collectionName);
    if (!bucket) {
      bucket = new Map();
      this.collections.set(collectionName, bucket);
    }

    let vectors: readonly { vector: number[] }[] | undefined;
    if (this.embeddingGenerator && records.length > 0) {
      const generated = await this.embeddingGenerator.generate(
        records.map((r) => r.text),
        { signal: options?.signal },
      );
      vectors = generated.embeddings;
    }

    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      if (!record) {
        continue;
      }
      const vec = vectors?.[i]?.vector ?? record.vector;
      bucket.set(record.id, vec ? { ...record, vector: vec } : record);
    }
  }

  public async search(
    collectionName: string,
    query: string,
    scope: ChatHistoryMemoryScope,
    maxResults: number,
    options?: { signal?: AbortSignal },
  ): Promise<readonly VectorMemoryRecord[]> {
    const bucket = this.collections.get(collectionName);
    if (!bucket || maxResults <= 0) {
      return [];
    }

    let queryVector: number[] | undefined;
    if (this.embeddingGenerator) {
      const generated = await this.embeddingGenerator.generate([query], {
        signal: options?.signal,
      });
      queryVector = generated.embeddings[0]?.vector;
    }

    const candidates: Array<{ record: VectorMemoryRecord; score: number }> = [];
    for (const record of bucket.values()) {
      if (!matchesScope(record.scope, scope)) {
        continue;
      }
      const score =
        queryVector && record.vector
          ? cosineSimilarity(queryVector, record.vector)
          : lexicalScore(query, record.text);
      if (score > 0) {
        candidates.push({ record, score });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates.slice(0, maxResults).map((c) => c.record);
  }
}

export type MemorySearchTime = "beforeAIInvoke" | "onDemand";

export interface ChatHistoryMemoryProviderOptions extends AIContextProviderOptions {
  readonly searchTime?: MemorySearchTime;
  readonly functionToolName?: string;
  readonly functionToolDescription?: string;
  readonly contextPrompt?: string;
  readonly maxResults?: number;
  readonly enableSensitiveTelemetryData?: boolean;
  readonly redactionPlaceholder?: string;
}

export const DEFAULT_MEMORY_CONTEXT_PROMPT =
  "## Memories\nConsider the following memories when answering user questions:";

/**
 * Semantic chat-history memory provider matching `.NET` `ChatHistoryMemoryProvider`.
 * Supports automatic memory injection before model calls (`beforeAIInvoke`) and model-driven
 * `Search` tool lookup (`onDemand`), scoped per application, agent, session, and user.
 */
export class ChatHistoryMemoryProvider extends AIContextProvider {
  public readonly store: VectorMemoryStore;
  public readonly collectionName: string;
  public readonly vectorDimensions: number;
  public readonly searchTime: MemorySearchTime;
  public readonly functionToolName: string;
  public readonly functionToolDescription: string;
  public readonly contextPrompt: string;
  public readonly maxResults: number;

  private readonly sessionState: ProviderSessionState<{
    storageScope: Record<string, string>;
    searchScope?: Record<string, string>;
  }>;
  private ensurePromise?: Promise<void>;

  public constructor(
    store: VectorMemoryStore,
    collectionName: string,
    vectorDimensions: number,
    stateInitializer: (session?: AgentSession) => ChatHistoryMemoryState,
    options?: ChatHistoryMemoryProviderOptions,
  ) {
    super(options);
    this.store = store;
    this.collectionName = collectionName;
    this.vectorDimensions = vectorDimensions;
    this.searchTime = options?.searchTime ?? "beforeAIInvoke";
    this.functionToolName = options?.functionToolName ?? "Search";
    this.functionToolDescription =
      options?.functionToolDescription ??
      "Allows searching for related previous chat history to help answer the user question.";
    this.contextPrompt = options?.contextPrompt ?? DEFAULT_MEMORY_CONTEXT_PROMPT;
    this.maxResults = options?.maxResults ?? 3;

    const key = options?.stateKey ?? "ChatHistoryMemoryProvider";
    this.sessionState = new ProviderSessionState((session) => {
      const init = stateInitializer(session);
      return {
        storageScope: { ...init.storageScope } as Record<string, string>,
        ...(init.searchScope
          ? { searchScope: { ...init.searchScope } as Record<string, string> }
          : {}),
      };
    }, key);
  }

  private ensureInitialized(signal?: AbortSignal): Promise<void> {
    if (!this.ensurePromise) {
      this.ensurePromise = this.store
        .ensureCollection(this.collectionName, this.vectorDimensions, { signal })
        .catch((err) => {
          this.ensurePromise = undefined;
          throw err;
        });
    }
    return this.ensurePromise;
  }

  private async formatMemorySearch(
    query: string,
    scope: ChatHistoryMemoryScope,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (query.trim().length === 0) {
      return undefined;
    }
    await this.ensureInitialized(signal);
    const hits = await this.store.search(this.collectionName, query, scope, this.maxResults, {
      signal,
    });
    if (hits.length === 0) {
      return undefined;
    }
    return `${this.contextPrompt}\n${hits.map((h) => h.text).join("\n")}`;
  }

  protected override async provideAIContext(context: AIContextInvokingContext): Promise<AIContext> {
    const state = this.sessionState.getOrInitializeState(context.session);
    const searchScope: ChatHistoryMemoryScope = state.searchScope ?? state.storageScope;

    if (this.searchTime === "onDemand") {
      const searchTool = createAIFunction({
        name: this.functionToolName,
        description: this.functionToolDescription,
        jsonSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Search query to look up relevant past memories.",
            },
          },
          required: ["query"],
        },
        execute: async (input, callCtx) => {
          const query = typeof input.query === "string" ? input.query : "";
          return (await this.formatMemorySearch(query, searchScope, callCtx.signal)) ?? "";
        },
      });
      return { tools: [searchTool] };
    }

    const queryText = getMessagesText(context.aiContext.messages ?? []);
    const formatted = await this.formatMemorySearch(queryText, searchScope, context.signal);
    if (!formatted) {
      return {};
    }
    return {
      messages: [createTextMessage("user", formatted)],
    };
  }

  protected override async storeAIContext(context: AIContextInvokedContext): Promise<void> {
    const state = this.sessionState.getOrInitializeState(context.session);
    await this.ensureInitialized(context.signal);

    const toStore: ChatMessage[] = [
      ...context.requestMessages,
      ...(context.responseMessages ?? []),
    ];
    const records: VectorMemoryRecord[] = [];
    const nowIso = new Date().toISOString();

    for (const msg of toStore) {
      const text = getMessageText(msg).trim();
      if (text.length === 0) {
        continue;
      }
      records.push({
        id: msg.messageId ?? randomUUID(),
        role: msg.role,
        authorName: msg.authorName,
        text,
        createdAt: msg.createdAt ?? nowIso,
        scope: state.storageScope,
      });
    }

    if (records.length > 0) {
      await this.store.upsert(this.collectionName, records, { signal: context.signal });
    }
  }
}
