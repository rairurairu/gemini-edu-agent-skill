# Browser UI contract

The bridge uses accessible roles and names first, then stable attributes, then limited element fallbacks:

1. A textbox named like `message`, `prompt`, `ask`, or `chat`, then `textarea` or `[contenteditable="true"]`.
2. A button named `send` or `submit`, then `button[type=submit]`.
3. Response containers with model/response test attributes, articles, and finally the main region.

The script waits for DOM readiness, prompt-field availability, body growth, and disappearance of stop/cancel/generating controls. It does not use coordinates, screenshots, computer vision, arbitrary sleeps, `nth-child`, or temporary session URLs. The final fallback is deliberately conservative and raises `RESPONSE_NOT_FOUND` if it cannot distinguish a response.
