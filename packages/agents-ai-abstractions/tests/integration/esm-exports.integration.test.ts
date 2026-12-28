import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(currentDir, "../..");

describe("@rogerbarreto/agents-ai-abstractions ESM package export verification", () => {
  it("exposes valid dist/index.js and dist/index.d.ts entrypoints matching package.json exports", async () => {
    // Arrange
    const pkgJson = JSON.parse(await readFile(resolve(pkgRoot, "package.json"), "utf8")) as {
      exports: { ".": { types: string; import: string } };
    };

    // Act & Assert: files exist on disk after tsc --build
    await expect(access(resolve(pkgRoot, pkgJson.exports["."].import))).resolves.toBeUndefined();
    await expect(access(resolve(pkgRoot, pkgJson.exports["."].types))).resolves.toBeUndefined();

    // Dynamic ESM import through Node workspace resolution
    const imported = await import("@rogerbarreto/agents-ai-abstractions");
    expect(typeof imported.AIAgent).toBe("function");
    expect(typeof imported.createAIFunction).toBe("function");
    expect(typeof imported.fromLanguageModel).toBe("function");
    expect(typeof imported.toLanguageModel).toBe("function");
    expect(typeof imported.FeatureUsage.applyToUserAgent).toBe("function");
  });
});
