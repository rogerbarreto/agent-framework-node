export const SKILL_NAME_REGEX = /^[a-z0-9]([a-z0-9]*-[a-z0-9])*[a-z0-9]*$/;
export const MAX_SKILL_NAME_LENGTH = 64;
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024;
export const MAX_SKILL_COMPATIBILITY_LENGTH = 500;

export interface AgentSkillFrontmatterInit {
  readonly name: string;
  readonly description: string;
  readonly license?: string;
  readonly compatibility?: string;
  readonly allowedTools?: readonly string[];
  readonly metadata?: Readonly<Record<string, string>>;
}

/**
 * Validated `SKILL.md` frontmatter metadata matching `.NET` `AgentSkillFrontmatter`.
 */
export class AgentSkillFrontmatter {
  public readonly name: string;
  public readonly description: string;
  public readonly license?: string;
  public readonly compatibility?: string;
  public readonly allowedTools: readonly string[];
  public readonly metadata: Readonly<Record<string, string>>;

  public constructor(init: AgentSkillFrontmatterInit) {
    const trimmedName = init.name.trim();
    if (
      trimmedName.length === 0 ||
      trimmedName.length > MAX_SKILL_NAME_LENGTH ||
      !SKILL_NAME_REGEX.test(trimmedName)
    ) {
      throw new RangeError(
        `Invalid skill name '${init.name}'. Must match ${SKILL_NAME_REGEX.source} and be at most ${MAX_SKILL_NAME_LENGTH} characters.`,
      );
    }

    const trimmedDesc = init.description.trim();
    if (trimmedDesc.length === 0 || trimmedDesc.length > MAX_SKILL_DESCRIPTION_LENGTH) {
      throw new RangeError(
        `Skill description must be non-empty and at most ${MAX_SKILL_DESCRIPTION_LENGTH} characters.`,
      );
    }

    if (
      init.compatibility !== undefined &&
      init.compatibility.length > MAX_SKILL_COMPATIBILITY_LENGTH
    ) {
      throw new RangeError(
        `Skill compatibility must be at most ${MAX_SKILL_COMPATIBILITY_LENGTH} characters.`,
      );
    }

    this.name = trimmedName;
    this.description = trimmedDesc;
    this.license = init.license;
    this.compatibility = init.compatibility;
    this.allowedTools = init.allowedTools
      ? Object.freeze([...init.allowedTools])
      : Object.freeze([]);

    const normalizedMeta: Record<string, string> = {};
    const seenLower = new Set<string>();
    if (init.metadata) {
      for (const [k, v] of Object.entries(init.metadata)) {
        const lower = k.toLowerCase();
        if (!seenLower.has(lower)) {
          seenLower.add(lower);
          normalizedMeta[k] = v;
        }
      }
    }
    this.metadata = Object.freeze(normalizedMeta);
  }
}

const RECOGNIZED_KEYS = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "allowed-tools",
  "metadata",
]);

function unquoteYamlString(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parses YAML frontmatter at the top of a `SKILL.md` document (supporting UTF-8 BOM,
 * quoted keys/values, literal/folded block scalars, and `metadata` maps) and validates
 * it into an `AgentSkillFrontmatter` instance.
 */
export function parseAgentSkillMarkdown(markdown: string): {
  readonly frontmatter: AgentSkillFrontmatter;
  readonly body: string;
} {
  const withoutBom = markdown.startsWith("\uFEFF") ? markdown.slice(1) : markdown;
  const lines = withoutBom.split(/\r?\n/);

  if (lines[0]?.trim() !== "---") {
    throw new SyntaxError("SKILL.md must begin with a '---' YAML frontmatter delimiter.");
  }

  let closingLine = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === "---") {
      closingLine = i;
      break;
    }
  }
  if (closingLine === -1) {
    throw new SyntaxError("SKILL.md YAML frontmatter is missing a closing '---' delimiter.");
  }

  const seenRecognized = new Set<string>();
  const scalars = new Map<string, string>();
  const metadata: Record<string, string> = {};
  const seenMetaLower = new Set<string>();

  let idx = 1;
  while (idx < closingLine) {
    const rawLine = lines[idx] ?? "";
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      idx++;
      continue;
    }

    const colonPos = rawLine.indexOf(":");
    if (colonPos <= 0 || rawLine.startsWith(" ") || rawLine.startsWith("\t")) {
      throw new SyntaxError(`Invalid frontmatter line: '${rawLine}'.`);
    }

    const rawKey = unquoteYamlString(rawLine.slice(0, colonPos));
    const lowerKey = rawKey.toLowerCase();
    if (RECOGNIZED_KEYS.has(lowerKey) && rawKey !== lowerKey) {
      throw new SyntaxError(`Recognized frontmatter key '${rawKey}' must be lowercase.`);
    }
    if (RECOGNIZED_KEYS.has(rawKey)) {
      if (seenRecognized.has(rawKey)) {
        throw new SyntaxError(`Duplicate recognized frontmatter field '${rawKey}'.`);
      }
      seenRecognized.add(rawKey);
    }

    const rest = rawLine.slice(colonPos + 1).trim();

    if (rawKey === "metadata") {
      idx++;
      while (idx < closingLine) {
        const sub = lines[idx] ?? "";
        if (sub.trim().length === 0 || sub.trim().startsWith("#")) {
          idx++;
          continue;
        }
        if (!sub.startsWith(" ") && !sub.startsWith("\t")) {
          break;
        }
        const subColon = sub.indexOf(":");
        if (subColon > 0) {
          const mk = unquoteYamlString(sub.slice(0, subColon));
          const mv = unquoteYamlString(sub.slice(subColon + 1));
          const mkLower = mk.toLowerCase();
          if (!seenMetaLower.has(mkLower)) {
            seenMetaLower.add(mkLower);
            metadata[mk] = mv;
          }
        }
        idx++;
      }
      continue;
    }

    // Handle YAML block scalars: |, |-, |+, >, >-, >+
    if (/^[|>][-+]?$/.test(rest)) {
      const folded = rest.startsWith(">");
      const chomp = rest.endsWith("-") ? "strip" : rest.endsWith("+") ? "keep" : "clip";
      idx++;
      const blockLines: string[] = [];
      let baseIndent = -1;

      while (idx < closingLine) {
        const bLine = lines[idx] ?? "";
        if (bLine.trim().length === 0) {
          blockLines.push("");
          idx++;
          continue;
        }
        const indentMatch = /^([ \t]+)/.exec(bLine);
        if (!indentMatch) {
          break;
        }
        const indentLen = indentMatch[1]?.length ?? 0;
        if (baseIndent === -1) {
          baseIndent = indentLen;
        }
        blockLines.push(bLine.slice(Math.min(indentLen, baseIndent)));
        idx++;
      }

      let joined = folded
        ? blockLines.join(" ").replace(/\s+/g, " ").trim()
        : blockLines.join("\n");
      if (chomp === "strip") {
        joined = joined.replace(/\n+$/, "");
      } else if (chomp === "clip" && joined.length > 0 && !joined.endsWith("\n")) {
        joined = `${joined}\n`;
      }
      scalars.set(rawKey, joined);
      continue;
    }

    scalars.set(rawKey, unquoteYamlString(rest));
    idx++;
  }

  const name = scalars.get("name");
  const description = scalars.get("description");
  if (name === undefined) {
    throw new SyntaxError("SKILL.md frontmatter is missing required 'name' field.");
  }
  if (description === undefined) {
    throw new SyntaxError("SKILL.md frontmatter is missing required 'description' field.");
  }

  const allowedToolsRaw = scalars.get("allowed-tools");
  const allowedTools = allowedToolsRaw ? allowedToolsRaw.split(/\s+/).filter(Boolean) : undefined;

  const frontmatter = new AgentSkillFrontmatter({
    name,
    description,
    license: scalars.get("license"),
    compatibility: scalars.get("compatibility"),
    allowedTools,
    metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
  });

  const body = lines
    .slice(closingLine + 1)
    .join("\n")
    .trim();
  return { frontmatter, body };
}

export function escapeXmlText(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
