# Agent Plugin Transcoder

`agent-plugin-transcoder` is a small build tool for maintaining one canonical agent/plugin repo and emitting harness-specific packages.

The first supported source format is a Claude-style plugin repo:

- `.claude-plugin/plugin.json`
- `skills/`
- optional `commands/`
- optional `agents/`
- optional `.mcp.json`, `.app.json`, `hooks.json`, `assets/`

The tool generates:

- a Claude marketplace package
- a Codex plugin package with `.codex-plugin/plugin.json`
- Codex local runtime surfaces under `.codex/` for custom agents
- Codex skill shims for Claude commands and agent roles
- a conversion report that makes lossless vs adapted mappings explicit

## Why this exists

Maintaining separate Claude and Codex plugin repos by hand is the wrong abstraction. The durable content is usually:

- skills
- prompt templates
- MCP config
- docs/assets

The harness-specific part should be generated.

## Current Scope

Supported today:

- Claude plugin source repo -> Claude marketplace package
- Claude plugin source repo -> Codex plugin package
- Claude plugin source repo -> Codex local custom agents
- command markdown -> Codex skill wrappers
- agent markdown -> Codex skill wrappers and Codex custom agents
- conservative Claude command-hook translation -> Codex repo-local `.codex/hooks.json`
- static Codex package validation for generated manifests and referenced surfaces

Not supported yet:

- Codex source repo -> Claude output
- automatic semantic conversion of every harness-specific concept
- validating generated manifests against external marketplace APIs
- automatic translation of Claude hook features that Codex does not document, such as async hooks, `if` conditions, or non-command handlers

## Install

This repo runs directly from TypeScript using `tsx`.

```bash
npm install
```

## Usage

```bash
npx tsx src/cli.ts \
  --source /path/to/source-plugin-repo \
  --output /path/to/output-root
```

Example against the GTM Superpowers repo:

```bash
npx tsx src/cli.ts \
  --source /Users/brettbonner/code/work/gtm-superpowers \
  --output /Users/brettbonner/code/personal/agent-plugin-transcoder/examples/build
```

That will produce:

```text
build/
  gtm-superpowers/
    canonical/
    claude/
      .claude-plugin/marketplace.json
      plugins/gtm-superpowers/...
    codex/
      .codex/
        agents/
      .agents/plugins/marketplace.json
      plugins/gtm-superpowers/...
```

## Conversion Rules

### Claude -> Claude

The Claude output is a normalized marketplace bundle:

- root `.claude-plugin/marketplace.json`
- `plugins/<plugin-name>/...`

### Claude -> Codex

The Codex output preserves what maps directly:

- `skills/` copied as-is
- `.mcp.json` copied when present
- `.app.json` copied when present
- `assets/` copied when present

It adapts what does not map 1:1:

- `commands/*.md` -> generated Codex skills under `skills/command-<name>/SKILL.md`
- `commands/*.md` -> generated `agents/openai.yaml` metadata with implicit invocation disabled
- `agents/*.md` -> generated Codex skills under `skills/agent-<name>/SKILL.md`
- `agents/*.md` -> generated Codex custom agents under `.codex/agents/*.toml`
- safe command-based Claude hooks -> generated `.codex/hooks.json` plus wrapper scripts under `.codex/hooks/generated/`
- unsupported Claude hooks -> preserved under `compat/claude/` with `hook-translation-report.json`
- raw Claude-only files are also preserved under `compat/claude/`

## Recommendation

Use this repo as the packaging layer, not the source of truth. Keep your real plugin content in a canonical repo and use this tool in CI to publish harness-specific outputs.

## Late March 2026 Design Notes

This repo is intentionally aligned to the late March 2026 public docs:

- Claude Code still supports plugin-distributed `skills/`, `commands/`, and `agents/`.
- Claude subagents remain markdown with YAML frontmatter, and plugin subagents have restrictions around `hooks`, `mcpServers`, and `permissionMode`.
- Codex uses skills as the authoring format and plugins as the installable distribution unit.
- Codex custom agents are documented as `.codex/agents/*.toml`, not as plugin components.
- Codex hooks are documented as experimental and loaded from `.codex/hooks.json` or `~/.codex/hooks.json`, so this transcoder does not assume plugin-bundled hooks are the durable path.
- Codex skill metadata now supports `agents/openai.yaml`, so generated compatibility skills emit that file.

This means the transcoder’s current policy is:

- ship Codex skills and plugin metadata automatically
- generate Codex custom agents automatically from Claude `agents/`
- translate only the Claude hook subset that matches documented Codex behavior
- keep unsupported Claude hook cases for manual review instead of silently rewriting them into Codex

## Development

```bash
npm run typecheck
npm test
npm run transcode -- --source /path/to/plugin --output /path/to/build
npm run benchmarks
npm run runtime-smoke
```

## Benchmarks

The repo includes a repeatable external benchmark runner:

```bash
npm run benchmarks
```

It shallow-clones a small set of public Claude plugin repos into `examples/benchmarks/sources/`, runs the transcoder against the correct plugin roots, and writes a summary report to `examples/benchmarks/benchmark-report.md`.

The benchmark runner also writes machine-readable results to `examples/benchmarks/benchmark-report.json` and exits nonzero if fixture-specific regression assertions fail.

Current benchmark set:

- `EveryInc/compound-engineering-plugin`
- `thedotmack/claude-mem`
- `SuperClaude-Org/SuperClaude_Plugin`

## Runtime Smoke

Use the runtime smoke script when you want actual CLI-level evidence that generated output still loads:

```bash
npm run runtime-smoke
```

It builds a synthetic Claude source plugin, runs it through the transcoder, and then:

- validates and loads the generated Claude plugin through `claude`
- loads the generated Codex package through `codex exec`
- executes a generated Codex hook wrapper from `.codex/hooks.json`
- checks shared skills, generated command and agent compatibility skills, and a generated Codex custom agent
