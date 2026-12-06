# Gemini EDU Bridge (`gemini-edu-agent-skill`)

Bridge browser-only institutional **Gemini Enterprise (EDU)** subscriptions into local coding agents (**Codex, Claude Code, Antigravity, GitHub Copilot, Hermes Agent**) through a compact, single-JSON Playwright CDP CLI.

## Why this skill exists

Many university and institutional EDU AI subscriptions include generous token allowances, **Deep Research**, and **Gemini Notebook** multi-file analysis, yet restrict access strictly to a web browser with no coding-agent API or CLI features.

Meanwhile, primary coding agents operate under tighter context windows and per-account rate limits. **Gemini EDU Bridge** turns that browser-only subscription into a disciplined research and context-compression co-processor:

- Offload **web-grounded Deep Research** and cited technical comparisons to your EDU quota.
- Offload **oversized logs, specifications, diffs, and multi-document analysis** via Gemini Notebook workspaces.
- Return **one compact JSON payload** to the calling coding agent so browser navigation, selectors, and DOM snapshots never bloat its context window.
- Keep repository edits, local tests, and secrets strictly inside your primary coding agent.

## Architecture

Implemented intentionally as ordinary Node.js + `playwright-core` commands—no MCP server overhead, no browser snapshots in agent context, and no cookie or token export:

1. `launch-browser.mjs` launches a dedicated local Chrome instance bound to `127.0.0.1:9222` (`--user-data-dir` isolated from your normal browser).
2. You sign in manually in that browser window (default).
3. Your coding agent invokes one command (`scripts/bridge.mjs` or `scripts/ask-gemini.mjs`).
4. The CLI validates payload size and secret-rejection guards, sends the prompt or explicitly named files over CDP, waits for observable completion, disconnects cleanly without closing Chrome, and emits one JSON object:

```json
{"ok":true,"response":"...","elapsedMs":12345}
```

## Quick start

```powershell
# 1. Install dependencies once
npm ci
cd .agents/skills/gemini-edu-bridge
node scripts/install.mjs

# 2. Point to your institutional Gemini Enterprise EDU entry URL
#    (Defaults to https://gemini.ust.hk/ as a working reference tenant)
$env:GEMINI_BRIDGE_ENTRY_URL = "https://gemini.ust.hk/"
$env:GEMINI_BRIDGE_ALLOWED_HOSTS = "gemini.ust.hk,vertexaisearch.cloud.google"

# 3. Launch dedicated Chrome and sign in manually
node scripts/launch-browser.mjs
node scripts/doctor.mjs
```

### Compact capability CLI

```powershell
node .agents/skills/gemini-edu-bridge/scripts/bridge.mjs capabilities
node .agents/skills/gemini-edu-bridge/scripts/bridge.mjs chat --task "Summarize this design tradeoff in three bullets."
node .agents/skills/gemini-edu-bridge/scripts/bridge.mjs research "Compare current options and cite sources."
node .agents/skills/gemini-edu-bridge/scripts/bridge.mjs analyze --files .\notes.md .\spec.pdf --task "Extract decisions, risks, and open questions."
```

Or pipe large logs/diffs directly via stdin (`general`, `handoff`, `log`, `research`, `review` modes):

```powershell
Get-Content build.log | node .agents/skills/gemini-edu-bridge/scripts/ask-gemini.mjs --stdin --mode log
```

## Installing in your coding agent

The canonical skill directory is [`.agents/skills/gemini-edu-bridge/`](.agents/skills/gemini-edu-bridge/).

| Coding Agent | Discovery / Installation |
| --- | --- |
| **Codex** | Place `.agents/skills/gemini-edu-bridge/` in your workspace or configured Codex skills directory. |
| **Antigravity** | Place `.agents/skills/gemini-edu-bridge/` in `~/.agents/skills/` or your workspace `.agents/skills/`. |
| **Claude Code** | Copy the folder (without symlinks) to `.claude/skills/gemini-edu-bridge/`. |
| **GitHub Copilot** | Keep `.agents/skills/gemini-edu-bridge/` in your workspace skills directory. |
| **Hermes Agent** | Copy to `~/.hermes/skills/gemini-edu-bridge/` or configure `.agents/skills` as an external skill directory. |

See [`SKILL.md`](.agents/skills/gemini-edu-bridge/SKILL.md) and [`references/platforms.md`](.agents/skills/gemini-edu-bridge/references/platforms.md) for full details.

## Security & operational boundaries

- **Manual authentication by default:** MFA, CAPTCHA, consent prompts, cookies, and authentication tokens are never automated or exported.
- **Fail-closed input guards:** Enforces a **128 KiB UTF-8** prompt cap, strict host allowlisting, explicit file-only uploads (never recursive directory uploads), and built-in rejection of common secret patterns (`.env`, private keys, bearer tokens, and API key formats).
- **Advisory output:** Treat responses as advisory research and verify repository-specific facts locally before editing code.

See [`references/security.md`](.agents/skills/gemini-edu-bridge/references/security.md) for the complete security model.

## Verification

Run the offline unit, security, and browser-fixture test suite:

```powershell
npm run verify
```

## License

Copyright 2026 TSANG Cheuk Nam. Released under the [MIT License](LICENSE).
