# gemini-edu-bridge

Portable Agent Skill for sending deliberately selected context to HKUST Gemini Enterprise EDU through a dedicated, manually authenticated Chrome session. It is intentionally implemented as ordinary Node.js and Playwright commands so compatible coding agents can discover the same `.agents/skills/gemini-edu-bridge/` directory.

## Quick start on Windows

```powershell
cd $HOME\.agents\skills\gemini-edu-bridge
node scripts/install.mjs
# HKUST bootstrap entry; Gemini may redirect to the application host.
$env:GEMINI_BRIDGE_ENTRY_URL = "https://gemini.ust.hk/"
$env:GEMINI_BRIDGE_ALLOWED_HOSTS = "gemini.ust.hk,vertexaisearch.cloud.google"
# Automatic HKUST terms acceptance is enabled by default; disable if needed:
# $env:GEMINI_BRIDGE_AUTO_ACCEPT_TERMS = "false"
node scripts/launch-browser.mjs
# Authenticate manually in the new browser window (default).
# Optional Windows-only unattended bootstrap:
# powershell -ExecutionPolicy Bypass -File scripts/configure-credentials.ps1
# $env:GEMINI_BRIDGE_AUTO_LOGIN = "true"
# Duo MFA is never automated. To leave the browser open while a user
# completes MFA manually, set a bounded wait in milliseconds:
# $env:GEMINI_BRIDGE_MANUAL_MFA_WAIT_MS = "120000"
# After manual Duo MFA, trust-device confirmation remains manual by default.
# Opt in only after reviewing the exact Duo trust page:
# $env:GEMINI_BRIDGE_AUTO_TRUST_DEVICE = "true"
# Microsoft "Stay signed in?" continuation is manual by default:
# $env:GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = "true"
# Fresh dedicated profiles may show the Gemini onboarding modal; it is
# dismissed by default:
# $env:GEMINI_BRIDGE_AUTO_DISMISS_WELCOME = "false"
node scripts/doctor.mjs
Get-Content request.txt | node scripts/ask-gemini.mjs --stdin --mode handoff
```

For low-token intent routing, use the compact JSON bridge:

```powershell
node scripts/bridge.mjs capabilities
node scripts/bridge.mjs chat --task "Summarize the issue in three bullets."
node scripts/bridge.mjs research "Research the current alternatives and cite sources."
node scripts/bridge.mjs analyze --files .\notes.md .\report.pdf --task "Extract decisions, risks, and open questions."
node scripts/bridge.mjs agent list
node scripts/bridge.mjs skills list
node scripts/bridge.mjs media image "Create a simple blue square icon."
node scripts/bridge.mjs library list --type image
```

Observed tenant capabilities include ordinary chat, Deep Research (including its explicit Start research confirmation), Gemini Notebook file-grounded analysis, agent discovery, generated image/video entry points, generated-media library navigation, and recent-history search. The current tenant has no installed Skills; an existing custom workflow is discoverable but is not routed until its execution contract is deterministic. Library retrieval is intentionally metadata-only. File analysis creates a Notebook workspace and waits for source processing; the wait is bounded and returns a machine-readable timeout if the tenant does not finish processing.

The scripts never export browser state. Credential login is opt-in and Windows-only: the provisioning helper stores the email and a DPAPI-encrypted password outside the repository under `%USERPROFILE%\\.gemini-edu-bridge\\credentials\\hkust.json`; MFA, CAPTCHA, and unexpected authentication states stop for manual interaction. Existing authenticated application pages are reused as-is, including runtime URLs created by Gemini; those URLs are never persisted. See `references/` for UI assumptions, security rules, troubleshooting, and agent-specific installation.

`GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN` defaults to `false`. When enabled, it continues only the verified Microsoft `Stay signed in?` page using its exact affirmative control. It does not automate MFA, consent, security-info enrollment, recovery, or password reset.

Fresh dedicated profiles may display `Welcome to Gemini Enterprise!`. `GEMINI_BRIDGE_AUTO_DISMISS_WELCOME` defaults to `true` and clicks only the exact `Get started` action inside the positively identified onboarding dialog. Set it to `false` to require manual continuation; generic onboarding controls are never clicked.
