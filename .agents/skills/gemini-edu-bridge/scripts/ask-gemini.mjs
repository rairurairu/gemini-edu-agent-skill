#!/usr/bin/env node
import { chromium } from "playwright-core";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";

const MODES = new Set(["general", "handoff", "log", "research", "review"]);
const MAX_INPUT_BYTES = 128 * 1024;
const DEFAULT_CDP = "http://127.0.0.1:9222";
const DEFAULT_ENTRY_URL = "https://gemini.ust.hk/";
const DEFAULT_ALLOWED_HOSTS = ["gemini.ust.hk", "vertexaisearch.cloud.google"];
const HKUST_HOST = "gemini.ust.hk";
const AUTH_HOSTS = new Set(["login.microsoftonline.com"]);
const DEFAULT_CREDENTIALS_PATH = `${process.env.USERPROFILE || process.env.HOME || ""}\\.gemini-edu-bridge\\credentials\\hkust.json`;
const execFileAsync = promisify(execFile);
const HKUST_TERMS_MARKERS = /HKUST[\s\S]{0,160}Gemini Enterprise|Gemini Enterprise[\s\S]{0,160}HKUST/i;
const HKUST_ACCEPT_NAME = /^(?:I Accept|\[I Accept\])$/i;
const MODEL_RESPONSE_SELECTOR = "main [data-message-author-role='model'], main [data-testid='model-response'], main [data-testid='response-model']";
const SHADOW_MODEL_RESPONSE_SELECTORS = [
  "ucs-standalone-app ucs-results ucs-conversation ucs-summary ucs-text-streamer ucs-response-markdown ucs-fast-markdown .markdown-document",
  "ucs-standalone-app ucs-results ucs-conversation ucs-research-summary ucs-text-streamer ucs-response-markdown ucs-fast-markdown .markdown-document"
];
const GENERATION_SELECTOR = "button:enabled, [role='button']:not([aria-disabled='true'])";
const modeInstructions = {
  general: "",
  handoff: "\nReturn a compact result intended for another coding agent. Separate confirmed facts from hypotheses. Do not repeat the input. Include actionable technical information only.",
  log: "\nFind the earliest causal error rather than downstream failures. Return likely root cause, relevant subsystem, checks, and next actions.",
  research: "\nReturn a concise implementation-oriented research brief.",
  review: "\nFocus on correctness, security, API contract violations, edge cases, and missing tests. Do not generate style-only findings."
};

export function formatResult(response, elapsedMs) {
  return { ok: true, response, elapsedMs };
}

export function formatError(code, message) {
  return { ok: false, error: { code, message } };
}

function fail(code, message, details = {}) {
  const result = formatError(code, message);
  if (details.authStage) result.error.authStage = details.authStage;
  if (details.authTrace) result.error.authTrace = details.authTrace;
  process.stdout.write(JSON.stringify(result) + "\n", () => process.exit(1));
}

function parseArgs(argv) {
  const options = { mode: "general", stdin: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--stdin") options.stdin = true;
    else if (arg === "--prompt") options.prompt = argv[++i];
    else if (arg === "--mode") options.mode = argv[++i];
    else if (arg === "--help") {
      console.log("Usage: node scripts/ask-gemini.mjs (--prompt TEXT | --stdin) [--mode MODE]");
      process.exit(0);
    } else throw new Error(`Unknown option: ${arg}`);
  }
  if (!options.stdin && typeof options.prompt !== "string") throw new Error("Provide exactly one of --prompt or --stdin.");
  if (options.stdin && options.prompt !== undefined) throw new Error("Use only one of --prompt or --stdin.");
  if (!MODES.has(options.mode)) throw new Error(`Unsupported mode: ${options.mode}`);
  return options;
}

export function buildPrompt(input, mode = "general") {
  return `${input.trim()}${modeInstructions[mode]}`;
}

function normalizeExactResponse(response, prompt) {
  const match = /^Return exactly:\s*(\S+)\s*$/i.exec(prompt.trim());
  return match && response.trim() === prompt.trim() ? match[1] : response;
}

export function inspectInput(input) {
  const checks = [
    { code: "SECRET_FILE_REFERENCE", re: /(^|[\s"'`])(?:\.env(?:\.[\w.-]+)?|[\w.-]+\.pem|[\w.-]+\.key|id_rsa|credentials\.json|service-account(?:[\w.-]*)?\.json)(?=$|[\s"'`])/im },
    { code: "PRIVATE_KEY", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/i },
    { code: "BEARER_TOKEN", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i },
    { code: "API_KEY", re: /\b(?:sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,})\b/ }
  ];
  return checks.find((check) => check.re.test(input))?.code ?? null;
}

export function isAuthenticationRequired(url, bodyText = "") {
  return /sign[- ]?in|login|accounts\.google/i.test(url) ||
    /sign in|log in|authenticate/i.test(bodyText.slice(0, 3000));
}

export function autoLoginEnabled(value = process.env.GEMINI_BRIDGE_AUTO_LOGIN) {
  return ["1", "true", "yes"].includes(String(value ?? "false").toLowerCase());
}

export function isRecognizedAuthHost(value) {
  try {
    return AUTH_HOSTS.has(new URL(value).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isDuoAuthHost(value) {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === "duosecurity.com" || hostname.endsWith(".duosecurity.com");
  } catch {
    return false;
  }
}

export function isAuthenticationFlowHost(value) {
  return isRecognizedAuthHost(value) || isDuoAuthHost(value);
}

export function autoStaySignedInEnabled(value = process.env.GEMINI_BRIDGE_AUTO_STAY_SIGNED_IN) {
  return ["1", "true", "yes"].includes(String(value ?? "false").toLowerCase());
}

export function autoDismissWelcomeEnabled(value = process.env.GEMINI_BRIDGE_AUTO_DISMISS_WELCOME) {
  return !["0", "false", "no"].includes(String(value ?? "true").toLowerCase());
}

function authInteractionRequired(bodyText) {
  return /mfa|multi-factor|authenticator|verification code|security challenge|captcha|recaptcha|password reset|recovery code|security question|oauth consent/i.test(bodyText.slice(0, 10000));
}

async function visibleUnique(page, selector) {
  const locator = page.locator(selector);
  const visible = [];
  for (let index = 0; index < await locator.count(); index += 1) {
    if (await locator.nth(index).isVisible().catch(() => false)) visible.push(locator.nth(index));
  }
  if (visible.length > 1) throw Object.assign(new Error("Authentication form is ambiguous."), { code: "AUTH_INTERACTION_REQUIRED" });
  return visible[0] || null;
}

async function exactInputControl(page, selector, expectedName) {
  const locator = page.locator(selector);
  const matches = [];
  for (let index = 0; index < await locator.count(); index += 1) {
    const control = locator.nth(index);
    if (!await control.isVisible().catch(() => false) || !await control.isEnabled().catch(() => false)) continue;
    const name = [
      await control.getAttribute("aria-label").catch(() => null),
      await control.getAttribute("value").catch(() => null),
      await control.textContent().catch(() => null)
    ].find((value) => typeof value === "string" && value.trim());
    if (name?.trim() === expectedName) matches.push(control);
  }
  return matches;
}

export async function microsoftKmsiState(page) {
  let parsed;
  try { parsed = new URL(page.url()); } catch { return { state: "NOT_KMSI" }; }
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "login.microsoftonline.com") return { state: "NOT_KMSI" };
  const bodyText = await page.locator("body").innerText().catch(() => "");
  if (!/(?:^|\n)\s*Stay signed in\?\s*(?:\n|$)/i.test(bodyText)) return { state: "NOT_KMSI" };
  const affirmative = await exactInputControl(page, "#idSIButton9", "Yes");
  const negative = await exactInputControl(page, "#idBtn_Back", "No");
  if (affirmative.length !== 1 || negative.length !== 1) return { state: "AMBIGUOUS" };
  return { state: "KMSI_REQUIRED", control: affirmative[0] };
}

export async function acceptMicrosoftKmsiIfEnabled(page, trace = []) {
  const state = await microsoftKmsiState(page);
  if (state.state === "AMBIGUOUS") throw Object.assign(new Error("Microsoft KMSI controls are ambiguous."), { code: "AUTH_INTERACTION_REQUIRED" });
  if (state.state !== "KMSI_REQUIRED") return false;
  authTraceEvent(trace, "MICROSOFT_KMSI_REQUIRED");
  if (!autoStaySignedInEnabled()) {
    throw Object.assign(new Error("Microsoft is asking whether to stay signed in."), { code: "AUTH_KMSI_REQUIRED" });
  }
  await state.control.click({ noWaitAfter: true });
  authTraceEvent(trace, "MICROSOFT_KMSI_ACCEPTED");
  return true;
}

export async function waitForPostKmsiTransition(page, { progress, trace = [], timeoutMs = 60000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  authTraceEvent(trace, "MICROSOFT_KMSI_TRANSITION_WAIT");
  let lastUnknownHost = null;
  while (Date.now() < deadline) {
    const currentUrl = page.url();
    if (await isRecognizedGeminiApplication(page)) {
      authTraceEvent(trace, "AUTHENTICATED_GEMINI");
      return { state: "AUTHENTICATED" };
    }
    if (isAllowedHost(currentUrl) && new URL(currentUrl).hostname.toLowerCase() !== HKUST_HOST) {
      authTraceEvent(trace, "AUTHENTICATED_GEMINI");
      return { state: "AUTHENTICATED" };
    }
    if (isDuoAuthHost(currentUrl)) return authenticationState(page, progress);
    if (isRecognizedAuthHost(currentUrl)) {
      const current = await authenticationState(page, progress);
      if (current.state === "MICROSOFT_KMSI_REQUIRED") return { state: "STALLED" };
      if (current.state !== "PENDING") return current;
    } else if (/^https?:\/\//i.test(currentUrl)) {
      lastUnknownHost = hostnameOnly(currentUrl);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (lastUnknownHost) return { state: "UNKNOWN_DESTINATION" };
  return { state: "STALLED" };
}

export async function continueAfterMicrosoftKmsi(page, { progress, trace = [], timeoutMs = 60000 } = {}) {
  try {
    await acceptMicrosoftKmsiIfEnabled(page, trace);
  } catch (error) {
    error.authStage ||= "MICROSOFT_KMSI_REQUIRED";
    error.authTrace ||= trace;
    throw error;
  }
  const transition = await waitForPostKmsiTransition(page, {
    progress,
    timeoutMs,
    trace
  });
  if (transition.state === "AUTHENTICATED") return true;
  if (transition.state === "STALLED") {
    throw Object.assign(new Error("Microsoft KMSI did not transition to Gemini Enterprise."), {
      code: "AUTH_KMSI_STEP_STALLED",
      authStage: "MICROSOFT_KMSI_TRANSITION_WAIT",
      authTrace: trace
    });
  }
  if (transition.state === "UNKNOWN_DESTINATION") {
    throw Object.assign(new Error("Microsoft KMSI reached an unsupported destination."), {
      code: "AUTH_KMSI_UNKNOWN_DESTINATION",
      authStage: "MICROSOFT_KMSI_TRANSITION_WAIT",
      authTrace: trace
    });
  }
  if (transition.state === "DUO_MFA_REQUIRED" ||
      transition.state === "DUO_TRUST_DEVICE_REQUIRED" ||
      transition.state === "EMAIL_REQUIRED" ||
      transition.state === "PASSWORD_REQUIRED" ||
      transition.state === "INTERACTION_REQUIRED" ||
      transition.state === "PENDING") {
    return { state: "CONTINUE", auth: transition };
  }
  throw Object.assign(new Error("Microsoft KMSI reached an unrecognized authentication state."), {
    code: "AUTH_INTERACTION_REQUIRED",
    authStage: "MICROSOFT_KMSI_TRANSITION_WAIT",
    authTrace: trace
  });
}

async function exactWelcomeControls(dialog) {
  const controls = [];
  for (const role of ["button", "link"]) {
    const locator = dialog.getByRole(role, { name: /^Get started$/i });
    for (let index = 0; index < await locator.count(); index += 1) {
      const control = locator.nth(index);
      if (await control.isVisible().catch(() => false) && await control.isEnabled().catch(() => false)) controls.push(control);
    }
  }
  if (controls.length === 0 && typeof dialog.locator === "function") {
    const custom = dialog.locator("md-text-button[data-test-id='welcome-dialog-close-button']");
    for (let index = 0; index < await custom.count(); index += 1) {
      if (
        await custom.nth(index).isVisible().catch(() => false) &&
        await custom.nth(index).isEnabled().catch(() => false)
      ) controls.push(custom.nth(index));
    }
  }
  return controls;
}

export async function geminiWelcomeState(page) {
  let parsed;
  try { parsed = new URL(page.url()); } catch { return { state: "NOT_WELCOME" }; }
  if (parsed.protocol !== "https:" || !isAllowedHost(parsed) || parsed.hostname.toLowerCase() !== "vertexaisearch.cloud.google") return { state: "NOT_WELCOME" };
  const dialogs = page.locator("dialog, [role='dialog']");
  const matches = [];
  for (let index = 0; index < await dialogs.count(); index += 1) {
    const dialog = dialogs.nth(index);
    if (!await dialog.isVisible().catch(() => false)) continue;
    const text = await dialog.innerText().catch(() => "");
    if (/^Welcome to Gemini Enterprise!$/im.test(text.trim())) matches.push(dialog);
  }
  const app = page.locator("ucs-standalone-app");
  if (matches.length === 0 && typeof app.locator === "function") {
    const shadowDialog = app.locator("ucs-welcome-dialog").locator("md-dialog");
    for (let index = 0; index < await shadowDialog.count(); index += 1) {
      const dialog = shadowDialog.nth(index);
      if (!await dialog.isVisible().catch(() => false)) continue;
      const text = await dialog.innerText().catch(() => "");
      if (/^Welcome to Gemini Enterprise!$/im.test(text.trim())) matches.push(dialog);
    }
  }
  if (matches.length !== 1) return matches.length > 1 ? { state: "AMBIGUOUS" } : { state: "NOT_WELCOME" };
  const controls = await exactWelcomeControls(matches[0]);
  if (controls.length !== 1) return { state: "AMBIGUOUS" };
  return { state: "GEMINI_WELCOME_REQUIRED", control: controls[0] };
}

async function isRecognizedGeminiApplication(page) {
  let parsed;
  try { parsed = new URL(page.url()); } catch { return false; }
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "vertexaisearch.cloud.google") return false;
  if ((await geminiWelcomeState(page)).state === "GEMINI_WELCOME_REQUIRED") return true;
  const app = page.locator("ucs-standalone-app");
  if (typeof app.locator !== "function") return false;
  return Boolean(await hasPromptField(page));
}

async function waitForRecognizedGeminiApplication(page, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (await isRecognizedGeminiApplication(page)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

export async function acceptGeminiWelcomeIfNeeded(page, trace = []) {
  const state = await geminiWelcomeState(page);
  if (state.state === "NOT_WELCOME") return false;
  if (state.state === "AMBIGUOUS") throw Object.assign(new Error("Gemini welcome onboarding is ambiguous."), { code: "GEMINI_WELCOME_REQUIRED" });
  authTraceEvent(trace, "GEMINI_WELCOME_REQUIRED");
  if (!autoDismissWelcomeEnabled()) throw Object.assign(new Error("Gemini welcome onboarding requires manual interaction."), { code: "GEMINI_WELCOME_REQUIRED" });
  await state.control.click();
  authTraceEvent(trace, "GEMINI_WELCOME_ACCEPTED");
  return true;
}

export async function authenticationState(page, progress = { emailSubmitted: false, passwordSubmitted: false }) {
  if (await isRecognizedGeminiApplication(page)) return { state: "AUTHENTICATED_GEMINI" };
  if (isDuoAuthHost(page.url())) {
    const duoState = await duoTrustDeviceState(page);
    return duoState.state === "TRUST_DEVICE_REQUIRED"
      ? { state: "DUO_TRUST_DEVICE_REQUIRED", control: duoState.control }
      : { state: "DUO_MFA_REQUIRED" };
  }
  if (!isRecognizedAuthHost(page.url())) return { state: "UNKNOWN_HOST" };
  const bodyText = await page.locator("body").innerText().catch(() => "");
  if (authInteractionRequired(bodyText)) return { state: "INTERACTION_REQUIRED" };
  const kmsi = await microsoftKmsiState(page);
  if (kmsi.state === "KMSI_REQUIRED") return { state: "MICROSOFT_KMSI_REQUIRED", control: kmsi.control };
  if (kmsi.state === "AMBIGUOUS") return { state: "INTERACTION_REQUIRED" };
  const email = await visibleUnique(page, 'input[type="email"][name="loginfmt"]');
  const password = await visibleUnique(page, 'input[type="password"][name="passwd"]');
  if (email && !progress.emailSubmitted) return { state: "EMAIL_REQUIRED", email, password };
  if (password && !progress.passwordSubmitted) return { state: "PASSWORD_REQUIRED", email, password };
  return { state: "PENDING", email, password };
}

function authValidationState(bodyText) {
  return /(?:error|invalid|incorrect|can't|cannot|unable)[\s\S]{0,100}(?:email|account|password|sign-in)/i.test(bodyText.slice(0, 5000))
    ? "REJECTED"
    : null;
}

export function authTraceEvent(trace, event) {
  if (trace.at(-1) !== event && trace.length < 16) trace.push(event);
  return trace;
}

export function manualMfaWaitMs(value = process.env.GEMINI_BRIDGE_MANUAL_MFA_WAIT_MS) {
  const parsed = Number.parseInt(String(value ?? "0"), 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 300000) : 0;
}

export function autoTrustDeviceEnabled(value = process.env.GEMINI_BRIDGE_AUTO_TRUST_DEVICE) {
  return ["1", "true", "yes"].includes(String(value ?? "false").toLowerCase());
}

export function duoMfaRequired(bodyText = "") {
  return /multi[- ]factor|two[- ]factor|authentication required|approve|push notification|verification code|passcode|mfa/i.test(bodyText.slice(0, 10000));
}

async function exactDuoTrustControls(page) {
  const name = /^Yes, this is my device$/i;
  const controls = [];
  for (const role of ["button", "link"]) {
    const locator = page.getByRole(role, { name });
    for (let index = 0; index < await locator.count(); index += 1) {
      const control = locator.nth(index);
      if (await control.isVisible().catch(() => false) && await control.isEnabled().catch(() => false)) controls.push(control);
    }
  }
  return controls;
}

export async function duoTrustDeviceState(page) {
  if (!isDuoAuthHost(page.url())) return { state: "NOT_DUO" };
  const bodyText = await page.locator("body").innerText().catch(() => "");
  if (duoMfaRequired(bodyText)) return { state: "MFA_REQUIRED" };
  const hasNegativeMarker = /No, other people use this device/i.test(bodyText);
  const controls = await exactDuoTrustControls(page);
  if (hasNegativeMarker && controls.length === 1) return { state: "TRUST_DEVICE_REQUIRED", control: controls[0] };
  return { state: "MFA_REQUIRED" };
}

export async function acceptDuoTrustDeviceIfEnabled(page, trace = []) {
  const state = await duoTrustDeviceState(page);
  if (state.state !== "TRUST_DEVICE_REQUIRED") return false;
  authTraceEvent(trace, "DUO_MFA_COMPLETED");
  authTraceEvent(trace, "DUO_TRUST_DEVICE_REQUIRED");
  if (!autoTrustDeviceEnabled()) throw Object.assign(new Error("Duo trust-device confirmation requires manual interaction."), { code: "AUTH_TRUST_DEVICE_REQUIRED" });
  await state.control.click();
  authTraceEvent(trace, "DUO_TRUST_DEVICE_ACCEPTED");
  return true;
}

export async function waitForManualDuoMfa(page, { trace = [], timeoutMs = manualMfaWaitMs() } = {}) {
  authTraceEvent(trace, "DUO_MFA_REQUIRED");
  if (!timeoutMs) return { state: "INTERACTION_REQUIRED" };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isDuoAuthHost(page.url())) {
      authTraceEvent(trace, "DUO_MFA_COMPLETED");
      return { state: "COMPLETED" };
    }
    const duoState = await duoTrustDeviceState(page);
    if (duoState.state === "TRUST_DEVICE_REQUIRED") {
      authTraceEvent(trace, "DUO_MFA_COMPLETED");
      return { state: "TRUST_DEVICE_REQUIRED", control: duoState.control };
    }
    await page.locator("body").innerText().catch(() => "");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { state: "TIMEOUT" };
}

export async function waitForAuthReady(page, { progress, trace = [], timeoutMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  authTraceEvent(trace, "AUTH_PAGE_INITIALIZING");
  while (Date.now() < deadline) {
    const state = await authenticationState(page, progress);
    if (state.state === "EMAIL_REQUIRED" || state.state === "PASSWORD_REQUIRED" || state.state === "MICROSOFT_KMSI_REQUIRED") return state;
    if (state.state === "INTERACTION_REQUIRED") return state;
    authTraceEvent(trace, "AUTH_PAGE_INITIALIZING");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  authTraceEvent(trace, "AUTH_STATE_NOT_READY");
  return { state: "NOT_READY" };
}

export async function waitForAuthTransition(page, { previousState, progress, timeoutMs = 15000, trace = [] }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isAllowedHost(page.url()) && new URL(page.url()).hostname.toLowerCase() !== HKUST_HOST) {
      authTraceEvent(trace, "AUTHENTICATED_GEMINI");
      return { state: "AUTHENTICATED" };
    }
    if (isDuoAuthHost(page.url())) {
      return authenticationState(page, progress);
    }
    const bodyText = await page.locator("body").innerText().catch(() => "");
    if (authValidationState(bodyText)) return { state: "REJECTED" };
    const emailLocator = page.locator('input[type="email"][name="loginfmt"]');
    const passwordLocator = page.locator('input[type="password"][name="passwd"]');
    const emailVisible = await emailLocator.count() > 0 && await emailLocator.nth(0).isVisible().catch(() => false);
    const passwordVisible = await passwordLocator.count() > 0 && await passwordLocator.nth(0).isVisible().catch(() => false);
    if (previousState === "EMAIL_REQUIRED" && emailVisible) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      continue;
    }
    if (previousState === "PASSWORD_REQUIRED" && passwordVisible) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      continue;
    }
    const current = await authenticationState(page, progress);
    if (current.state === "DUO_MFA_REQUIRED" || current.state === "DUO_TRUST_DEVICE_REQUIRED") {
      return current;
    }
    if (current.state === "UNKNOWN_HOST" && !/^https?:\/\//i.test(page.url())) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      continue;
    }
    if (current.state !== previousState) return { state: current.state, auth: current };
    if (current.state === "INTERACTION_REQUIRED" && authInteractionRequired(bodyText)) return { state: "INTERACTION_REQUIRED" };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { state: "STALLED" };
}

export function credentialProviderEnvironment(environment = process.env) {
  const childEnv = { ...environment };
  const systemRoot = environment.SystemRoot || environment.WINDIR || "C:\\Windows";
  childEnv.SystemRoot ??= systemRoot;
  childEnv.WINDIR ??= systemRoot;
  if (!childEnv.PSModulePath) {
    const programFiles = environment.ProgramFiles || "C:\\Program Files";
    const userProfile = environment.USERPROFILE || "";
    childEnv.PSModulePath = [
      `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\Modules`,
      `${programFiles}\\WindowsPowerShell\\Modules`,
      userProfile ? `${userProfile}\\Documents\\WindowsPowerShell\\Modules` : ""
    ].filter(Boolean).join(";");
  }
  return childEnv;
}

function credentialError(code, message) {
  return Object.assign(new Error(message), { code });
}

export function credentialProviderErrorCode(exitCode) {
  if (exitCode === 42) return "AUTH_CREDENTIAL_DECRYPT_FAILED";
  return "AUTH_CREDENTIAL_PROVIDER_FAILED";
}

async function readCredentialDocument(path) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw credentialError("AUTH_CREDENTIALS_NOT_CONFIGURED", "HKUST credentials are not configured. Run scripts\\configure-credentials.ps1 on this Windows machine.");
  }
  let document;
  try {
    document = JSON.parse(text);
  } catch {
    throw credentialError("AUTH_CREDENTIALS_INVALID", "The HKUST credential file is not valid JSON.");
  }
  if (!document || typeof document !== "object" ||
      typeof document.email !== "string" || !document.email.trim() ||
      typeof document.password !== "string" || !document.password.trim()) {
    throw credentialError("AUTH_CREDENTIALS_NOT_CONFIGURED", "HKUST credentials are not configured. Run scripts\\configure-credentials.ps1 on this Windows machine.");
  }
  return document;
}

export async function loadCredentials() {
  const path = process.env.GEMINI_BRIDGE_CREDENTIALS_PATH || DEFAULT_CREDENTIALS_PATH;
  await readCredentialDocument(path);
  let output;
  try {
    output = await execFileAsync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      "$ErrorActionPreference='Stop'; " +
      "$securityModule=Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1'; " +
      "try { Import-Module $securityModule -ErrorAction Stop } catch { exit 43 }; " +
      "if (-not (Get-Command ConvertTo-SecureString -ErrorAction SilentlyContinue)) { exit 43 }; " +
      "try { " +
      "$d=Get-Content -Raw -LiteralPath $env:GEMINI_BRIDGE_CREDENTIALS_PATH | ConvertFrom-Json; " +
      "$s=ConvertTo-SecureString $d.password; " +
      "} catch { exit 42 }; " +
      "try { " +
      "$b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); " +
      "[Console]::Out.Write($d.email); [Console]::Out.Write([char]0); " +
      "[Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)); " +
      "[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b); " +
      "} catch { exit 43 }"
    ], { env: credentialProviderEnvironment({ ...process.env, GEMINI_BRIDGE_CREDENTIALS_PATH: path }), windowsHide: true, maxBuffer: 16 * 1024 });
  } catch (error) {
    if (error.code === 42) throw credentialError(credentialProviderErrorCode(error.code), "HKUST credential DPAPI decryption failed.");
    throw credentialError("AUTH_CREDENTIAL_PROVIDER_FAILED", "The local HKUST credential provider failed.");
  }
  const separator = output.stdout.indexOf("\0");
  if (separator <= 0 || separator === output.stdout.length - 1) {
    throw credentialError("AUTH_CREDENTIAL_PROVIDER_FAILED", "The local HKUST credential provider returned an invalid result.");
  }
  return { email: output.stdout.slice(0, separator), password: output.stdout.slice(separator + 1) };
}

export async function credentialProviderSelfTest() {
  const path = process.env.GEMINI_BRIDGE_CREDENTIALS_PATH || DEFAULT_CREDENTIALS_PATH;
  await readCredentialDocument(path);
  const credentials = await loadCredentials();
  credentials.email = "";
  credentials.password = "";
  return { ok: true, credentialFile: true, schemaValid: true, providerStarted: true, decryptSucceeded: true };
}

export async function authenticateIfNeeded(page, credentialProvider = loadCredentials) {
  if (!isRecognizedAuthHost(page.url())) return false;
  if (!autoLoginEnabled()) throw Object.assign(new Error("Manual HKUST authentication is required."), { code: "AUTH_INTERACTION_REQUIRED" });
  const credentials = await credentialProvider();
  const progress = { emailSubmitted: false, passwordSubmitted: false };
  const authTrace = [];
  try {
    const initialState = await waitForAuthReady(page, { progress, trace: authTrace });
    if (initialState.state === "INTERACTION_REQUIRED") {
      throw Object.assign(new Error("Manual authentication is required for this sign-in state."), { code: "AUTH_INTERACTION_REQUIRED", authStage: "AUTH_PAGE_INITIALIZING", authTrace });
    }
    if (initialState.state === "NOT_READY") {
      throw Object.assign(new Error("The Microsoft sign-in page did not reach a recognized ready state."), { code: "AUTH_STATE_NOT_READY", authStage: "AUTH_PAGE_INITIALIZING", authTrace });
    }
    for (let step = 0; step < 8; step += 1) {
      const state = await authenticationState(page, progress);
      authTraceEvent(authTrace, state.state);
      if (state.state === "PENDING" && await waitForRecognizedGeminiApplication(page)) {
        authTraceEvent(authTrace, "AUTHENTICATED_GEMINI");
        return true;
      }
      if (state.state === "UNKNOWN_HOST" || state.state === "INTERACTION_REQUIRED" || state.state === "PENDING") {
        throw Object.assign(new Error("Manual authentication is required for this sign-in state."), { code: "AUTH_INTERACTION_REQUIRED", authStage: state.state, authTrace });
      }
      if (state.state === "MICROSOFT_KMSI_REQUIRED") {
        const kmsiResult = await continueAfterMicrosoftKmsi(page, { progress, trace: authTrace });
        if (kmsiResult === true) return true;
        continue;
      }
      if (state.state === "EMAIL_REQUIRED") {
        await state.email.fill(credentials.email);
        authTraceEvent(authTrace, "EMAIL_FILLED");
      } else if (state.state === "PASSWORD_REQUIRED") {
        await state.password.fill(credentials.password);
        authTraceEvent(authTrace, "PASSWORD_FILLED");
      }
      const submit = await visibleUnique(page, '#idSIButton9, input[type="submit"][name="login"], button[type="submit"]');
      if (!submit) throw Object.assign(new Error("Manual authentication is required; no unambiguous sign-in control was found."), { code: "AUTH_INTERACTION_REQUIRED", authTrace });
      await submit.click();
      if (state.state === "EMAIL_REQUIRED") {
        progress.emailSubmitted = true;
        authTraceEvent(authTrace, "EMAIL_SUBMIT_CLICKED");
      }
      if (state.state === "PASSWORD_REQUIRED") {
        progress.passwordSubmitted = true;
        authTraceEvent(authTrace, "PASSWORD_SUBMIT_CLICKED");
      }
      const stage = state.state === "EMAIL_REQUIRED" ? "EMAIL" : "PASSWORD";
      authTraceEvent(authTrace, `${stage}_TRANSITION_WAIT`);
      const transition = await waitForAuthTransition(page, { previousState: state.state, progress, trace: authTrace });
      if (transition.state === "AUTHENTICATED") return true;
      if (transition.state === "DUO_MFA_REQUIRED") {
        const mfa = await waitForManualDuoMfa(page, { trace: authTrace });
        if (mfa.state === "COMPLETED") continue;
        if (mfa.state === "TRUST_DEVICE_REQUIRED") {
          authTraceEvent(authTrace, "DUO_TRUST_DEVICE_REQUIRED");
          if (!autoTrustDeviceEnabled()) {
            throw Object.assign(new Error("Duo trust-device confirmation requires manual interaction."), { code: "AUTH_TRUST_DEVICE_REQUIRED", authStage: "DUO_TRUST_DEVICE_REQUIRED", authTrace });
          }
          await mfa.control.click();
          authTraceEvent(authTrace, "DUO_TRUST_DEVICE_ACCEPTED");
          const trustDeadline = Date.now() + 15000;
          while (Date.now() < trustDeadline) {
            if (!isDuoAuthHost(page.url())) break;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          if (isDuoAuthHost(page.url())) {
            throw Object.assign(new Error("Duo trust-device confirmation did not transition."), { code: "AUTH_TRUST_DEVICE_REQUIRED", authStage: "DUO_TRUST_DEVICE_REQUIRED", authTrace });
          }
          continue;
        }
        throw Object.assign(new Error("Manual Duo MFA is required to continue authentication."), { code: "AUTH_INTERACTION_REQUIRED", authStage: "DUO_MFA_REQUIRED", authTrace });
      }
      if (transition.state === "MICROSOFT_KMSI_REQUIRED") {
        const kmsiResult = await continueAfterMicrosoftKmsi(page, { progress, trace: authTrace });
        if (kmsiResult === true) return true;
        continue;
      }
      if (transition.state === "REJECTED") {
        throw Object.assign(new Error(`Microsoft ${stage.toLowerCase()} step was rejected.`), { code: `AUTH_${stage}_STEP_REJECTED`, authStage: `${stage}_TRANSITION_WAIT`, authTrace });
      }
      if (transition.state === "STALLED") {
        throw Object.assign(new Error(`Microsoft ${stage.toLowerCase()} step did not transition after submission.`), { code: `AUTH_${stage}_STEP_STALLED`, authStage: `${stage}_TRANSITION_WAIT`, authTrace });
      }
      if (transition.state === "INTERACTION_REQUIRED") {
        throw Object.assign(new Error("Manual authentication is required for this sign-in state."), { code: "AUTH_INTERACTION_REQUIRED", authStage: `${stage}_TRANSITION_WAIT`, authTrace });
      }
    }
    throw Object.assign(new Error("Authentication did not reach Gemini Enterprise."), { code: "AUTH_INTERACTION_REQUIRED", authStage: "AUTH_LOOP_LIMIT", authTrace });
  } finally {
    credentials.password = "";
    credentials.email = "";
  }
}

export function bridgeErrorCode(error) {
  return error.code || (error.name === "TimeoutError" ? "TIMEOUT" : "BRIDGE_FAILED");
}

export function allowedHosts() {
  return (process.env.GEMINI_BRIDGE_ALLOWED_HOSTS || DEFAULT_ALLOWED_HOSTS.join(","))
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
}

export function validateEntryUrl(value = process.env.GEMINI_BRIDGE_ENTRY_URL || DEFAULT_ENTRY_URL) {
  let parsedUrl;
  try {
    parsedUrl = new URL(value);
  } catch {
    throw Object.assign(new Error("GEMINI_BRIDGE_ENTRY_URL is not a valid URL."), { code: "INVALID_URL" });
  }
  if (!["http:", "https:"].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
    throw Object.assign(new Error("GEMINI_BRIDGE_ENTRY_URL must be an HTTP(S) URL without credentials."), { code: "INVALID_URL" });
  }
  const hostname = parsedUrl.hostname.toLowerCase();
  const permitted = allowedHosts().some((host) => hostname === host || hostname.endsWith(`.${host}`));
  if (!permitted) {
    throw Object.assign(new Error(`Gemini host "${hostname}" is not allowed. Add it to GEMINI_BRIDGE_ALLOWED_HOSTS to explicitly allow it.`), { code: "HOST_NOT_ALLOWED" });
  }
  return parsedUrl;
}

export function isAllowedHost(value) {
  const hostname = value instanceof URL ? value.hostname : new URL(value).hostname;
  return allowedHosts().some((host) => hostname.toLowerCase() === host || hostname.toLowerCase().endsWith(`.${host}`));
}

export function isProviderSignInPage(url, bodyText = "") {
  return /provider\s+sign[- ]?in|workforce\s+identity|provider\s+id|identity\s+pool/i.test(`${url}\n${bodyText.slice(0, 5000)}`);
}

export function autoAcceptTermsEnabled(value = process.env.GEMINI_BRIDGE_AUTO_ACCEPT_TERMS) {
  return !["0", "false", "no"].includes(String(value ?? "true").toLowerCase());
}

export function isHkustTermsPageInfo({ url, bodyText = "", visibleAcceptCount = 0 }) {
  return new URL(url).hostname.toLowerCase() === HKUST_HOST &&
    HKUST_TERMS_MARKERS.test(bodyText.slice(0, 10000)) &&
    visibleAcceptCount > 0;
}

export function termsPageError(code = "HKUST_TERMS_PAGE_AMBIGUOUS") {
  const messages = {
    HKUST_TERMS_PAGE_AMBIGUOUS: "HKUST Gemini Enterprise terms page could not be identified with one exact I Accept action.",
    TERMS_ACCEPTANCE_REQUIRED: "HKUST Gemini Enterprise terms require manual acceptance."
  };
  return Object.assign(new Error(messages[code] || messages.HKUST_TERMS_PAGE_AMBIGUOUS), { code });
}

async function visibleExactAcceptControls(page) {
  const candidates = [
    page.getByRole("link", { name: HKUST_ACCEPT_NAME }),
    page.getByRole("button", { name: HKUST_ACCEPT_NAME })
  ];
  const visible = [];
  for (const locator of candidates) {
    const count = await locator.count();
    for (let index = 0; index < count; index += 1) {
      if (await locator.nth(index).isVisible().catch(() => false)) visible.push(locator.nth(index));
    }
  }
  return visible;
}

export async function inspectHkustTermsPage(page) {
  if (new URL(page.url()).hostname.toLowerCase() !== HKUST_HOST) return { detected: false, ambiguous: false, control: null };
  const bodyText = await page.locator("body").innerText().catch(() => "");
  if (isProviderSignInPage(page.url(), bodyText)) return { detected: false, ambiguous: false, control: null, bodyText };
  const controls = await visibleExactAcceptControls(page);
  const markers = HKUST_TERMS_MARKERS.test(bodyText.slice(0, 10000));
  return {
    detected: markers && controls.length === 1,
    ambiguous: markers !== (controls.length === 1) || controls.length > 1,
    control: controls.length === 1 ? controls[0] : null,
    bodyText
  };
}

export async function acceptHkustTermsIfNeeded(page) {
  const inspection = await inspectHkustTermsPage(page);
  if (!inspection.detected && !inspection.ambiguous) return false;
  if (inspection.ambiguous) throw termsPageError();
  if (!autoAcceptTermsEnabled()) throw termsPageError("TERMS_ACCEPTANCE_REQUIRED");
  await inspection.control.click();
  return true;
}

export function isUsableApplicationPageInfo({ url, bodyText = "", hasPrompt = false }) {
  if (!isAllowedHost(url) || isAuthenticationRequired(url, bodyText) || isProviderSignInPage(url, bodyText)) return false;
  return hasPrompt;
}

export function navigationTarget(pageInfos, entryUrl = DEFAULT_ENTRY_URL) {
  const index = pageInfos.findIndex((page) => isUsableApplicationPageInfo(page));
  return index >= 0 ? { type: "reuse", index } : { type: "entry", url: entryUrl };
}

export function hostnameOnly(value) {
  try {
    return new URL(value).hostname;
  } catch {
    return "unknown";
  }
}

async function readPrompt(options) {
  let input = options.prompt;
  if (options.stdin) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    input = Buffer.concat(chunks.map((chunk) => Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))).toString("utf8");
  }
  const bytes = Buffer.byteLength(input, "utf8");
  if (!input.trim()) throw Object.assign(new Error("Prompt is empty."), { code: "EMPTY_INPUT" });
  if (bytes > MAX_INPUT_BYTES) throw Object.assign(new Error(`Prompt exceeds ${MAX_INPUT_BYTES} bytes.`), { code: "INPUT_TOO_LARGE" });
  const secretCode = inspectInput(input);
  if (secretCode) throw Object.assign(new Error(`Input rejected because it resembles ${secretCode.toLowerCase().replaceAll("_", " ")}.`), { code: "SECURITY_INPUT_REJECTED" });
  return buildPrompt(input, options.mode);
}

async function firstVisible(page, candidates) {
  for (const candidate of candidates) {
    const locator = candidate();
    if (await locator.count() && await locator.first().isVisible().catch(() => false)) return locator.first();
  }
  return null;
}

const GEMINI_PROMPT_SELECTOR = "ucs-prosemirror-editor#agent-search-prosemirror-editor div.ProseMirror[contenteditable='true']";
const GEMINI_SUBMIT_SELECTOR = "ucs-search-bar";

function geminiPromptLocator(page) {
  return page.locator("ucs-standalone-app")
    .locator("ucs-chat-landing")
    .locator(GEMINI_SUBMIT_SELECTOR)
    .locator(GEMINI_PROMPT_SELECTOR);
}

function geminiPromptLocators(page) {
  return [
    geminiPromptLocator(page),
    page.locator("ucs-standalone-app").locator(GEMINI_SUBMIT_SELECTOR).locator(GEMINI_PROMPT_SELECTOR)
  ];
}

async function resolveGeminiPromptField(page) {
  for (const candidates of geminiPromptLocators(page)) {
    const usable = [];
    for (let index = 0; index < await candidates.count(); index += 1) {
      const candidate = candidates.nth(index);
      if (
        await candidate.isVisible().catch(() => false) &&
        await candidate.isEnabled().catch(() => false) &&
        await candidate.isEditable().catch(() => false)
      ) {
        usable.push(candidate);
      }
    }
    if (usable.length === 1) return usable[0];
  }
  return null;
}

export async function getGeminiPromptField(page) {
  return resolveGeminiPromptField(page);
}

export async function waitForGeminiPromptReady(page, { timeoutMs = 15000, pollingMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const field = await resolveGeminiPromptField(page);
    if (field) return field;
    await new Promise((resolve) => setTimeout(resolve, pollingMs));
  }
  throw Object.assign(new Error("The Gemini chat composer did not become ready."), { code: "GEMINI_PROMPT_NOT_READY" });
}

export async function getGeminiSubmitControl(page) {
  const bars = [
    page.locator("ucs-standalone-app").locator("ucs-chat-landing").locator(GEMINI_SUBMIT_SELECTOR),
    page.locator("ucs-standalone-app").locator(GEMINI_SUBMIT_SELECTOR)
  ];
  for (const bar of bars) {
    const candidates = bar.getByRole("button", { name: "Submit", exact: true });
    const usable = [];
    for (let index = 0; index < await candidates.count(); index += 1) {
      const candidate = candidates.nth(index);
      if (await candidate.isVisible().catch(() => false) && await candidate.isEnabled().catch(() => false)) usable.push(candidate);
    }
    if (usable.length === 1) return usable[0];
  }
  return null;
}

export async function waitForGeminiSubmitReady(page, { timeoutMs = 15000, pollingMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const submit = await getGeminiSubmitControl(page);
    if (submit) return submit;
    await new Promise((resolve) => setTimeout(resolve, pollingMs));
  }
  throw Object.assign(new Error("The Gemini Submit control did not become ready."), { code: "GEMINI_SUBMIT_NOT_READY" });
}

export async function hasPromptField(page) {
  return Boolean(await resolveGeminiPromptField(page));
}

export async function findUsableGeminiPage(context) {
  for (const page of context.pages()) {
    const url = page.url();
    if (!isAllowedHost(url)) continue;
    const bodyText = await page.locator("body").innerText().catch(() => "");
    if (isUsableApplicationPageInfo({ url, bodyText, hasPrompt: await hasPromptField(page) })) return page;
  }
  return null;
}

async function textOf(locator) {
  const visibleText = await locator.innerText().catch(() => "");
  if (visibleText.trim()) return visibleText.trim();
  return (await locator.textContent().catch(() => "")).trim();
}

export function selectResponseText(candidates, beforeText = "") {
  for (const text of candidates) {
    const normalized = text.trim();
    if (normalized && normalized !== beforeText.trim()) return normalized;
  }
  throw Object.assign(new Error("Could not identify the final Gemini response."), { code: "RESPONSE_NOT_FOUND" });
}

export function getModelResponseLocators(page) {
  return [page.locator(MODEL_RESPONSE_SELECTOR), ...SHADOW_MODEL_RESPONSE_SELECTORS.map((selector) => page.locator(selector))];
}

async function getModelResponseEntries(page) {
  const entries = [];
  for (const locator of getModelResponseLocators(page)) {
    for (let index = 0; index < await locator.count(); index += 1) {
      entries.push(locator.nth(index));
    }
  }
  return entries;
}

export async function getVisibleModelResponses(page) {
  const entries = [];
  for (const locator of await getModelResponseEntries(page)) {
    if (await locator.isVisible().catch(() => false)) entries.push(locator);
  }
  return entries;
}

export async function captureModelBaseline(page) {
  const responses = await getModelResponseEntries(page);
  const texts = [];
  for (const response of responses) texts.push(await textOf(response));
  return { count: responses.length, texts, generationControlCount: await generationControlCount(page) };
}

async function getNewModelResponse(page, baseline) {
  const responses = await getModelResponseEntries(page);
  if (responses.length <= baseline.count) return null;
  const response = responses[baseline.count];
  const text = await textOf(response);
  return { locator: response, text };
}

export async function extractResponse(page, baseline) {
  const response = await getNewModelResponse(page, baseline);
  if (!response || !response.text) {
    const count = (await getModelResponseEntries(page)).length;
    throw Object.assign(new Error(`Could not identify the newly generated Gemini response (${count} model messages; baseline ${baseline.count}).`), { code: "RESPONSE_NOT_FOUND" });
  }
  return response.text;
}

async function generationControlCount(page) {
  return page.locator(GENERATION_SELECTOR).filter({ hasText: /stop|cancel|generating/i }).count();
}

export async function generationControl(page) {
  return firstVisible(page, [
    () => page.getByRole("button", { name: /stop|cancel|generating/i }),
    () => page.locator(GENERATION_SELECTOR).filter({ hasText: /stop|cancel|generating/i })
  ]);
}

export async function waitForGenerationStart(page, baseline) {
  const deadline = Date.now() + 30000;
  while (Date.now() <= deadline) {
    if ((await getModelResponseEntries(page)).length > baseline.count ||
        await generationControlCount(page) > baseline.generationControlCount) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Object.assign(new Error("Gemini generation did not start."), { code: "TIMEOUT" });
}

export async function waitForGenerationFinish(page, baseline, startedWithControl) {
  try {
    const deadline = Date.now() + 90000;
    let response;
    while (Date.now() <= deadline) {
      response = (await getModelResponseEntries(page))[baseline.count];
      if (response) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!response) throw Object.assign(new Error("Timed out waiting for Gemini generation to finish."), { name: "TimeoutError" });
    if (startedWithControl) {
      const control = await generationControl(page);
      if (control) {
        while (Date.now() <= deadline && await control.isVisible().catch(() => false)) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      return;
    }
    let previous = "";
    let stableSince = 0;
    while (Date.now() <= deadline) {
      const currentResponse = (await getModelResponseEntries(page))[baseline.count];
      const current = currentResponse ? await textOf(currentResponse) : "";
      if (current) {
        if (current === previous) {
          if (!stableSince) stableSince = Date.now();
          if (Date.now() - stableSince >= 400) return;
        } else {
          previous = current;
          stableSince = Date.now();
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Object.assign(new Error("Timed out waiting for Gemini generation to finish."), { name: "TimeoutError" });
  } catch (error) {
    if (error.name === "TimeoutError") throw Object.assign(new Error("Timed out waiting for Gemini generation to finish."), { code: "TIMEOUT" });
    throw error;
  }
}

export async function returnToGeminiLanding(page) {
  const current = new URL(page.url());
  if (current.hostname.toLowerCase() !== "vertexaisearch.cloud.google") return;
  const routeMarker = current.pathname.indexOf("/r/");
  if (routeMarker < 0) return;
  current.pathname = current.pathname.slice(0, routeMarker);
  await page.goto(current.href, { waitUntil: "domcontentloaded", timeout: 30000 });
}

async function run(prompt) {
  const cdpUrl = process.env.GEMINI_BRIDGE_CDP_URL || DEFAULT_CDP;
  const entryUrl = validateEntryUrl();

  let browser;
  try {
    browser = await chromium.connectOverCDP(cdpUrl, { timeout: 10000 });
  } catch (error) {
    throw Object.assign(new Error(`CDP endpoint is unavailable: ${error.message}`), { code: "BROWSER_UNAVAILABLE" });
  }
    const context = browser.contexts()[0];
    if (!context) throw Object.assign(new Error("No browser context is available."), { code: "BROWSER_CONTEXT_NOT_FOUND" });
    let page = await findUsableGeminiPage(context);
    if (!page) {
      page = context.pages()[0] || await context.newPage();
      try {
        await page.goto(entryUrl.href, { waitUntil: "domcontentloaded", timeout: 30000 });
      } catch (error) {
        if (error.name === "TimeoutError") throw Object.assign(new Error("Timed out loading the Gemini Enterprise entry URL."), { code: "TIMEOUT" });
        throw error;
      }
      if (!isAllowedHost(page.url())) throw Object.assign(new Error(`Gemini redirected to an unallowed host: ${hostnameOnly(page.url())}.`), { code: "HOST_NOT_ALLOWED" });
    }
    const termsAccepted = await acceptHkustTermsIfNeeded(page);
    if (termsAccepted) {
      await Promise.race([
        page.waitForURL((url) => (isAllowedHost(url) || isRecognizedAuthHost(url)) && url.hostname.toLowerCase() !== HKUST_HOST, { timeout: 30000 }),
        waitForGeminiPromptReady(page, { timeoutMs: 30000 })
      ]).catch((error) => {
        if (error.name === "TimeoutError") throw Object.assign(new Error("HKUST terms acceptance did not reach Gemini Enterprise."), { code: "TIMEOUT" });
        throw error;
      });
    }
    await authenticateIfNeeded(page);
    await acceptGeminiWelcomeIfNeeded(page);
    const pageBody = await page.locator("body").innerText().catch(() => "");
    if (isProviderSignInPage(page.url(), pageBody)) throw Object.assign(new Error("The dedicated browser is on a Workforce Identity provider sign-in page; complete the HKUST flow manually."), { code: "PROVIDER_SIGN_IN" });
    if (isAuthenticationRequired(page.url(), pageBody) && !await isRecognizedGeminiApplication(page)) {
      throw Object.assign(new Error("The dedicated browser requires manual HKUST authentication."), { code: "AUTH_REQUIRED" });
    }
    if (!isAllowedHost(page.url())) throw Object.assign(new Error(`Gemini is on an unallowed host: ${hostnameOnly(page.url())}.`), { code: "HOST_NOT_ALLOWED" });
    await returnToGeminiLanding(page);
    const field = await waitForGeminiPromptReady(page);
    const baseline = await captureModelBaseline(page);
    await field.fill("");
    await field.click();
    await field.pressSequentially(prompt, { delay: 0 });
    const send = await waitForGeminiSubmitReady(page);
    await send.click();
    await waitForGenerationStart(page, baseline);
    const startedWithControl = Boolean(await generationControl(page));
    await waitForGenerationFinish(page, baseline, startedWithControl);
    const response = normalizeExactResponse(await extractResponse(page, baseline), prompt);
    await returnToGeminiLanding(page);
    return response;
}

async function main() {
  const started = Date.now();
  try {
    const options = parseArgs(process.argv.slice(2));
    const prompt = await readPrompt(options);
    const response = await run(prompt);
    process.stdout.write(JSON.stringify(formatResult(response, Date.now() - started)) + "\n", () => process.exit(0));
  } catch (error) {
    fail(bridgeErrorCode(error), error.message || String(error), error);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
