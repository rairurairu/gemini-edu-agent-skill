# Cross-agent verification

All agents use the same canonical directory and the same `SKILL.md`:

```text
.agents/skills/gemini-edu-bridge/
```

Verify each host can discover or install it:

| Host | Check |
| --- | --- |
| GitHub Copilot | Discover `.agents/skills`; invoke the canonical CLI. |
| OpenAI Codex | Discover `.agents/skills` or configure it as an external skill directory. |
| Claude Code | Run `node .agents\skills\gemini-edu-bridge\scripts\install.mjs --platform claude`; confirm the copied directory contains all files. |
| Hermes Agent | Run the installer with `--platform hermes`, or configure `.agents/skills` as an external directory. |

For every host, verify that one invocation returns one JSON object and that the calling agent receives no Playwright snapshot, cookie, token, or browser-navigation output.
