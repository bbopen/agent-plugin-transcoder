import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { generateAgentsMd } from "./agents-md.js";
import { translateClaudeHooksToCodex } from "./hooks.js";
import { parseMarkdownWithFrontmatter } from "./markdown.js";
import {
  buildGeneratedKey,
  findClaudeHookConfig,
  listMarkdownFilesRecursive,
  sanitizeSkillName,
  shouldConvertAgentMarkdown,
  shouldConvertCommandMarkdown
} from "./rules.js";
import type { ClaudePluginManifest, SourcePlugin, TranscodeOptions } from "./types.js";

const OPTIONAL_CODEX_PLUGIN_COPY_NAMES = ["assets", ".mcp.json", ".app.json"] as const;
const CLAUDE_COPY_IGNORE_NAMES = new Set([".git", "node_modules", ".DS_Store"]);

export function transcodePlugin(options: TranscodeOptions): string {
  const source = loadSourcePlugin(options.sourceRoot, options.pluginName);
  const buildRoot = path.join(options.outputRoot, source.manifest.name);

  if (existsSync(buildRoot)) {
    rmSync(buildRoot, { recursive: true, force: true });
  }

  const canonicalRoot = path.join(buildRoot, "canonical");
  const claudeRoot = path.join(buildRoot, "claude");
  const codexRoot = path.join(buildRoot, "codex");

  mkdirSync(canonicalRoot, { recursive: true });
  mkdirSync(claudeRoot, { recursive: true });
  mkdirSync(codexRoot, { recursive: true });

  writeJson(path.join(canonicalRoot, "source-plugin.json"), source.rawManifest);

  buildClaudePackage(source, claudeRoot, options.marketplaceName, options.marketplaceDisplayName);
  const codexBuild = buildCodexPackage(source, codexRoot, options.marketplaceName, options.marketplaceDisplayName);
  writeText(path.join(canonicalRoot, "conversion-report.md"), buildConversionReport(source, codexBuild.hookReport));

  return `Generated packages at ${buildRoot}`;
}

export function loadSourcePlugin(sourceRootInput: string, pluginName?: string): SourcePlugin {
  const sourceRoot = resolveSourcePluginRoot(sourceRootInput, pluginName);
  const manifestPath = path.join(sourceRoot, ".claude-plugin", "plugin.json");
  if (!existsSync(manifestPath)) {
    throw new Error(
      `Expected Claude plugin manifest at ${manifestPath}. Only Claude-style source repos are supported right now.`
    );
  }

  const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  const rawManifest = assertClaudePluginManifestRecord(parsed, manifestPath);
  const manifest = toClaudePluginManifest(rawManifest, manifestPath);

  return {
    root: sourceRoot,
    manifestPath,
    manifest,
    rawManifest
  };
}

function buildClaudePackage(
  source: SourcePlugin,
  destinationRoot: string,
  marketplaceName: string,
  marketplaceDisplayName: string
): void {
  const pluginRoot = path.join(destinationRoot, "plugins", source.manifest.name);
  mkdirSync(pluginRoot, { recursive: true });
  copyClaudeSourceRoot(source.root, pluginRoot);
  removeCopiedClaudeMarketplaceManifest(pluginRoot);

  writeJson(path.join(pluginRoot, ".claude-plugin", "plugin.json"), source.rawManifest);

  writeJson(path.join(destinationRoot, ".claude-plugin", "marketplace.json"), {
    name: marketplaceName,
    displayName: marketplaceDisplayName,
    plugins: [
      {
        name: source.manifest.name,
        version: source.manifest.version ?? "0.1.0",
        path: `./plugins/${source.manifest.name}`,
        description: source.manifest.description ?? ""
      }
    ]
  });
}

function buildCodexPackage(
  source: SourcePlugin,
  destinationRoot: string,
  marketplaceName: string,
  marketplaceDisplayName: string
): { hookReport: ReturnType<typeof translateClaudeHooksToCodex> | null } {
  const pluginRoot = path.join(destinationRoot, "plugins", source.manifest.name);
  const compatRoot = path.join(pluginRoot, "compat", "claude");
  mkdirSync(compatRoot, { recursive: true });
  const sourceHookPath = findClaudeHookConfig(source.root);
  let hookReport: ReturnType<typeof translateClaudeHooksToCodex> | null = null;

  const skillsRoot = path.join(pluginRoot, "skills");
  mkdirSync(skillsRoot, { recursive: true });
  if (existsSync(path.join(source.root, "skills"))) {
    copyTree(path.join(source.root, "skills"), skillsRoot);
  }

  const commandsRoot = path.join(source.root, "commands");
  if (existsSync(commandsRoot)) {
    copyTree(commandsRoot, path.join(compatRoot, "commands"));
    generateCommandSkills(commandsRoot, skillsRoot);
  }

  const agentsRoot = path.join(source.root, "agents");
  if (existsSync(agentsRoot)) {
    copyTree(agentsRoot, path.join(compatRoot, "agents"));
    generateAgentSkills(agentsRoot, skillsRoot);
    generateCodexAgents(agentsRoot, path.join(destinationRoot, ".codex", "agents"));
  }

  for (const entry of OPTIONAL_CODEX_PLUGIN_COPY_NAMES) {
    copyPath(path.join(source.root, entry), path.join(pluginRoot, entry));
  }

  writeInlineMcpConfigIfNeeded(source, pluginRoot);

  if (sourceHookPath !== null) {
    copyPath(sourceHookPath, path.join(compatRoot, "hooks.json"));
    hookReport = translateClaudeHooksToCodex({
      pluginName: source.manifest.name,
      sourceRoot: source.root,
      sourceHookPath,
      destinationRoot
    });
    writeJson(path.join(compatRoot, "hook-translation-report.json"), hookReport);
    writeText(
      path.join(destinationRoot, ".codex", "README.md"),
      buildCodexRuntimeNotes(source, hookReport)
    );
  }

  writeJson(path.join(pluginRoot, ".codex-plugin", "plugin.json"), buildCodexManifest(source));
  // Marketplace format per https://developers.openai.com/codex/plugins/build
  writeJson(path.join(destinationRoot, ".agents", "plugins", "marketplace.json"), {
    name: marketplaceName,
    interface: {
      displayName: marketplaceDisplayName
    },
    plugins: [
      {
        name: source.manifest.name,
        source: {
          source: "local",
          path: `./plugins/${source.manifest.name}`
        },
        policy: {
          installation: "AVAILABLE",
          authentication: "ON_INSTALL"
        },
        category: titleCaseCategory(source.manifest.category ?? "Productivity")
      }
    ]
  });

  writeText(path.join(pluginRoot, "PORTING_NOTES.md"), buildConversionReport(source, hookReport));
  writeText(
    path.join(destinationRoot, "AGENTS.md"),
    generateAgentsMd(source.manifest.name, pluginRoot, destinationRoot, hookReport)
  );
  return { hookReport };
}

function buildCodexManifest(source: SourcePlugin): Record<string, unknown> {
  const manifest = source.manifest;
  const codexManifest: Record<string, unknown> = {
    name: manifest.name,
    version: manifest.version ?? "0.1.0",
    description: manifest.description ?? "",
    author: manifest.author ?? { name: "Unknown" },
    homepage: manifest.homepage ?? "",
    repository: manifest.repository ?? "",
    license: manifest.license ?? "UNLICENSED",
    keywords: manifest.keywords ?? [],
    skills: "./skills/",
    interface: {
      displayName: titleCaseCategory(manifest.name.replaceAll("-", " ")),
      shortDescription: truncate(manifest.description ?? "", 96),
      longDescription: manifest.description ?? "",
      developerName: manifest.author?.name ?? "Unknown",
      category: titleCaseCategory(manifest.category ?? "Productivity"),
      capabilities: inferCapabilities(source.root),
      websiteURL: manifest.homepage ?? "",
      privacyPolicyURL: manifest.homepage ?? "",
      termsOfServiceURL: manifest.homepage ?? "",
      defaultPrompt: buildDefaultPrompts(source),
      brandColor: extractBrandColor(source.rawManifest)
    }
  };

  if (existsSync(path.join(source.root, ".mcp.json")) || hasInlineMcpServers(source.rawManifest)) {
    codexManifest.mcpServers = "./.mcp.json";
  }
  if (existsSync(path.join(source.root, ".app.json"))) {
    codexManifest.apps = "./.app.json";
  }
  if (existsSync(path.join(source.root, "assets", "icon.png"))) {
    (codexManifest.interface as Record<string, unknown>).composerIcon = "./assets/icon.png";
  }
  if (existsSync(path.join(source.root, "assets", "logo.png"))) {
    (codexManifest.interface as Record<string, unknown>).logo = "./assets/logo.png";
  }

  return codexManifest;
}

function extractBrandColor(rawManifest: Record<string, unknown>): string {
  const value = rawManifest.brandColor;
  if (typeof value === "string" && /^#[0-9a-fA-F]{6}$/u.test(value)) {
    return value;
  }
  return "#0F766E";
}

function inferCapabilities(sourceRoot: string): string[] {
  const capabilities = new Set<string>(["Write"]);
  if (existsSync(path.join(sourceRoot, "commands"))) {
    capabilities.add("Interactive");
  }
  if (existsSync(path.join(sourceRoot, ".mcp.json"))) {
    capabilities.add("MCP");
  }
  if (existsSync(path.join(sourceRoot, "agents"))) {
    capabilities.add("Multi-Agent");
  }
  return [...capabilities].sort((left, right) => left.localeCompare(right));
}

function buildDefaultPrompts(source: SourcePlugin): string[] {
  const name = source.manifest.name;
  const namePossessive = possessive(name);
  return [
    truncate(`Use ${name} to guide this workflow.`, 128),
    truncate(`Run the highest-value ${name} skill for this task.`, 128),
    truncate(`Port this request through ${namePossessive} process discipline.`, 128)
  ];
}

function copyClaudeSourceRoot(sourceRoot: string, destinationRoot: string): void {
  for (const entry of readdirSync(sourceRoot)) {
    if (CLAUDE_COPY_IGNORE_NAMES.has(entry)) {
      continue;
    }
    copyPath(path.join(sourceRoot, entry), path.join(destinationRoot, entry));
  }
}

function generateCommandSkills(commandsRoot: string, skillsRoot: string): void {
  for (const commandFileName of listMarkdownFiles(commandsRoot)) {
    const commandFile = path.join(commandsRoot, commandFileName);
    const commandContent = readFileSync(commandFile, "utf8");
    if (!shouldConvertCommandMarkdown(commandFileName, commandContent)) {
      continue;
    }
    const { metadata, body } = parseMarkdownWithFrontmatter(commandContent);
    const stem = path.basename(commandFileName, ".md");
    const commandKey = sanitizeSkillName(`command-${buildGeneratedKey(commandFileName)}`);
    const description = metadata.description ?? `Ported Claude command for ${stem}.`;
    const skillDir = path.join(skillsRoot, commandKey);
    writeText(
      path.join(skillDir, "SKILL.md"),
      [
        "---",
        `name: ${commandKey}`,
        `description: Use when the user asks to run \`/${stem}\`. ${description}`,
        "---",
        "",
        `# Ported Claude Command: \`/${stem}\``,
        "",
        `This Codex skill was generated from the Claude command at \`${commandFileName}\`.`,
        "Preserve the command's original intent and sequence when responding.",
        "",
        "## Original Command Behavior",
        "",
        body.trim(),
        ""
      ].join("\n")
    );
    writeText(
      path.join(skillDir, "agents", "openai.yaml"),
      [
        "interface:",
        `  display_name: "Command /${stem}"`,
        `  short_description: "${escapeYamlDoubleQuoted(truncate(description, 120))}"`,
        "policy:",
        "  products:",
        "    - Codex",
        "  allow_implicit_invocation: false",
        ""
      ].join("\n")
    );
  }
}

function generateAgentSkills(agentsRoot: string, skillsRoot: string): void {
  for (const agentFileName of listMarkdownFiles(agentsRoot)) {
    const agentFile = path.join(agentsRoot, agentFileName);
    const agentContent = readFileSync(agentFile, "utf8");
    if (!shouldConvertAgentMarkdown(agentFileName, agentContent)) {
      continue;
    }
    const { metadata, body } = parseMarkdownWithFrontmatter(agentContent);
    const fileStem = path.basename(agentFileName, ".md");
    const agentKey = sanitizeSkillName(`agent-${buildGeneratedKey(agentFileName)}`);
    const agentName = metadata.name ?? fileStem;
    const description = metadata.description ?? `Use when the user wants the ${agentName} role behavior.`;
    const skillDir = path.join(skillsRoot, agentKey);
    writeText(
      path.join(skillDir, "SKILL.md"),
      [
        "---",
        `name: ${agentKey}`,
        `description: ${description}`,
        "---",
        "",
        `# Ported Claude Agent: \`${agentName}\``,
        "",
        `This Codex skill preserves the original role prompt from \`${agentFileName}\`.`,
        "Claude-specific frontmatter fields such as model and tool declarations were omitted, but the operational instructions below were preserved.",
        "",
        body.trim(),
        ""
      ].join("\n")
    );
    writeText(
      path.join(skillDir, "agents", "openai.yaml"),
      [
        "interface:",
        `  display_name: "Agent ${agentName}"`,
        `  short_description: "${escapeYamlDoubleQuoted(truncate(description, 120))}"`,
        "policy:",
        "  products:",
        "    - Codex",
        "  allow_implicit_invocation: false",
        ""
      ].join("\n")
    );
  }
}

function generateCodexAgents(agentsRoot: string, codexAgentsRoot: string): void {
  for (const agentFileName of listMarkdownFiles(agentsRoot)) {
    const agentFile = path.join(agentsRoot, agentFileName);
    const agentContent = readFileSync(agentFile, "utf8");
    if (!shouldConvertAgentMarkdown(agentFileName, agentContent)) {
      continue;
    }
    const { metadata, body } = parseMarkdownWithFrontmatter(agentContent);
    const fileStem = path.basename(agentFileName, ".md");
    const agentKey = buildGeneratedKey(agentFileName);
    const agentName = normalizeCodexAgentName(metadata.name ?? fileStem);
    const description = metadata.description ?? `Ported custom agent for ${agentName}.`;
    const modelComment = typeof metadata.model === "string" && metadata.model.trim().length > 0
      ? `# source_model = "${escapeTomlBasicString(metadata.model)}"  # Claude-specific; adjust for Codex`
      : null;
    writeText(
      path.join(codexAgentsRoot, `${agentKey}.toml`),
      [
        `name = "${escapeTomlBasicString(agentName)}"`,
        `description = "${escapeTomlBasicString(description)}"`,
        modelComment,
        'developer_instructions = """',
        "This custom agent was generated from a Claude agent definition.",
        "Preserve the source role intent, but adapt execution to current Codex semantics.",
        "",
        body.trim(),
        '"""',
        ""
      ].filter((line): line is string => line !== null).join("\n")
    );
  }
}

function buildConversionReport(
  source: SourcePlugin,
  hookReport: ReturnType<typeof translateClaudeHooksToCodex> | null
): string {
  const sourceHookPath = findClaudeHookConfig(source.root);

  return [
    "# Conversion Report",
    "",
    `- Source plugin: \`${source.manifest.name}\``,
    `- Source root: \`${source.root}\``,
    "",
    "## Directly Preserved",
    "",
    "- Claude manifest metadata",
    "- `skills/`",
    "- `.mcp.json` when present",
    "- `.app.json` when present",
    "- `assets/` when present",
    "",
    "## Adapted For Codex",
    "",
    "- `commands/*.md` become generated Codex skills under `skills/command-*`",
    "- `agents/*.md` become both generated Codex skills under `skills/agent-*` and custom agent TOML files under `.codex/agents/`",
    sourceHookPath === null
      ? "- No Claude hook config was discovered in supported source locations"
      : hookReport?.generatedHookConfigPath === null
        ? `- Claude hook config from \`${path.relative(source.root, sourceHookPath)}\` is preserved under \`compat/claude/\`; no safe Codex translation was generated`
        : `- Claude hook config from \`${path.relative(source.root, sourceHookPath)}\` is preserved under \`compat/claude/\` and a conservative translation was generated at \`.codex/hooks.json\``,
    "- Raw Claude-only source is preserved under `compat/claude/`",
    hookReport === null
      ? null
      : `- Hook translation summary: ${hookReport.translatedHandlerCount} translated, ${hookReport.skippedHandlerCount} skipped`,
    "",
    "## Known Gaps",
    "",
    "- This tool preserves behavior text, but it does not guarantee marketplace-perfect semantic parity for every harness-specific runtime feature.",
    "- Codex-native app/UI behavior still requires follow-up work when the original Claude plugin depends on slash-command UX or Claude-only subagent fields.",
    "- Claude hook translation is intentionally conservative. Unsupported events, `if` conditions, async hooks, and non-command handlers remain in the preserved Claude source.",
    ""
  ].filter((line): line is string => line !== null).join("\n");
}

function listMarkdownFiles(directoryPath: string): string[] {
  if (!existsSync(directoryPath)) {
    return [];
  }

  return listMarkdownFilesRecursive(directoryPath)
    .map((filePath) => path.relative(directoryPath, filePath))
    .sort((left, right) => left.localeCompare(right));
}

function copyPath(sourcePath: string, destinationPath: string): void {
  if (!existsSync(sourcePath)) {
    return;
  }

  if (statSync(sourcePath).isDirectory()) {
    copyTree(sourcePath, destinationPath);
    return;
  }

  ensureParent(destinationPath);
  cpSync(sourcePath, destinationPath, { force: true });
}

function copyTree(sourcePath: string, destinationPath: string): void {
  if (existsSync(destinationPath)) {
    rmSync(destinationPath, { recursive: true, force: true });
  }
  ensureParent(destinationPath);
  cpSync(sourcePath, destinationPath, {
    recursive: true,
    filter: (candidatePath) => {
      const baseName = path.basename(candidatePath);
      return !CLAUDE_COPY_IGNORE_NAMES.has(baseName);
    }
  });
}

function ensureParent(filePath: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
}

function writeJson(filePath: string, payload: unknown): void {
  ensureParent(filePath);
  writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function writeText(filePath: string, content: string): void {
  ensureParent(filePath);
  writeFileSync(filePath, content, "utf8");
}

function buildCodexRuntimeNotes(
  source: SourcePlugin,
  hookReport: ReturnType<typeof translateClaudeHooksToCodex>
): string {
  const lines = [
    "# Codex Local Runtime Notes",
    "",
    "This directory contains Codex surfaces that live outside plugin manifests in current Codex releases.",
    "",
    "- Custom agents belong under `.codex/agents/*.toml`.",
    "- Hooks belong in `.codex/hooks.json` or `~/.codex/hooks.json`.",
    `- The original Claude hook config from \`${path.relative(source.root, hookReport.sourceHookPath)}\` is preserved under \`plugins/<plugin-name>/compat/claude/hooks.json\`.`,
    hookReport.generatedHookConfigPath === null
      ? "- No Codex hook translation was generated because none of the Claude hooks were safely portable."
      : `- Generated Codex hooks: ${hookReport.translatedHandlerCount}. Skipped Claude handlers: ${hookReport.skippedHandlerCount}.`,
    ""
  ];

  if (hookReport.skippedReasons.length > 0) {
    lines.push("## Skipped Hook Cases", "");
    for (const reason of hookReport.skippedReasons) {
      lines.push(`- ${reason}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function truncate(value: string, limit: number): string {
  const normalized = value.trim().replaceAll(/\s+/gu, " ");
  if (normalized.length <= limit) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

function titleCaseCategory(value: string): string {
  const normalized = value.replaceAll(/[-_]+/gu, " ").trim();
  if (normalized.length === 0) {
    return "Productivity";
  }
  return normalized
    .split(/\s+/u)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1).toLowerCase()}`)
    .join(" ");
}

function possessive(value: string): string {
  return value.endsWith("s") ? `${value}'` : `${value}'s`;
}

function normalizeCodexAgentName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/gu, "_")
    .replaceAll(/_+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "");
}

function escapeYamlDoubleQuoted(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"");
}

function escapeTomlBasicString(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"");
}

function assertClaudePluginManifestRecord(value: unknown, manifestPath: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`Plugin manifest at ${manifestPath} must be a JSON object.`);
  }

  return value;
}

function toClaudePluginManifest(value: Record<string, unknown>, manifestPath: string): ClaudePluginManifest {
  const name = value.name;
  if (typeof name !== "string" || name.trim().length === 0) {
    throw new Error(`Plugin manifest at ${manifestPath} is missing a valid 'name'.`);
  }

  const manifest: ClaudePluginManifest = { name };

  if (typeof value.description === "string") {
    manifest.description = value.description;
  }
  if (typeof value.version === "string") {
    manifest.version = value.version;
  }
  if (isPluginAuthor(value.author)) {
    manifest.author = value.author;
  }
  if (typeof value.homepage === "string") {
    manifest.homepage = value.homepage;
  }
  if (typeof value.repository === "string") {
    manifest.repository = value.repository;
  }
  if (typeof value.license === "string") {
    manifest.license = value.license;
  }
  if (Array.isArray(value.keywords) && value.keywords.every((entry) => typeof entry === "string")) {
    manifest.keywords = value.keywords;
  }
  if (typeof value.category === "string") {
    manifest.category = value.category;
  }

  return manifest;
}

function isPluginAuthor(value: unknown): value is NonNullable<ClaudePluginManifest["author"]> {
  if (!isRecord(value)) {
    return false;
  }
  if (typeof value.name !== "string") {
    return false;
  }
  if ("email" in value && typeof value.email !== "string") {
    return false;
  }
  if ("url" in value && typeof value.url !== "string") {
    return false;
  }
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveSourcePluginRoot(sourceRootInput: string, pluginName?: string): string {
  const candidates = collectSourcePluginCandidates(sourceRootInput);

  if (candidates.length === 0) {
    throw new Error(
      `Could not locate a Claude plugin root under ${sourceRootInput}. Expected .claude-plugin/plugin.json at the root, plugin/, or plugins/<name>/.`
    );
  }

  const byManifestName = pluginName === undefined
    ? candidates
    : candidates.filter((candidate) => candidate.manifestName === pluginName);

  const matchingCandidates = byManifestName.length > 0 ? byManifestName : candidates;
  const sortedCandidates = matchingCandidates.sort((left, right) => left.priority - right.priority);

  if (pluginName !== undefined && byManifestName.length === 0) {
    const available = candidates.map((candidate) => `${candidate.manifestName}@${candidate.root}`).sort();
    throw new Error(
      `No plugin named ${pluginName} was found under ${sourceRootInput}. Available candidates: ${available.join(", ")}`
    );
  }

  if (sortedCandidates.length > 1 && pluginName === undefined) {
    const available = sortedCandidates.map((candidate) => `${candidate.manifestName}@${candidate.root}`).sort();
    throw new Error(
      `Source path ${sourceRootInput} contains multiple plugins (${available.join(", ")}). Pass --plugin <name> to select one.`
    );
  }

  return sortedCandidates[0]!.root;
}

function hasInlineMcpServers(rawManifest: Record<string, unknown>): boolean {
  return isRecord(rawManifest.mcpServers);
}

function writeInlineMcpConfigIfNeeded(source: SourcePlugin, pluginRoot: string): void {
  const mcpPath = path.join(pluginRoot, ".mcp.json");
  if (existsSync(mcpPath)) {
    return;
  }

  if (hasInlineMcpServers(source.rawManifest)) {
    writeJson(mcpPath, source.rawManifest.mcpServers);
  }
}

function removeCopiedClaudeMarketplaceManifest(pluginRoot: string): void {
  const nestedMarketplacePath = path.join(pluginRoot, ".claude-plugin", "marketplace.json");
  if (existsSync(nestedMarketplacePath)) {
    rmSync(nestedMarketplacePath, { force: true });
  }
}

function collectSourcePluginCandidates(
  sourceRootInput: string
): Array<{ root: string; manifestName: string; priority: number }> {
  const candidates: Array<{ root: string; manifestName: string; priority: number }> = [];

  const directRoot = sourceRootInput;
  const directManifestPath = path.join(directRoot, ".claude-plugin", "plugin.json");
  if (existsSync(directManifestPath)) {
    candidates.push({
      root: directRoot,
      manifestName: readManifestName(directManifestPath),
      priority: 3
    });
  }

  const pluginDirRoot = path.join(sourceRootInput, "plugin");
  const pluginDirManifestPath = path.join(pluginDirRoot, ".claude-plugin", "plugin.json");
  if (existsSync(pluginDirManifestPath)) {
    candidates.push({
      root: pluginDirRoot,
      manifestName: readManifestName(pluginDirManifestPath),
      priority: 1
    });
  }

  const pluginsRoot = path.join(sourceRootInput, "plugins");
  if (existsSync(pluginsRoot) && statSync(pluginsRoot).isDirectory()) {
    for (const entry of readdirSync(pluginsRoot)) {
      const candidateRoot = path.join(pluginsRoot, entry);
      const manifestPath = path.join(candidateRoot, ".claude-plugin", "plugin.json");
      if (!existsSync(manifestPath)) {
        continue;
      }
      candidates.push({
        root: candidateRoot,
        manifestName: readManifestName(manifestPath),
        priority: 2
      });
    }
  }

  return candidates;
}

function readManifestName(manifestPath: string): string {
  const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as { name?: unknown };
  if (typeof parsed.name !== "string" || parsed.name.length === 0) {
    throw new Error(`Invalid plugin manifest name at ${manifestPath}`);
  }
  return parsed.name;
}
