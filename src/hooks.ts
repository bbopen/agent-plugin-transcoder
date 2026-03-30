import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

interface HookCommandHandler {
  type: string;
  command?: unknown;
  timeout?: unknown;
  timeoutSec?: unknown;
  statusMessage?: unknown;
  if?: unknown;
  async?: unknown;
}

interface HookMatcherGroup {
  matcher?: unknown;
  hooks?: unknown;
}

interface HookTranslationInput {
  pluginName: string;
  sourceRoot: string;
  sourceHookPath: string;
  destinationRoot: string;
}

interface HookGroupResult {
  group: Record<string, unknown>;
  translatedCount: number;
  skippedReasons: string[];
}

export interface HookTranslationReport {
  sourceHookPath: string;
  generatedHookConfigPath: string | null;
  generatedWrapperCount: number;
  translatedHandlerCount: number;
  skippedHandlerCount: number;
  skippedReasons: string[];
}

type SupportedCodexEvent = "SessionStart" | "PreToolUse" | "PostToolUse" | "UserPromptSubmit" | "Stop";

const SUPPORTED_CODEX_EVENTS = new Set<SupportedCodexEvent>([
  "SessionStart",
  "PreToolUse",
  "PostToolUse",
  "UserPromptSubmit",
  "Stop"
]);

export function translateClaudeHooksToCodex(input: HookTranslationInput): HookTranslationReport {
  const parsed = JSON.parse(readFileSync(input.sourceHookPath, "utf8")) as unknown;
  const root = isRecord(parsed) ? parsed : {};
  const hooks = isRecord(root.hooks) ? root.hooks : {};

  const translatedHooks: Record<string, unknown[]> = {};
  const skippedReasons: string[] = [];
  let translatedHandlerCount = 0;
  let generatedWrapperCount = 0;

  for (const [eventName, rawGroups] of Object.entries(hooks)) {
    if (!SUPPORTED_CODEX_EVENTS.has(eventName as SupportedCodexEvent)) {
      skippedReasons.push(`Skipped unsupported Claude hook event \`${eventName}\`.`);
      continue;
    }

    if (!Array.isArray(rawGroups)) {
      skippedReasons.push(`Skipped malformed hook event \`${eventName}\`: matcher groups must be an array.`);
      continue;
    }

    const translatedGroups: Record<string, unknown>[] = [];
    for (let groupIndex = 0; groupIndex < rawGroups.length; groupIndex += 1) {
      const groupResult = translateGroup({
        pluginName: input.pluginName,
        sourceRoot: input.sourceRoot,
        destinationRoot: input.destinationRoot,
        eventName: eventName as SupportedCodexEvent,
        groupIndex,
        rawGroup: rawGroups[groupIndex]
      });

      if (groupResult.group.hooks !== undefined) {
        translatedGroups.push(groupResult.group);
        translatedHandlerCount += groupResult.translatedCount;
        generatedWrapperCount += groupResult.translatedCount;
      }
      skippedReasons.push(...groupResult.skippedReasons);
    }

    if (translatedGroups.length > 0) {
      translatedHooks[eventName] = translatedGroups;
    }
  }

  const generatedHookConfigPath =
    Object.keys(translatedHooks).length === 0 ? null : path.join(input.destinationRoot, ".codex", "hooks.json");

  if (generatedHookConfigPath !== null) {
    mkdirSync(path.dirname(generatedHookConfigPath), { recursive: true });
    writeFileSync(generatedHookConfigPath, `${JSON.stringify({ hooks: translatedHooks }, null, 2)}\n`, "utf8");
  }

  return {
    sourceHookPath: input.sourceHookPath,
    generatedHookConfigPath,
    generatedWrapperCount,
    translatedHandlerCount,
    skippedHandlerCount: skippedReasons.length,
    skippedReasons
  };
}

function translateGroup(input: {
  pluginName: string;
  sourceRoot: string;
  destinationRoot: string;
  eventName: SupportedCodexEvent;
  groupIndex: number;
  rawGroup: unknown;
}): HookGroupResult {
  if (!isRecord(input.rawGroup)) {
    return {
      group: {},
      translatedCount: 0,
      skippedReasons: [`Skipped malformed matcher group for \`${input.eventName}\` at index ${input.groupIndex}.`]
    };
  }

  const matcher = normalizeMatcher(input.eventName, input.rawGroup.matcher);
  if (matcher.status === "skip") {
    return {
      group: {},
      translatedCount: 0,
      skippedReasons: matcher.reasons
    };
  }

  const rawHandlers = Array.isArray(input.rawGroup.hooks) ? input.rawGroup.hooks : null;
  if (rawHandlers === null) {
    return {
      group: {},
      translatedCount: 0,
      skippedReasons: [`Skipped malformed handler list for \`${input.eventName}\` at matcher group ${input.groupIndex}.`]
    };
  }

  const translatedHandlers: Record<string, unknown>[] = [];
  const skippedReasons = [...matcher.reasons];

  for (let handlerIndex = 0; handlerIndex < rawHandlers.length; handlerIndex += 1) {
    const translatedHandler = translateHandler({
      pluginName: input.pluginName,
      destinationRoot: input.destinationRoot,
      eventName: input.eventName,
      groupIndex: input.groupIndex,
      handlerIndex,
      rawHandler: rawHandlers[handlerIndex]
    });
    if (translatedHandler.handler !== null) {
      translatedHandlers.push(translatedHandler.handler);
    }
    skippedReasons.push(...translatedHandler.skippedReasons);
  }

  if (translatedHandlers.length === 0) {
    return {
      group: {},
      translatedCount: 0,
      skippedReasons
    };
  }

  const group: Record<string, unknown> = {
    hooks: translatedHandlers
  };
  if (matcher.value !== null) {
    group.matcher = matcher.value;
  }

  return {
    group,
    translatedCount: translatedHandlers.length,
    skippedReasons
  };
}

function translateHandler(input: {
  pluginName: string;
  destinationRoot: string;
  eventName: SupportedCodexEvent;
  groupIndex: number;
  handlerIndex: number;
  rawHandler: unknown;
}): { handler: Record<string, unknown> | null; skippedReasons: string[] } {
  if (!isRecord(input.rawHandler)) {
    return {
      handler: null,
      skippedReasons: [
        `Skipped malformed handler for \`${input.eventName}\` group ${input.groupIndex} handler ${input.handlerIndex}.`
      ]
    };
  }

  const handler = input.rawHandler as unknown as HookCommandHandler;
  if (handler.type !== "command") {
    return {
      handler: null,
      skippedReasons: [
        `Skipped non-command Claude hook in \`${input.eventName}\` group ${input.groupIndex} handler ${input.handlerIndex}.`
      ]
    };
  }
  if (typeof handler.command !== "string" || handler.command.trim().length === 0) {
    return {
      handler: null,
      skippedReasons: [
        `Skipped command hook with empty command in \`${input.eventName}\` group ${input.groupIndex} handler ${input.handlerIndex}.`
      ]
    };
  }
  if (typeof handler.if === "string" && handler.if.trim().length > 0) {
    return {
      handler: null,
      skippedReasons: [
        `Skipped Claude hook with unsupported \`if\` condition in \`${input.eventName}\` group ${input.groupIndex} handler ${input.handlerIndex}.`
      ]
    };
  }
  if (handler.async === true) {
    return {
      handler: null,
      skippedReasons: [
        `Skipped Claude async hook in \`${input.eventName}\` group ${input.groupIndex} handler ${input.handlerIndex}; Codex does not document async hook handlers.`
      ]
    };
  }

  const wrapperCommandPath = writeWrapperScript({
    pluginName: input.pluginName,
    destinationRoot: input.destinationRoot,
    eventName: input.eventName,
    groupIndex: input.groupIndex,
    handlerIndex: input.handlerIndex,
    originalCommand: handler.command
  });

  const translatedHandler: Record<string, unknown> = {
    type: "command",
    command: `/bin/sh "$(git rev-parse --show-toplevel 2>/dev/null || pwd)/${path.relative(input.destinationRoot, wrapperCommandPath)}"`
  };

  const timeout = normalizeTimeout(handler.timeout, handler.timeoutSec);
  if (timeout !== null) {
    translatedHandler.timeout = timeout;
  }
  if (typeof handler.statusMessage === "string" && handler.statusMessage.trim().length > 0) {
    translatedHandler.statusMessage = handler.statusMessage;
  }

  return {
    handler: translatedHandler,
    skippedReasons: []
  };
}

function normalizeMatcher(
  eventName: SupportedCodexEvent,
  matcherValue: unknown
): { status: "ok"; value: string | null; reasons: string[] } | { status: "skip"; reasons: string[] } {
  const matcher = typeof matcherValue === "string" ? matcherValue.trim() : "";

  switch (eventName) {
    case "SessionStart": {
      if (matcher.length === 0 || matcher === "*") {
        return { status: "ok", value: "startup|resume", reasons: [] };
      }
      const filtered = matcher
        .split("|")
        .map((part) => stripRegexGroupSyntax(part))
        .filter((part) => part === "startup" || part === "resume");
      if (filtered.length === 0) {
        return {
          status: "skip",
          reasons: [`Skipped SessionStart matcher \`${matcher}\`; Codex only documents \`startup\` and \`resume\`.`]
        };
      }
      return { status: "ok", value: filtered.join("|"), reasons: [] };
    }
    case "PreToolUse":
    case "PostToolUse":
      if (matcher.length === 0 || matcher === "*" || matcher === "Bash") {
        return { status: "ok", value: "Bash", reasons: [] };
      }
      return {
        status: "skip",
        reasons: [
          `Skipped ${eventName} matcher \`${matcher}\`; current Codex runtime only documents \`Bash\` for these events.`
        ]
      };
    case "UserPromptSubmit":
    case "Stop":
      return { status: "ok", value: null, reasons: [] };
    default:
      return {
        status: "skip",
        reasons: [`Skipped unsupported event \`${eventName}\`.`]
      };
  }
}

function stripRegexGroupSyntax(value: string): string {
  return value.trim().replaceAll(/^\(+|\)+$/gu, "");
}

function normalizeTimeout(timeout: unknown, timeoutSec: unknown): number | null {
  if (typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0) {
    return timeout;
  }
  if (typeof timeoutSec === "number" && Number.isFinite(timeoutSec) && timeoutSec > 0) {
    return timeoutSec;
  }
  return null;
}

// Codex CLI executes shell commands with /bin/zsh -lc (login shell).
// We use /bin/sh -lc for portability; the -l flag is intentional to
// match Codex's native behavior. Validated against Codex CLI 0.117.0.
function writeWrapperScript(input: {
  pluginName: string;
  destinationRoot: string;
  eventName: SupportedCodexEvent;
  groupIndex: number;
  handlerIndex: number;
  originalCommand: string;
}): string {
  const wrapperPath = path.join(
    input.destinationRoot,
    ".codex",
    "hooks",
    "generated",
    `${input.pluginName}-${input.eventName}-${input.groupIndex}-${input.handlerIndex}.sh`
  );
  mkdirSync(path.dirname(wrapperPath), { recursive: true });

  const wrapperContents = [
    "#!/bin/sh",
    "set -eu",
    'PROJECT_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"',
    `PLUGIN_ROOT="$PROJECT_ROOT/plugins/${escapeShDoubleQuoted(input.pluginName)}"`,
    'export CLAUDE_PROJECT_DIR="$PROJECT_ROOT"',
    'export CLAUDE_PLUGIN_ROOT="$PLUGIN_ROOT"',
    `exec /bin/sh -lc '${escapeForSingleQuotedShell(input.originalCommand)}'`,
    ""
  ].join("\n");

  writeFileSync(wrapperPath, wrapperContents, "utf8");
  chmodSync(wrapperPath, 0o755);
  return wrapperPath;
}

function escapeForSingleQuotedShell(value: string): string {
  return value.replaceAll("'", "'\"'\"'");
}

function escapeShDoubleQuoted(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
