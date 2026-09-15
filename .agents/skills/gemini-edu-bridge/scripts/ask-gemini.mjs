#!/usr/bin/env node
import { chromium } from "playwright-core";
import { pathToFileURL } from "node:url";
import process from "node:process";

const MODES = new Set(["general", "handoff", "log", "research", "review"]);
const MAX_INPUT_BYTES = 128 * 1024;
const DEFAULT_CDP = "http://127.0.0.1:9222";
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

function fail(code, message) {
  process.stdout.write(JSON.stringify(formatError(code, message)) + "\n");
  process.exitCode = 1;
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

export function bridgeErrorCode(error) {
  return error.code || (error.name === "TimeoutError" ? "TIMEOUT" : "BRIDGE_FAILED");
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

async function getPromptField(page) {
  return firstVisible(page, [
    () => page.getByRole("textbox", { name: /message|prompt|ask|chat/i }),
    () => page.locator("textarea"),
    () => page.locator('input[type="text"]'),
    () => page.locator('[contenteditable="true"]')
  ]);
}

async function textOf(locator) {
  return (await locator.innerText().catch(() => "")).trim();
}

export function selectResponseText(candidates, beforeText = "") {
  for (const text of candidates) {
    const normalized = text.trim();
    if (normalized && normalized !== beforeText.trim()) return normalized;
  }
  throw Object.assign(new Error("Could not identify the final Gemini response."), { code: "RESPONSE_NOT_FOUND" });
}

export async function extractResponse(page, beforeText) {
  const candidates = [
    page.locator("main [data-message-author-role='model']"),
    page.locator("main [data-testid*='model'], main [data-testid*='response']"),
    page.locator("main article"),
    page.locator("main")
  ];
  const texts = [];
  for (const candidate of candidates) {
    if (await candidate.count()) texts.push(await textOf(candidate.last()));
  }
  return selectResponseText(texts, beforeText);
}

async function run(prompt) {
  const cdpUrl = process.env.GEMINI_BRIDGE_CDP_URL || DEFAULT_CDP;
  const enterpriseUrl = process.env.GEMINI_ENTERPRISE_URL;
  if (!enterpriseUrl) throw Object.assign(new Error("GEMINI_ENTERPRISE_URL is not configured."), { code: "URL_NOT_CONFIGURED" });
  let parsedUrl;
  try { parsedUrl = new URL(enterpriseUrl); } catch { throw Object.assign(new Error("GEMINI_ENTERPRISE_URL is not a valid URL."), { code: "INVALID_URL" }); }
  if (!["http:", "https:"].includes(parsedUrl.protocol)) throw Object.assign(new Error("GEMINI_ENTERPRISE_URL must use HTTP(S)."), { code: "INVALID_URL" });

  let browser;
  try {
    try {
      browser = await chromium.connectOverCDP(cdpUrl, { timeout: 10000 });
    } catch (error) {
      throw Object.assign(new Error(`CDP endpoint is unavailable: ${error.message}`), { code: "BROWSER_UNAVAILABLE" });
    }
    const context = browser.contexts()[0];
    if (!context) throw Object.assign(new Error("No browser context is available."), { code: "BROWSER_CONTEXT_NOT_FOUND" });
    let page = context.pages().find((candidate) => candidate.url().startsWith(parsedUrl.origin));
    if (!page) page = await context.newPage();
    try {
      await page.goto(enterpriseUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
    } catch (error) {
      if (error.name === "TimeoutError") throw Object.assign(new Error("Timed out loading Gemini Enterprise."), { code: "TIMEOUT" });
      throw error;
    }
    if (isAuthenticationRequired(page.url(), await page.locator("body").innerText().catch(() => ""))) throw Object.assign(new Error("The dedicated browser is not authenticated to Gemini Enterprise."), { code: "AUTH_REQUIRED" });
    const field = await page.waitForFunction(() => Boolean(document.querySelector("textarea, [contenteditable='true'], input[type='text']")), { timeout: 15000 })
      .then(() => getPromptField(page));
    if (!field) throw Object.assign(new Error("Gemini prompt field was not found."), { code: "PROMPT_FIELD_NOT_FOUND" });
    const before = await textOf(page.locator("main"));
    await field.fill(prompt);
    const send = await firstVisible(page, [
      () => page.getByRole("button", { name: /send|submit/i }),
      () => page.locator('button[type="submit"]')
    ]);
    if (send) await send.click();
    else await field.press("Enter");
    await page.waitForFunction((oldText) => document.body.innerText.length > oldText, before.length, { timeout: 10000 }).catch(() => {});
    try {
      await page.waitForFunction(() => !Array.from(document.querySelectorAll("button")).some((button) => /stop|cancel|generating/i.test(button.innerText) && !button.disabled), { timeout: 90000 });
    } catch (error) {
      if (error.name === "TimeoutError") throw Object.assign(new Error("Timed out waiting for Gemini generation to finish."), { code: "TIMEOUT" });
      throw error;
    }
    return await extractResponse(page, before);
  } finally {
    await browser?.close();
  }
}

async function main() {
  const started = Date.now();
  try {
    const options = parseArgs(process.argv.slice(2));
    const prompt = await readPrompt(options);
    const response = await run(prompt);
    process.stdout.write(JSON.stringify(formatResult(response, Date.now() - started)) + "\n");
  } catch (error) {
    fail(bridgeErrorCode(error), error.message || String(error));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
