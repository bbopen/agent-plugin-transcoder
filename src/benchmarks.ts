#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

import { loadSourcePlugin, transcodePlugin } from "./transcode.js";
import { findClaudeHookConfig, shouldConvertAgentMarkdown, shouldConvertCommandMarkdown } from "./rules.js";
import { validateCodexPackage } from "./validation.js";

const SOURCE_COUNT_IGNORE_NAMES = new Set([".git", "node_modules", ".DS_Store"]);

interface BenchmarkTarget {
  id: string;
  repositoryUrl: string;
  pluginName?: string;
  rationale: string;
}

interface ClaudeValidationResult {
  status: "passed" | "passed_with_warnings" | "completed" | "failed";
  summary: string;
  output: string;
}

interface BenchmarkResult {
  id: string;
  pluginName: string;
  sourceRoot: string;
  generatedRoot: string;
  rationale: string;
  sourceFileCount: number;
  generatedClaudeFileCount: number;
  claudeValidation: ClaudeValidationResult | null;
  sourceSkillCount: number;
  sourceCommandCount: number;
  sourceAgentCount: number;
  sourceHookPath: string | null;
  generatedSkillCount: number;
  generatedCodexAgentCount: number;
  generatedCompatHooks: boolean;
  codexValidationErrors: string[];
  warnings: string[];
  assertionFailures: string[];
}

const BENCHMARK_TARGETS: readonly BenchmarkTarget[] = [
  {
    id: "compound-engineering",
    repositoryUrl: "https://github.com/EveryInc/compound-engineering-plugin.git",
    pluginName: "compound-engineering",
    rationale: "Reference plugin with an existing Claude-to-Codex conversion pipeline."
  },
  {
    id: "claude-mem",
    repositoryUrl: "https://github.com/thedotmack/claude-mem.git",
    pluginName: "claude-mem",
    rationale: "Runtime-heavy plugin with MCP and nested hook config."
  },
  {
    id: "SuperClaude_Plugin",
    repositoryUrl: "https://github.com/SuperClaude-Org/SuperClaude_Plugin.git",
    rationale: "Command-heavy and agent-heavy plugin with broad workflow surface."
  }
] as const;

function main(): number {
  const repoRoot = process.cwd();
  const benchmarksRoot = path.join(repoRoot, "examples", "benchmarks");
  const sourcesRoot = path.join(benchmarksRoot, "sources");
  const buildRoot = path.join(benchmarksRoot, "build");
  const reportPath = path.join(benchmarksRoot, "benchmark-report.md");
  const jsonReportPath = path.join(benchmarksRoot, "benchmark-report.json");

  mkdirSync(sourcesRoot, { recursive: true });
  mkdirSync(buildRoot, { recursive: true });

  const results = BENCHMARK_TARGETS.map((target) => runBenchmark(target, sourcesRoot, buildRoot));

  writeFileSync(reportPath, renderReport(results), "utf8");
  writeFileSync(jsonReportPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
  process.stdout.write(`Wrote benchmark report to ${reportPath}\n`);
  process.stdout.write(`Wrote benchmark JSON to ${jsonReportPath}\n`);

  const failureCount = results.reduce((count, result) => count + result.assertionFailures.length, 0);
  if (failureCount > 0) {
    process.stderr.write(`Benchmark assertions failed: ${failureCount}\n`);
    return 1;
  }

  return 0;
}

function runBenchmark(target: BenchmarkTarget, sourcesRoot: string, buildRoot: string): BenchmarkResult {
  const cloneRoot = path.join(sourcesRoot, target.id);
  refreshClone(target.repositoryUrl, cloneRoot);

  const source = loadSourcePlugin(path.resolve(cloneRoot), target.pluginName);
  const outputMessage = transcodePlugin({
    sourceRoot: source.root,
    outputRoot: buildRoot,
    marketplaceName: "benchmark-market",
    marketplaceDisplayName: "Benchmark Market",
    ...(target.pluginName === undefined ? {} : { pluginName: target.pluginName })
  });

  process.stdout.write(`${target.id}: ${outputMessage}\n`);

  const pluginName = source.manifest.name;
  const generatedRoot = path.join(buildRoot, pluginName);
  const generatedClaudePluginRoot = path.join(generatedRoot, "claude", "plugins", pluginName);
  const result: BenchmarkResult = {
    id: target.id,
    pluginName,
    sourceRoot: source.root,
    generatedRoot,
    rationale: target.rationale,
    sourceFileCount: countRelevantPluginFiles(source.root),
    generatedClaudeFileCount: countRelevantPluginFiles(generatedClaudePluginRoot),
    claudeValidation: validateClaudePluginIfAvailable(generatedClaudePluginRoot),
    sourceSkillCount: countSkillFiles(path.join(source.root, "skills")),
    sourceCommandCount: countConvertibleCommandFiles(path.join(source.root, "commands")),
    sourceAgentCount: countConvertibleAgentFiles(path.join(source.root, "agents")),
    sourceHookPath: findClaudeHookConfig(source.root),
    generatedSkillCount: countSkillFiles(path.join(generatedRoot, "codex", "plugins", pluginName, "skills")),
    generatedCodexAgentCount: countTomlFiles(path.join(generatedRoot, "codex", ".codex", "agents")),
    generatedCompatHooks: existsSync(
      path.join(generatedRoot, "codex", "plugins", pluginName, "compat", "claude", "hooks.json")
    ),
    codexValidationErrors: validateCodexPackage(path.join(generatedRoot, "codex"), pluginName),
    warnings: [],
    assertionFailures: []
  };

  result.warnings = collectWarnings(result);
  result.assertionFailures = collectAssertionFailures(result);
  return result;
}

function refreshClone(repositoryUrl: string, destinationPath: string): void {
  if (existsSync(destinationPath)) {
    rmSync(destinationPath, { recursive: true, force: true });
  }

  execFileSync("git", ["clone", "--depth", "1", repositoryUrl, destinationPath], {
    stdio: "inherit"
  });
}

function countSkillFiles(directoryPath: string): number {
  return countFilesMatching(directoryPath, (filePath) => path.basename(filePath) === "SKILL.md");
}

function countRelevantPluginFiles(directoryPath: string): number {
  return countFilesMatching(directoryPath, (_filePath, relativePath) => relativePath !== ".claude-plugin/marketplace.json");
}

function countTomlFiles(directoryPath: string): number {
  return countFilesMatching(directoryPath, (filePath) => filePath.endsWith(".toml"));
}

function countConvertibleCommandFiles(directoryPath: string): number {
  return countFilesMatching(directoryPath, (filePath) => {
    if (!filePath.endsWith(".md")) {
      return false;
    }
    return shouldConvertCommandMarkdown(filePath, readTextFileSafe(filePath));
  });
}

function countConvertibleAgentFiles(directoryPath: string): number {
  return countFilesMatching(directoryPath, (filePath) => {
    if (!filePath.endsWith(".md")) {
      return false;
    }
    return shouldConvertAgentMarkdown(filePath, readTextFileSafe(filePath));
  });
}

function countFilesMatching(
  directoryPath: string,
  predicate: (filePath: string, relativePath: string) => boolean
): number {
  if (!existsSync(directoryPath)) {
    return 0;
  }

  let count = 0;
  const stack = [directoryPath];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      continue;
    }

    for (const entry of readdirSync(current)) {
      const entryPath = path.join(current, entry);
      if (SOURCE_COUNT_IGNORE_NAMES.has(entry)) {
        continue;
      }
      const stats = statSync(entryPath);
      if (stats.isDirectory()) {
        stack.push(entryPath);
        continue;
      }
      const relativePath = path.relative(directoryPath, entryPath);
      if (predicate(entryPath, relativePath)) {
        count += 1;
      }
    }
  }

  return count;
}

function readTextFileSafe(filePath: string): string {
  return readFileSync(filePath, "utf8");
}

function renderReport(results: readonly BenchmarkResult[]): string {
  const lines: string[] = [
    "# Benchmark Report",
    "",
    "This report was generated by `npm run benchmarks` against third-party Claude plugin repositories.",
    ""
  ];

  for (const result of results) {
    lines.push(`## ${result.id}`);
    lines.push("");
    lines.push(`- Rationale: ${result.rationale}`);
    lines.push(`- Source root: \`${result.sourceRoot}\``);
    lines.push(`- Generated root: \`${result.generatedRoot}\``);
    lines.push(`- Source file count: ${result.sourceFileCount}`);
    lines.push(`- Generated Claude file count: ${result.generatedClaudeFileCount}`);
    lines.push(
      result.claudeValidation === null
        ? "- Claude validation: skipped (`claude` not available)"
        : `- Claude validation: ${result.claudeValidation.summary}`
    );
    lines.push(`- Source skills: ${result.sourceSkillCount}`);
    lines.push(`- Source commands: ${result.sourceCommandCount}`);
    lines.push(`- Source agents: ${result.sourceAgentCount}`);
    lines.push(
      result.sourceHookPath === null
        ? "- Source hooks: none detected in supported locations"
        : `- Source hooks: \`${path.relative(result.sourceRoot, result.sourceHookPath)}\``
    );
    lines.push(`- Generated Codex skills: ${result.generatedSkillCount}`);
    lines.push(`- Generated Codex agents: ${result.generatedCodexAgentCount}`);
    lines.push(`- Generated compat hooks: ${result.generatedCompatHooks ? "yes" : "no"}`);
    lines.push(
      result.codexValidationErrors.length === 0
        ? "- Codex package validation: passed"
        : `- Codex package validation: failed (${result.codexValidationErrors.length} errors)`
    );

    if (result.claudeValidation !== null && result.claudeValidation.status !== "passed") {
      lines.push("- Claude validation output:");
      lines.push("```text");
      lines.push(result.claudeValidation.output);
      lines.push("```");
    }

    if (result.warnings.length > 0) {
      lines.push("- Warnings:");
      for (const warning of result.warnings) {
        lines.push(`  - ${warning}`);
      }
    }

    if (result.assertionFailures.length > 0) {
      lines.push("- Assertion failures:");
      for (const failure of result.assertionFailures) {
        lines.push(`  - ${failure}`);
      }
    }

    if (result.codexValidationErrors.length > 0) {
      lines.push("- Codex validation errors:");
      for (const error of result.codexValidationErrors) {
        lines.push(`  - ${error}`);
      }
    }

    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}

function collectWarnings(result: BenchmarkResult): string[] {
  const warnings: string[] = [];

  if (result.claudeValidation?.status === "passed_with_warnings") {
    warnings.push("Claude validation emitted warnings; inspect the validation output block.");
  }
  if (result.sourceCommandCount > 0 && result.generatedSkillCount < result.sourceCommandCount) {
    warnings.push("Generated skill count is lower than source command count; inspect conversion coverage.");
  }
  if (result.sourceAgentCount > 0 && result.generatedCodexAgentCount < result.sourceAgentCount) {
    warnings.push("Generated Codex agent count is lower than source agent count; some agents may have been skipped.");
  }
  if (result.sourceSkillCount === 0 && result.sourceCommandCount === 0 && result.sourceAgentCount === 0) {
    warnings.push("Source plugin has no direct skills, commands, or agents under the selected root.");
  }

  return warnings;
}

function collectAssertionFailures(result: BenchmarkResult): string[] {
  const failures: string[] = [];

  if (result.generatedClaudeFileCount < result.sourceFileCount) {
    failures.push("Generated Claude package has fewer files than the source plugin.");
  }
  if (result.claudeValidation?.status === "failed") {
    failures.push("Claude validation failed.");
  }
  if (result.sourceHookPath !== null && !result.generatedCompatHooks) {
    failures.push("A supported Claude hook config existed but was not preserved in compat output.");
  }
  if (result.codexValidationErrors.length > 0) {
    failures.push("Generated Codex package failed static validation.");
  }
  if (result.sourceAgentCount > 0 && result.generatedCodexAgentCount !== result.sourceAgentCount) {
    failures.push("Generated Codex agent count does not match the source agent count.");
  }

  switch (result.id) {
    case "compound-engineering":
      if (result.generatedCodexAgentCount !== 48) {
        failures.push("Compound Engineering agent conversion regressed below the known baseline of 48 agents.");
      }
      break;
    case "claude-mem":
      if (result.sourceHookPath === null) {
        failures.push("Claude Mem should expose a supported hook config path.");
      }
      if (!result.generatedCompatHooks) {
        failures.push("Claude Mem hook config was not preserved in compat output.");
      }
      break;
    case "SuperClaude_Plugin": {
      const falsePositiveCommandSkill = path.join(
        result.generatedRoot,
        "codex",
        "plugins",
        result.pluginName,
        "skills",
        "command-sc-README",
        "SKILL.md"
      );
      if (existsSync(falsePositiveCommandSkill)) {
        failures.push("SuperClaude README docs were incorrectly converted into a command skill.");
      }
      break;
    }
    default:
      break;
  }

  return failures;
}

function validateClaudePluginIfAvailable(pluginRoot: string): ClaudeValidationResult | null {
  if (!existsSync("/opt/homebrew/bin/claude") && !isClaudeOnPath()) {
    return null;
  }

  try {
    const output = execFileSync("claude", ["plugins", "validate", pluginRoot], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    }).trim();

    if (output.includes("Validation passed with warnings")) {
      return {
        status: "passed_with_warnings",
        summary: "passed with warnings",
        output
      };
    }
    if (output.includes("Validation passed")) {
      return {
        status: "passed",
        summary: "passed",
        output
      };
    }

    return {
      status: "completed",
      summary: "completed",
      output
    };
  } catch (error) {
    const output = extractProcessErrorOutput(error);
    return {
      status: "failed",
      summary: `failed (${firstLine(output)})`,
      output
    };
  }
}

function isClaudeOnPath(): boolean {
  try {
    execFileSync("claude", ["--help"], {
      stdio: "ignore"
    });
    return true;
  } catch {
    return false;
  }
}

function extractProcessErrorOutput(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }

  const stdout = "stdout" in error && typeof error.stdout === "string" ? error.stdout.trim() : "";
  const stderr = "stderr" in error && typeof error.stderr === "string" ? error.stderr.trim() : "";
  const message = error.message.trim();
  return [stdout, stderr, message].filter((value) => value.length > 0).join("\n");
}

function firstLine(value: string): string {
  return value.split("\n").find((line) => line.trim().length > 0)?.trim() ?? "unknown error";
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
