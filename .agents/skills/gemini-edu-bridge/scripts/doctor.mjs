#!/usr/bin/env node
import { chromium } from "playwright-core";
import process from "node:process";
import { detectPageState, findUsableGeminiPage, hasPromptField, hostnameOnly, validateEntryUrl } from "./ask-gemini.mjs";

const result = { ok: true, checks: {} };
function check(name, ok, message) {
  result.checks[name] = { ok, message };
  if (!ok) result.ok = false;
}

async function main() {
  check("node", Number(process.versions.node.split(".")[0]) >= 20, `Node ${process.versions.node}; Node 20 or newer is required.`);
  check("playwright", true, "playwright-core can be imported.");
  const cdp = process.env.GEMINI_BRIDGE_CDP_URL || "http://127.0.0.1:9222";
  let browser;
  try {
    const response = await fetch(`${cdp.replace(/\/$/, "")}/json/version`, { signal: AbortSignal.timeout(5000) });
    check("cdp", response.ok, `CDP endpoint returned HTTP ${response.status}.`);
  } catch (error) {
    check("cdp", false, `CDP endpoint is unreachable: ${error.message}`);
  }
  let entryUrl;
  try {
    entryUrl = validateEntryUrl();
    check("configuredUrl", true, `Entry host ${entryUrl.hostname} is allowed.`);
  } catch (error) {
    check("configuredUrl", false, error.message);
  }
  try {
    browser = await chromium.connectOverCDP(cdp);
    check("chrome", browser.contexts().length > 0, "A CDP browser context is available.");
    const context = browser.contexts()[0];
    const existingPage = context ? await findUsableGeminiPage(context) : null;
    if (existingPage) {
      check("geminiPage", true, `Authenticated Gemini application page found at ${hostnameOnly(existingPage.url())}.`);
      check("prompt", await hasPromptField(existingPage), "Gemini prompt field is available.");
      check("state", true, "AUTHENTICATED_GEMINI_UI");
      check("authenticated", true, "An existing Gemini application page appears authenticated.");
    } else if (!context || !entryUrl) {
      check("geminiPage", false, "Gemini page cannot be checked until a browser context and entry URL are available.");
      check("state", false, "No Gemini page state is available.");
      check("authenticated", false, "Manual authentication is required at the configured HKUST entry point.");
    } else {
      const page = context.pages()[0] || await context.newPage();
      await page.goto(entryUrl.href, { waitUntil: "domcontentloaded", timeout: 15000 });
      check("geminiPage", true, `Entry page reached ${hostnameOnly(page.url())}.`);
      const state = await detectPageState(page);
      const authenticated = state === "AUTHENTICATED_GEMINI_UI";
      check("state", authenticated, state);
      check("prompt", authenticated && await hasPromptField(page), authenticated ? "Gemini prompt field is available." : `Prompt field unavailable while state is ${state}.`);
      check("authenticated", authenticated, authenticated ? "The page appears authenticated." : `Manual action is required: ${state}.`);
    }
  } catch (error) {
    check("chrome", false, `Could not inspect Chrome through CDP: ${error.message}`);
  } finally {
    await browser?.close();
  }
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  process.stdout.write(JSON.stringify({ ok: false, error: { code: "DOCTOR_FAILED", message: error.message } }, null, 2) + "\n");
  process.exitCode = 1;
});
