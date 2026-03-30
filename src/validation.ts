import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

interface CodexManifest {
  skills?: unknown;
  hooks?: unknown;
  mcpServers?: unknown;
  apps?: unknown;
  interface?: unknown;
}

export function validateCodexPackage(codexRoot: string, pluginName: string): string[] {
  const errors: string[] = [];
  const pluginRoot = path.join(codexRoot, "plugins", pluginName);
  const manifestPath = path.join(pluginRoot, ".codex-plugin", "plugin.json");
  const marketplacePath = path.join(codexRoot, ".agents", "plugins", "marketplace.json");

  const manifest = parseJsonFile(manifestPath, errors, "Codex plugin manifest") as CodexManifest | null;
  parseJsonFile(marketplacePath, errors, "Codex marketplace manifest");

  if (manifest === null || !isRecord(manifest)) {
    return errors;
  }

  validateReferencedPath(pluginRoot, manifest.skills, errors, "skills");
  validateReferencedJson(pluginRoot, manifest.hooks, errors, "hooks");
  validateReferencedJson(pluginRoot, manifest.mcpServers, errors, "mcpServers");
  validateReferencedJson(pluginRoot, manifest.apps, errors, "apps");
  validateDefaultPrompts(readDefaultPrompt(manifest.interface), errors);
  validateTomlAgents(path.join(codexRoot, ".codex", "agents"), errors);
  validateHooksFile(path.join(codexRoot, ".codex", "hooks.json"), errors);

  return errors;
}

function validateReferencedPath(
  pluginRoot: string,
  relativePathValue: unknown,
  errors: string[],
  fieldName: string
): void {
  if (relativePathValue === undefined) {
    return;
  }
  if (typeof relativePathValue !== "string" || relativePathValue.trim().length === 0) {
    errors.push(`Codex manifest field \`${fieldName}\` must be a non-empty string when present.`);
    return;
  }

  const absolutePath = path.join(pluginRoot, relativePathValue);
  if (!existsSync(absolutePath)) {
    errors.push(`Codex manifest field \`${fieldName}\` points to a missing path: ${absolutePath}`);
  }
}

function validateReferencedJson(
  pluginRoot: string,
  relativePathValue: unknown,
  errors: string[],
  fieldName: string
): void {
  if (relativePathValue === undefined) {
    return;
  }
  validateReferencedPath(pluginRoot, relativePathValue, errors, fieldName);
  if (typeof relativePathValue !== "string" || relativePathValue.trim().length === 0) {
    return;
  }

  const absolutePath = path.join(pluginRoot, relativePathValue);
  if (existsSync(absolutePath)) {
    parseJsonFile(absolutePath, errors, `Codex manifest field \`${fieldName}\``);
  }
}

function validateDefaultPrompts(defaultPrompt: unknown, errors: string[]): void {
  if (defaultPrompt === undefined) {
    return;
  }
  if (!Array.isArray(defaultPrompt)) {
    errors.push("Codex manifest interface.defaultPrompt must be an array when present.");
    return;
  }
  if (defaultPrompt.length > 3) {
    errors.push("Codex manifest interface.defaultPrompt must contain at most 3 prompts.");
  }

  for (const prompt of defaultPrompt) {
    if (typeof prompt !== "string") {
      errors.push("Codex manifest interface.defaultPrompt entries must be strings.");
      continue;
    }
    if (prompt.length > 128) {
      errors.push(`Codex manifest interface.defaultPrompt entry exceeds 128 characters: ${prompt}`);
    }
  }
}

function readDefaultPrompt(value: unknown): unknown {
  if (!isRecord(value)) {
    return undefined;
  }
  return value.defaultPrompt;
}

function validateTomlAgents(agentsRoot: string, errors: string[]): void {
  if (!existsSync(agentsRoot)) {
    return;
  }

  const stack = [agentsRoot];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      continue;
    }

    for (const entry of readdirSync(current)) {
      const entryPath = path.join(current, entry);
      const stats = statSync(entryPath);
      if (stats.isDirectory()) {
        stack.push(entryPath);
        continue;
      }
      if (!entryPath.endsWith(".toml")) {
        continue;
      }
      const content = readFileSync(entryPath, "utf8");
      if (!/^\s*name\s*=\s*".+"/mu.test(content)) {
        errors.push(`Codex custom agent is missing a name field: ${entryPath}`);
      }
      if (!/^\s*description\s*=\s*".+"/mu.test(content)) {
        errors.push(`Codex custom agent is missing a description field: ${entryPath}`);
      }
    }
  }
}

function validateHooksFile(hooksPath: string, errors: string[]): void {
  if (!existsSync(hooksPath)) {
    return;
  }
  const parsed = parseJsonFile(hooksPath, errors, "Codex repo hooks") as Record<string, unknown> | null;
  if (parsed === null || !isRecord(parsed)) {
    return;
  }
  if (!isRecord(parsed.hooks)) {
    errors.push(`Codex repo hooks file must contain a top-level "hooks" object: ${hooksPath}`);
  }
}

function parseJsonFile(filePath: string, errors: string[], label: string): unknown | null {
  if (!existsSync(filePath)) {
    errors.push(`${label} is missing: ${filePath}`);
    return null;
  }

  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`${label} is not valid JSON at ${filePath}: ${message}`);
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
