import {
  type AIContext,
  type AIContextInvokingContext,
  AIContextProvider,
  type AIContextProviderOptions,
  type AITool,
  createAIFunction,
  requireApproval,
} from "@rogerbarreto/agents-ai-abstractions";
import { AgentFileSkillsSource, type AgentFileSkillsSourceOptions } from "./file-skills.js";
import { escapeXmlText } from "./frontmatter.js";
import {
  AgentInMemorySkillsSource,
  type AgentSkill,
  type AgentSkillFilterPredicate,
  type AgentSkillsSource,
  AggregatingAgentSkillsSource,
  CachingAgentSkillsSource,
  type CachingAgentSkillsSourceOptions,
  DeduplicatingAgentSkillsSource,
  FilteringAgentSkillsSource,
} from "./models-and-sources.js";

export const LOAD_SKILL_TOOL_NAME = "load_skill";
export const READ_SKILL_RESOURCE_TOOL_NAME = "read_skill_resource";
export const RUN_SKILL_SCRIPT_TOOL_NAME = "run_skill_script";

export const DEFAULT_SKILLS_INSTRUCTION_PROMPT = [
  "You have access to specialized skills listed below:",
  "{skills}",
  "Follow progressive disclosure:",
  "1. Call `load_skill` with the exact skill name when a task matches its description.",
  "2. Follow the loaded skill instructions.",
  "3. Call `read_skill_resource` only for exact resource names listed in `<available_resources>`.",
  "4. Call `run_skill_script` only for exact script names listed in `<available_scripts>`.",
  "5. Load only the skills and resources needed for the current task.",
].join("\n");

export interface AgentSkillsProviderOptions extends AIContextProviderOptions {
  readonly skillsInstructionPrompt?: string;
  readonly includeDetailedErrors?: boolean;
  readonly disableLoadSkillApproval?: boolean;
  readonly disableReadSkillResourceApproval?: boolean;
  readonly disableRunSkillScriptApproval?: boolean;
}

export const ReadOnlySkillToolsAutoApprovalNames: ReadonlySet<string> = new Set([
  LOAD_SKILL_TOOL_NAME,
  READ_SKILL_RESOURCE_TOOL_NAME,
]);

export const AllSkillToolsAutoApprovalNames: ReadonlySet<string> = new Set([
  LOAD_SKILL_TOOL_NAME,
  READ_SKILL_RESOURCE_TOOL_NAME,
  RUN_SKILL_SCRIPT_TOOL_NAME,
]);

function renderAvailableSkillsXml(skills: readonly AgentSkill[]): string {
  const sorted = [...skills].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const items = sorted.map(
    (s) =>
      `  <skill name="${escapeXmlText(s.name)}" description="${escapeXmlText(s.description)}" />`,
  );
  return `<available_skills>\n${items.join("\n")}\n</available_skills>`;
}

/**
 * Progressive-disclosure `AIContextProvider` advertising `<available_skills>` in system
 * instructions and exposing `load_skill`, `read_skill_resource`, and `run_skill_script`
 * tools (requiring approval by default unless explicitly disabled), matching `.NET` `AgentSkillsProvider`.
 */
export class AgentSkillsProvider extends AIContextProvider implements AsyncDisposable {
  public readonly source: AgentSkillsSource;
  public readonly skillsInstructionPrompt: string;
  public readonly includeDetailedErrors: boolean;
  public readonly disableLoadSkillApproval: boolean;
  public readonly disableReadSkillResourceApproval: boolean;
  public readonly disableRunSkillScriptApproval: boolean;

  public constructor(source: AgentSkillsSource, options?: AgentSkillsProviderOptions) {
    super(options);
    const prompt = options?.skillsInstructionPrompt ?? DEFAULT_SKILLS_INSTRUCTION_PROMPT;
    if (!prompt.includes("{skills}")) {
      throw new RangeError(
        "Custom skillsInstructionPrompt must contain the '{skills}' placeholder.",
      );
    }

    this.source = source;
    this.skillsInstructionPrompt = prompt;
    this.includeDetailedErrors = options?.includeDetailedErrors ?? false;
    this.disableLoadSkillApproval = options?.disableLoadSkillApproval ?? false;
    this.disableReadSkillResourceApproval = options?.disableReadSkillResourceApproval ?? false;
    this.disableRunSkillScriptApproval = options?.disableRunSkillScriptApproval ?? false;
  }

  protected override async provideAIContext(context: AIContextInvokingContext): Promise<AIContext> {
    const skills = await this.source.getSkills({
      agent: context.agent,
      session: context.session,
      signal: context.signal,
    });

    if (skills.length === 0) {
      return {};
    }

    const skillsByName = new Map<string, AgentSkill>();
    for (const s of skills) {
      skillsByName.set(s.name, s);
    }

    const xml = renderAvailableSkillsXml(skills);
    const instructions = this.skillsInstructionPrompt.replace("{skills}", xml);

    const loadFn = createAIFunction({
      name: LOAD_SKILL_TOOL_NAME,
      description: "Loads the full instructions and available resources/scripts for a skill.",
      jsonSchema: {
        type: "object",
        properties: {
          skillName: { type: "string", description: "Exact name of the skill to load." },
        },
        required: ["skillName"],
      },
      execute: async (input) => {
        const skillName = typeof input.skillName === "string" ? input.skillName : "";
        const found = skillsByName.get(skillName);
        if (!found) {
          return `Skill '${skillName}' was not found.`;
        }
        return found.content;
      },
    });

    const readResFn = createAIFunction({
      name: READ_SKILL_RESOURCE_TOOL_NAME,
      description: "Reads a named resource file belonging to a skill.",
      jsonSchema: {
        type: "object",
        properties: {
          skillName: { type: "string", description: "Exact name of the skill." },
          resourceName: { type: "string", description: "Exact resource name listed by the skill." },
        },
        required: ["skillName", "resourceName"],
      },
      execute: async (input, callCtx) => {
        const skillName = typeof input.skillName === "string" ? input.skillName : "";
        const resourceName = typeof input.resourceName === "string" ? input.resourceName : "";
        const skill = skillsByName.get(skillName);
        if (!skill) {
          return `Skill '${skillName}' was not found.`;
        }
        const resource = skill.getResource(resourceName);
        if (!resource) {
          return `Resource '${resourceName}' was not found on skill '${skillName}'.`;
        }
        try {
          return await resource.read({ signal: callCtx.signal });
        } catch (error) {
          return this.includeDetailedErrors && error instanceof Error
            ? `Failed to read resource '${resourceName}': ${error.message}`
            : `Failed to read resource '${resourceName}'.`;
        }
      },
    });

    const runScriptFn = createAIFunction({
      name: RUN_SKILL_SCRIPT_TOOL_NAME,
      description: "Executes a named script belonging to a skill.",
      jsonSchema: {
        type: "object",
        properties: {
          skillName: { type: "string", description: "Exact name of the skill." },
          scriptName: { type: "string", description: "Exact script name listed by the skill." },
          arguments: { description: "Optional JSON arguments for the script." },
        },
        required: ["skillName", "scriptName"],
      },
      execute: async (input, callCtx) => {
        const skillName = typeof input.skillName === "string" ? input.skillName : "";
        const scriptName = typeof input.scriptName === "string" ? input.scriptName : "";
        const skill = skillsByName.get(skillName);
        if (!skill) {
          return `Skill '${skillName}' was not found.`;
        }
        const script = skill.getScript(scriptName);
        if (!script) {
          return `Script '${scriptName}' was not found on skill '${skillName}'.`;
        }
        try {
          return await script.run(input.arguments, { signal: callCtx.signal });
        } catch (error) {
          return this.includeDetailedErrors && error instanceof Error
            ? `Failed to execute script '${scriptName}': ${error.message}`
            : `Failed to execute script '${scriptName}'.`;
        }
      },
    });

    const tools: AITool[] = [
      this.disableLoadSkillApproval ? loadFn : requireApproval(loadFn),
      this.disableReadSkillResourceApproval ? readResFn : requireApproval(readResFn),
      this.disableRunSkillScriptApproval ? runScriptFn : requireApproval(runScriptFn),
    ];

    return { instructions, tools };
  }

  public async [Symbol.asyncDispose](): Promise<void> {
    await this.source[Symbol.asyncDispose]();
  }
}

/**
 * Fluent builder assembling `aggregate -> cache -> filter -> deduplicate` around skill
 * sources to construct an `AgentSkillsProvider`, matching `.NET` `AgentSkillsProviderBuilder`.
 */
export class AgentSkillsProviderBuilder {
  private readonly sources: AgentSkillsSource[] = [];
  private readonly filters: AgentSkillFilterPredicate[] = [];
  private cacheOptions?: CachingAgentSkillsSourceOptions;
  private cachingDisabled = false;
  private providerOptions?: AgentSkillsProviderOptions;

  public useSource(source: AgentSkillsSource): this {
    this.sources.push(source);
    return this;
  }

  public useSkills(skills: Iterable<AgentSkill>): this {
    return this.useSource(new AgentInMemorySkillsSource(skills));
  }

  public useFileSkills(rootDirectory: string, options: AgentFileSkillsSourceOptions): this {
    if (!options.scriptRunner) {
      throw new RangeError(
        "AgentSkillsProviderBuilder.useFileSkills requires a scriptRunner in options.",
      );
    }
    return this.useSource(new AgentFileSkillsSource(rootDirectory, options));
  }

  public useFilter(predicate: AgentSkillFilterPredicate): this {
    this.filters.push(predicate);
    return this;
  }

  public useCacheOptions(options: CachingAgentSkillsSourceOptions): this {
    this.cacheOptions = options;
    return this;
  }

  public disableCaching(): this {
    this.cachingDisabled = true;
    return this;
  }

  public useOptions(options: AgentSkillsProviderOptions): this {
    this.providerOptions = options;
    return this;
  }

  public build(): AgentSkillsProvider {
    let pipeline: AgentSkillsSource =
      this.sources.length === 1 && this.sources[0]
        ? this.sources[0]
        : new AggregatingAgentSkillsSource(this.sources);

    if (!this.cachingDisabled) {
      pipeline = new CachingAgentSkillsSource(pipeline, this.cacheOptions);
    }

    for (const filter of this.filters) {
      pipeline = new FilteringAgentSkillsSource(pipeline, filter);
    }

    pipeline = new DeduplicatingAgentSkillsSource(pipeline);
    return new AgentSkillsProvider(pipeline, this.providerOptions);
  }
}
