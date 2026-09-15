# Security verification

Offline checks must confirm:

- `.env`, `.env.*`, credential JSON, PEM/key files, cookies, tokens, browser profiles, traces, screenshots, and debug artifacts are ignored.
- Secret-like prompt content is rejected before CDP connection.
- Prompts larger than 128 KiB are rejected.
- The CLI never reads arbitrary repository files or recursively uploads directories.
- No authentication state is copied by the installer.

Manual review must confirm that the dedicated profile is outside the repository and that no real HKUST browser profile, cookies, storage state, screenshots, or traces are staged before commit:

```powershell
git status --short --ignored
git check-ignore -v "$HOME\.gemini-edu-bridge\chrome-profile"
```
