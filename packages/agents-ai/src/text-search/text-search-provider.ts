import {
  type AIContext,
  type AIContextInvokedContext,
  type AIContextInvokingContext,
  AIContextProvider,
  type AIContextProviderOptions,
  type ChatMessage,
  type ChatRole,
  createAIFunction,
  createTextMessage,
  getMessagesText,
  getMessageText,
  ProviderSessionState,
} from "@rogerbarreto/agents-ai-abstractions";

export interface TextSearchResult {
  readonly text: string;
  readonly sourceName?: string;
  readonly sourceLink?: string;
  readonly rawRepresentation?: unknown;
}

export type TextSearchFunction = (
  query: string,
  options?: { signal?: AbortSignal },
) => Promise<readonly TextSearchResult[]>;

export type TextSearchTime = "beforeAIInvoke" | "onDemand";

export interface TextSearchProviderOptions extends AIContextProviderOptions {
  readonly searchTime?: TextSearchTime;
  readonly functionToolName?: string;
  readonly functionToolDescription?: string;
  readonly contextPrompt?: string;
  readonly citationsPrompt?: string;
  readonly contextFormatter?: (results: readonly TextSearchResult[]) => string;
  readonly recentMessageMemoryLimit?: number;
  readonly recentMessageRolesIncluded?: readonly ChatRole[];
}

export const DEFAULT_TEXT_SEARCH_CONTEXT_PROMPT =
  "## Additional Context\nConsider the following information from source documents when responding to the user:";

export const DEFAULT_TEXT_SEARCH_CITATIONS_PROMPT =
  "Include citations to the source document with document name and link if document name and link is available.";

/**
 * Retrieval-augmented generation (RAG) context provider matching `.NET` `TextSearchProvider`.
 * Formats retrieved source documents with `SourceDocName`, `SourceDocLink`, `Contents`, and
 * citation instructions, or exposes an on-demand `Search` tool.
 */
export class TextSearchProvider extends AIContextProvider {
  public readonly searchAsync: TextSearchFunction;
  public readonly searchTime: TextSearchTime;
  public readonly functionToolName: string;
  public readonly functionToolDescription: string;
  public readonly contextPrompt: string;
  public readonly citationsPrompt: string;
  public readonly contextFormatter?: (results: readonly TextSearchResult[]) => string;
  public readonly recentMessageMemoryLimit: number;
  public readonly recentMessageRolesIncluded: ReadonlySet<ChatRole>;

  private readonly sessionState: ProviderSessionState<{ recentTexts: string[] }>;

  public constructor(searchAsync: TextSearchFunction, options?: TextSearchProviderOptions) {
    super(options);
    this.searchAsync = searchAsync;
    this.searchTime = options?.searchTime ?? "beforeAIInvoke";
    this.functionToolName = options?.functionToolName ?? "Search";
    this.functionToolDescription =
      options?.functionToolDescription ??
      "Allows searching for additional information to help answer the user question.";
    this.contextPrompt = options?.contextPrompt ?? DEFAULT_TEXT_SEARCH_CONTEXT_PROMPT;
    this.citationsPrompt = options?.citationsPrompt ?? DEFAULT_TEXT_SEARCH_CITATIONS_PROMPT;
    this.contextFormatter = options?.contextFormatter;
    this.recentMessageMemoryLimit = Math.max(0, options?.recentMessageMemoryLimit ?? 0);
    this.recentMessageRolesIncluded = new Set(options?.recentMessageRolesIncluded ?? ["user"]);

    const key = options?.stateKey ?? "TextSearchProvider";
    this.sessionState = new ProviderSessionState(() => ({ recentTexts: [] }), key);
  }

  public formatResults(results: readonly TextSearchResult[]): string {
    if (this.contextFormatter) {
      return this.contextFormatter(results);
    }

    const lines: string[] = [this.contextPrompt];
    for (const item of results) {
      if (item.sourceName) {
        lines.push(`SourceDocName: ${item.sourceName}`);
      }
      if (item.sourceLink) {
        lines.push(`SourceDocLink: ${item.sourceLink}`);
      }
      lines.push(`Contents: ${item.text}`);
      lines.push("----");
    }
    lines.push(this.citationsPrompt);
    return `${lines.join("\n")}\n`;
  }

  protected override async provideAIContext(context: AIContextInvokingContext): Promise<AIContext> {
    if (this.searchTime === "onDemand") {
      const searchTool = createAIFunction({
        name: this.functionToolName,
        description: this.functionToolDescription,
        jsonSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Search query to retrieve relevant source documents.",
            },
          },
          required: ["query"],
        },
        execute: async (input, callCtx) => {
          const query = typeof input.query === "string" ? input.query : "";
          const hits = await this.searchAsync(query, { signal: callCtx.signal });
          return hits.length > 0 ? this.formatResults(hits) : "";
        },
      });
      return { tools: [searchTool] };
    }

    const state = this.sessionState.getOrInitializeState(context.session);
    const currentText = getMessagesText(context.aiContext.messages ?? []).trim();
    const queryParts = [...state.recentTexts, ...(currentText.length > 0 ? [currentText] : [])];
    const query = queryParts.join("\n").trim();

    if (query.length === 0) {
      return {};
    }

    const hits = await this.searchAsync(query, { signal: context.signal });
    if (hits.length === 0) {
      return {};
    }

    return {
      messages: [createTextMessage("user", this.formatResults(hits))],
    };
  }

  protected override async storeAIContext(context: AIContextInvokedContext): Promise<void> {
    if (this.recentMessageMemoryLimit <= 0 || !context.session) {
      return;
    }

    const state = this.sessionState.getOrInitializeState(context.session);
    const allTurnMessages: ChatMessage[] = [
      ...context.requestMessages,
      ...(context.responseMessages ?? []),
    ];

    const updated = [...state.recentTexts];
    for (const msg of allTurnMessages) {
      if (this.recentMessageRolesIncluded.has(msg.role)) {
        const text = getMessageText(msg).trim();
        if (text.length > 0) {
          updated.push(text);
        }
      }
    }

    const bounded =
      updated.length > this.recentMessageMemoryLimit
        ? updated.slice(updated.length - this.recentMessageMemoryLimit)
        : updated;

    this.sessionState.saveState(context.session, { recentTexts: bounded });
  }
}
