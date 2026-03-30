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
