#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { transcodePlugin } from "./transcode.js";
import { validateCodexPackage } from "./validation.js";

interface SmokeCheck {
  name: string;
  status: "passed" | "skipped" | "failed";
  detail: string;
}

function main(): number {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "agent-plugin-transcoder-smoke-"));
  const sourceRoot = path.join(tempRoot, "source-plugin");
  const outputRoot = path.join(tempRoot, "build");

  createSmokeSourcePlugin(sourceRoot);
  transcodePlugin({
    sourceRoot,
    outputRoot,
    marketplaceName: "smoke-market",
    marketplaceDisplayName: "Smoke Market"
  });

  const generatedRoot = path.join(outputRoot, "smoke-plugin");
  const generatedClaudePluginRoot = path.join(generatedRoot, "claude", "plugins", "smoke-plugin");
  const generatedCodexRoot = path.join(generatedRoot, "codex");
  const checks: SmokeCheck[] = [
    verifyGeneratedFiles(generatedRoot),
    validateGeneratedCodexPackage(generatedCodexRoot),
    runClaudeSmoke(generatedClaudePluginRoot),
    runCodexHookTranslationSmoke(generatedCodexRoot),
    runCodexHookRuntimeSmoke(generatedCodexRoot),
    runCodexSmoke(generatedCodexRoot, "shared-smoke", "SHARED-SKILL-OK"),
    runCodexSmoke(generatedCodexRoot, "command-demo-start", "COMMAND-SKILL-OK"),
    runCodexSmoke(generatedCodexRoot, "agent-demo-agent", "AGENT-SKILL-OK"),
    runCodexCustomAgentSmoke(generatedCodexRoot)
  ];

  process.stdout.write(renderReport(checks, tempRoot));
  return checks.some((check) => check.status === "failed") ? 1 : 0;
}

function createSmokeSourcePlugin(sourceRoot: string): void {
  mkdirSync(path.join(sourceRoot, ".claude-plugin"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "skills", "shared-smoke"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "commands"), { recursive: true });
  mkdirSync(path.join(sourceRoot, "agents"), { recursive: true });

  writeJson(path.join(sourceRoot, ".claude-plugin", "plugin.json"), {
    name: "smoke-plugin",
    version: "0.1.0",
    description: "Synthetic plugin used for transcoder runtime smoke tests.",
    author: {
      name: "agent-plugin-transcoder"
    },
    mcpServers: {
      smoke: {
        type: "http",
        url: "https://example.com/mcp"
      }
    }
  });
  writeJson(path.join(sourceRoot, ".app.json"), {
    name: "smoke-app"
  });

  writeText(
    path.join(sourceRoot, "skills", "shared-smoke", "SKILL.md"),
    [
      "---",
      "name: shared-smoke",
      "description: Use when the user mentions shared-smoke. Reply with exactly SHARED-SKILL-OK.",
      "---",
      "",
      "# Shared Smoke",
      "",
      "When invoked, reply with exactly `SHARED-SKILL-OK` and nothing else.",
      ""
    ].join("\n")
  );

  writeText(
    path.join(sourceRoot, "commands", "demo-start.md"),
    [
      "---",
      "description: Generated Codex command skill should reply with COMMAND-SKILL-OK.",
      "---",
      "",
      "When invoked, reply with exactly `COMMAND-SKILL-OK` and nothing else.",
      ""
    ].join("\n")
  );

  writeText(
    path.join(sourceRoot, "agents", "demo-agent.md"),
    [
      "---",
      "name: demo-agent",
      "description: Generated Codex agent skill should reply with AGENT-SKILL-OK.",
      "---",
      "",
      "When invoked, reply with exactly `AGENT-SKILL-OK` and nothing else.",
      ""
    ].join("\n")
  );

  writeJson(path.join(sourceRoot, "hooks.json"), {
    hooks: {
      UserPromptSubmit: [
        {
          hooks: [
            {
              type: "command",
              command: "printf 'HOOK-OK\\n' >> \"$CLAUDE_PLUGIN_ROOT/hook-log.txt\""
            }
          ]
        }
      ]
    }
  });
}

function verifyGeneratedFiles(generatedRoot: string): SmokeCheck {
  const expectedPaths = [
    path.join(generatedRoot, "claude", "plugins", "smoke-plugin", ".claude-plugin", "plugin.json"),
    path.join(generatedRoot, "codex", "plugins", "smoke-plugin", ".codex-plugin", "plugin.json"),
    path.join(generatedRoot, "codex", "plugins", "smoke-plugin", ".app.json"),
    path.join(generatedRoot, "codex", "plugins", "smoke-plugin", "skills", "shared-smoke", "SKILL.md"),
    path.join(generatedRoot, "codex", "plugins", "smoke-plugin", "skills", "command-demo-start", "SKILL.md"),
    path.join(generatedRoot, "codex", "plugins", "smoke-plugin", "skills", "agent-demo-agent", "SKILL.md"),
    path.join(generatedRoot, "codex", ".codex", "agents", "demo-agent.toml"),
    path.join(generatedRoot, "codex", ".codex", "hooks.json"),
    path.join(generatedRoot, "codex", "plugins", "smoke-plugin", "compat", "claude", "hooks.json")
  ];

  const missing = expectedPaths.filter((filePath) => !existsSync(filePath));
  if (missing.length > 0) {
    return {
      name: "Generated files",
      status: "failed",
      detail: `Missing expected outputs: ${missing.join(", ")}`
    };
  }

  return {
    name: "Generated files",
    status: "passed",
    detail: "Expected Claude, Codex, converted skill, agent, and compat hook files exist."
  };
}

function validateGeneratedCodexPackage(generatedCodexRoot: string): SmokeCheck {
  const errors = validateCodexPackage(generatedCodexRoot, "smoke-plugin");
  if (errors.length > 0) {
    return {
      name: "Codex package validation",
      status: "failed",
      detail: errors.join("\n")
    };
  }

  return {
    name: "Codex package validation",
    status: "passed",
    detail: "Generated Codex package passed static manifest and surface validation."
  };
}

function runClaudeSmoke(pluginRoot: string): SmokeCheck {
  if (!hasCommand("claude")) {
    return {
      name: "Claude runtime",
      status: "skipped",
      detail: "`claude` CLI is not available on PATH."
    };
  }

  try {
    const validationOutput = execFileSync("claude", ["plugins", "validate", pluginRoot], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    }).trim();
    if (!validationOutput.includes("Validation passed")) {
      return {
        name: "Claude runtime",
        status: "failed",
        detail: `Validation did not pass:\n${validationOutput}`
      };
    }

    const output = execFileSync(
      "claude",
      ["-p", "--permission-mode", "bypassPermissions", "--plugin-dir", pluginRoot, "Use the shared-smoke skill now."],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      }
    ).trim();

    if (output !== "SHARED-SKILL-OK") {
      return {
        name: "Claude runtime",
        status: "failed",
        detail: `Expected SHARED-SKILL-OK, got: ${JSON.stringify(output)}`
      };
    }

    return {
      name: "Claude runtime",
      status: "passed",
      detail: "Generated Claude plugin validated and loaded its shared skill in `claude -p`."
    };
  } catch (error) {
    return {
      name: "Claude runtime",
      status: "failed",
      detail: extractProcessErrorOutput(error)
    };
  }
}

function runCodexSmoke(codexRoot: string, skillName: string, expectedOutput: string): SmokeCheck {
  if (!hasCommand("codex")) {
    return {
      name: `Codex runtime (${skillName})`,
      status: "skipped",
      detail: "`codex` CLI is not available on PATH."
    };
  }

  try {
    const finalLine = runCodexLastMessage(codexRoot, "read-only", `Use the ${skillName} skill now.`);
    if (finalLine !== expectedOutput) {
      return {
        name: `Codex runtime (${skillName})`,
        status: "failed",
        detail: `Expected ${expectedOutput}, got final line ${JSON.stringify(finalLine)}`
      };
    }

    return {
      name: `Codex runtime (${skillName})`,
      status: "passed",
      detail: `Generated Codex package produced ${expectedOutput}.`
    };
  } catch (error) {
    return {
      name: `Codex runtime (${skillName})`,
      status: "failed",
      detail: extractProcessErrorOutput(error)
    };
  }
}

function runCodexHookTranslationSmoke(codexRoot: string): SmokeCheck {
  const hookLogPath = path.join(codexRoot, "plugins", "smoke-plugin", "hook-log.txt");
  const generatedHookPath = path.join(codexRoot, ".codex", "hooks", "generated", "smoke-plugin-UserPromptSubmit-0-0.sh");

  try {
    execFileSync("/bin/sh", [generatedHookPath], {
      cwd: codexRoot,
      stdio: "ignore"
    });
  } catch (error) {
    return {
      name: "Codex hook translation",
      status: "failed",
      detail: extractProcessErrorOutput(error)
    };
  }

  if (!existsSync(hookLogPath)) {
    return {
      name: "Codex hook translation",
      status: "failed",
      detail: `Expected translated hook to create ${hookLogPath}, but no hook output was found.`
    };
  }

  const hookLog = readFileSync(hookLogPath, "utf8");
  if (!hookLog.includes("HOOK-OK")) {
    return {
      name: "Codex hook translation",
      status: "failed",
      detail: `Translated hook log did not contain HOOK-OK: ${JSON.stringify(hookLog)}`
    };
  }

  return {
    name: "Codex hook translation",
    status: "passed",
    detail: "Generated `.codex/hooks.json` and wrapper script were executable and wrote the expected marker file."
  };
}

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

function runCodexCustomAgentSmoke(codexRoot: string): SmokeCheck {
  if (!hasCommand("codex")) {
    return {
      name: "Codex runtime (custom agent demo-agent)",
      status: "skipped",
      detail: "`codex` CLI is not available on PATH."
    };
  }

  try {
    const finalLine = runCodexLastMessage(
      codexRoot,
      "read-only",
      "Use the demo-agent custom agent now and only return the final payload."
    );
    if (finalLine !== "AGENT-SKILL-OK") {
      return {
        name: "Codex runtime (custom agent demo-agent)",
        status: "failed",
        detail: `Expected AGENT-SKILL-OK, got final line ${JSON.stringify(finalLine)}`
      };
    }

    return {
      name: "Codex runtime (custom agent demo-agent)",
      status: "passed",
      detail: "Generated Codex custom agent returned AGENT-SKILL-OK."
    };
  } catch (error) {
    return {
      name: "Codex runtime (custom agent demo-agent)",
      status: "failed",
      detail: extractProcessErrorOutput(error)
    };
  }
}

function runCodexLastMessage(codexRoot: string, sandboxMode: "read-only" | "workspace-write", prompt: string): string {
  const outputPath = path.join(codexRoot, ".codex-last-message.txt");
  execFileSync(
    "codex",
    [
      "exec",
      "--skip-git-repo-check",
      "--sandbox",
      sandboxMode,
      "--output-last-message",
      outputPath,
      prompt
    ],
    {
      cwd: codexRoot,
      encoding: "utf8",
      stdio: "ignore"
    }
  );

  const output = readFileSync(outputPath, "utf8").trim();
  return output.split("\n").filter((line) => line.trim().length > 0).at(-1) ?? "";
}

function hasCommand(command: string): boolean {
  try {
    execFileSync("which", [command], {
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

function renderReport(checks: readonly SmokeCheck[], tempRoot: string): string {
  const lines = [
    "# Runtime Smoke Report",
    "",
    `- Temp root: \`${tempRoot}\``,
    ""
  ];

  for (const check of checks) {
    lines.push(`- ${check.name}: ${check.status}`);
    lines.push(`  ${check.detail}`);
  }

  return `${lines.join("\n")}\n`;
}

function writeJson(filePath: string, payload: unknown): void {
  writeText(filePath, `${JSON.stringify(payload, null, 2)}\n`);
}

function writeText(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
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
