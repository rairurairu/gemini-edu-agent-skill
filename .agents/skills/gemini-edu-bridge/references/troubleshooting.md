# Troubleshooting

Run `node scripts/doctor.mjs` from the skill directory. If CDP is unreachable, start the dedicated profile with `node scripts/launch-browser.mjs`; do not attach to a normal daily browser because its profile may already be locked or contain unrelated sessions. Set `GEMINI_BRIDGE_CDP_URL` when using a different host or port.

If authentication fails, open `https://gemini.ust.hk/` in the dedicated window and complete HKUST/Google authentication manually, then rerun doctor. The bridge prefers an already-open authenticated `vertexaisearch.cloud.google` page and does not navigate it away. If the page loads but the prompt or response is not found, inspect the real UI manually and update the documented locator helpers in `scripts/ask-gemini.mjs`; do not add coordinates or sleeps. A `SECURITY_INPUT_REJECTED` or `INPUT_TOO_LARGE` result requires reducing or redacting the explicitly supplied input.

If the entry page displays HKUST Gemini Enterprise terms with an `I Accept` control, the bridge returns `TERMS_ACCEPTANCE_REQUIRED`. Accept the terms manually in the dedicated browser; the next invocation will inspect and reuse the redirected authenticated application page.
