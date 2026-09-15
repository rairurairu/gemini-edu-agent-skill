# gemini-edu-bridge

Portable Agent Skill for sending deliberately selected context to HKUST Gemini Enterprise EDU through a dedicated, manually authenticated Chrome session. It is intentionally implemented as ordinary Node.js and Playwright commands so compatible coding agents can discover the same `.agents/skills/gemini-edu-bridge/` directory.

## Quick start on Windows

```powershell
cd $HOME\.agents\skills\gemini-edu-bridge
node scripts/install.mjs
# Defaults to https://gemini.google.com/. For an approved alternate host:
$env:GEMINI_ENTERPRISE_URL = "https://gemini.google.com/"
# Custom hosts must be explicitly allowed:
# $env:GEMINI_BRIDGE_ALLOWED_HOSTS = "approved.example.edu"
node scripts/launch-browser.mjs
# Authenticate manually in the new browser window.
node scripts/doctor.mjs
Get-Content request.txt | node scripts/ask-gemini.mjs --stdin --mode handoff
```

The scripts never automate credentials or export browser state. See `references/` for UI assumptions, security rules, troubleshooting, and agent-specific installation.
