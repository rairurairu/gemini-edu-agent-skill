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
  acceptHkustTermsIfNeeded,
  autoAcceptTermsEnabled,
  formatResult,
  inspectInput,
  inspectHkustTermsPage,
  isAuthenticationRequired,
  isProviderSignInPage,
  navigationTarget,
  hostnameOnly,
  selectResponseText
} from "../.agents/skills/gemini-edu-bridge/scripts/ask-gemini.mjs";
import { copySkill } from "../.agents/skills/gemini-edu-bridge/scripts/install.mjs";
import { serializeDoctorResult } from "../.agents/skills/gemini-edu-bridge/scripts/doctor.mjs";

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

function fakeTermsPage({ url = "https://gemini.ust.hk/", bodyText = "HKUST Gemini Enterprise Terms and Conditions", linkName = "[I Accept]", buttonName = null, links = 1, buttons = 0 } = {}) {
  const state = { url, clicks: 0 };
  const control = (count, name) => ({
    count: async () => count,
    nth() {
      return { isVisible: async () => true, click: async () => { state.clicks += 1; state.url = "https://vertexaisearch.cloud.google/home/cid/stable?csesidx=runtime"; }, name };
    }
  });
  return {
    state,
    url: () => state.url,
    locator: (selector) => selector === "body" ? { innerText: async () => bodyText } : { count: async () => 0 },
    getByRole: (role, options) => role === "link" && options.name.test(linkName)
      ? control(links, linkName)
      : role === "button" && buttonName && options.name.test(buttonName)
        ? control(buttons, buttonName)
        : control(0, null)
  };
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

test("exact HKUST terms page performs one automatic click and continues to runtime application", async () => {
  const page = fakeTermsPage({ linkName: "I Accept", links: 1 });
  assert.equal(await acceptHkustTermsIfNeeded(page), true);
  assert.equal(page.state.clicks, 1);
  assert.equal(hostnameOnly(page.state.url), "vertexaisearch.cloud.google");
});

test("exact bracketed HKUST terms link is accepted once", async () => {
  const page = fakeTermsPage({ linkName: "[I Accept]", links: 1 });
  const inspection = await inspectHkustTermsPage(page);
  assert.equal(inspection.detected, true);
  assert.equal(inspection.control.name, "[I Accept]");
  assert.equal(await acceptHkustTermsIfNeeded(page), true);
  assert.equal(page.state.clicks, 1);
});

test("existing authenticated application page skips terms acceptance", async () => {
  const page = fakeTermsPage({ url: "https://vertexaisearch.cloud.google/home/cid/stable?csesidx=runtime", bodyText: "Gemini prompt", links: 0 });
  assert.equal(await acceptHkustTermsIfNeeded(page), false);
  assert.equal(page.state.clicks, 0);
});

test("wrong hostname never triggers terms acceptance", async () => {
  const page = fakeTermsPage({ url: "https://vertexaisearch.cloud.google/", links: 1 });
  assert.equal(await acceptHkustTermsIfNeeded(page), false);
  assert.equal(page.state.clicks, 0);
});

test("generic and partial accept labels do not trigger terms acceptance", async () => {
  for (const linkName of ["Accept", "Accept all", "I Accept something", "[I Accept something]"]) {
    const page = fakeTermsPage({ linkName, links: 1 });
    await assert.rejects(() => acceptHkustTermsIfNeeded(page), { code: "HKUST_TERMS_PAGE_AMBIGUOUS" });
    assert.equal(page.state.clicks, 0);
  }
});

test("outer terms text plus one actionable link counts as one eligible control", async () => {
  const page = fakeTermsPage({ linkName: "[I Accept]", links: 1 });
  const inspection = await inspectHkustTermsPage(page);
  assert.equal(inspection.detected, true);
  assert.equal(await acceptHkustTermsIfNeeded(page), true);
  assert.equal(page.state.clicks, 1);
});

test("missing actionable accept control fails closed", async () => {
  const page = fakeTermsPage({ links: 0, buttons: 0 });
  await assert.rejects(() => acceptHkustTermsIfNeeded(page), { code: "HKUST_TERMS_PAGE_AMBIGUOUS" });
});

test("multiple exact I Accept controls fail closed", async () => {
  const page = fakeTermsPage({ linkName: "[I Accept]", links: 2 });
  await assert.rejects(() => acceptHkustTermsIfNeeded(page), { code: "HKUST_TERMS_PAGE_AMBIGUOUS" });
  assert.equal(page.state.clicks, 0);
});

test("missing HKUST terms markers fails closed", async () => {
  const page = fakeTermsPage({ bodyText: "Welcome to an unrelated page", linkName: "[I Accept]", links: 1 });
  await assert.rejects(() => acceptHkustTermsIfNeeded(page), { code: "HKUST_TERMS_PAGE_AMBIGUOUS" });
  assert.equal(page.state.clicks, 0);
});

test("automatic acceptance can be disabled", async () => {
  const page = fakeTermsPage({ linkName: "[I Accept]", links: 1 });
  const previous = process.env.GEMINI_BRIDGE_AUTO_ACCEPT_TERMS;
  process.env.GEMINI_BRIDGE_AUTO_ACCEPT_TERMS = "false";
  try {
    assert.equal(autoAcceptTermsEnabled(), false);
    await assert.rejects(() => acceptHkustTermsIfNeeded(page), { code: "TERMS_ACCEPTANCE_REQUIRED" });
    assert.equal(page.state.clicks, 0);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_ACCEPT_TERMS;
    else process.env.GEMINI_BRIDGE_AUTO_ACCEPT_TERMS = previous;
  }
});

test("provider sign-in content is never accepted or configured", async () => {
  const page = fakeTermsPage({ bodyText: "Provider Sign in Workforce Identity Pool", linkName: "[I Accept]", links: 1 });
  assert.equal(await acceptHkustTermsIfNeeded(page), false);
  assert.equal(page.state.clicks, 0);
  assert.equal(isProviderSignInPage(page.state.url, "Provider Sign in Workforce Identity Pool"), true);
});

test("doctor serializes HKUST terms status as one JSON document without clicking", () => {
  const page = fakeTermsPage({ linkName: "[I Accept]", links: 1 });
  return inspectHkustTermsPage(page).then((inspection) => {
    assert.equal(inspection.detected, true);
    assert.equal(page.state.clicks, 0);
  const output = serializeDoctorResult({
    ok: false,
    checks: {
      state: { ok: false, message: "HKUST_TERMS_AUTO_ACCEPT_ENABLED" },
      acceptance: { ok: true, message: "Doctor performed no acceptance action." }
    }
  });
  const documents = output.trim().split(/\r?\n/);
  assert.equal(documents[0], "{");
  assert.equal(JSON.parse(output).checks.state.message, "HKUST_TERMS_AUTO_ACCEPT_ENABLED");
  });
});

test("doctor serializes manual terms, provider, authenticated, and empty-page states", () => {
  for (const state of ["TERMS_ACCEPTANCE_REQUIRED", "PROVIDER_SIGN_IN", "AUTHENTICATED_GEMINI_UI", "NO_USABLE_GEMINI_PAGE"]) {
    const output = serializeDoctorResult({ ok: false, checks: { state: { ok: false, message: state } } });
    assert.equal(JSON.parse(output).checks.state.message, state);
    assert.notEqual(output.trim(), "");
  }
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
