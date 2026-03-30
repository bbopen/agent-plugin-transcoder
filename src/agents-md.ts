import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import type { HookTranslationReport } from "./hooks.js";
import { parseMarkdownWithFrontmatter } from "./markdown.js";

interface SkillEntry {
  name: string;
  description: string;
}

interface AgentEntry {
  name: string;
  description: string;
  fileName: string;
}

export function generateAgentsMd(
  pluginName: string,
  codexPluginRoot: string,
  codexRoot: string,
  hookReport: HookTranslationReport | null
): string {
  const skills = collectSkillEntries(path.join(codexPluginRoot, "skills"));
  const agents = collectAgentEntries(path.join(codexRoot, ".codex", "agents"));
  const hasMcp = existsSync(path.join(codexPluginRoot, ".mcp.json"));
  const hasHooks = hookReport !== null && hookReport.translatedHandlerCount > 0;

  const lines: string[] = [];

  lines.push(`# ${pluginName}`, "");

  if (skills.length > 0) {
    lines.push("## Available Skills", "");
    for (const skill of skills) {
      lines.push(`- \`${skill.name}\` -- ${skill.description}`);
    }
    lines.push("");
  }

  if (agents.length > 0) {
    lines.push("## Custom Agents", "");
    for (const agent of agents) {
      lines.push(`- \`${agent.name}\` -- ${agent.description} (\`.codex/agents/${agent.fileName}\`)`);
    }
    lines.push("");
  }

  if (hasHooks && hookReport !== null) {
    lines.push("## Hooks", "");
    lines.push("> Hooks require the `codex_hooks` feature to be enabled:");
    lines.push("> `codex features enable codex_hooks`");
    lines.push("");
    const eventCounts = collectHookEventCounts(hookReport);
    for (const [event, count] of eventCounts) {
      lines.push(`- **${event}**: ${count} handler${count === 1 ? "" : "s"}`);
    }
    lines.push("");
    lines.push(`See \`.codex/hooks.json\` for details. Original Claude hooks preserved at \`plugins/${pluginName}/compat/claude/hooks.json\`.`);
    lines.push("");
  }

  lines.push("## Configuration Notes", "");
  if (hasMcp) {
    lines.push(`- MCP servers are configured via \`.mcp.json\` in the plugin directory. For project-level MCP config, add \`[mcp_servers.*]\` entries to \`.codex/config.toml\`.`);
  }
  lines.push(`- This plugin was transcoded from a Claude plugin. Some Claude-specific behaviors (subagent fields like \`model\`, \`tools\`, \`maxTurns\`) were omitted. See \`plugins/${pluginName}/compat/claude/\` for originals.`);
  lines.push("");

  lines.push("## Boundaries", "");
  lines.push(`- Do not modify files under \`plugins/${pluginName}/compat/\` -- these are preserved source artifacts.`);
  if (hasHooks) {
    lines.push("- Do not modify generated hook wrapper scripts under `.codex/hooks/generated/`.");
  }
  lines.push("");

  return lines.join("\n");
}

function collectSkillEntries(skillsRoot: string): SkillEntry[] {
  if (!existsSync(skillsRoot) || !statSync(skillsRoot).isDirectory()) {
    return [];
  }

  const entries: SkillEntry[] = [];
  for (const dirName of readdirSync(skillsRoot).sort()) {
    const skillMdPath = path.join(skillsRoot, dirName, "SKILL.md");
    if (!existsSync(skillMdPath)) {
      continue;
    }
    const content = readFileSync(skillMdPath, "utf8");
    const { metadata } = parseMarkdownWithFrontmatter(content);
    entries.push({
      name: metadata.name ?? dirName,
      description: metadata.description ?? ""
    });
  }
  return entries;
}

function collectAgentEntries(agentsRoot: string): AgentEntry[] {
  if (!existsSync(agentsRoot) || !statSync(agentsRoot).isDirectory()) {
    return [];
  }

  const entries: AgentEntry[] = [];
  for (const fileName of readdirSync(agentsRoot).sort()) {
    if (!fileName.endsWith(".toml")) {
      continue;
    }
    const content = readFileSync(path.join(agentsRoot, fileName), "utf8");
    const name = extractTomlString(content, "name") ?? path.basename(fileName, ".toml");
    const description = extractTomlString(content, "description") ?? "";
    entries.push({ name, description, fileName });
  }
  return entries;
}

function extractTomlString(content: string, key: string): string | null {
  const match = new RegExp(`^\\s*${key}\\s*=\\s*"(.*?)"`, "mu").exec(content);
  return match?.[1] ?? null;
}

function collectHookEventCounts(report: HookTranslationReport): Array<[string, number]> {
  if (report.generatedHookConfigPath === null) {
    return [];
  }
  try {
    const hooks = JSON.parse(readFileSync(report.generatedHookConfigPath, "utf8")) as {
      hooks?: Record<string, unknown[]>;
    };
    if (hooks.hooks === undefined) {
      return [];
    }
    return Object.entries(hooks.hooks).map(([event, groups]) => {
      const count = Array.isArray(groups)
        ? groups.reduce((sum: number, group: unknown) => {
            const g = group as { hooks?: unknown[] };
            return sum + (Array.isArray(g.hooks) ? g.hooks.length : 0);
          }, 0)
        : 0;
      return [event, count] as [string, number];
    });
  } catch {
    return [];
  }
}
