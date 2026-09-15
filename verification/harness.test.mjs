import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bridgeErrorCode,
  buildPrompt,
  formatResult,
  inspectInput,
  isAuthenticationRequired,
  selectResponseText
} from "../.agents/skills/gemini-edu-bridge/scripts/ask-gemini.mjs";
import { copySkill } from "../.agents/skills/gemini-edu-bridge/scripts/install.mjs";

const script = fileURLToPath(new URL("../.agents/skills/gemini-edu-bridge/scripts/ask-gemini.mjs", import.meta.url));

function runCli(args, input = "", env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

test("mode construction adds only the selected compact instruction", () => {
  assert.equal(buildPrompt("input", "general"), "input");
  assert.match(buildPrompt("input", "log"), /earliest causal error/);
  assert.match(buildPrompt("input", "handoff"), /confirmed facts from hypotheses/);
  assert.doesNotMatch(buildPrompt("input", "research"), /earliest causal error/);
});

test("secret detection rejects common credential material", () => {
  assert.equal(inspectInput("read .env.production"), "SECRET_FILE_REFERENCE");
  assert.equal(inspectInput("-----BEGIN PRIVATE KEY-----"), "PRIVATE_KEY");
  assert.equal(inspectInput("Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456"), "BEARER_TOKEN");
});

test("structured success output has the required JSON shape", () => {
  assert.deepEqual(formatResult("compact answer", 42), {
    ok: true,
    response: "compact answer",
    elapsedMs: 42
  });
});

test("input size limit returns structured JSON and non-zero status", async () => {
  const result = await runCli(["--stdin"], "x".repeat(128 * 1024 + 1));
  assert.notEqual(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: false,
    error: { code: "INPUT_TOO_LARGE", message: `Prompt exceeds ${128 * 1024} bytes.` }
  });
});

test("response parsing selects the final non-empty response", () => {
  assert.equal(selectResponseText(["navigation", "", "Final answer"], "navigation"), "Final answer");
  assert.throws(() => selectResponseText(["navigation"], "navigation"), { code: "RESPONSE_NOT_FOUND" });
});

test("unexpected host returns structured JSON", async () => {
  const result = await runCli(["--prompt", "hello"], "", { GEMINI_ENTERPRISE_URL: "https://unexpected.example/" });
  assert.notEqual(result.code, 0);
  assert.equal(JSON.parse(result.stdout).error.code, "HOST_NOT_ALLOWED");
});

test("browser unavailable returns a structured error", async () => {
  const result = await runCli(["--prompt", "hello"], "", {
    GEMINI_ENTERPRISE_URL: "https://gemini.google.com/",
    GEMINI_BRIDGE_CDP_URL: "http://127.0.0.1:1"
  });
  assert.notEqual(result.code, 0);
  assert.equal(JSON.parse(result.stdout).error.code, "BROWSER_UNAVAILABLE");
});

test("authentication required is detected from login URL or page text", () => {
  assert.equal(isAuthenticationRequired("https://accounts.google.com/signin", ""), true);
  assert.equal(isAuthenticationRequired("https://gemini.example/", "Please sign in to continue"), true);
  assert.equal(isAuthenticationRequired("https://gemini.example/", "Gemini prompt"), false);
});

test("timeout handling maps Playwright timeout errors to a stable code", () => {
  assert.equal(bridgeErrorCode({ name: "TimeoutError", message: "slow" }), "TIMEOUT");
  assert.equal(bridgeErrorCode({ code: "TIMEOUT", message: "slow" }), "TIMEOUT");
});

test("a copied skill installs and resolves playwright-core independently", async () => {
  const destination = await mkdtemp(join(tmpdir(), "gemini-edu-bridge-copy-"));
  try {
    await copySkill(destination);
    const packageJson = JSON.parse(await readFile(join(destination, "package.json"), "utf8"));
    assert.equal(packageJson.dependencies["playwright-core"], "^1.55.0");
    const imported = await import(`${pathToFileURL(join(destination, "scripts", "ask-gemini.mjs")).href}?verify=${Date.now()}`);
    assert.equal(typeof imported.buildPrompt, "function");
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});
