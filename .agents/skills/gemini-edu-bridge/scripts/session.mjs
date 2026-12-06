import { chromium } from "playwright-core";
import process from "node:process";
import {
  acceptGeminiWelcomeIfNeeded,
  acceptHkustTermsIfNeeded,
  authenticateIfNeeded,
  findUsableGeminiPage,
  hostnameOnly,
  isAllowedHost,
  isAuthenticationRequired,
  isProviderSignInPage,
  returnToGeminiLanding,
  validateEntryUrl,
  waitForGeminiPromptReady
} from "./ask-gemini.mjs";

const DEFAULT_CDP = "http://127.0.0.1:9222";

export async function openGeminiSession() {
  const cdpUrl = process.env.GEMINI_BRIDGE_CDP_URL || DEFAULT_CDP;
  const entryUrl = validateEntryUrl();
  let browser;
  try {
    browser = await chromium.connectOverCDP(cdpUrl, { timeout: 10000 });
    const context = browser.contexts()[0];
    if (!context) throw Object.assign(new Error("No browser context is available."), { code: "BROWSER_CONTEXT_NOT_FOUND" });
    let page = await findUsableGeminiPage(context);
    if (!page) {
      page = context.pages()[0] || await context.newPage();
      await page.goto(entryUrl.href, { waitUntil: "domcontentloaded", timeout: 30000 });
      if (!isAllowedHost(page.url())) throw Object.assign(new Error(`Gemini redirected to an unallowed host: ${hostnameOnly(page.url())}.`), { code: "HOST_NOT_ALLOWED" });
    }
    const termsAccepted = await acceptHkustTermsIfNeeded(page);
    if (termsAccepted) {
      await Promise.race([
        page.waitForURL((url) => isAllowedHost(url) || /login\.microsoftonline\.com$/i.test(url.hostname), { timeout: 30000 }),
        waitForGeminiPromptReady(page, { timeoutMs: 30000 })
      ]);
    }
    await authenticateIfNeeded(page);
    await acceptGeminiWelcomeIfNeeded(page);
    const bodyText = await page.locator("body").innerText().catch(() => "");
    if (isProviderSignInPage(page.url(), bodyText)) throw Object.assign(new Error("The dedicated browser is on a Workforce Identity provider sign-in page; complete HKUST authentication manually."), { code: "PROVIDER_SIGN_IN" });
    if (isAuthenticationRequired(page.url(), bodyText)) throw Object.assign(new Error("The dedicated browser requires manual HKUST authentication."), { code: "AUTH_REQUIRED" });
    if (!isAllowedHost(page.url())) throw Object.assign(new Error(`Gemini is on an unallowed host: ${hostnameOnly(page.url())}.`), { code: "HOST_NOT_ALLOWED" });
    return { browser, context, page };
  } catch (error) {
    await browser?.close().catch(() => {});
    throw error;
  }
}

export async function closeGeminiSession(session) {
  // CDP close detaches Playwright; it does not close the user's dedicated Chrome.
  await session?.browser?.close().catch(() => {});
}

export async function prepareLanding(page) {
  await returnToGeminiLanding(page);
  if (!page.url().includes("/home/cid/")) {
    const url = new URL(page.url());
    const cid = url.pathname.match(/\/home\/cid\/([^/]+)/)?.[1];
    if (cid) {
      url.pathname = `/home/cid/${cid}`;
      await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30000 });
    }
  }
  for (const name of ["Close settings", "Close agent details", "Close dialog"]) {
    const controls = page.getByRole("button", { name, exact: true });
    for (let index = 0; index < await controls.count(); index += 1) {
      const control = controls.nth(index);
      if (await control.isVisible().catch(() => false)) await control.click().catch(() => {});
    }
  }
  await waitForGeminiPromptReady(page, { timeoutMs: 30000 });
}

export async function deepClickText(page, text, { exact = true } = {}) {
  const clicked = await page.evaluate(({ text: expected, exact: exactMatch }) => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const matches = [];
    const walk = (root) => {
      for (const element of root.querySelectorAll("*")) {
        const value = (element.innerText || element.textContent || "").replace(/\s+/g, " ").trim();
        if (visible(element) && (exactMatch ? value === expected : value.includes(expected))) {
          const childMatch = [...element.children].some((child) => {
            const childValue = (child.innerText || child.textContent || "").replace(/\s+/g, " ").trim();
            return exactMatch ? childValue === expected : childValue.includes(expected);
          });
          if (!childMatch) matches.push(element);
        }
        if (element.shadowRoot) walk(element.shadowRoot);
      }
    };
    walk(document);
    if (matches.length !== 1) return matches.length;
    matches[0].click();
    return 1;
  }, { text, exact });
  if (clicked !== 1) throw Object.assign(new Error(`Expected one visible Gemini control matching ${JSON.stringify(text)}; found ${clicked}.`), { code: "CONTROL_NOT_FOUND" });
}

export async function visibleText(page) {
  return page.evaluate(() => {
    const chunks = [];
    const walk = (root) => {
      for (const node of root.childNodes) {
        if (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) {
          const parent = node.parentElement;
          if (parent && !["SCRIPT", "STYLE", "NOSCRIPT"].includes(parent.tagName)) {
            const rect = parent.getBoundingClientRect();
            const style = getComputedStyle(parent);
            if (rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden") chunks.push(node.textContent.trim());
          }
        }
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.shadowRoot) walk(node.shadowRoot);
          walk(node);
        }
      }
    };
    walk(document);
    return chunks.join(" ").replace(/\s+/g, " ");
  });
}

export function compactText(value, maxChars = 12000) {
  const text = String(value || "").replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return text.length <= maxChars ? text : `${text.slice(0, maxChars)}\n[truncated]`;
}
