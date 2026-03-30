# Spec Compliance and Polish Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Address 11 issues from the releasability analysis to bring the transcoder into full spec compliance with both Claude Code and Codex CLI platforms.

**Architecture:** Four commits grouped by theme. Each commit is independently testable. All changes are additive or corrective -- no architectural changes to the existing transcoding pipeline.

**Tech Stack:** TypeScript, Node.js native test runner, Codex CLI 0.117.0 for runtime validation.

---

## Task 1: Add `sanitizeSkillName()` to `rules.ts`

**Files:**
- Modify: `src/rules.ts`
- Test: `tests/transcode.test.ts`

**Step 1: Write the failing test**

Add to `tests/transcode.test.ts`:

```typescript
test("sanitizeSkillName enforces Codex SKILL.md name constraints", () => {
  // Import at top of file: import { sanitizeSkillName } from "../src/rules.js";

  // Lowercase
  assert.equal(sanitizeSkillName("My-Skill"), "my-skill");

  // Replace invalid chars with hyphens
  assert.equal(sanitizeSkillName("foo_bar.baz"), "foo-bar-baz");

  // Collapse consecutive hyphens
  assert.equal(sanitizeSkillName("foo---bar"), "foo-bar");

  // Strip leading/trailing hyphens
  assert.equal(sanitizeSkillName("-foo-bar-"), "foo-bar");

  // Truncate to 64 chars at hyphen boundary
  const long = "a-" + "b".repeat(64);
  const result = sanitizeSkillName(long);
  assert.ok(result.length <= 64);
  assert.ok(!result.endsWith("-"));

  // Already valid passthrough
  assert.equal(sanitizeSkillName("command-demo-start"), "command-demo-start");

  // Empty edge case
  assert.equal(sanitizeSkillName("---"), "");
});
```

**Step 2: Run test to verify it fails**

Run: `npm run test`
Expected: FAIL with "sanitizeSkillName is not a function" or import error

**Step 3: Write the implementation**

Add to `src/rules.ts`:

```typescript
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
```

**Step 4: Run test to verify it passes**

Run: `npm run check`
Expected: All tests pass, typecheck clean

**Step 5: Do NOT commit yet -- continue to Task 2**

---

## Task 2: Wire `sanitizeSkillName` into skill generation and update `openai.yaml` and `brandColor`

**Files:**
- Modify: `src/transcode.ts:245-331` (generateCommandSkills, generateAgentSkills)
- Modify: `src/transcode.ts:169-210` (buildCodexManifest)
- Test: `tests/transcode.test.ts`

**Step 1: Write the failing test**

Add to `tests/transcode.test.ts`:

```typescript
test("generated openai.yaml includes products list and skill names are sanitized", () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "agent-plugin-transcoder-"));
  const sourceRoot = path.join(tempRoot, "source-plugin");
  const outputRoot = path.join(tempRoot, "build");

  mkdirSync(path.join(sourceRoot, ".claude-plugin"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "commands"), { recursive: true });

  writeFileSync(
    path.join(sourceRoot, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      name: "yaml-test-plugin",
      description: "Test",
      version: "0.1.0",
      brandColor: "#FF5733"
    }, null, 2),
    "utf8"
  );
  writeFileSync(
    path.join(sourceRoot, "commands", "My_Command.md"),
    "---\ndescription: Test command\n---\n\nDo the thing.\n",
    "utf8"
  );

  transcodePlugin({
    sourceRoot,
    outputRoot,
    marketplaceName: "test-market",
    marketplaceDisplayName: "Test Market"
  });

  const codexPlugin = path.join(outputRoot, "yaml-test-plugin", "codex", "plugins", "yaml-test-plugin");
  const yamlContent = readFileSync(
    path.join(codexPlugin, "skills", "command-my-command", "agents", "openai.yaml"),
    "utf8"
  );
  assert.match(yamlContent, /products:/u);
  assert.match(yamlContent, /- Codex/u);

  const skillMd = readFileSync(
    path.join(codexPlugin, "skills", "command-my-command", "SKILL.md"),
    "utf8"
  );
  assert.match(skillMd, /^name: command-my-command$/mu);

  const codexManifest = JSON.parse(
    readFileSync(path.join(codexPlugin, ".codex-plugin", "plugin.json"), "utf8")
  ) as { interface?: { brandColor?: string } };
  assert.equal(codexManifest.interface?.brandColor, "#FF5733");
});
```

**Step 2: Run test to verify it fails**

Run: `npm run test`
Expected: FAIL -- `products:` not found in openai.yaml, brandColor is `#0F766E`

**Step 3: Update `generateCommandSkills()` in `src/transcode.ts`**

Import `sanitizeSkillName` from `./rules.js` (add to existing import).

Replace lines 253-286 of `generateCommandSkills()`:

```typescript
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
```

**Step 4: Update `generateAgentSkills()` in `src/transcode.ts`**

Replace lines 298-331 similarly:

```typescript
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
```

**Step 5: Update `buildCodexManifest()` in `src/transcode.ts`**

Replace the hardcoded `brandColor` line (`"brandColor": "#0F766E"`) with:

```typescript
      brandColor: extractBrandColor(source.rawManifest)
```

Add helper function:

```typescript
function extractBrandColor(rawManifest: Record<string, unknown>): string {
  const value = rawManifest.brandColor;
  if (typeof value === "string" && /^#[0-9a-fA-F]{6}$/u.test(value)) {
    return value;
  }
  return "#0F766E";
}
```

**Step 6: Fix existing test expectations**

The existing test at line 100 checks for `command-demo-start` skill path -- this still works since `sanitizeSkillName("command-demo-start")` returns `"command-demo-start"` unchanged. But verify the agent skill path expectation at line 102 -- `agent-demo-agent` is also already valid. No test changes needed for existing tests.

**Step 7: Run all tests and typecheck**

Run: `npm run check`
Expected: All tests pass including the new one, typecheck clean

**Step 8: Commit**

```bash
git add src/rules.ts src/transcode.ts tests/transcode.test.ts
git commit -m "fix: enforce Codex SKILL.md name constraints, add products field to openai.yaml, support brandColor passthrough"
```

---

## Task 3: Create `src/agents-md.ts` module

**Files:**
- Create: `src/agents-md.ts`
- Modify: `src/transcode.ts` (wire into buildCodexPackage)
- Test: `tests/transcode.test.ts`

**Step 1: Write the failing test**

Add to `tests/transcode.test.ts`:

```typescript
test("generates AGENTS.md for Codex package with skills, agents, and hook summary", () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "agent-plugin-transcoder-"));
  const sourceRoot = path.join(tempRoot, "source-plugin");
  const outputRoot = path.join(tempRoot, "build");

  mkdirSync(path.join(sourceRoot, ".claude-plugin"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "skills", "real-skill"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "commands"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "agents"), { recursive: true });

  writeFileSync(
    path.join(sourceRoot, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "agentsmd-test", description: "Test", version: "0.1.0" }, null, 2),
    "utf8"
  );
  writeFileSync(
    path.join(sourceRoot, "skills", "real-skill", "SKILL.md"),
    "---\nname: real-skill\ndescription: A real skill\n---\n\nBody.\n",
    "utf8"
  );
  writeFileSync(
    path.join(sourceRoot, "commands", "do-thing.md"),
    "---\ndescription: Does the thing\n---\n\nDo it.\n",
    "utf8"
  );
  writeFileSync(
    path.join(sourceRoot, "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: Reviews code\n---\n\nReview.\n",
    "utf8"
  );
  writeFileSync(
    path.join(sourceRoot, "hooks.json"),
    JSON.stringify({
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo ok" }] }]
      }
    }, null, 2),
    "utf8"
  );

  transcodePlugin({
    sourceRoot,
    outputRoot,
    marketplaceName: "test-market",
    marketplaceDisplayName: "Test Market"
  });

  const agentsMd = readFileSync(
    path.join(outputRoot, "agentsmd-test", "codex", "AGENTS.md"),
    "utf8"
  );

  assert.match(agentsMd, /# agentsmd-test/u);
  assert.match(agentsMd, /## Available Skills/u);
  assert.match(agentsMd, /real-skill/u);
  assert.match(agentsMd, /command-do-thing/u);
  assert.match(agentsMd, /## Custom Agents/u);
  assert.match(agentsMd, /reviewer/u);
  assert.match(agentsMd, /## Hooks/u);
  assert.match(agentsMd, /codex_hooks/u);
  assert.match(agentsMd, /UserPromptSubmit/u);
  assert.match(agentsMd, /## Boundaries/u);
  assert.match(agentsMd, /compat/u);
});
```

**Step 2: Run test to verify it fails**

Run: `npm run test`
Expected: FAIL -- AGENTS.md file does not exist

**Step 3: Create `src/agents-md.ts`**

```typescript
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
        ? groups.reduce((sum, group) => {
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
```

**Step 4: Wire into `buildCodexPackage()` in `src/transcode.ts`**

Add import at top of `src/transcode.ts`:

```typescript
import { generateAgentsMd } from "./agents-md.js";
```

Add after the `writeText(path.join(pluginRoot, "PORTING_NOTES.md"), ...)` line (around line 165), before the return:

```typescript
  writeText(
    path.join(destinationRoot, "AGENTS.md"),
    generateAgentsMd(source.manifest.name, pluginRoot, destinationRoot, hookReport)
  );
```

**Step 5: Run all tests and typecheck**

Run: `npm run check`
Expected: All tests pass including the new AGENTS.md test, typecheck clean

**Step 6: Commit**

```bash
git add src/agents-md.ts src/transcode.ts tests/transcode.test.ts
git commit -m "feat: generate AGENTS.md for Codex packages with skill/agent/hook summary"
```

---

## Task 4: Add comment to `writeWrapperScript` in `hooks.ts`

**Files:**
- Modify: `src/hooks.ts:326`

**Step 1: Add the comment**

Add above the `writeWrapperScript` function definition at line 326:

```typescript
// Codex CLI executes shell commands with /bin/zsh -lc (login shell).
// We use /bin/sh -lc for portability; the -l flag is intentional to
// match Codex's native behavior. Validated against Codex CLI 0.117.0.
```

**Step 2: Run typecheck**

Run: `npm run check`
Expected: Pass

**Step 3: Do NOT commit yet -- continue to Task 5**

---

## Task 5: Add Codex hook runtime smoke test

**Files:**
- Modify: `src/runtime-smoke.ts`

**Step 1: Add a new smoke check function**

Add after `runCodexHookTranslationSmoke` (around line 299):

```typescript
function runCodexHookRuntimeSmoke(codexRoot: string): SmokeCheck {
  if (!hasCommand("codex")) {
    return {
      name: "Codex hook runtime",
      status: "skipped",
      detail: "`codex` CLI is not available on PATH."
    };
  }

  const version = getCodexVersion();
  if (version === null || version < 117) {
    return {
      name: "Codex hook runtime",
      status: "skipped",
      detail: `Codex CLI version ${version ?? "unknown"} is below 0.117.0; hooks require codex_hooks feature added in 0.117.0.`
    };
  }

  const markerPath = path.join(codexRoot, ".codex-hook-runtime-marker.txt");

  try {
    execFileSync("git", ["init", "-q"], { cwd: codexRoot, stdio: "ignore" });
  } catch {
    // Already a git repo or git not available
  }

  const testHooksPath = path.join(codexRoot, ".codex", "hooks-runtime-test.json");
  writeJson(testHooksPath, {
    hooks: {
      SessionStart: [
        {
          matcher: "startup",
          hooks: [
            {
              type: "command",
              command: `echo codex-hook-runtime-ok >> "${markerPath}"`,
              timeout: 10
            }
          ]
        }
      ]
    }
  });

  const originalHooksPath = path.join(codexRoot, ".codex", "hooks.json");
  const originalHooksBackup = existsSync(originalHooksPath) ? readFileSync(originalHooksPath, "utf8") : null;

  try {
    writeText(originalHooksPath, readFileSync(testHooksPath, "utf8"));

    execFileSync(
      "codex",
      [
        "exec",
        "--enable", "codex_hooks",
        "--skip-git-repo-check",
        "--sandbox", "danger-full-access",
        "--json",
        "echo hello"
      ],
      {
        cwd: codexRoot,
        encoding: "utf8",
        stdio: "ignore",
        timeout: 30000
      }
    );

    if (!existsSync(markerPath)) {
      return {
        name: "Codex hook runtime",
        status: "failed",
        detail: "Codex exec completed but SessionStart hook did not fire (marker file missing)."
      };
    }

    const marker = readFileSync(markerPath, "utf8");
    if (!marker.includes("codex-hook-runtime-ok")) {
      return {
        name: "Codex hook runtime",
        status: "failed",
        detail: `Marker file exists but content unexpected: ${JSON.stringify(marker)}`
      };
    }

    return {
      name: "Codex hook runtime",
      status: "passed",
      detail: "Codex CLI fired SessionStart hook via generated hooks.json. Hook format confirmed."
    };
  } catch (error) {
    return {
      name: "Codex hook runtime",
      status: "failed",
      detail: extractProcessErrorOutput(error)
    };
  } finally {
    if (originalHooksBackup !== null) {
      writeText(originalHooksPath, originalHooksBackup);
    }
    try { rmSync(testHooksPath, { force: true }); } catch { /* ignore */ }
    try { rmSync(markerPath, { force: true }); } catch { /* ignore */ }
  }
}

function getCodexVersion(): number | null {
  try {
    const output = execFileSync("codex", ["--version"], { encoding: "utf8" }).trim();
    const match = /(\d+)\.(\d+)\.(\d+)/u.exec(output);
    if (match === null) {
      return null;
    }
    return Number(match[2]);
  } catch {
    return null;
  }
}
```

**Step 2: Add `rmSync` to the import**

Update the import at line 4:

```typescript
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
```

**Step 3: Wire into the checks array in `main()`**

Add to the `checks` array (around line 41), after `runCodexHookTranslationSmoke`:

```typescript
    runCodexHookRuntimeSmoke(generatedCodexRoot),
```

**Step 4: Run typecheck**

Run: `npm run typecheck`
Expected: Pass

**Step 5: Do NOT commit yet -- continue to Task 6**

---

## Task 6: Update compatibility notes

**Files:**
- Modify: `docs/compatibility-notes-2026-03.md`

**Step 1: Update the file**

Replace the full contents with:

```markdown
# Compatibility Notes: Late March 2026

This file records the public documentation assumptions the transcoder currently follows.

## Anthropic

Official docs reviewed:

- Claude Code hooks: <https://code.claude.com/docs/en/hooks>
- Claude Code subagents: <https://code.claude.com/docs/en/sub-agents>
- Claude Code plugins: <https://code.claude.com/docs/en/plugins-reference>
- Claude Code skills: <https://code.claude.com/docs/en/skills>

Current implications:

- Claude subagents are markdown files with YAML frontmatter.
- Plugin-provided Claude subagents can live under `agents/`.
- Plugin subagents have restrictions: `hooks`, `mcpServers`, and `permissionMode` are ignored when loaded from plugins.
- Claude hooks support richer behavior than the currently documented Codex hook surface, including async command hooks.
- Claude supports 25 hook events: `SessionStart`, `InstructionsLoaded`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `Notification`, `SubagentStart`, `SubagentStop`, `TaskCreated`, `TaskCompleted`, `Stop`, `StopFailure`, `TeammateIdle`, `ConfigChange`, `CwdChanged`, `FileChanged`, `WorktreeCreate`, `WorktreeRemove`, `PreCompact`, `PostCompact`, `Elicitation`, `ElicitationResult`, `SessionEnd`.

## OpenAI

Official docs reviewed:

- Codex overview: <https://developers.openai.com/codex>
- Codex plugins: <https://developers.openai.com/codex/plugins>
- Codex plugin building: <https://developers.openai.com/codex/plugins/build>
- Codex skills: <https://developers.openai.com/codex/skills>
- Codex hooks: <https://developers.openai.com/codex/hooks>
- Codex subagents: <https://developers.openai.com/codex/subagents>
- Codex configuration: <https://developers.openai.com/codex/config-reference>

Current implications:

- Codex skills are the authoring format; plugins are the installable distribution unit.
- Codex skills support optional `agents/openai.yaml` metadata with `policy.products` (list: `Codex`, `Chatgpt`, `Atlas`) and `policy.allow_implicit_invocation`.
- SKILL.md name constraints: max 64 characters, lowercase letters/numbers/hyphens only, no leading/trailing/consecutive hyphens, must match parent directory name.
- Codex hooks are behind the `codex_hooks` feature flag (disabled by default). Enable with `codex features enable codex_hooks`.
- Codex hooks live at `.codex/hooks.json` or `~/.codex/hooks.json`.
- Codex supports 5 hook events: `SessionStart`, `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`.
- `PreToolUse` and `PostToolUse` matchers currently only support `Bash`.
- Codex custom agents are `.codex/agents/*.toml` with `name`, `description`, `developer_instructions`, and flattened `config.toml` keys.
- Codex CLI executes shell commands with `/bin/zsh -lc` (login shell). Wrapper scripts use `/bin/sh -lc` for portability.
- Hook JSON format validated against Codex CLI 0.117.0.

## Transcoder policy

- Generate Claude plugin bundles directly from the source repo.
- Generate Codex plugin bundles for skills, MCP, apps, and assets.
- Generate `AGENTS.md` at the Codex package root with skill/agent/hook inventory and boundaries.
- Translate Claude `commands/` into Codex compatibility skills with sanitized names.
- Translate Claude `agents/` into both Codex compatibility skills and `.codex/agents/*.toml`.
- Generated `agents/openai.yaml` files include `policy.products: [Codex]`.
- Translate the conservative Claude hook subset that matches documented Codex hook behavior into `.codex/hooks.json`.
- Preserve unsupported Claude hook cases for manual review instead of automatically rewriting them.
- Pass through `brandColor` from source manifest if present; fall back to `#0F766E`.
```

**Step 2: Run typecheck (ensure no regressions)**

Run: `npm run check`
Expected: Pass

**Step 3: Commit**

```bash
git add src/hooks.ts src/runtime-smoke.ts docs/compatibility-notes-2026-03.md
git commit -m "docs: update compat notes with verified specs, add hook runtime smoke test"
```

---

## Task 7: Add marketplace comment and model hint in TOML agents

**Files:**
- Modify: `src/transcode.ts:143-163` (marketplace write)
- Modify: `src/transcode.ts:334-361` (generateCodexAgents)
- Test: `tests/transcode.test.ts`

**Step 1: Write the failing test**

Add to `tests/transcode.test.ts`:

```typescript
test("generated Codex agent TOML includes model hint comment when source has model field", () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "agent-plugin-transcoder-"));
  const sourceRoot = path.join(tempRoot, "source-plugin");
  const outputRoot = path.join(tempRoot, "build");

  mkdirSync(path.join(sourceRoot, ".claude-plugin"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "agents"), { recursive: true });

  writeFileSync(
    path.join(sourceRoot, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "model-hint-test", description: "Test", version: "0.1.0" }, null, 2),
    "utf8"
  );
  writeFileSync(
    path.join(sourceRoot, "agents", "fast-agent.md"),
    "---\nname: fast-agent\ndescription: Fast agent\nmodel: sonnet\n---\n\nBe fast.\n",
    "utf8"
  );

  transcodePlugin({
    sourceRoot,
    outputRoot,
    marketplaceName: "test-market",
    marketplaceDisplayName: "Test Market"
  });

  const tomlContent = readFileSync(
    path.join(outputRoot, "model-hint-test", "codex", ".codex", "agents", "fast-agent.toml"),
    "utf8"
  );
  assert.match(tomlContent, /# source_model = "sonnet"/u);
});
```

**Step 2: Run test to verify it fails**

Run: `npm run test`
Expected: FAIL -- `source_model` comment not found

**Step 3: Add marketplace comment in `buildCodexPackage()`**

In `src/transcode.ts`, add a comment above the marketplace JSON write (around line 143):

```typescript
  // Marketplace format per https://developers.openai.com/codex/plugins/build
  writeJson(path.join(destinationRoot, ".agents", "plugins", "marketplace.json"), {
```

**Step 4: Update `generateCodexAgents()` in `src/transcode.ts`**

Update the TOML generation to include model hint. Replace the TOML writing block:

```typescript
    const modelComment = typeof metadata.model === "string" && metadata.model.trim().length > 0
      ? `# source_model = "${escapeTomlBasicString(metadata.model)}"  # Claude-specific; adjust for Codex\n`
      : "";
    writeText(
      path.join(codexAgentsRoot, `${agentKey}.toml`),
      [
        `name = "${escapeTomlBasicString(agentName)}"`,
        `description = "${escapeTomlBasicString(description)}"`,
        modelComment.length > 0 ? modelComment.trimEnd() : null,
        'developer_instructions = """',
        "This custom agent was generated from a Claude agent definition.",
        "Preserve the source role intent, but adapt execution to current Codex semantics.",
        "",
        body.trim(),
        '"""',
        ""
      ].filter((line): line is string => line !== null).join("\n")
    );
```

**Step 5: Run all tests and typecheck**

Run: `npm run check`
Expected: All tests pass, typecheck clean

**Step 6: Do NOT commit yet -- continue to Task 8**

---

## Task 8: Move .gitignore contents to git exclude

**Files:**
- Delete: `.gitignore` (untracked)
- Modify: `.git/info/exclude`

**Step 1: Read current `.git/info/exclude`**

Check what's already in it (may have default content from `git init`).

**Step 2: Write the exclude file**

Append or replace `.git/info/exclude` with:

```
# Transcoder excludes (moved from .gitignore)
__pycache__/
*.pyc
.pytest_cache/
.venv/
venv/
dist/
build/
*.egg-info/
examples/build/
examples/benchmarks/sources/
examples/benchmarks/build/
examples/benchmarks/benchmark-report.md
node_modules/
```

**Step 3: Delete the untracked .gitignore**

```bash
rm .gitignore
```

**Step 4: Verify git status shows the .gitignore is gone and no new tracked files appeared**

```bash
git status
```

Expected: `.gitignore` no longer in untracked files, no build artifacts appearing

**Step 5: Commit**

```bash
git add src/transcode.ts tests/transcode.test.ts
git commit -m "polish: add marketplace source comment, model hint in Codex agent TOML, use git exclude"
```

Note: `.git/info/exclude` is not tracked by git (it's inside `.git/`), so it won't appear in the commit. The `.gitignore` deletion also won't appear since it was never tracked.

---

## Task 9: Final verification

**Step 1: Run full check suite**

```bash
npm run check
```

Expected: Typecheck clean, all tests pass (original 5 + 3 new = 8 tests)

**Step 2: Run runtime smoke tests (optional, requires CLI tools)**

```bash
npm run runtime-smoke
```

Expected: All checks pass or skip gracefully

**Step 3: Verify the 4 commits**

```bash
git log --oneline -4
```

Expected:
```
<hash> polish: add marketplace source comment, model hint in Codex agent TOML, use git exclude
<hash> docs: update compat notes with verified specs, add hook runtime smoke test
<hash> feat: generate AGENTS.md for Codex packages with skill/agent/hook summary
<hash> fix: enforce Codex SKILL.md name constraints, add products field to openai.yaml, support brandColor passthrough
```
