#!/usr/bin/env node
import { chromium } from "playwright-core";
import process from "node:process";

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
  const enterprise = process.env.GEMINI_ENTERPRISE_URL;
  let url;
  try {
    url = new URL(enterprise);
    check("configuredUrl", ["http:", "https:"].includes(url.protocol), "GEMINI_ENTERPRISE_URL is valid.");
  } catch {
    check("configuredUrl", false, "Set GEMINI_ENTERPRISE_URL to a valid HTTP(S) URL.");
  }
  try {
    browser = await chromium.connectOverCDP(cdp);
    check("chrome", browser.contexts().length > 0, "A CDP browser context is available.");
    const page = browser.contexts()[0]?.pages()[0] || await browser.contexts()[0]?.newPage();
    if (!page || !url) {
      check("geminiPage", false, "Gemini page cannot be checked until browser and URL are configured.");
    } else {
      await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 15000 });
      check("geminiPage", true, `Gemini page loaded at ${new URL(page.url()).origin}.`);
      const authenticated = !/sign[- ]?in|login|accounts\.google/i.test(page.url()) &&
        !/sign in|log in|authenticate/i.test((await page.locator("body").innerText().catch(() => "")).slice(0, 3000));
      check("authenticated", authenticated, authenticated ? "The page does not appear to require sign-in." : "Manual Gemini authentication is required.");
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
