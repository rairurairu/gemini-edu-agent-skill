# Offline smoke test

Run from the repository root:

```powershell
npm install
npm run verify
```

This suite does not open a browser, use credentials, require `GEMINI_ENTERPRISE_URL`, or contact HKUST. It verifies prompt modes, structured CLI JSON, secret rejection, size limits, response selection, invalid configuration, and unavailable-browser behavior.

Live smoke testing is separate:

```powershell
$env:GEMINI_ENTERPRISE_URL = "https://your-stable-gemini-enterprise-url/"
node .agents\skills\gemini-edu-bridge\scripts\launch-browser.mjs
npm run verify:live
```

Authenticate manually in the dedicated browser. The live command never automates SSO, MFA, CAPTCHA, passwords, or tokens.
