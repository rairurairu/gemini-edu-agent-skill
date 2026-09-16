import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getGeminiPromptField } from "../.agents/skills/gemini-edu-bridge/scripts/ask-gemini.mjs";

const askScript = fileURLToPath(new URL("../.agents/skills/gemini-edu-bridge/scripts/ask-gemini.mjs", import.meta.url));
const executable = process.env.CHROME_PATH ||
  (process.env.PROGRAMFILES ? `${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe` : "") ||
  (process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe` : "");

function runAsk(url, cdpUrl) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [askScript, "--prompt", "fixture prompt"], {
      env: { ...process.env, GEMINI_BRIDGE_ENTRY_URL: url, GEMINI_BRIDGE_ALLOWED_HOSTS: "127.0.0.1", GEMINI_BRIDGE_CDP_URL: cdpUrl },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill(), 100000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test("local browser fixture waits for delayed streaming and extracts only the new response", {
  skip: !existsSync(executable)
}, async () => {
  const html = `<!doctype html>
    <main>
      <div data-message-author-role="model">Old response already on page</div>
    </main>
    <ucs-standalone-app></ucs-standalone-app>
    <script>
      const appRoot = document.querySelector("ucs-standalone-app").attachShadow({ mode: "open" });
      appRoot.innerHTML = "<ucs-chat-landing></ucs-chat-landing>";
      const chatRoot = appRoot.querySelector("ucs-chat-landing").attachShadow({ mode: "open" });
      chatRoot.innerHTML = "<main><div data-message-author-role='model'>Old response already on page</div></main><ucs-search-bar></ucs-search-bar>";
      const searchRoot = chatRoot.querySelector("ucs-search-bar").attachShadow({ mode: "open" });
      searchRoot.innerHTML = "<ucs-prosemirror-editor id='agent-search-prosemirror-editor'></ucs-prosemirror-editor><md-filled-tonal-icon-button></md-filled-tonal-icon-button>";
      const editorRoot = searchRoot.querySelector("ucs-prosemirror-editor").attachShadow({ mode: "open" });
      editorRoot.innerHTML = "<div class='ProseMirror' contenteditable='true' aria-label='Ask Gemini Enterprise'></div>";
      const field = editorRoot.querySelector(".ProseMirror");
      const buttonRoot = searchRoot.querySelector("md-filled-tonal-icon-button").attachShadow({ mode: "open" });
      buttonRoot.innerHTML = "<button aria-label='Submit' disabled>Submit</button>";
      const submit = buttonRoot.querySelector("button");
      field.addEventListener("input", () => { submit.disabled = !field.textContent.trim(); });
      submit.onclick = () => {
        const button = document.createElement("button");
        button.textContent = "Stop generating";
        document.body.append(button);
        setTimeout(() => {
          const response = document.createElement("div");
          response.dataset.messageAuthorRole = "model";
          chatRoot.querySelector("main").append(response);
          const parts = ["New ", "streamed ", "fixture response"];
          let index = 0;
          const timer = setInterval(() => {
            response.textContent += parts[index++];
            if (index === parts.length) {
              clearInterval(timer);
              button.remove();
            }
          }, 80);
        }, 180);
      };
    </script>`;
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(html);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const cdpPort = 19000 + (process.pid % 500);
  const browser = await chromium.launch({
    executablePath: executable,
    headless: true,
    args: [`--remote-debugging-port=${cdpPort}`, "--remote-debugging-address=127.0.0.1"]
  });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector(".ProseMirror"))), false);
    const field = await getGeminiPromptField(page);
    assert.ok(field);
    assert.equal(await field.isVisible(), true);
    assert.equal(await field.isEditable(), true);
    assert.equal(await page.locator("ucs-search-bar").getByRole("button", { name: "Submit", exact: true }).isEnabled(), false);
    const result = await runAsk(`http://127.0.0.1:${port}/`, `http://127.0.0.1:${cdpPort}`);
    assert.equal(result.code, 0, `${result.stderr}\n${result.stdout}`);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.response, "New streamed fixture response");
    assert.ok(payload.elapsedMs >= 400, `generation completed too quickly: ${payload.elapsedMs}ms`);
    assert.doesNotMatch(payload.response, /fixture prompt|Old response|Stop generating|Send/);
  } finally {
    await browser.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
  }
});
