#!/usr/bin/env node
import { chromium } from "playwright-core";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { autoAcceptTermsEnabled, findUsableGeminiPage, hasPromptField, hostnameOnly, inspectHkustTermsPage, isAuthenticationRequired, isProviderSignInPage, validateEntryUrl } from "./ask-gemini.mjs";

const result = { ok: true, checks: {} };
function check(name, ok, message) {
  result.checks[name] = { ok, message };
  if (!ok) result.ok = false;
}

export function serializeDoctorResult(value = result) {
  return JSON.stringify(value, null, 2) + "\n";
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
      check("authenticated", true, "An existing Gemini application page appears authenticated.");
      check("state", true, "AUTHENTICATED_GEMINI_UI");
    } else if (!context || !entryUrl) {
      check("geminiPage", false, "Gemini page cannot be checked until a browser context and entry URL are available.");
      check("authenticated", false, "Manual authentication is required at the configured HKUST entry point.");
      check("state", false, "NO_USABLE_GEMINI_PAGE");
    } else {
      let page = context.pages().find((candidate) => hostnameOnly(candidate.url()) === "gemini.ust.hk");
      if (!page) page = context.pages()[0] || await context.newPage();
      const currentBody = await page.locator("body").innerText().catch(() => "");
      if (isProviderSignInPage(page.url(), currentBody)) {
        check("geminiPage", false, `Provider/workforce sign-in detected at ${hostnameOnly(page.url())}.`);
        check("authenticated", false, "Manual HKUST authentication is required; doctor did not interact with the provider page.");
        check("state", false, "PROVIDER_SIGN_IN");
      } else if (isAuthenticationRequired(page.url(), currentBody)) {
        check("geminiPage", false, `Authentication required at ${hostnameOnly(page.url())}.`);
        check("authenticated", false, "Manual HKUST authentication is required.");
        check("state", false, "AUTH_REQUIRED");
      } else {
        const existingTerms = await inspectHkustTermsPage(page);
        if (existingTerms.detected) {
          check("geminiPage", false, autoAcceptTermsEnabled() ? "HKUST terms page detected, auto-accept enabled." : "HKUST terms page detected, manual acceptance required.");
          check("authenticated", false, autoAcceptTermsEnabled() ? "HKUST terms detected; doctor performed no acceptance action." : "Manual acceptance is required; doctor performed no acceptance action.");
          check("state", false, autoAcceptTermsEnabled() ? "HKUST_TERMS_AUTO_ACCEPT_ENABLED" : "TERMS_ACCEPTANCE_REQUIRED");
        } else if (existingTerms.ambiguous) {
          check("geminiPage", false, "HKUST terms page is ambiguous; no control was clicked.");
          check("authenticated", false, "Manual inspection is required.");
          check("state", false, "HKUST_TERMS_PAGE_AMBIGUOUS");
        } else {
          await page.goto(entryUrl.href, { waitUntil: "domcontentloaded", timeout: 15000 });
          const bodyText = await page.locator("body").innerText().catch(() => "");
          check("geminiPage", true, `Entry page reached ${hostnameOnly(page.url())}.`);
          const terms = await inspectHkustTermsPage(page);
          if (terms.detected) {
            check("geminiPage", false, autoAcceptTermsEnabled() ? "HKUST terms page detected, auto-accept enabled." : "HKUST terms page detected, manual acceptance required.");
            check("authenticated", false, autoAcceptTermsEnabled() ? "HKUST terms detected; doctor performed no acceptance action." : "Manual acceptance is required; doctor performed no acceptance action.");
            check("state", false, autoAcceptTermsEnabled() ? "HKUST_TERMS_AUTO_ACCEPT_ENABLED" : "TERMS_ACCEPTANCE_REQUIRED");
          } else if (isProviderSignInPage(page.url(), bodyText)) {
            check("geminiPage", false, `Provider/workforce sign-in detected at ${hostnameOnly(page.url())}.`);
            check("authenticated", false, "Manual HKUST authentication is required; doctor did not interact with the provider page.");
            check("state", false, "PROVIDER_SIGN_IN");
          } else {
            const authenticated = !isAuthenticationRequired(page.url(), bodyText);
            check("prompt", authenticated && await hasPromptField(page), authenticated ? "Gemini prompt field is available." : "Gemini prompt field is not available yet.");
            check("authenticated", authenticated, authenticated ? "The page does not appear to require sign-in." : "Manual authentication is required at the configured HKUST entry point.");
            check("state", authenticated, authenticated ? "AUTHENTICATED_GEMINI_UI" : "AUTH_REQUIRED");
          }
        }
      }
    }
  } catch (error) {
    check("chrome", false, `Could not inspect Chrome through CDP: ${error.message}`);
  } finally {
    await browser?.close();
  }
  process.stdout.write(serializeDoctorResult());
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stdout.write(serializeDoctorResult({ ok: false, error: { code: "DOCTOR_FAILED", message: error.message } }));
    process.exitCode = 1;
  });
}
