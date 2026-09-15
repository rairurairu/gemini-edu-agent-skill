# Browser UI contract

The bridge uses accessible roles and names first, then stable attributes, then limited element fallbacks:

1. A textbox named like `message`, `prompt`, `ask`, or `chat`, then `textarea` or `[contenteditable="true"]`.
2. A button named `send` or `submit`, then `button[type=submit]`.
3. Response containers with verified model-message attributes only. The bridge never treats an article or the entire main region as a response.

The script waits for DOM readiness, prompt-field availability, a new model message or visible generation control, and generation completion. It does not use body-length growth, coordinates, screenshots, computer vision, arbitrary sleeps, `nth-child`, or temporary session URLs. The final extraction is deliberately conservative and raises `RESPONSE_NOT_FOUND` if it cannot identify the newly created model message.
