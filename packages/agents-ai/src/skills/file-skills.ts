import type { Dirent } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import type { JSONSchema7 } from "@ai-sdk/provider";
import { parseAgentSkillMarkdown } from "./frontmatter.js";
import {
  AgentSkill,
  type AgentSkillResource,
  type AgentSkillScript,
  AgentSkillsSource,
} from "./models-and-sources.js";

export const DEFAULT_SKILL_RESOURCE_EXTENSIONS = [
  ".md",
  ".json",
  ".yaml",
  ".yml",
  ".csv",
  ".xml",
  ".txt",
] as const;

export const DEFAULT_SKILL_SCRIPT_EXTENSIONS = [
  ".py",
  ".js",
  ".ts",
  ".sh",
  ".ps1",
  ".cs",
  ".csx",
] as const;

export const FILE_SKILL_SCRIPT_PARAMETERS_SCHEMA: JSONSchema7 = {
  type: "array",
  items: { type: "string" },
};

export type AgentFileSkillScriptRunner = (
  scriptFullPath: string,
  args: unknown,
  options?: { signal?: AbortSignal },
) => Promise<unknown>;

export interface AgentFileSkillFilterContext {
  readonly skillName: string;
  readonly relativePath: string;
}

export interface AgentFileSkillsSourceOptions {
  readonly allowedResourceExtensions?: readonly string[];
  readonly allowedScriptExtensions?: readonly string[];
  readonly searchDepth?: number;
  readonly scriptRunner?: AgentFileSkillScriptRunner;
  readonly resourceFilter?: (context: AgentFileSkillFilterContext) => boolean;
  readonly scriptFilter?: (context: AgentFileSkillFilterContext) => boolean;
}

function ensureTrailingSeparator(dirPath: string): string {
  return dirPath.endsWith(sep) ? dirPath : `${dirPath}${sep}`;
}

/**
 * Validates that `targetFull` resides inside `containerFull` (with trailing-separator guard
 * against sibling-prefix escapes) and that no path segment strictly below `trustedRootFull`
 * is a symbolic link, junction, or missing entry.
 */
export async function assertSafeContainedPath(
  trustedRootFull: string,
  containerFull: string,
  targetFull: string,
): Promise<void> {
  const resolvedRoot = resolve(trustedRootFull);
  const resolvedContainer = resolve(containerFull);
  const resolvedTarget = resolve(targetFull);

  const rootPrefix = ensureTrailingSeparator(resolvedRoot);
  const containerPrefix = ensureTrailingSeparator(resolvedContainer);

  if (resolvedTarget !== resolvedContainer && !resolvedTarget.startsWith(containerPrefix)) {
    throw new Error(`Path '${resolvedTarget}' escapes skill directory '${resolvedContainer}'.`);
  }
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(rootPrefix)) {
    throw new Error(`Path '${resolvedTarget}' escapes trusted skills root '${resolvedRoot}'.`);
  }

  const relFromRoot = relative(resolvedRoot, resolvedTarget);
  if (relFromRoot.startsWith("..")) {
    throw new Error(`Relative traversal detected for '${resolvedTarget}'.`);
  }

  const segments = relFromRoot.split(sep).filter(Boolean);
  let cursor = resolvedRoot;
  for (const segment of segments) {
    cursor = join(cursor, segment);
    const stats = await lstat(cursor);
    if (stats.isSymbolicLink()) {
      throw new Error(`Symbolic link or junction is not allowed inside skill path: '${cursor}'.`);
    }
  }
}

export class AgentFileSkill extends AgentSkill {
  public readonly directoryPath: string;

  public constructor(init: {
    directoryPath: string;
    frontmatter: AgentSkill["frontmatter"];
    body: string;
    resources: readonly AgentSkillResource[];
    scripts: readonly AgentSkillScript[];
  }) {
    super(init);
    this.directoryPath = init.directoryPath;
  }
}

/**
 * Discovers file-backed `SKILL.md` directories under a root path while enforcing strict
 * path containment, case-collision rejection, and pre-read/pre-run symlink re-validation
 * (matching `.NET` `AgentFileSkillsSource`).
 */
export class AgentFileSkillsSource extends AgentSkillsSource {
  public readonly rootDirectory: string;
  private readonly resourceExts: ReadonlySet<string>;
  private readonly scriptExts: ReadonlySet<string>;
  private readonly maxResourceDepth: number;
  private readonly scriptRunner?: AgentFileSkillScriptRunner;
  private readonly resourceFilter?: (context: AgentFileSkillFilterContext) => boolean;
  private readonly scriptFilter?: (context: AgentFileSkillFilterContext) => boolean;

  public constructor(rootDirectory: string, options?: AgentFileSkillsSourceOptions) {
    super();
    this.rootDirectory = resolve(rootDirectory);
    this.resourceExts = new Set(
      (options?.allowedResourceExtensions ?? DEFAULT_SKILL_RESOURCE_EXTENSIONS).map((e) =>
        e.toLowerCase(),
      ),
    );
    this.scriptExts = new Set(
      (options?.allowedScriptExtensions ?? DEFAULT_SKILL_SCRIPT_EXTENSIONS).map((e) =>
        e.toLowerCase(),
      ),
    );
    this.maxResourceDepth = Math.max(1, options?.searchDepth ?? 2);
    this.scriptRunner = options?.scriptRunner;
    this.resourceFilter = options?.resourceFilter;
    this.scriptFilter = options?.scriptFilter;
  }

  private async collectSkillDirectories(
    currentDir: string,
    depth: number,
    discovered: string[],
  ): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    const hasSkillMd = entries.some(
      (e) => e.isFile() && !e.isSymbolicLink() && e.name === "SKILL.md",
    );
    if (hasSkillMd && currentDir !== this.rootDirectory) {
      discovered.push(currentDir);
      return;
    }

    if (depth >= 2) {
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) {
        continue;
      }
      await this.collectSkillDirectories(join(currentDir, entry.name), depth + 1, discovered);
    }
  }

  private async collectNestedFiles(
    skillDir: string,
    currentDir: string,
    depth: number,
    files: string[],
  ): Promise<void> {
    if (depth > this.maxResourceDepth) {
      return;
    }
    let entries: Dirent[];
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = join(currentDir, entry.name);
      if (entry.isFile()) {
        if (currentDir === skillDir && entry.name === "SKILL.md") {
          continue;
        }
        files.push(fullPath);
      } else if (entry.isDirectory() && depth < this.maxResourceDepth) {
        await this.collectNestedFiles(skillDir, fullPath, depth + 1, files);
      }
    }
  }

  private async loadSingleSkill(skillDir: string): Promise<AgentFileSkill | undefined> {
    await assertSafeContainedPath(this.rootDirectory, this.rootDirectory, skillDir);
    const skillMdPath = join(skillDir, "SKILL.md");
    await assertSafeContainedPath(this.rootDirectory, skillDir, skillMdPath);

    const markdown = await readFile(skillMdPath, "utf8");
    const { frontmatter, body } = parseAgentSkillMarkdown(markdown);

    // Enforce exact case-sensitive match between frontmatter name and skill folder name.
    const folderName = basename(skillDir);
    if (frontmatter.name !== folderName) {
      return undefined;
    }

    const nestedFiles: string[] = [];
    await this.collectNestedFiles(skillDir, skillDir, 1, nestedFiles);

    const resources: AgentSkillResource[] = [];
    const scripts: AgentSkillScript[] = [];
    const seenResourceLower = new Set<string>();
    const seenScriptLower = new Set<string>();
    const trustedRoot = this.rootDirectory;
    const runner = this.scriptRunner;

    for (const filePath of nestedFiles) {
      const relPosix = relative(skillDir, filePath).split(sep).join("/");
      const ext = extname(filePath).toLowerCase();

      if (this.resourceExts.has(ext)) {
        if (
          this.resourceFilter &&
          !this.resourceFilter({ skillName: frontmatter.name, relativePath: relPosix })
        ) {
          continue;
        }
        const lowerRel = relPosix.toLowerCase();
        if (seenResourceLower.has(lowerRel)) {
          // Reject skill when two resources differ only by case.
          return undefined;
        }
        seenResourceLower.add(lowerRel);
        resources.push({
          name: relPosix,
          async read(opts) {
            opts?.signal?.throwIfAborted();
            // Re-validate containment and symlink absence right before opening the file.
            await assertSafeContainedPath(trustedRoot, skillDir, filePath);
            return await readFile(filePath, "utf8");
          },
        });
      } else if (this.scriptExts.has(ext)) {
        if (
          this.scriptFilter &&
          !this.scriptFilter({ skillName: frontmatter.name, relativePath: relPosix })
        ) {
          continue;
        }
        const lowerRel = relPosix.toLowerCase();
        if (seenScriptLower.has(lowerRel)) {
          return undefined;
        }
        seenScriptLower.add(lowerRel);
        scripts.push({
          name: relPosix,
          parametersSchema: FILE_SKILL_SCRIPT_PARAMETERS_SCHEMA,
          async run(args, opts) {
            opts?.signal?.throwIfAborted();
            if (!runner) {
              throw new Error(
                `No scriptRunner configured to execute file skill script '${relPosix}'.`,
              );
            }
            // Re-validate containment and symlink absence right before invoking the external runner.
            await assertSafeContainedPath(trustedRoot, skillDir, filePath);
            return await runner(filePath, args, opts);
          },
        });
      }
    }

    return new AgentFileSkill({
      directoryPath: skillDir,
      frontmatter,
      body,
      resources,
      scripts,
    });
  }

  public override async getSkills(): Promise<readonly AgentSkill[]> {
    const dirs: string[] = [];
    await this.collectSkillDirectories(this.rootDirectory, 0, dirs);

    const loaded: AgentSkill[] = [];
    for (const dir of dirs) {
      try {
        const skill = await this.loadSingleSkill(dir);
        if (skill) {
          loaded.push(skill);
        }
      } catch {
        // Fail closed on malformed or unsafe skill directories while keeping valid sibling skills.
      }
    }
    return loaded;
  }
}
