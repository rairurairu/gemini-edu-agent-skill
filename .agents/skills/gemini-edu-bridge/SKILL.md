---
name: gemini-edu-bridge
description: Send oversized or web-grounded analysis to institutional Gemini Enterprise (EDU) via a local Playwright CDP CLI: huge logs, specs, diffs, multi-doc summaries, cited research, context compression. Needs a manually authenticated Chrome (launch-browser.mjs). Not for repo edits, local tests, or secrets.
license: MIT
---

# Gemini EDU Bridge

Use this skill when a compact external analysis can reduce the coding agent’s context cost. Invoke the bundled CLI once and consume its single JSON result; do not operate Playwright, inspect browser snapshots, or reason about navigation in the calling agent.

## Capability bridge

The intent CLI routes routine work to the observed tenant capabilities:

```powershell
node scripts/bridge.mjs capabilities
node scripts/bridge.mjs chat --task "Summarize this question in three bullets."
node scripts/bridge.mjs research "Compare the current options and cite sources."
node scripts/bridge.mjs analyze --files .\notes.md .\report.pdf --task "Extract risks and decisions."
node scripts/bridge.mjs agent list
node scripts/bridge.mjs skills list
node scripts/bridge.mjs media image "Create a simple blue square icon."
node scripts/bridge.mjs library list --type image
```

Use `chat` for short prompts, `research` for broad or current web-grounded work, and `analyze` for explicitly selected local files. `search` searches Gemini Enterprise’s recent app history; it is not a general web-search replacement. The bridge returns compact JSON and keeps browser/authentication details out of the caller’s context.

## Good delegation candidates

- Very large logs, specifications, or diffs
- Documentation summarization and research synthesis
- Preliminary architecture analysis
- Test-matrix generation
- Context compression before implementation

Do not delegate trivial questions, direct repository edits, local tests, commands requiring local environment state, or work where sending context adds no value. Pass only the minimum relevant context. Never silently send an entire repository or recursively upload directories.

## Invocation

From this skill directory:

```powershell
Get-Content request.txt | node scripts/ask-gemini.mjs --stdin --mode handoff
node scripts/ask-gemini.mjs --prompt "Analyze this error" --mode log
```

Supported modes are `general`, `handoff`, `log`, `research`, and `review`. The command writes only machine-readable JSON:

```json
{"ok":true,"response":"...","elapsedMs":12345}
```

Failures use `{"ok":false,"error":{"code":"...","message":"..."}}` and a non-zero exit status. Treat Gemini output as advisory: verify repository-specific facts locally before editing code.

## Operational rules

- The bridge connects to the dedicated Chrome instance at `GEMINI_BRIDGE_CDP_URL` (default `http://127.0.0.1:9222`).
- Manual authentication remains the default. On Windows only, optional local DPAPI credentials can be provisioned with `powershell -ExecutionPolicy Bypass -File scripts/configure-credentials.ps1`; set `GEMINI_BRIDGE_AUTO_LOGIN=true` to use them for the explicitly recognized HKUST sign-in flow. MFA, CAPTCHA, recovery, consent, cookies, and tokens are never automated.
- Duo subdomains are recognized only as authentication-flow hosts. Duo MFA is never automated; `GEMINI_BRIDGE_MANUAL_MFA_WAIT_MS` can opt into a bounded read-only wait for the user to complete it manually.
- Duo trust-device confirmation is opt-in via `GEMINI_BRIDGE_AUTO_TRUST_DEVICE=true` and matches only the exact visible `Yes, this is my device` actionable control alongside the observed negative marker. Microsoft post-authentication controls are not automated.
- Microsoft KMSI is manual by default. `GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN=true` opts into only the verified `Stay signed in?` page and its exact `idSIButton9`/`Yes` affirmative control; the `Don't show this again` checkbox and `No` control remain untouched. MFA, consent, security-info enrollment, recovery, and password reset are never automated.
- Fresh dedicated profiles may show the exact Gemini `Welcome to Gemini Enterprise!` onboarding dialog. It is dismissed by default with `GEMINI_BRIDGE_AUTO_DISMISS_WELCOME=true` using only one exact enabled `Get started` control inside that dialog; set the flag to `false` to stop safely.
- The default bootstrap URL is `https://gemini.ust.hk/`; configure it with `GEMINI_BRIDGE_ENTRY_URL` and allow both `gemini.ust.hk` and `vertexaisearch.cloud.google` with `GEMINI_BRIDGE_ALLOWED_HOSTS`.
- On the exact HKUST terms page only, the bridge auto-clicks one exact `I Accept` link/button by default. Set `GEMINI_BRIDGE_AUTO_ACCEPT_TERMS=0` to require manual acceptance; the doctor never clicks it.
- Keep prompts concise and redact secrets before invocation; the CLI rejects common credential material.
- File analysis accepts only explicitly named files, never directories or recursive globs, and rejects credential/profile paths. Notebook source processing is asynchronous and bounded by `GEMINI_BRIDGE_NOTEBOOK_TIMEOUT_MS`.
- Start or diagnose the browser with `node scripts/launch-browser.mjs` and `node scripts/doctor.mjs`.

Read `references/platforms.md` for agent discovery/installation and `references/security.md` before integrating this bridge into automation.
