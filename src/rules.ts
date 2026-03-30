import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { parseMarkdownWithFrontmatter } from "./markdown.js";

const README_BASENAME_PATTERN = /(^|[-_])readme\.md$/u;
const IMPLEMENTATION_SUMMARY_BASENAME_PATTERN = /(^|[-_])implementation[-_]?summary\.md$/u;

const SKILL_NAME_MAX_LENGTH = 64;

export function sanitizeSkillName(raw: string): string {
  return raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]/gu, "-")
    .replaceAll(/-{2,}/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, SKILL_NAME_MAX_LENGTH)
    .replaceAll(/-+$/gu, "");
}

export function buildGeneratedKey(relativeMarkdownPath: string): string {
  return relativeMarkdownPath
    .replaceAll(/\.md$/gu, "")
    .replaceAll(/[\\/]+/gu, "-")
    .replaceAll(/[^a-zA-Z0-9_-]+/gu, "-");
}

export function shouldConvertCommandMarkdown(relativeMarkdownPath: string, content: string): boolean {
  if (isAuxiliaryMarkdown(relativeMarkdownPath)) {
    return false;
  }
  if (content.trim().length === 0) {
    return false;
  }
  return true;
}

export function shouldConvertAgentMarkdown(relativeMarkdownPath: string, content: string): boolean {
  if (isAuxiliaryMarkdown(relativeMarkdownPath)) {
    return false;
  }
  if (!content.startsWith("---\n")) {
    return false;
  }

  const { metadata } = parseMarkdownWithFrontmatter(content);
  return metadata.name !== undefined || metadata.description !== undefined;
}

export function findClaudeHookConfig(sourceRoot: string): string | null {
  const candidates = [
    path.join(sourceRoot, "hooks.json"),
    path.join(sourceRoot, "hooks", "hooks.json"),
    path.join(sourceRoot, ".claude", "hooks.json")
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

export function listMarkdownFilesRecursive(directoryPath: string): string[] {
  const files: string[] = [];
  const stack = [directoryPath];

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
      if (entryPath.endsWith(".md")) {
        files.push(entryPath);
      }
    }
  }

  return files;
}

function isAuxiliaryMarkdown(relativeMarkdownPath: string): boolean {
  const baseName = path.basename(relativeMarkdownPath).toLowerCase();
  return README_BASENAME_PATTERN.test(baseName) || IMPLEMENTATION_SUMMARY_BASENAME_PATTERN.test(baseName);
}
