# Spec Compliance and Polish Design

Date: 2026-03-29

## Context

A releasability analysis of the transcoder identified 12 issues across spec compliance, missing features, and polish. After verifying each claim against the latest Anthropic and OpenAI documentation (Claude Code and Codex CLI), 11 issues remain actionable (issue #12 was dropped -- SKILL.md does not support `license`/`metadata` frontmatter in either platform spec).

Key findings from documentation verification:
- Codex `openai.yaml` uses `products` (plural, a list) not `product`
- Claude has 25 hook events; Codex supports 5
- `brandColor` exists in Codex's plugin manifest but not in Claude's
- SKILL.md name constraints: max 64 chars, lowercase/numbers/hyphens, no leading/trailing/consecutive hyphens, must match directory name
- Codex hooks confirmed working on CLI 0.117.0 with `codex_hooks` feature flag enabled
- Codex CLI uses `/bin/zsh -lc` for shell execution; `/bin/sh -lc` in wrapper scripts is portable and aligned

## Commit Structure

### Commit 1: Spec Compliance (Issues #3, #5, #10)

**Issue #3: `products: [Codex]` in openai.yaml**

In `transcode.ts`, update `generateCommandSkills()` and `generateAgentSkills()` to emit:

```yaml
policy:
  products:
    - Codex
  allow_implicit_invocation: false
```

**Issue #5: SKILL.md name validation at generation time**

New function `sanitizeSkillName(raw: string): string` in `rules.ts`:
1. Lowercase the input
2. Replace any character not in `[a-z0-9-]` with `-`
3. Collapse consecutive hyphens
4. Strip leading/trailing hyphens
5. Truncate to 64 characters at a hyphen boundary if possible

Called in `generateCommandSkills()` and `generateAgentSkills()` to sanitize both the directory name and the `name:` frontmatter value.

**Issue #10: brandColor from source manifest**

In `buildCodexManifest()`, check `source.rawManifest.brandColor`. If it's a string matching `#[0-9a-fA-F]{6}`, use it. Otherwise fall back to `#0F766E`. This is a passthrough for authors who add the field as a custom property in their Claude plugin manifest.

### Commit 2: AGENTS.md Generation (Issue #2)

**New module: `src/agents-md.ts`**

Single exported function: `generateAgentsMd(source, codexPluginRoot, codexRoot, hookReport): string`

Returns AGENTS.md content. Called from `buildCodexPackage()`, written to `<codexRoot>/AGENTS.md`.

Generated structure:

```markdown
# <plugin-name>

## Available Skills
- `skill-name` -- description

## Custom Agents
- `agent-name` -- description (`.codex/agents/agent-name.toml`)

## Hooks
> Hooks require the `codex_hooks` feature: `codex features enable codex_hooks`
- **EventName**: N handler(s)

## Configuration Notes
- MCP servers configured via `.mcp.json`. For project-level config, use `.codex/config.toml`.
- Transcoded from Claude plugin. See `plugins/<name>/compat/claude/` for originals.

## Boundaries
- Do not modify files under `plugins/<name>/compat/`.
- Do not modify generated scripts under `.codex/hooks/generated/`.
```

Content sources:
- Skills: walk `skills/` in generated codex plugin, read SKILL.md frontmatter
- Agents: walk `.codex/agents/*.toml`, extract name/description
- Hooks: from hookReport counts and event names
- Config/Boundaries: static text, conditional on MCP/hooks presence

### Commit 3: Hook and Wrapper Fixes (Issues #4, #11)

**Issue #4: Hook format -- confirmed correct**

No format changes. Additions:
- Runtime smoke test in `runtime-smoke.ts`: create synthetic plugin with hooks, generate Codex package, run `codex exec --enable codex_hooks --json` if CLI available, verify hook fires via side-effect file, skip gracefully if codex unavailable or version too old.
- Update `docs/compatibility-notes-2026-03.md`: document hook JSON format validated against Codex CLI 0.117.0, `codex_hooks` feature flag requirement, and that Claude has 25 hook events (list them) while Codex supports 5.

**Issue #11: Wrapper script shell -- keep `/bin/sh -lc`**

No code change. Add comment in `hooks.ts` at `writeWrapperScript`:

```typescript
// Codex CLI executes shell commands with /bin/zsh -lc (login shell).
// We use /bin/sh -lc for portability; the -l flag is intentional to
// match Codex's native behavior. Validated against Codex CLI 0.117.0.
```

### Commit 4: Polish and Docs (Issues #1, #6, #7, #8, #9)

**Issue #1: No config.toml generation**

No code change. Handled by AGENTS.md Configuration Notes section (Commit 2).

**Issue #6: Codex marketplace schema**

Add source comment in `buildCodexPackage()` above marketplace JSON write:

```typescript
// Marketplace format per https://developers.openai.com/codex/plugins/build
```

**Issue #7: Claude agent frontmatter fields**

In `generateCodexAgents()`, if the Claude agent has a `model` field, emit a TOML comment:

```toml
# source_model = "sonnet"  # Claude-specific; adjust for Codex
```

Other Claude-specific fields (`tools`, `maxTurns`, `effort`, etc.) are not semantically portable and are already covered by the `developer_instructions` body.

**Issue #8: defaultPrompt cap**

No code change. `buildDefaultPrompts()` returns exactly 3 entries. Validation enforces the limit.

**Issue #9: git exclude instead of .gitignore**

Move contents of the untracked `.gitignore` to `.git/info/exclude`. Delete the `.gitignore` file. Patterns:

```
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

## Dropped

**Issue #12: license/metadata in generated SKILL.md** -- Neither Claude nor Codex SKILL.md specs support `license` or `metadata` frontmatter fields. Adding non-spec fields risks validation failures.
