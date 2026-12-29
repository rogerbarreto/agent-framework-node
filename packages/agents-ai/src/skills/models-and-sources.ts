import type { JSONSchema7 } from "@ai-sdk/provider";
import type { AgentSession, AIAgent, AIFunction } from "@rogerbarreto/agents-ai-abstractions";
import {
  AgentSkillFrontmatter,
  type AgentSkillFrontmatterInit,
  escapeXmlText,
} from "./frontmatter.js";

export interface AgentSkillResource {
  readonly name: string;
  readonly description?: string;
  read(options?: { signal?: AbortSignal }): Promise<string>;
}

export interface AgentSkillScript {
  readonly name: string;
  readonly description?: string;
  readonly parametersSchema?: JSONSchema7;
  run(args: unknown, options?: { signal?: AbortSignal }): Promise<unknown>;
}

export function formatSkillCatalogSection(
  resources: readonly AgentSkillResource[],
  scripts: readonly AgentSkillScript[],
): string {
  const parts: string[] = [];

  if (resources.length === 0) {
    parts.push("<available_resources />");
  } else {
    const items = resources.map(
      (r) =>
        `  <resource name="${escapeXmlText(r.name)}"${r.description ? ` description="${escapeXmlText(r.description)}"` : ""} />`,
    );
    parts.push(`<available_resources>\n${items.join("\n")}\n</available_resources>`);
  }

  if (scripts.length === 0) {
    parts.push("<available_scripts />");
  } else {
    const items = scripts.map((s) => {
      const schemaAttr = s.parametersSchema
        ? ` parametersSchema='${JSON.stringify(s.parametersSchema)}'`
        : "";
      return `  <script name="${escapeXmlText(s.name)}"${s.description ? ` description="${escapeXmlText(s.description)}"` : ""}${schemaAttr} />`;
    });
    parts.push(`<available_scripts>\n${items.join("\n")}\n</available_scripts>`);
  }

  return parts.join("\n");
}

/**
 * Represents a discoverable, progressively loaded Agent Skill with instructions,
 * named resources, and executable scripts (matching `.NET` `AgentSkill`).
 */
export class AgentSkill {
  public readonly frontmatter: AgentSkillFrontmatter;
  private readonly bodyContent: string;
  public readonly resources: readonly AgentSkillResource[];
  public readonly scripts: readonly AgentSkillScript[];

  public constructor(init: {
    frontmatter: AgentSkillFrontmatter;
    body: string;
    resources?: readonly AgentSkillResource[];
    scripts?: readonly AgentSkillScript[];
  }) {
    this.frontmatter = init.frontmatter;
    this.bodyContent = init.body;
    this.resources = init.resources ? [...init.resources] : [];
    this.scripts = init.scripts ? [...init.scripts] : [];
  }

  public get name(): string {
    return this.frontmatter.name;
  }

  public get description(): string {
    return this.frontmatter.description;
  }

  public get content(): string {
    const catalog = formatSkillCatalogSection(this.resources, this.scripts);
    return this.bodyContent.length > 0 ? `${this.bodyContent}\n\n${catalog}` : catalog;
  }

  public getResource(name: string): AgentSkillResource | undefined {
    return this.resources.find((r) => r.name === name);
  }

  public getScript(name: string): AgentSkillScript | undefined {
    return this.scripts.find((s) => s.name === name);
  }
}

/**
 * Code-defined programmatic skill supporting inline text/delegate resources and `AIFunction`
 * scripts, caching its assembled content after first access (matching `.NET` `AgentInlineSkill`).
 */
export class AgentInlineSkill extends AgentSkill {
  private cachedContent?: string;

  public constructor(init: {
    frontmatter: AgentSkillFrontmatter | AgentSkillFrontmatterInit;
    instructions: string;
    resources?: readonly (
      | AgentSkillResource
      | {
          readonly name: string;
          readonly description?: string;
          readonly content: string | (() => string | Promise<string>);
        }
    )[];
    scripts?: readonly (AgentSkillScript | AIFunction<unknown, unknown>)[];
  }) {
    const resolvedFrontmatter =
      init.frontmatter instanceof AgentSkillFrontmatter
        ? init.frontmatter
        : new AgentSkillFrontmatter(init.frontmatter);

    const normalizedResources: AgentSkillResource[] = (init.resources ?? []).map((res) => {
      if ("read" in res) {
        return res;
      }
      return {
        name: res.name,
        description: res.description,
        async read() {
          return typeof res.content === "function" ? await res.content() : res.content;
        },
      };
    });

    const normalizedScripts: AgentSkillScript[] = (init.scripts ?? []).map((scr) => {
      if ("run" in scr) {
        return scr;
      }
      return {
        name: scr.name,
        description: scr.description,
        parametersSchema: scr.jsonSchema,
        async run(args, opts) {
          return await scr.invoke(args, { signal: opts?.signal });
        },
      };
    });

    super({
      frontmatter: resolvedFrontmatter,
      body: init.instructions,
      resources: normalizedResources,
      scripts: normalizedScripts,
    });
  }

  public override get content(): string {
    if (this.cachedContent === undefined) {
      this.cachedContent = super.content;
    }
    return this.cachedContent;
  }
}

export interface AgentSkillsSourceContext {
  readonly agent: AIAgent;
  readonly session?: AgentSession;
  readonly signal?: AbortSignal;
}

export abstract class AgentSkillsSource implements AsyncDisposable {
  public abstract getSkills(context: AgentSkillsSourceContext): Promise<readonly AgentSkill[]>;

  public async [Symbol.asyncDispose](): Promise<void> {}
}

export class AgentInMemorySkillsSource extends AgentSkillsSource {
  private readonly snapshot: readonly AgentSkill[];

  public constructor(skills: Iterable<AgentSkill>) {
    super();
    this.snapshot = Object.freeze([...skills]);
  }

  public override async getSkills(): Promise<readonly AgentSkill[]> {
    return this.snapshot;
  }
}

export class AggregatingAgentSkillsSource extends AgentSkillsSource {
  private readonly sources: readonly AgentSkillsSource[];

  public constructor(sources: Iterable<AgentSkillsSource>) {
    super();
    this.sources = [...sources];
  }

  public override async getSkills(
    context: AgentSkillsSourceContext,
  ): Promise<readonly AgentSkill[]> {
    const combined: AgentSkill[] = [];
    for (const source of this.sources) {
      combined.push(...(await source.getSkills(context)));
    }
    return combined;
  }

  public override async [Symbol.asyncDispose](): Promise<void> {
    for (const source of this.sources) {
      await source[Symbol.asyncDispose]();
    }
  }
}

export abstract class DelegatingAgentSkillsSource extends AgentSkillsSource {
  protected readonly innerSource: AgentSkillsSource;

  protected constructor(innerSource: AgentSkillsSource) {
    super();
    this.innerSource = innerSource;
  }

  public override getSkills(context: AgentSkillsSourceContext): Promise<readonly AgentSkill[]> {
    return this.innerSource.getSkills(context);
  }

  public override async [Symbol.asyncDispose](): Promise<void> {
    await this.innerSource[Symbol.asyncDispose]();
  }
}

export interface CachingAgentSkillsSourceOptions {
  readonly cacheIsolationKeySelector?: (context: AgentSkillsSourceContext) => string;
  readonly refreshIntervalMs?: number;
}

interface SkillCacheEntry {
  readonly promise: Promise<readonly AgentSkill[]>;
  readonly expiresAt: number;
}

export class CachingAgentSkillsSource extends DelegatingAgentSkillsSource {
  private readonly keySelector: (context: AgentSkillsSourceContext) => string;
  private readonly refreshIntervalMs: number;
  private readonly cache = new Map<string, SkillCacheEntry>();

  public constructor(innerSource: AgentSkillsSource, options?: CachingAgentSkillsSourceOptions) {
    super(innerSource);
    this.keySelector = options?.cacheIsolationKeySelector ?? (() => "__default__");
    this.refreshIntervalMs = options?.refreshIntervalMs ?? Number.POSITIVE_INFINITY;
  }

  public invalidate(isolationKey?: string): void {
    if (isolationKey !== undefined) {
      this.cache.delete(isolationKey);
    } else {
      this.cache.clear();
    }
  }

  public override async getSkills(
    context: AgentSkillsSourceContext,
  ): Promise<readonly AgentSkill[]> {
    const key = this.keySelector(context);
    const now = Date.now();
    const existing = this.cache.get(key);
    if (existing && now < existing.expiresAt) {
      return await existing.promise;
    }

    const fetchPromise = this.innerSource.getSkills(context).catch((err) => {
      // Evict failed or cancelled lookups so subsequent calls retry cleanly.
      this.cache.delete(key);
      throw err;
    });

    this.cache.set(key, {
      promise: fetchPromise,
      expiresAt: now + this.refreshIntervalMs,
    });
    return await fetchPromise;
  }
}

export type AgentSkillFilterPredicate = (
  skill: AgentSkill,
  context: AgentSkillsSourceContext,
) => boolean | Promise<boolean>;

export class FilteringAgentSkillsSource extends DelegatingAgentSkillsSource {
  private readonly predicate: AgentSkillFilterPredicate;

  public constructor(innerSource: AgentSkillsSource, predicate: AgentSkillFilterPredicate) {
    super(innerSource);
    this.predicate = predicate;
  }

  public override async getSkills(
    context: AgentSkillsSourceContext,
  ): Promise<readonly AgentSkill[]> {
    const skills = await super.getSkills(context);
    const kept: AgentSkill[] = [];
    for (const skill of skills) {
      if (await this.predicate(skill, context)) {
        kept.push(skill);
      }
    }
    return kept;
  }
}

/**
 * Deduplicates skills case-insensitively by `frontmatter.name`, keeping the first occurrence
 * in registration order (matching `.NET` `DeduplicatingAgentSkillsSource`).
 */
export class DeduplicatingAgentSkillsSource extends DelegatingAgentSkillsSource {
  public constructor(innerSource: AgentSkillsSource) {
    super(innerSource);
  }

  public override async getSkills(
    context: AgentSkillsSourceContext,
  ): Promise<readonly AgentSkill[]> {
    const skills = await super.getSkills(context);
    const seen = new Set<string>();
    const unique: AgentSkill[] = [];

    for (const skill of skills) {
      const lower = skill.name.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        unique.push(skill);
      }
    }
    return unique;
  }
}
