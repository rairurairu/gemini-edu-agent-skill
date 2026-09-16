import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { writeFile } from "node:fs/promises";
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
  authenticationState,
  authenticateIfNeeded,
  authTraceEvent,
  autoLoginEnabled,
  duoMfaRequired,
  duoTrustDeviceState,
  autoTrustDeviceEnabled,
  acceptDuoTrustDeviceIfEnabled,
  microsoftKmsiState,
  acceptMicrosoftKmsiIfEnabled,
  continueAfterMicrosoftKmsi,
  waitForPostKmsiTransition,
  geminiWelcomeState,
  acceptGeminiWelcomeIfNeeded,
  autoDismissWelcomeEnabled,
  isDuoAuthHost,
  manualMfaWaitMs,
  credentialProviderEnvironment,
  credentialProviderErrorCode,
  loadCredentials,
  waitForAuthTransition,
  waitForAuthReady,
  waitForManualDuoMfa,
  formatError,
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

function fakeDuoPage({ bodyText = "Approve the push notification to continue", url = "https://api-84f626fe.duosecurity.com/login" } = {}) {
  const state = { url, clicks: 0 };
  const control = {
    count: async () => 1,
    nth: () => ({ isVisible: async () => true, isEnabled: async () => true, click: async () => { state.clicks += 1; state.url = "https://login.microsoftonline.com/common"; } })
  };
  return {
    state,
    url: () => state.url,
    locator: (selector) => selector === "body" ? { innerText: async () => bodyText } : { count: async () => 0 },
    getByRole: (role, options) => role === "button" && options.name.test("Yes, this is my device") ? control : { count: async () => 0 }
  };
}

function fakeKmsiPage({ bodyText = "Stay signed in?\nDon't show this again", affirmativeCount = 1, negativeCount = 1, transitions = true, postUrls = null, clickFails = false } = {}) {
  const state = { url: "https://login.microsoftonline.com/common/SAS/EndAuth", clicks: 0, checkboxClicks: 0, postUrls, postIndex: 0 };
  const control = (selector, count, value, click) => ({
    count: async () => count,
    nth: () => ({
      isVisible: async () => true,
      isEnabled: async () => true,
      getAttribute: async (name) => name === "value" ? value : null,
      textContent: async () => "",
      click: async () => {
        if (clickFails) throw new Error("synthetic click failure");
        await click();
      }
    })
  });
  return {
    state,
    url: () => {
      if (state.postUrls && state.clicks > 0) {
        const value = state.postUrls[Math.min(state.postIndex++, state.postUrls.length - 1)];
        return value;
      }
      return state.url;
    },
    locator: (selector) => {
      if (selector === "body") return { innerText: async () => bodyText };
      if (selector === "#idSIButton9") return control(selector, affirmativeCount, "Yes", () => {
        state.clicks += 1;
        if (transitions && !state.postUrls) state.url = "https://vertexaisearch.cloud.google/home";
      });
      if (selector === "#idBtn_Back") return control(selector, negativeCount, "No", () => { state.clicks += 100; });
      if (selector === "#KmsiCheckboxField") return control(selector, 1, null, () => { state.checkboxClicks += 1; });
      return control(selector, 0, null, () => {});
    }
  };
}

function fakeWelcomePage({ host = "vertexaisearch.cloud.google", bodyText = "Welcome to Gemini Enterprise!", controlCount = 1, transitions = true } = {}) {
  const state = { url: `https://${host}/home`, clicks: 0, bodyText };
  const control = {
    count: async () => controlCount,
    nth: () => ({
      isVisible: async () => true,
      isEnabled: async () => true,
      click: async () => { state.clicks += 1; if (transitions) state.bodyText = "Gemini chat"; }
    })
  };
  const dialog = {
    count: async () => 1,
    nth: () => ({
      isVisible: async () => true,
      innerText: async () => state.bodyText,
      getByRole: (role, options) => role === "button" && options.name.test("Get started") ? control : { count: async () => 0 }
    })
  };
  return {
    state,
    url: () => state.url,
    locator: (selector) => selector === "dialog, [role='dialog']" ? dialog : { count: async () => 0 }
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

function fakeAuthPage({ host = "login.microsoftonline.com", emailCount = 1, passwordCount = 0, bodyText = "Sign in to your account", stages = null, stageUrls = null } = {}) {
  const state = { url: `https://${host}/common`, email: [], password: [], clicks: 0, stage: 0 };
  const current = () => stages ? (stages[state.stage] || { emailCount: 0, passwordCount: 0 }) : { emailCount, passwordCount };
  const field = (count, values) => ({
    count: async () => count,
    nth: (index) => ({
      isVisible: async () => true,
      fill: async (value) => { values[index] = value; }
    })
  });
  return {
    state,
    url: () => state.url,
    locator: (selector) => {
      if (selector === "body") return { innerText: async () => bodyText };
      if (selector.includes('input[type="email"][name="loginfmt"]')) return field(current().emailCount, state.email);
      if (selector.includes('input[type="password"][name="passwd"]')) return field(current().passwordCount, state.password);
      if (selector.includes("#idSIButton9")) return {
        count: async () => 1,
        nth: () => ({ isVisible: async () => true, click: async () => {
          state.clicks += 1;
          if (stages && state.stage < stages.length - 1) {
            state.stage += 1;
            if (stageUrls?.[state.stage]) state.url = stageUrls[state.stage];
          } else {
            state.url = "https://vertexaisearch.cloud.google/home";
          }
        }})
      };
      return { count: async () => 0 };
    },
    waitForLoadState: async () => {}
  };
}

test("auto-login disabled never fills credentials", async () => {
  const page = fakeAuthPage({ emailCount: 1 });
  const previous = process.env.GEMINI_BRIDGE_AUTO_LOGIN;
  process.env.GEMINI_BRIDGE_AUTO_LOGIN = "false";
  try {
    await assert.rejects(() => authenticateIfNeeded(page, async () => ({ email: "synthetic@example.test", password: "synthetic" })), { code: "AUTH_INTERACTION_REQUIRED" });
    assert.deepEqual(page.state.email, []);
    assert.deepEqual(page.state.password, []);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_LOGIN;
    else process.env.GEMINI_BRIDGE_AUTO_LOGIN = previous;
  }
});

test("missing local credentials returns AUTH_CREDENTIALS_NOT_CONFIGURED", async () => {
  const page = fakeAuthPage({ emailCount: 1 });
  const previous = process.env.GEMINI_BRIDGE_AUTO_LOGIN;
  process.env.GEMINI_BRIDGE_AUTO_LOGIN = "true";
  try {
    await assert.rejects(() => authenticateIfNeeded(page, async () => {
      throw Object.assign(new Error("not configured"), { code: "AUTH_CREDENTIALS_NOT_CONFIGURED" });
    }), { code: "AUTH_CREDENTIALS_NOT_CONFIGURED" });
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_LOGIN;
    else process.env.GEMINI_BRIDGE_AUTO_LOGIN = previous;
  }
});

test("credential provider restores missing Windows environment variables", () => {
  const restored = credentialProviderEnvironment({ PATH: "synthetic-path" });
  assert.equal(restored.SystemRoot, "C:\\Windows");
  assert.equal(restored.WINDIR, "C:\\Windows");
  assert.equal(restored.PATH, "synthetic-path");
  assert.equal(credentialProviderEnvironment({ SystemRoot: "D:\\Windows", WINDIR: "E:\\Windows" }).SystemRoot, "D:\\Windows");
  assert.equal(credentialProviderEnvironment({ SystemRoot: "D:\\Windows", WINDIR: "E:\\Windows" }).WINDIR, "E:\\Windows");
});

test("credential provider classifies stable subprocess failures", () => {
  assert.equal(credentialProviderErrorCode(42), "AUTH_CREDENTIAL_DECRYPT_FAILED");
  assert.equal(credentialProviderErrorCode(43), "AUTH_CREDENTIAL_PROVIDER_FAILED");
  assert.equal(credentialProviderErrorCode("spawn-failed"), "AUTH_CREDENTIAL_PROVIDER_FAILED");
});

test("credential file classification distinguishes missing, malformed, and absent fields", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-credentials-"));
  const path = join(directory, "hkust.json");
  const previous = process.env.GEMINI_BRIDGE_CREDENTIALS_PATH;
  try {
    process.env.GEMINI_BRIDGE_CREDENTIALS_PATH = path;
    await assert.rejects(() => loadCredentials(), { code: "AUTH_CREDENTIALS_NOT_CONFIGURED" });
    await writeFile(path, "{");
    await assert.rejects(() => loadCredentials(), { code: "AUTH_CREDENTIALS_INVALID" });
    await writeFile(path, JSON.stringify({ email: "synthetic@example.test" }));
    await assert.rejects(() => loadCredentials(), { code: "AUTH_CREDENTIALS_NOT_CONFIGURED" });
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_CREDENTIALS_PATH;
    else process.env.GEMINI_BRIDGE_CREDENTIALS_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test("recognized email page fills only email", async () => {
  const page = fakeAuthPage({ emailCount: 1 });
  process.env.GEMINI_BRIDGE_AUTO_LOGIN = "true";
  await authenticateIfNeeded(page, async () => ({ email: "synthetic@example.test", password: "synthetic-password" }));
  assert.deepEqual(page.state.email, ["synthetic@example.test"]);
  assert.deepEqual(page.state.password, []);
  delete process.env.GEMINI_BRIDGE_AUTO_LOGIN;
});

test("fresh Microsoft state prioritizes email when both fields are visible", async () => {
  const page = fakeAuthPage({ stages: [{ emailCount: 1, passwordCount: 1 }, { emailCount: 0, passwordCount: 1 }] });
  process.env.GEMINI_BRIDGE_AUTO_LOGIN = "true";
  await authenticateIfNeeded(page, async () => ({ email: "synthetic@example.test", password: "synthetic-password" }));
  assert.deepEqual(page.state.email, ["synthetic@example.test"]);
  assert.deepEqual(page.state.password, ["synthetic-password"]);
  assert.equal(page.state.clicks, 2);
  delete process.env.GEMINI_BRIDGE_AUTO_LOGIN;
});

test("authenticationState uses progression to select password after email submission", async () => {
  const page = fakeAuthPage({ emailCount: 1, passwordCount: 1 });
  assert.equal((await authenticationState(page, { emailSubmitted: false, passwordSubmitted: false })).state, "EMAIL_REQUIRED");
  assert.equal((await authenticationState(page, { emailSubmitted: true, passwordSubmitted: false })).state, "PASSWORD_REQUIRED");
});

test("real Microsoft KMSI fixture is positively identified", async () => {
  const page = fakeKmsiPage();
  const state = await microsoftKmsiState(page);
  assert.equal(state.state, "KMSI_REQUIRED");
  assert.equal((await authenticationState(page, { emailSubmitted: true, passwordSubmitted: true })).state, "MICROSOFT_KMSI_REQUIRED");
});

test("KMSI opt-in false fails without clicking Yes, No, or the checkbox", async () => {
  const page = fakeKmsiPage();
  const previous = process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
  delete process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
  try {
    await assert.rejects(() => acceptMicrosoftKmsiIfEnabled(page, []), { code: "AUTH_KMSI_REQUIRED" });
    assert.equal(page.state.clicks, 0);
    assert.equal(page.state.checkboxClicks, 0);
  } finally {
    if (previous !== undefined) process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = previous;
  }
});

test("KMSI opt-in true clicks exactly one Yes and leaves No and checkbox untouched", async () => {
  const page = fakeKmsiPage();
  const previous = process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
  process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = "true";
  try {
    const trace = [];
    assert.equal(await acceptMicrosoftKmsiIfEnabled(page, trace), true);
    assert.equal(page.state.clicks, 1);
    assert.equal(page.state.checkboxClicks, 0);
    assert.deepEqual(trace, ["MICROSOFT_KMSI_REQUIRED", "MICROSOFT_KMSI_ACCEPTED"]);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
    else process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = previous;
  }
});

test("generic Microsoft Yes page is not KMSI", async () => {
  const page = fakeKmsiPage({ bodyText: "Continue with Yes", negativeCount: 0 });
  assert.equal((await microsoftKmsiState(page)).state, "NOT_KMSI");
});

test("ambiguous KMSI affirmative controls fail closed", async () => {
  const page = fakeKmsiPage({ affirmativeCount: 2 });
  assert.equal((await microsoftKmsiState(page)).state, "AMBIGUOUS");
  await assert.rejects(() => acceptMicrosoftKmsiIfEnabled(page), { code: "AUTH_INTERACTION_REQUIRED" });
  assert.equal(page.state.clicks, 0);
});

test("MFA challenge overrides KMSI markers", async () => {
  const page = fakeKmsiPage({ bodyText: "Stay signed in?\nMFA verification required" });
  assert.equal((await authenticationState(page, { emailSubmitted: true, passwordSubmitted: true })).state, "INTERACTION_REQUIRED");
});

test("KMSI continuation reaches Gemini and emits authenticated trace", async () => {
  const page = fakeKmsiPage();
  const previous = process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
  process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = "true";
  try {
    const trace = [];
    assert.equal(await continueAfterMicrosoftKmsi(page, {
      progress: { emailSubmitted: true, passwordSubmitted: true },
      trace,
      timeoutMs: 1000
    }), true);
    assert.deepEqual(trace, ["MICROSOFT_KMSI_REQUIRED", "MICROSOFT_KMSI_ACCEPTED", "MICROSOFT_KMSI_TRANSITION_WAIT", "AUTHENTICATED_GEMINI"]);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
    else process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = previous;
  }
});

test("top-level authenticateIfNeeded routes KMSI before password continuation", async () => {
  const page = fakeKmsiPage();
  const previousLogin = process.env.GEMINI_BRIDGE_AUTO_LOGIN;
  const previousKmsi = process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
  process.env.GEMINI_BRIDGE_AUTO_LOGIN = "true";
  process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = "true";
  try {
    assert.equal(await authenticateIfNeeded(page, async () => ({ email: "synthetic@example.test", password: "synthetic-password" })), true);
    assert.equal(page.state.clicks, 1);
    assert.equal(page.state.checkboxClicks, 0);
  } finally {
    if (previousLogin === undefined) delete process.env.GEMINI_BRIDGE_AUTO_LOGIN;
    else process.env.GEMINI_BRIDGE_AUTO_LOGIN = previousLogin;
    if (previousKmsi === undefined) delete process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
    else process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = previousKmsi;
  }
});

test("KMSI continuation reports a bounded stall", async () => {
  const page = fakeKmsiPage({ transitions: false });
  const previous = process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
  process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = "true";
  try {
    await assert.rejects(() => continueAfterMicrosoftKmsi(page, {
      progress: { emailSubmitted: true, passwordSubmitted: true },
      trace: [],
      timeoutMs: 120
    }), { code: "AUTH_KMSI_STEP_STALLED" });
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
    else process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = previous;
  }
});

test("KMSI click records acceptance before transient redirect and reaches Gemini", async () => {
  const page = fakeKmsiPage({
    postUrls: ["https://transient.example/redirect", "https://vertexaisearch.cloud.google/home"]
  });
  const previous = process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
  process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = "true";
  try {
    const trace = [];
    assert.equal(await continueAfterMicrosoftKmsi(page, {
      progress: { emailSubmitted: true, passwordSubmitted: true },
      trace,
      timeoutMs: 1000
    }), true);
    assert.deepEqual(trace, [
      "MICROSOFT_KMSI_REQUIRED",
      "MICROSOFT_KMSI_ACCEPTED",
      "MICROSOFT_KMSI_TRANSITION_WAIT",
      "AUTHENTICATED_GEMINI"
    ]);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
    else process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = previous;
  }
});

test("failed KMSI click does not emit acceptance", async () => {
  const page = fakeKmsiPage({ clickFails: true });
  const previous = process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
  process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = "true";
  try {
    const trace = [];
    await assert.rejects(() => acceptMicrosoftKmsiIfEnabled(page, trace));
    assert.deepEqual(trace, ["MICROSOFT_KMSI_REQUIRED"]);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
    else process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = previous;
  }
});

test("stable unsupported KMSI destination has a distinct error", async () => {
  const page = fakeKmsiPage({ postUrls: ["https://unsupported.example/redirect"] });
  const previous = process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
  process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = "true";
  try {
    await assert.rejects(() => continueAfterMicrosoftKmsi(page, {
      progress: { emailSubmitted: true, passwordSubmitted: true },
      trace: [],
      timeoutMs: 120
    }), { code: "AUTH_KMSI_UNKNOWN_DESTINATION" });
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN;
    else process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN = previous;
  }
});

test("Gemini welcome requires the exact dialog marker and Get started action", async () => {
  const page = fakeWelcomePage();
  assert.equal((await geminiWelcomeState(page)).state, "GEMINI_WELCOME_REQUIRED");
  const trace = [];
  assert.equal(await acceptGeminiWelcomeIfNeeded(page, trace), true);
  assert.equal(page.state.clicks, 1);
  assert.deepEqual(trace, ["GEMINI_WELCOME_REQUIRED", "GEMINI_WELCOME_ACCEPTED"]);
});

test("welcome auto-dismiss can be disabled without clicking", async () => {
  const page = fakeWelcomePage();
  const previous = process.env.GEMINI_BRIDGE_AUTO_DISMISS_WELCOME;
  process.env.GEMINI_BRIDGE_AUTO_DISMISS_WELCOME = "false";
  try {
    assert.equal(autoDismissWelcomeEnabled(), false);
    await assert.rejects(() => acceptGeminiWelcomeIfNeeded(page), { code: "GEMINI_WELCOME_REQUIRED" });
    assert.equal(page.state.clicks, 0);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_DISMISS_WELCOME;
    else process.env.GEMINI_BRIDGE_AUTO_DISMISS_WELCOME = previous;
  }
});

test("welcome rejects wrong hosts, generic text, and ambiguous controls", async () => {
  assert.equal((await geminiWelcomeState(fakeWelcomePage({ host: "gemini.ust.hk" }))).state, "NOT_WELCOME");
  assert.equal((await geminiWelcomeState(fakeWelcomePage({ bodyText: "Get started" }))).state, "NOT_WELCOME");
  assert.equal((await geminiWelcomeState(fakeWelcomePage({ controlCount: 2 }))).state, "AMBIGUOUS");
});

test("authenticated Gemini without welcome proceeds normally", async () => {
  assert.equal((await geminiWelcomeState(fakeWelcomePage({ bodyText: "Gemini chat" }))).state, "NOT_WELCOME");
});

test("recognized Gemini onboarding is authenticated even when stale sign-in text remains", async () => {
  const page = fakeWelcomePage();
  assert.equal((await authenticationState(page)).state, "AUTHENTICATED_GEMINI");
});

test("Microsoft auth with no fields is initializing, not interaction required", async () => {
  const page = fakeAuthPage({ emailCount: 0, passwordCount: 0 });
  assert.equal((await authenticationState(page)).state, "PENDING");
  const trace = [];
  const ready = await waitForAuthReady(page, { progress: { emailSubmitted: false, passwordSubmitted: false }, trace, timeoutMs: 20 });
  assert.equal(ready.state, "NOT_READY");
  assert.deepEqual(trace, ["AUTH_PAGE_INITIALIZING", "AUTH_STATE_NOT_READY"]);
});

test("initial Microsoft partial DOM can become email-ready", async () => {
  const page = fakeAuthPage({ stages: [{ emailCount: 0, passwordCount: 0 }, { emailCount: 1, passwordCount: 1 }] });
  setTimeout(() => { page.state.stage = 1; }, 50);
  const trace = [];
  const ready = await waitForAuthReady(page, { progress: { emailSubmitted: false, passwordSubmitted: false }, trace, timeoutMs: 1000 });
  assert.equal(ready.state, "EMAIL_REQUIRED");
  assert.equal(trace[0], "AUTH_PAGE_INITIALIZING");
});

test("initial Microsoft partial DOM can become password-ready", async () => {
  const page = fakeAuthPage({ stages: [{ emailCount: 0, passwordCount: 0 }, { emailCount: 0, passwordCount: 1 }] });
  setTimeout(() => { page.state.stage = 1; }, 50);
  const ready = await waitForAuthReady(page, { progress: { emailSubmitted: true, passwordSubmitted: false }, timeoutMs: 1000 });
  assert.equal(ready.state, "PASSWORD_REQUIRED");
});

test("Microsoft challenge overrides initializing state immediately", async () => {
  const page = fakeAuthPage({ emailCount: 0, passwordCount: 0, bodyText: "MFA verification required" });
  const ready = await waitForAuthReady(page, { progress: { emailSubmitted: false, passwordSubmitted: false }, timeoutMs: 1000 });
  assert.equal(ready.state, "INTERACTION_REQUIRED");
});

test("Duo authentication hosts are restricted to duosecurity.com subdomains", () => {
  assert.equal(isDuoAuthHost("https://api-123.duosecurity.com/frame"), true);
  assert.equal(isDuoAuthHost("https://duosecurity.com/"), true);
  assert.equal(isDuoAuthHost("https://duosecurity.com.evil.example/"), false);
  assert.equal(isDuoAuthHost("https://example.com/"), false);
});

test("password transition routes a valid Duo destination before unknown host fallback", async () => {
  const page = fakeDuoPage();
  const result = await waitForAuthTransition(page, {
    previousState: "PASSWORD_REQUIRED",
    progress: { emailSubmitted: true, passwordSubmitted: true },
    timeoutMs: 1000
  });
  assert.equal(result.state, "DUO_MFA_REQUIRED");
  assert.equal((await authenticationState(page, { emailSubmitted: true, passwordSubmitted: true })).state, "DUO_MFA_REQUIRED");
});

test("password transition routes same-host Duo trust page to guarded trust state", async () => {
  const page = fakeDuoPage({ bodyText: "Yes, this is my device\nNo, other people use this device" });
  const result = await waitForAuthTransition(page, {
    previousState: "PASSWORD_REQUIRED",
    progress: { emailSubmitted: true, passwordSubmitted: true },
    timeoutMs: 1000
  });
  assert.equal(result.state, "DUO_TRUST_DEVICE_REQUIRED");
});

test("password transition keeps arbitrary HTTPS destinations as unknown", async () => {
  const page = fakeAuthPage({ host: "unexpected.example", emailCount: 0, passwordCount: 0 });
  const result = await waitForAuthTransition(page, {
    previousState: "PASSWORD_REQUIRED",
    progress: { emailSubmitted: true, passwordSubmitted: true },
    timeoutMs: 120
  });
  assert.equal(result.state, "UNKNOWN_HOST");
});

test("full Microsoft password transition enters the existing Duo manual-MFA path", async () => {
  const page = fakeAuthPage({
    bodyText: "Approve the push notification to continue",
    stages: [{ emailCount: 1, passwordCount: 1 }, { emailCount: 0, passwordCount: 1 }],
    stageUrls: [null, "https://api-84f626fe.duosecurity.com/login"]
  });
  const previous = process.env.GEMINI_BRIDGE_AUTO_LOGIN;
  process.env.GEMINI_BRIDGE_AUTO_LOGIN = "true";
  try {
    await assert.rejects(
      () => authenticateIfNeeded(page, async () => ({ email: "synthetic@example.test", password: "synthetic-password" })),
      (error) => error.code === "AUTH_INTERACTION_REQUIRED" &&
        error.authTrace.includes("DUO_MFA_REQUIRED") &&
        !error.authTrace.includes("UNKNOWN_HOST")
    );
  } finally {
    if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_LOGIN;
    else process.env.GEMINI_BRIDGE_AUTO_LOGIN = previous;
  }
});

test("Duo MFA classification is read-only and wait zero fails closed", async () => {
  assert.equal(duoMfaRequired("Approve the push notification to continue"), true);
  const page = fakeAuthPage({ host: "api-123.duosecurity.com", bodyText: "Approve the push notification to continue" });
  const trace = [];
  const result = await waitForManualDuoMfa(page, { trace, timeoutMs: 0 });
  assert.equal(result.state, "INTERACTION_REQUIRED");
  assert.deepEqual(trace, ["DUO_MFA_REQUIRED"]);
  assert.equal(page.state.clicks, 0);
});

test("Duo trust-device state is recognized on the same Duo host", async () => {
  const page = fakeDuoPage({ bodyText: "Yes, this is my device\nNo, other people use this device" });
  const state = await duoTrustDeviceState(page);
  assert.equal(state.state, "TRUST_DEVICE_REQUIRED");
  assert.equal(page.state.clicks, 0);
});

test("Duo trust-device requires opt-in and clicks one exact affirmative control", async () => {
  const page = fakeDuoPage({ bodyText: "Yes, this is my device\nNo, other people use this device" });
  const previous = process.env.GEMINI_BRIDGE_AUTO_TRUST_DEVICE;
  await assert.rejects(() => acceptDuoTrustDeviceIfEnabled(page), { code: "AUTH_TRUST_DEVICE_REQUIRED" });
  assert.equal(page.state.clicks, 0);
  process.env.GEMINI_BRIDGE_AUTO_TRUST_DEVICE = "true";
  const trace = [];
  assert.equal(await acceptDuoTrustDeviceIfEnabled(page, trace), true);
  assert.equal(page.state.clicks, 1);
  assert.deepEqual(trace, ["DUO_MFA_COMPLETED", "DUO_TRUST_DEVICE_REQUIRED", "DUO_TRUST_DEVICE_ACCEPTED"]);
  if (previous === undefined) delete process.env.GEMINI_BRIDGE_AUTO_TRUST_DEVICE;
  else process.env.GEMINI_BRIDGE_AUTO_TRUST_DEVICE = previous;
});

test("Duo manual MFA wait is bounded and resumes after host transition", async () => {
  const page = fakeAuthPage({ host: "api-123.duosecurity.com", bodyText: "Approve the push notification to continue" });
  const trace = [];
  setTimeout(() => { page.state.url = "https://login.microsoftonline.com/common"; }, 50);
  const result = await waitForManualDuoMfa(page, { trace, timeoutMs: 1000 });
  assert.equal(result.state, "COMPLETED");
  assert.deepEqual(trace, ["DUO_MFA_REQUIRED", "DUO_MFA_COMPLETED"]);
  assert.equal(page.state.clicks, 0);
});

test("Duo manual MFA wait times out without interaction", async () => {
  const page = fakeAuthPage({ host: "api-123.duosecurity.com", bodyText: "Approve the push notification to continue" });
  const started = Date.now();
  const result = await waitForManualDuoMfa(page, { trace: [], timeoutMs: 120 });
  assert.equal(result.state, "TIMEOUT");
  assert.ok(Date.now() - started < 1000);
});

test("manual MFA wait configuration is bounded and defaults to zero", () => {
  assert.equal(manualMfaWaitMs(undefined), 0);
  assert.equal(manualMfaWaitMs("1000"), 1000);
  assert.equal(manualMfaWaitMs("999999999"), 300000);
});

test("auth transition waits for email visibility to change before password", async () => {
  const page = fakeAuthPage({ stages: [{ emailCount: 1, passwordCount: 1 }, { emailCount: 0, passwordCount: 1 }] });
  const progress = { emailSubmitted: true, passwordSubmitted: false };
  setTimeout(() => { page.state.stage = 1; }, 50);
  const result = await waitForAuthTransition(page, { previousState: "EMAIL_REQUIRED", progress, timeoutMs: 1000 });
  assert.equal(result.state, "PASSWORD_REQUIRED");
});

test("unchanged email state stalls instead of processing visible password", async () => {
  const page = fakeAuthPage({ emailCount: 1, passwordCount: 1 });
  const result = await waitForAuthTransition(page, {
    previousState: "EMAIL_REQUIRED",
    progress: { emailSubmitted: true, passwordSubmitted: false },
    timeoutMs: 120
  });
  assert.equal(result.state, "STALLED");
});

test("auth trace is bounded and contains no credential values", () => {
  const trace = [];
  for (let i = 0; i < 30; i += 1) authTraceEvent(trace, i % 2 ? "EMAIL_FILLED" : "EMAIL_REQUIRED");
  assert.equal(trace.length, 16);
  assert.doesNotMatch(JSON.stringify(trace), /synthetic@example|synthetic-password/);
});

test("recognized password page fills only password", async () => {
  const page = fakeAuthPage({ emailCount: 0, passwordCount: 1 });
  process.env.GEMINI_BRIDGE_AUTO_LOGIN = "true";
  await authenticateIfNeeded(page, async () => ({ email: "synthetic@example.test", password: "synthetic-password" }));
  assert.deepEqual(page.state.email, []);
  assert.deepEqual(page.state.password, ["synthetic-password"]);
  delete process.env.GEMINI_BRIDGE_AUTO_LOGIN;
});

test("credential values never appear in structured output or debug text", () => {
  const output = JSON.stringify(formatResult("authenticated", 1)) + JSON.stringify(formatError("AUTH_INTERACTION_REQUIRED", "Manual authentication is required."));
  assert.doesNotMatch(output, /synthetic@example\.test|synthetic-password/);
});

test("unknown host does not receive credentials", async () => {
  const page = fakeAuthPage({ host: "unknown.example", emailCount: 1 });
  assert.equal(await authenticateIfNeeded(page, async () => ({ email: "synthetic@example.test", password: "synthetic-password" })), false);
  assert.deepEqual(page.state.email, []);
});

test("ambiguous username and password fields fail closed", async () => {
  for (const config of [{ emailCount: 2 }, { emailCount: 0, passwordCount: 2 }]) {
    const page = fakeAuthPage(config);
    process.env.GEMINI_BRIDGE_AUTO_LOGIN = "true";
    await assert.rejects(() => authenticateIfNeeded(page, async () => ({ email: "synthetic@example.test", password: "synthetic-password" })), { code: "AUTH_INTERACTION_REQUIRED" });
  }
  delete process.env.GEMINI_BRIDGE_AUTO_LOGIN;
});

test("MFA and CAPTCHA pages return AUTH_INTERACTION_REQUIRED", async () => {
  for (const bodyText of ["Enter verification code", "CAPTCHA challenge"]) {
    const page = fakeAuthPage({ bodyText });
    process.env.GEMINI_BRIDGE_AUTO_LOGIN = "true";
    await assert.rejects(() => authenticateIfNeeded(page, async () => ({ email: "synthetic@example.test", password: "synthetic-password" })), { code: "AUTH_INTERACTION_REQUIRED" });
  }
  delete process.env.GEMINI_BRIDGE_AUTO_LOGIN;
});

test("successful authentication continues to Gemini", async () => {
  const page = fakeAuthPage({ emailCount: 1 });
  process.env.GEMINI_BRIDGE_AUTO_LOGIN = "true";
  assert.equal(await authenticateIfNeeded(page, async () => ({ email: "synthetic@example.test", password: "synthetic-password" })), true);
  assert.equal(hostnameOnly(page.state.url), "vertexaisearch.cloud.google");
  delete process.env.GEMINI_BRIDGE_AUTO_LOGIN;
});

test("existing authenticated Gemini tab bypasses credential handling", async () => {
  const page = fakeTermsPage({ url: "https://vertexaisearch.cloud.google/home", bodyText: "Gemini prompt", links: 0 });
  assert.equal(await authenticateIfNeeded(page, async () => { throw new Error("credentials should not load"); }), false);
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
