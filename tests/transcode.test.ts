import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { transcodePlugin } from "../src/transcode.js";
import { sanitizeSkillName } from "../src/rules.js";
import { validateCodexPackage } from "../src/validation.js";

test("transcodes a Claude plugin into Claude and Codex outputs", () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "agent-plugin-transcoder-"));
  const sourceRoot = path.join(tempRoot, "source-plugin");
  const outputRoot = path.join(tempRoot, "build");

  mkdirSync(path.join(sourceRoot, ".claude-plugin"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "skills", "demo-skill"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "commands"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "agents"), { recursive: true });

  writeFileSync(
    path.join(sourceRoot, ".claude-plugin", "plugin.json"),
    JSON.stringify(
      {
        name: "demo-plugin",
        description: "Demo description",
        version: "1.2.3",
        author: { name: "Tester" },
        homepage: "https://example.com",
        repository: "https://github.com/example/demo-plugin",
        category: "productivity",
        mcpServers: {
          demo: {
            type: "http",
            url: "https://example.com/mcp"
          }
        }
      },
      null,
      2
    ),
    "utf8"
  );
  writeFileSync(
    path.join(sourceRoot, "skills", "demo-skill", "SKILL.md"),
    "---\nname: demo-skill\ndescription: Demo skill\n---\n\nHello.\n",
    "utf8"
  );
  writeFileSync(
    path.join(sourceRoot, "commands", "demo-start.md"),
    "---\ndescription: Start demo flow\n---\n\nInvoke the `demo-skill` skill.\n",
    "utf8"
  );
  writeFileSync(
    path.join(sourceRoot, "agents", "demo-agent.md"),
    "---\nname: demo-agent\ndescription: Use when demo role is needed\nmodel: claude\n---\n\n## Role\n\nAct like the demo agent.\n",
    "utf8"
  );
  writeFileSync(
    path.join(sourceRoot, "hooks.json"),
    JSON.stringify(
      {
        hooks: {
          PostToolUse: [
            {
              matcher: "Write",
              hooks: [
                {
                  type: "command",
                  command: "./scripts/run-tests.sh",
                  async: true
                }
              ]
            }
          ]
        }
      },
      null,
      2
    ),
    "utf8"
  );

  const message = transcodePlugin({
    sourceRoot,
    outputRoot,
    marketplaceName: "test-market",
    marketplaceDisplayName: "Test Market"
  });

  assert.match(message, /Generated packages/);

  const claudePlugin = path.join(outputRoot, "demo-plugin", "claude", "plugins", "demo-plugin");
  const codexPlugin = path.join(outputRoot, "demo-plugin", "codex", "plugins", "demo-plugin");
  const codexAgent = path.join(outputRoot, "demo-plugin", "codex", ".codex", "agents", "demo-agent.toml");

  const claudeManifest = readFileSync(path.join(claudePlugin, ".claude-plugin", "plugin.json"), "utf8");
  const codexManifest = readFileSync(path.join(codexPlugin, ".codex-plugin", "plugin.json"), "utf8");
  assert.match(claudeManifest, /"mcpServers"/u);
  assert.doesNotThrow(() => readFileSync(path.join(codexPlugin, "skills", "demo-skill", "SKILL.md"), "utf8"));
  assert.doesNotThrow(() => readFileSync(path.join(codexPlugin, "skills", "command-demo-start", "SKILL.md"), "utf8"));
  assert.doesNotThrow(() => readFileSync(path.join(codexPlugin, "skills", "command-demo-start", "agents", "openai.yaml"), "utf8"));
  assert.doesNotThrow(() => readFileSync(path.join(codexPlugin, "skills", "agent-demo-agent", "SKILL.md"), "utf8"));
  assert.doesNotThrow(() => readFileSync(path.join(codexPlugin, "skills", "agent-demo-agent", "agents", "openai.yaml"), "utf8"));
  assert.doesNotThrow(() => readFileSync(path.join(codexPlugin, "compat", "claude", "commands", "demo-start.md"), "utf8"));
  assert.doesNotThrow(() => readFileSync(path.join(codexPlugin, "compat", "claude", "hooks.json"), "utf8"));
  assert.doesNotThrow(() => readFileSync(path.join(codexPlugin, ".mcp.json"), "utf8"));
  assert.doesNotThrow(() => readFileSync(path.join(outputRoot, "demo-plugin", "codex", ".codex", "README.md"), "utf8"));
  assert.doesNotThrow(() => readFileSync(codexAgent, "utf8"));
  assert.doesNotMatch(codexManifest, /"hooks"/u);
  assert.match(codexManifest, /"mcpServers": "\.\/\.mcp\.json"/u);
});

test("auto-detects plugin roots inside marketplace-style repos and preserves nested files", () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "agent-plugin-transcoder-"));
  const repoRoot = path.join(tempRoot, "marketplace-repo");
  const pluginRoot = path.join(repoRoot, "plugin");
  const outputRoot = path.join(tempRoot, "build");

  mkdirSync(path.join(pluginRoot, ".claude-plugin"), { recursive: true });
  mkdirSync(path.join(pluginRoot, "hooks"), { recursive: true });
  mkdirSync(path.join(pluginRoot, "scripts"), { recursive: true });

  writeFileSync(
    path.join(pluginRoot, ".claude-plugin", "plugin.json"),
    JSON.stringify(
      {
        name: "nested-plugin",
        description: "Nested plugin",
        version: "0.1.0"
      },
      null,
      2
    ),
    "utf8"
  );
  writeFileSync(path.join(pluginRoot, ".claude-plugin", "CLAUDE.md"), "plugin notes\n", "utf8");
  writeFileSync(path.join(pluginRoot, "hooks", "hooks.json"), JSON.stringify({ hooks: {} }, null, 2), "utf8");
  writeFileSync(path.join(pluginRoot, "scripts", "run.js"), "console.log('hi');\n", "utf8");

  const message = transcodePlugin({
    sourceRoot: repoRoot,
    outputRoot,
    marketplaceName: "test-market",
    marketplaceDisplayName: "Test Market"
  });

  assert.match(message, /nested-plugin/u);
  assert.doesNotThrow(() =>
    readFileSync(path.join(outputRoot, "nested-plugin", "claude", "plugins", "nested-plugin", "hooks", "hooks.json"), "utf8")
  );
  assert.doesNotThrow(() =>
    readFileSync(path.join(outputRoot, "nested-plugin", "claude", "plugins", "nested-plugin", "scripts", "run.js"), "utf8")
  );
  assert.doesNotThrow(() =>
    readFileSync(
      path.join(outputRoot, "nested-plugin", "claude", "plugins", "nested-plugin", ".claude-plugin", "CLAUDE.md"),
      "utf8"
    )
  );
  assert.doesNotThrow(() =>
    readFileSync(path.join(outputRoot, "nested-plugin", "codex", "plugins", "nested-plugin", "compat", "claude", "hooks.json"), "utf8")
  );
});

test("prefers nested installable plugin roots over repo-level manifests when both exist", () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "agent-plugin-transcoder-"));
  const repoRoot = path.join(tempRoot, "mixed-repo");
  const repoManifestRoot = path.join(repoRoot, ".claude-plugin");
  const pluginRoot = path.join(repoRoot, "plugin");
  const outputRoot = path.join(tempRoot, "build");

  mkdirSync(repoManifestRoot, { recursive: true });
  mkdirSync(path.join(pluginRoot, ".claude-plugin"), { recursive: true });
  writeFileSync(
    path.join(repoManifestRoot, "plugin.json"),
    JSON.stringify({ name: "claude-mem", version: "1.0.0", description: "repo root" }, null, 2),
    "utf8"
  );
  writeFileSync(
    path.join(pluginRoot, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "claude-mem", version: "2.0.0", description: "nested plugin" }, null, 2),
    "utf8"
  );
  writeFileSync(path.join(pluginRoot, "package.json"), '{ "name": "nested-plugin" }\n', "utf8");

  transcodePlugin({
    sourceRoot: repoRoot,
    outputRoot,
    marketplaceName: "test-market",
    marketplaceDisplayName: "Test Market",
    pluginName: "claude-mem"
  });

  const claudeManifest = readFileSync(
    path.join(outputRoot, "claude-mem", "claude", "plugins", "claude-mem", ".claude-plugin", "plugin.json"),
    "utf8"
  );
  assert.match(claudeManifest, /"version": "2\.0\.0"/u);
  assert.doesNotThrow(() =>
    readFileSync(path.join(outputRoot, "claude-mem", "claude", "plugins", "claude-mem", "package.json"), "utf8")
  );
});

test("skips README-style command docs when generating Codex command skills", () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "agent-plugin-transcoder-"));
  const sourceRoot = path.join(tempRoot, "source-plugin");
  const outputRoot = path.join(tempRoot, "build");

  mkdirSync(path.join(sourceRoot, ".claude-plugin"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "commands"), { recursive: true });

  writeFileSync(
    path.join(sourceRoot, ".claude-plugin", "plugin.json"),
    JSON.stringify(
      {
        name: "readme-filter-plugin",
        description: "README filter test",
        version: "0.1.0"
      },
      null,
      2
    ),
    "utf8"
  );
  writeFileSync(path.join(sourceRoot, "commands", "README.md"), "# Command Docs\n", "utf8");
  writeFileSync(path.join(sourceRoot, "commands", "sc-README.md"), "# Command Docs\n", "utf8");
  writeFileSync(
    path.join(sourceRoot, "commands", "real-command.md"),
    "---\ndescription: Real command\n---\n\nReply with real command behavior.\n",
    "utf8"
  );

  transcodePlugin({
    sourceRoot,
    outputRoot,
    marketplaceName: "test-market",
    marketplaceDisplayName: "Test Market"
  });

  const codexSkillsRoot = path.join(
    outputRoot,
    "readme-filter-plugin",
    "codex",
    "plugins",
    "readme-filter-plugin",
    "skills"
  );
  assert.doesNotThrow(() => readFileSync(path.join(codexSkillsRoot, "command-real-command", "SKILL.md"), "utf8"));
  assert.throws(() => readFileSync(path.join(codexSkillsRoot, "command-README", "SKILL.md"), "utf8"));
  assert.throws(() => readFileSync(path.join(codexSkillsRoot, "command-sc-README", "SKILL.md"), "utf8"));
});

test("translates safe Claude hooks into repo-local Codex hooks and reports skipped cases", () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "agent-plugin-transcoder-"));
  const sourceRoot = path.join(tempRoot, "source-plugin");
  const outputRoot = path.join(tempRoot, "build");

  mkdirSync(path.join(sourceRoot, ".claude-plugin"), { recursive: true });

  writeFileSync(
    path.join(sourceRoot, ".claude-plugin", "plugin.json"),
    JSON.stringify(
      {
        name: "hook-translation-plugin",
        description: "Hook translation test",
        version: "0.1.0"
      },
      null,
      2
    ),
    "utf8"
  );
  writeFileSync(
    path.join(sourceRoot, "hooks.json"),
    JSON.stringify(
      {
        hooks: {
          UserPromptSubmit: [
            {
              hooks: [
                {
                  type: "command",
                  command: "printf 'ok\\n' >> \"$CLAUDE_PLUGIN_ROOT/hook-log.txt\"",
                  timeout: 15
                }
              ]
            }
          ],
          PreToolUse: [
            {
              matcher: "Write",
              hooks: [
                {
                  type: "command",
                  command: "echo should-skip"
                }
              ]
            }
          ],
          SessionEnd: [
            {
              matcher: "clear",
              hooks: [
                {
                  type: "command",
                  command: "echo unsupported"
                }
              ]
            }
          ]
        }
      },
      null,
      2
    ),
    "utf8"
  );

  transcodePlugin({
    sourceRoot,
    outputRoot,
    marketplaceName: "test-market",
    marketplaceDisplayName: "Test Market"
  });

  const codexRoot = path.join(outputRoot, "hook-translation-plugin", "codex");
  const codexHooksPath = path.join(codexRoot, ".codex", "hooks.json");
  const reportPath = path.join(
    codexRoot,
    "plugins",
    "hook-translation-plugin",
    "compat",
    "claude",
    "hook-translation-report.json"
  );
  const codexHooks = JSON.parse(readFileSync(codexHooksPath, "utf8")) as {
    hooks?: { UserPromptSubmit?: Array<{ hooks?: Array<{ command?: string; timeout?: number }> }> };
  };
  const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
    translatedHandlerCount?: number;
    skippedHandlerCount?: number;
    skippedReasons?: string[];
  };

  assert.equal(codexHooks.hooks?.UserPromptSubmit?.length, 1);
  assert.equal(codexHooks.hooks?.UserPromptSubmit?.[0]?.hooks?.length, 1);
  assert.match(
    codexHooks.hooks?.UserPromptSubmit?.[0]?.hooks?.[0]?.command ?? "",
    /git rev-parse --show-toplevel/u
  );
  assert.equal(codexHooks.hooks?.UserPromptSubmit?.[0]?.hooks?.[0]?.timeout, 15);
  assert.equal(report.translatedHandlerCount, 1);
  assert.equal(report.skippedHandlerCount, 2);
  assert.ok((report.skippedReasons ?? []).some((reason) => reason.includes("Write")));
  assert.ok((report.skippedReasons ?? []).some((reason) => reason.includes("SessionEnd")));
  assert.deepEqual(validateCodexPackage(codexRoot, "hook-translation-plugin"), []);
});

test("sanitizeSkillName enforces Codex SKILL.md name constraints", () => {
  assert.equal(sanitizeSkillName("My-Skill"), "my-skill");
  assert.equal(sanitizeSkillName("foo_bar.baz"), "foo-bar-baz");
  assert.equal(sanitizeSkillName("foo---bar"), "foo-bar");
  assert.equal(sanitizeSkillName("-foo-bar-"), "foo-bar");
  const long = "a-" + "b".repeat(64);
  const result = sanitizeSkillName(long);
  assert.ok(result.length <= 64);
  assert.ok(!result.endsWith("-"));
  assert.equal(sanitizeSkillName("command-demo-start"), "command-demo-start");
  assert.equal(sanitizeSkillName("---"), "");
});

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
