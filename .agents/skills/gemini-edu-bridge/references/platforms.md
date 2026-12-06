# Agent installation and discovery

The implementation is identical for all supported agents. The canonical copy is `.agents/skills/gemini-edu-bridge/`; do not create a platform-specific `SKILL.md`.

| Agent | Discovery / installation |
| --- | --- |
| GitHub Copilot | Use the repository or workspace `.agents/skills` directory when supported. Invoke `node .agents/skills/gemini-edu-bridge/scripts/ask-gemini.mjs ...`. |
| OpenAI Codex | Use the canonical `.agents/skills` directory. If the host only searches a configured external skill directory, add the parent `.agents/skills` directory in Codex configuration. |
| Antigravity | Place `.agents/skills/gemini-edu-bridge/` in `~/.agents/skills/` or your workspace `.agents/skills/` directory. |
| Claude Code | Copy the complete directory, without symlinks, to `.claude/skills/gemini-edu-bridge/`. The `SKILL.md` content remains unchanged. |
| Hermes Agent | Copy it to `~/.hermes/skills/gemini-edu-bridge/`, or configure `.agents/skills` as an external skill directory. |

From the canonical directory, run `node scripts/install.mjs` once to install `playwright-core`. The installer does not authenticate or modify browser state. For Claude's copy, use a normal recursive copy such as `Copy-Item -Recurse -Force .agents\skills\gemini-edu-bridge .claude\skills\gemini-edu-bridge`.
