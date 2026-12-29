import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AgentFileSkillsSource,
  AgentInlineSkill,
  AgentInMemorySkillsSource,
  AgentSkillFrontmatter,
  AgentSkillsProvider,
  AgentSkillsProviderBuilder,
  AllSkillToolsAutoApprovalNames,
  assertSafeContainedPath,
  CachingAgentSkillsSource,
  ChatClientAgent,
  ConversationSplitters,
  createAIFunction,
  createTextMessage,
  EvalChecks,
  EvalItem,
  evaluateAgent,
  FunctionEvaluator,
  functionCallContent,
  isAIFunction,
  isApprovalRequiredAIFunction,
  LOAD_SKILL_TOOL_NAME,
  LocalEvaluator,
  parseAgentSkillMarkdown,
  READ_SKILL_RESOURCE_TOOL_NAME,
  ReadOnlySkillToolsAutoApprovalNames,
  RUN_SKILL_SCRIPT_TOOL_NAME,
} from "../../src/index.js";

const noopClient = {
  async getResponse() {
    return { messages: [createTextMessage("assistant", "Paris is the capital of France.")] };
  },
  async *getStreamingResponse() {
    yield* [];
  },
  getService: () => undefined,
};

describe("Step 2.5 & Step 2.6: Agent Skills and Local Evaluation", () => {
  it("parses and validates SKILL.md frontmatter including BOM, block scalars, and naming rules", () => {
    // Arrange
    const raw = `\uFEFF---
name: release-notes
description: |-
  Generates clean release notes
  across packages.
license: MIT
compatibility: Node 22+
allowed-tools: load_skill read_skill_resource
metadata:
  owner: team-a
  OWNER: duplicate-ignored
unknown-future-field: allowed
---
# Release Notes Skill
Follow these steps.`;

    // Act
    const parsed = parseAgentSkillMarkdown(raw);

    // Assert
    expect(parsed.frontmatter.name).toBe("release-notes");
    expect(parsed.frontmatter.description).toBe("Generates clean release notes\nacross packages.");
    expect(parsed.frontmatter.allowedTools).toEqual(["load_skill", "read_skill_resource"]);
    expect(parsed.frontmatter.metadata).toEqual({ owner: "team-a" });
    expect(parsed.body).toContain("# Release Notes Skill");

    expect(() => new AgentSkillFrontmatter({ name: "Invalid_Upper", description: "ok" })).toThrow(
      RangeError,
    );
    expect(() => new AgentSkillFrontmatter({ name: "-leading-dash", description: "ok" })).toThrow(
      RangeError,
    );
    expect(() => parseAgentSkillMarkdown("no frontmatter")).toThrow(SyntaxError);
    expect(() => parseAgentSkillMarkdown("---\nName: bad-case\ndescription: x\n---\nbody")).toThrow(
      SyntaxError,
    );
    expect(() =>
      parseAgentSkillMarkdown("---\nname: a\nname: b\ndescription: x\n---\nbody"),
    ).toThrow(SyntaxError);

    // Folded '>' scalar, '|' clip scalar, comments, quoted keys, and max-length checks
    const folded = parseAgentSkillMarkdown(`---
"name": 'folded-skill'
# comment line
description: >
  Line one
  line two
compatibility: |
  Node 22
---
Body`);
    expect(folded.frontmatter.name).toBe("folded-skill");
    expect(folded.frontmatter.description).toBe("Line one line two");
    expect(folded.frontmatter.compatibility).toBe("Node 22\n");
    expect(
      () =>
        new AgentSkillFrontmatter({
          name: "valid",
          description: "ok",
          compatibility: "x".repeat(501),
        }),
    ).toThrow(RangeError);
  });

  it("discovers file skills, enforces symlink/sibling-prefix path containment, and executes progressive disclosure tools", async () => {
    // Arrange temp directory with valid skill, mismatched-name skill, and outside secret file
    const tempBase = await mkdtemp(join(tmpdir(), "af-skills-test-"));
    try {
      const rootDir = join(tempBase, "skills");
      const outsideSecret = join(tempBase, "skills-evil", "secret.txt");
      const validDir = join(rootDir, "code-audit");
      const mismatchDir = join(rootDir, "wrong-folder");

      await mkdir(join(tempBase, "skills-evil"), { recursive: true });
      await mkdir(join(validDir, "refs"), { recursive: true });
      await mkdir(mismatchDir, { recursive: true });

      await writeFile(outsideSecret, "TOP_SECRET", "utf8");
      await writeFile(
        join(validDir, "SKILL.md"),
        "---\nname: code-audit\ndescription: Audits <code & types>\n---\nAudit body.",
        "utf8",
      );
      await writeFile(join(validDir, "refs", "checklist.md"), "1. Check types", "utf8");
      await writeFile(join(validDir, "verify.js"), "console.log('ok')", "utf8");
      await writeFile(
        join(mismatchDir, "SKILL.md"),
        "---\nname: different-name\ndescription: Mismatch\n---\nIgnored.",
        "utf8",
      );

      // Verify sibling-prefix escape (`skills` vs `skills-evil`) is blocked!
      await expect(assertSafeContainedPath(rootDir, rootDir, outsideSecret)).rejects.toThrow(
        /escapes/,
      );

      // Verify junction / symlink inside skill folder is rejected on platforms permitting creation
      const linkPath = join(validDir, "refs", "evil-link.md");
      let symlinkCreated = false;
      try {
        await symlink(outsideSecret, linkPath, "file");
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode may disallow file symlinks; directory junction fallback:
        try {
          await symlink(join(tempBase, "skills-evil"), join(validDir, "evil-dir"), "junction");
          symlinkCreated = true;
        } catch {
          symlinkCreated = false;
        }
      }
      if (symlinkCreated) {
        const checkTarget = join(validDir, "evil-dir");
        await expect(
          assertSafeContainedPath(rootDir, validDir, linkPath).catch(() =>
            assertSafeContainedPath(rootDir, validDir, checkTarget),
          ),
        ).rejects.toThrow();
      }

      const inlineDuplicate = new AgentInlineSkill({
        frontmatter: { name: "code-audit", description: "Should be deduplicated" },
        instructions: "Duplicate",
      });
      const inlineExtra = new AgentInlineSkill({
        frontmatter: { name: "alpha-helper", description: "First alphabetically" },
        instructions: "Inline instructions.",
        resources: [{ name: "guide.txt", content: () => "Dynamic guide" }],
        scripts: [
          createAIFunction({
            name: "compute",
            execute: () => ({ status: "computed" }),
          }),
        ],
      });

      const scriptCalls: Array<{ path: string; args: unknown }> = [];
      const builder = new AgentSkillsProviderBuilder()
        .useFileSkills(rootDir, {
          scriptRunner: async (scriptFullPath, args) => {
            scriptCalls.push({ path: scriptFullPath, args });
            return "script-ran";
          },
        })
        .useSkills([inlineDuplicate, inlineExtra])
        .useFilter((s) => s.name !== "blocked")
        .useCacheOptions({ refreshIntervalMs: 60_000 })
        .useOptions({
          disableLoadSkillApproval: true,
          disableReadSkillResourceApproval: true,
          disableRunSkillScriptApproval: true,
        });

      const provider = builder.build();
      const agent = new ChatClientAgent(noopClient);
      const session = await agent.createSession();

      // Act
      const ctx = await provider.invoking({
        agent,
        session,
        aiContext: {},
      });

      const findTool = (name: string) =>
        ctx.tools?.find((t) => t.name === name && isAIFunction(t)) as
          | ReturnType<typeof createAIFunction>
          | undefined;

      const loadedAudit = await findTool(LOAD_SKILL_TOOL_NAME)?.invoke({
        skillName: "code-audit",
      });
      const readChecklist = await findTool(READ_SKILL_RESOURCE_TOOL_NAME)?.invoke({
        skillName: "code-audit",
        resourceName: "refs/checklist.md",
      });
      const readInline = await findTool(READ_SKILL_RESOURCE_TOOL_NAME)?.invoke({
        skillName: "alpha-helper",
        resourceName: "guide.txt",
      });
      const ranFileScript = await findTool(RUN_SKILL_SCRIPT_TOOL_NAME)?.invoke({
        skillName: "code-audit",
        scriptName: "verify.js",
        arguments: ["--strict"],
      });
      const ranInlineScript = await findTool(RUN_SKILL_SCRIPT_TOOL_NAME)?.invoke({
        skillName: "alpha-helper",
        scriptName: "compute",
        arguments: {},
      });

      // Verify missing skill / resource / script and error masking vs includeDetailedErrors
      expect(await findTool(LOAD_SKILL_TOOL_NAME)?.invoke({ skillName: "missing" })).toContain(
        "not found",
      );
      expect(
        await findTool(READ_SKILL_RESOURCE_TOOL_NAME)?.invoke({
          skillName: "missing",
          resourceName: "x",
        }),
      ).toContain("not found");
      expect(
        await findTool(READ_SKILL_RESOURCE_TOOL_NAME)?.invoke({
          skillName: "alpha-helper",
          resourceName: "missing.txt",
        }),
      ).toContain("not found");
      expect(
        await findTool(RUN_SKILL_SCRIPT_TOOL_NAME)?.invoke({
          skillName: "missing",
          scriptName: "x",
        }),
      ).toContain("not found");
      expect(
        await findTool(RUN_SKILL_SCRIPT_TOOL_NAME)?.invoke({
          skillName: "alpha-helper",
          scriptName: "missing_scr",
        }),
      ).toContain("not found");

      const failingInline = new AgentInlineSkill({
        frontmatter: { name: "failing-skill", description: "Throws on read/run" },
        instructions: "",
        resources: [
          {
            name: "boom.txt",
            content: () => {
              throw new Error("Disk read secret failure");
            },
          },
        ],
        scripts: [
          createAIFunction({
            name: "boom_scr",
            execute: () => {
              throw new Error("Script secret failure");
            },
          }),
        ],
      });

      const maskedProvider = new AgentSkillsProviderBuilder()
        .useSkills([failingInline])
        .disableCaching()
        .useOptions({
          disableLoadSkillApproval: true,
          disableReadSkillResourceApproval: true,
          disableRunSkillScriptApproval: true,
          includeDetailedErrors: false,
        })
        .build();
      const detailedProvider = new AgentSkillsProvider(
        new CachingAgentSkillsSource(new AgentInMemorySkillsSource([failingInline])),
        {
          disableLoadSkillApproval: true,
          disableReadSkillResourceApproval: true,
          disableRunSkillScriptApproval: true,
          includeDetailedErrors: true,
        },
      );

      const maskedCtx = await maskedProvider.invoking({ agent, session, aiContext: {} });
      const detailedCtx = await detailedProvider.invoking({ agent, session, aiContext: {} });
      const maskedRead = maskedCtx.tools?.find((t) => t.name === READ_SKILL_RESOURCE_TOOL_NAME);
      const detailedRead = detailedCtx.tools?.find((t) => t.name === READ_SKILL_RESOURCE_TOOL_NAME);
      const maskedRun = maskedCtx.tools?.find((t) => t.name === RUN_SKILL_SCRIPT_TOOL_NAME);
      const detailedRun = detailedCtx.tools?.find((t) => t.name === RUN_SKILL_SCRIPT_TOOL_NAME);

      if (maskedRead && isAIFunction(maskedRead) && detailedRead && isAIFunction(detailedRead)) {
        expect(
          await maskedRead.invoke({ skillName: "failing-skill", resourceName: "boom.txt" }),
        ).not.toContain("Disk read secret failure");
        expect(
          await detailedRead.invoke({ skillName: "failing-skill", resourceName: "boom.txt" }),
        ).toContain("Disk read secret failure");
      }
      if (maskedRun && isAIFunction(maskedRun) && detailedRun && isAIFunction(detailedRun)) {
        expect(
          await maskedRun.invoke({ skillName: "failing-skill", scriptName: "boom_scr" }),
        ).not.toContain("Script secret failure");
        expect(
          await detailedRun.invoke({ skillName: "failing-skill", scriptName: "boom_scr" }),
        ).toContain("Script secret failure");
      }

      // Empty skills source returns empty AIContext; verify CachingAgentSkillsSource hit, invalidate, and retry after transient error
      const emptyProvider = new AgentSkillsProvider(new AgentInMemorySkillsSource([]));
      expect(await emptyProvider.invoking({ agent, session, aiContext: {} })).toEqual({});

      let fetchAttempts = 0;
      const flakySource = {
        async getSkills() {
          fetchAttempts++;
          if (fetchAttempts === 1) {
            throw new Error("Transient skill source error");
          }
          return [inlineExtra];
        },
        async [Symbol.asyncDispose]() {},
      };
      const cachedFlaky = new CachingAgentSkillsSource(flakySource, {
        cacheIsolationKeySelector: () => "tenant-x",
      });
      await expect(cachedFlaky.getSkills({ agent })).rejects.toThrow("Transient");
      const firstSuccess = await cachedFlaky.getSkills({ agent });
      const cachedHit = await cachedFlaky.getSkills({ agent });
      expect(firstSuccess).toHaveLength(1);
      expect(cachedHit).toHaveLength(1);
      expect(fetchAttempts).toBe(2);
      cachedFlaky.invalidate("tenant-x");
      await cachedFlaky.getSkills({ agent });
      expect(fetchAttempts).toBe(3);
      cachedFlaky.invalidate();

      // Default provider wraps all 3 tools in ApprovalRequiredAIFunction
      const defaultGatedProvider = new AgentSkillsProvider(new AgentFileSkillsSource(rootDir));
      const gatedCtx = await defaultGatedProvider.invoking({
        agent,
        session,
        aiContext: {},
      });

      await provider[Symbol.asyncDispose]();

      // Assert
      expect(ctx.instructions).toContain('<skill name="alpha-helper"');
      expect(ctx.instructions).toContain("Audits &lt;code &amp; types&gt;");
      expect(loadedAudit).toContain("refs/checklist.md");
      expect(loadedAudit).toContain("verify.js");
      expect(readChecklist).toBe("1. Check types");
      expect(readInline).toBe("Dynamic guide");
      expect(ranFileScript).toBe("script-ran");
      expect(scriptCalls).toHaveLength(1);
      expect(ranInlineScript).toEqual({ status: "computed" });
      expect(gatedCtx.tools?.every((t) => isApprovalRequiredAIFunction(t))).toBe(true);
      expect(ReadOnlySkillToolsAutoApprovalNames.has(RUN_SKILL_SCRIPT_TOOL_NAME)).toBe(false);
      expect(AllSkillToolsAutoApprovalNames.has(RUN_SKILL_SCRIPT_TOOL_NAME)).toBe(true);
      expect(
        () =>
          new AgentSkillsProvider(new AgentFileSkillsSource(rootDir), {
            skillsInstructionPrompt: "missing placeholder",
          }),
      ).toThrow(RangeError);
    } finally {
      await rm(tempBase, { recursive: true, force: true });
    }
  });

  it("evaluates conversations, per-turn items, tool-arg subsets, and batch evaluateAgent runs", async () => {
    // Arrange multi-turn conversation with tool call and image
    const conv = [
      createTextMessage("system", "Sys"),
      {
        role: "user" as const,
        contents: [
          { kind: "text" as const, text: "First question" },
          { kind: "uri" as const, mediaType: "image/png", uri: "https://example.com/a.png" },
        ],
      },
      {
        role: "assistant" as const,
        contents: [functionCallContent("tc_1", "SearchDocs", { Query: "Paris", Top: 5 })],
      },
      createTextMessage("assistant", "First answer"),
      createTextMessage("user", "What is France's capital?"),
      createTextMessage("assistant", "Paris is the capital."),
    ];

    const lastTurnItem = EvalItem.fromConversation(conv, {
      splitter: ConversationSplitters.lastTurn,
      expectedOutput: "paris",
      expectedToolCalls: [{ name: "searchdocs", arguments: { query: "Paris" } }],
    });
    const fullItem = EvalItem.fromConversation(conv, {
      splitter: ConversationSplitters.full,
    });
    const perTurn = EvalItem.perTurnItems(conv);

    expect(lastTurnItem.query).toBe("What is France's capital?");
    expect(lastTurnItem.response).toBe("Paris is the capital.");
    expect(fullItem.query).toContain("Sys First question");
    expect(perTurn).toHaveLength(2);

    // Zero-check LocalEvaluator fails per .NET contract
    const emptyEval = new LocalEvaluator([]);
    const emptyRes = await emptyEval.evaluate([lastTurnItem]);
    expect(emptyRes.passed).toBe(false);
    expect(() => emptyRes.assertAllPassed()).toThrow(/Evaluation/);

    // Full LocalEvaluator with all built-in EvalChecks
    const evaluator = new LocalEvaluator([
      EvalChecks.keywordCheck(["paris"]),
      EvalChecks.toolCallsPresent(),
      EvalChecks.toolCalledCheck(["searchdocs"], "all"),
      EvalChecks.toolCallArgsMatch(),
      EvalChecks.nonEmpty(5),
      EvalChecks.containsExpected(),
      EvalChecks.hasImageContent(),
    ]);

    const evalRes = await evaluator.evaluate([lastTurnItem]);
    expect(evalRes.passed).toBe(true);
    expect(evalRes.passedCount).toBe(1);
    evalRes.assertAllPassed();

    // Exercise failure branches across all EvalChecks & no-user-message splitters
    const noUserConv = [createTextMessage("assistant", "Standalone answer")];
    expect(ConversationSplitters.lastTurn.split(noUserConv)).toEqual({
      query: "",
      response: "Standalone answer",
    });
    expect(ConversationSplitters.full.split(noUserConv)).toEqual({
      query: "",
      response: "Standalone answer",
    });

    const plainItem = new EvalItem({
      query: "q",
      response: "hi",
      expectedToolCalls: [{ name: "missing_tool", arguments: { a: 1 } }],
    });
    const failingChecks = new LocalEvaluator([
      EvalChecks.keywordCheck(["MISSING"], { caseSensitive: true }),
      EvalChecks.toolCallsPresent(),
      EvalChecks.toolCalledCheck(["t1"], "any"),
      EvalChecks.toolCallArgsMatch(),
      EvalChecks.nonEmpty(10),
      EvalChecks.containsExpected({ caseSensitive: true }),
      EvalChecks.hasImageContent(),
    ]);
    const failedRes = await failingChecks.evaluate([plainItem]);
    expect(failedRes.passed).toBe(false);
    expect(failedRes.failedCount).toBe(1);
    expect(() => failedRes.assertAllPassed()).toThrow(/KeywordCheck/);

    const customObjEval = FunctionEvaluator.fromItemCheck("CustomObj", () => ({
      checkName: "CustomObj",
      passed: false,
      reason: "Custom failure",
    }));
    expect((await customObjEval.evaluate([plainItem])).passed).toBe(false);

    // Batch evaluateAgent across multiple evaluators & repetitions
    const agent = new ChatClientAgent(noopClient);
    const fnEval = FunctionEvaluator.fromResponseCheck("MentionsParis", (resp, exp) =>
      resp.includes(exp ?? "Paris"),
    );
    const itemEval = FunctionEvaluator.fromItemCheck("HasQuery", (item) => item.query.length > 0);

    const batchResults = await evaluateAgent(
      agent,
      ["Capital of France?", "Confirm capital?"],
      [fnEval, itemEval],
      {
        repetitions: 2,
        expectedOutputs: ["Paris", "Paris"],
      },
    );

    expect(batchResults).toHaveLength(2);
    expect(batchResults[0]?.totalCount).toBe(4);
    expect(batchResults[0]?.passed).toBe(true);
    expect(batchResults[1]?.passed).toBe(true);

    await expect(evaluateAgent(agent, ["Q"], fnEval, { repetitions: 0 })).rejects.toThrow(
      RangeError,
    );
    await expect(
      evaluateAgent(agent, ["Q1", "Q2"], fnEval, { expectedOutputs: ["OnlyOne"] }),
    ).rejects.toThrow(RangeError);
  });
});
