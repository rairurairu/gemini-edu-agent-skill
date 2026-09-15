# Troubleshooting

Run `node scripts/doctor.mjs` from the skill directory. If CDP is unreachable, start the dedicated profile with `node scripts/launch-browser.mjs`; do not attach to a normal daily browser because its profile may already be locked or contain unrelated sessions. Set `GEMINI_BRIDGE_CDP_URL` when using a different host or port.

If authentication fails, complete HKUST/Google authentication manually in the dedicated window and rerun doctor. If the page loads but the prompt or response is not found, inspect the real UI manually and update the documented locator helpers in `scripts/ask-gemini.mjs`; do not add coordinates or sleeps. A `SECURITY_INPUT_REJECTED` or `INPUT_TOO_LARGE` result requires reducing or redacting the explicitly supplied input.
