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
  classifyPageInfo,
  detectPageState,
  formatError,
  formatResult,
  inspectInput,
  isAuthenticationRequired,
  isProviderSignInPage,
  navigationTarget,
  hostnameOnly,
  selectResponseText,
  termsAcceptanceError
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

test("unexpected entry host returns structured JSON", async () => {
  const result = await runCli(["--prompt", "hello"], "", { GEMINI_BRIDGE_ENTRY_URL: "https://unexpected.example/" });
  assert.notEqual(result.code, 0);
  assert.equal(JSON.parse(result.stdout).error.code, "HOST_NOT_ALLOWED");
});

test("existing authenticated application pages are reused without navigation", async () => {
  const pages = [
    { url: "https://vertexaisearch.cloud.google/home/cid/stable?csesidx=runtime", bodyText: "Gemini prompt", hasPrompt: true }
  ];
  assert.deepEqual(navigationTarget(pages), { type: "reuse", index: 0 });
});

test("runtime csesidx URLs are accepted but never become navigation configuration", () => {
  const runtimeUrl = "https://vertexaisearch.cloud.google/home/cid/stable?csesidx=runtime";
  assert.deepEqual(navigationTarget([{ url: runtimeUrl, bodyText: "Gemini", hasPrompt: true }]), { type: "reuse", index: 0 });
  assert.equal(navigationTarget([{ url: "https://example.invalid/", bodyText: "", hasPrompt: false }]).url, "https://gemini.ust.hk/");
});

test("missing application page selects the institutional entry URL", () => {
  assert.deepEqual(navigationTarget([{ url: "about:blank", bodyText: "", hasPrompt: false }]), {
    type: "entry",
    url: "https://gemini.ust.hk/"
  });
});

test("provider sign-in is not treated as an authenticated Gemini page", () => {
  assert.equal(isProviderSignInPage("https://vertexaisearch.cloud.google/", "Provider Sign in Workforce Identity Pool"), true);
  assert.deepEqual(navigationTarget([{
    url: "https://vertexaisearch.cloud.google/",
    bodyText: "Provider Sign in Workforce Identity Pool",
    hasPrompt: false
  }]), { type: "entry", url: "https://gemini.ust.hk/" });
});

test("doctor host reporting strips runtime query parameters", () => {
  assert.equal(hostnameOnly("https://vertexaisearch.cloud.google/home/cid/stable?csesidx=runtime"), "vertexaisearch.cloud.google");
});

test("HKUST terms acceptance is a distinct exact error and does not click", async () => {
  const acceptControl = {
    count: async () => 1,
    first() { return { isVisible: async () => true }; },
    click: async () => { throw new Error("I Accept must not be clicked by the bridge"); }
  };
  const empty = { count: async () => 0, first() { return this; }, isVisible: async () => false };
  const page = {
    url: () => "https://gemini.ust.hk/",
    locator(selector) {
      if (selector === "body") return { innerText: async () => "HKUST Gemini Enterprise Terms and Conditions" };
      return empty;
    },
    getByRole(role, options) {
      if ((role === "button" || role === "link") && /^\s*I Accept\s*$/i.test(options.name)) return acceptControl;
      return empty;
    },
    getByText() { return acceptControl; }
  };
  assert.equal(await detectPageState(page), "TERMS_ACCEPTANCE_REQUIRED");
  assert.deepEqual(classifyPageInfo({
    url: page.url(),
    bodyText: "HKUST Gemini Enterprise Terms and Conditions",
    hasAcceptControl: true
  }), "TERMS_ACCEPTANCE_REQUIRED");
  assert.deepEqual(formatError("TERMS_ACCEPTANCE_REQUIRED", "Open the dedicated browser and manually accept the HKUST Gemini Enterprise terms."), {
    ok: false,
    error: {
      code: "TERMS_ACCEPTANCE_REQUIRED",
      message: "Open the dedicated browser and manually accept the HKUST Gemini Enterprise terms."
    }
  });
  const error = termsAcceptanceError();
  assert.equal(error.code, "TERMS_ACCEPTANCE_REQUIRED");
  assert.equal(error.message, "Open the dedicated browser and manually accept the HKUST Gemini Enterprise terms.");
});

test("browser unavailable returns a structured error", async () => {
  const result = await runCli(["--prompt", "hello"], "", {
    GEMINI_BRIDGE_ENTRY_URL: "https://gemini.ust.hk/",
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
