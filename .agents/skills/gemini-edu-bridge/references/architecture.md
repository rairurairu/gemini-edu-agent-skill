# Architecture

The calling agent invokes one ordinary shell command. `ask-gemini.mjs` validates and minimally transforms the input, connects with `playwright-core` over CDP to the dedicated Chrome profile, reuses an existing authenticated Gemini application page when possible, otherwise navigates to the HKUST bootstrap entry URL, submits one prompt, waits for observable completion, extracts the final model response, closes its CDP connection, and emits one JSON object.

The browser is intentionally external to the script. `launch-browser.mjs` starts Chrome with a dedicated `--user-data-dir` and `--remote-debugging-port`; the user authenticates in that window. No MCP server, browser snapshot, cookie export, token handling, or credential automation is part of this skill.

UI selectors live in the ask script's small locator helpers and should be updated there when the HKUST UI changes. Orchestration and prompt policy remain independent of those selectors.
