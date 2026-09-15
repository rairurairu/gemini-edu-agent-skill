# Security

Only send the smallest relevant text. The CLI applies a 128 KiB UTF-8 limit and rejects prompts containing common secret-file references (`.env`, PEM/key files, `id_rsa`, credentials and service-account JSON), private-key blocks, bearer tokens, and several recognizable API-key formats. It never reads files unless the caller explicitly pipes them to stdin, never recursively uploads directories, and never exposes cookies or authentication tokens.

Review input before piping it. If a legitimate analysis needs a redacted excerpt, redact it before invoking the CLI. Gemini output is advisory and may contain sensitive material; keep it in the calling agent's normal protected session output.
