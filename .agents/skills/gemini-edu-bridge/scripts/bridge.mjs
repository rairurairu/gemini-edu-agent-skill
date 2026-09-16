#!/usr/bin/env node
import { stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import process from "node:process";
import {
  captureModelBaseline,
  extractResponse,
  findUsableGeminiPage,
  generationControl,
  getGeminiPromptField,
  getGeminiSubmitControl,
  getVisibleModelResponses,
  inspectInput,
  waitForGenerationFinish,
  waitForGenerationStart,
  waitForGeminiPromptReady
} from "./ask-gemini.mjs";
import { closeGeminiSession, compactText, deepClickText, openGeminiSession, prepareLanding, visibleText } from "./session.mjs";

const MAX_INPUT_BYTES = 128 * 1024;
const RESEARCH_TIMEOUT_MS = Number(process.env.GEMINI_BRIDGE_RESEARCH_TIMEOUT_MS || 300000);
const NOTEBOOK_TIMEOUT_MS = Number(process.env.GEMINI_BRIDGE_NOTEBOOK_TIMEOUT_MS || 120000);

function fail(code, message) {
  process.stdout.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
  process.exitCode = 1;
}

export function parse(argv) {
  const [command = "chat", ...rest] = argv;
  const options = { command, files: [], capability: null };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--files") {
      while (rest[i + 1] && !rest[i + 1].startsWith("--")) options.files.push(rest[++i]);
    } else if (arg === "--task" || arg === "--prompt") options.task = rest[++i];
    else if (arg === "--mode") options.mode = rest[++i];
    else if (arg === "--type") options.type = rest[++i];
    else if (arg === "--name") options.name = rest[++i];
    else if (arg === "--capability") options.capability = rest[++i];
    else if (arg === "--max-chars") options.maxChars = Number(rest[++i]);
    else if (arg === "--help") options.help = true;
    else if (!arg.startsWith("--")) options.positionals = [...(options.positionals || []), arg];
    else throw Object.assign(new Error(`Unknown option: ${arg}`), { code: "INVALID_ARGUMENT" });
  }
  if (!options.task && options.positionals?.length) options.task = options.positionals.join(" ");
  return options;
}

function usage() {
  return "Usage: bridge <chat|auto|research|analyze|agent|media|library|search|skills|capabilities> [options]";
}

export function checkedTask(task) {
  if (typeof task !== "string" || !task.trim()) throw Object.assign(new Error("A non-empty task or prompt is required."), { code: "EMPTY_INPUT" });
  if (Buffer.byteLength(task, "utf8") > MAX_INPUT_BYTES) throw Object.assign(new Error("Task exceeds 128 KiB."), { code: "INPUT_TOO_LARGE" });
  const secret = inspectInput(task);
  if (secret) throw Object.assign(new Error(`Task rejected because it resembles ${secret.toLowerCase().replaceAll("_", " ")}.`), { code: "SECURITY_INPUT_REJECTED" });
  return task.trim();
}

export function safePath(path) {
  const normalized = String(path).replaceAll("\\", "/").toLowerCase();
  const name = basename(normalized);
  if (/(^|\/)(\.git|node_modules|chrome-profile|browser-profile|playwright-profile)(\/|$)/.test(normalized) ||
      /(^|\/)(\.env(?:\.[^/]+)?|credentials\.json|service-account[^/]*\.json|id_rsa(?:\.[^/]*)?|[^/]+\.(?:pem|key|p12|pfx)|[^/]*(?:cookie|token|storage-state)[^/]*)$/.test(normalized) ||
      /(?:private key|bearer\s+)/i.test(normalized)) {
    throw Object.assign(new Error(`Refusing to upload a sensitive or excluded path: ${name}.`), { code: "SECURITY_FILE_REJECTED" });
  }
}

async function validateFiles(paths) {
  const files = [];
  for (const path of paths) {
    safePath(path);
    const info = await stat(path).catch(() => null);
    if (!info) throw Object.assign(new Error(`File does not exist: ${path}`), { code: "FILE_NOT_FOUND" });
    if (!info.isFile()) throw Object.assign(new Error(`Only explicit files may be uploaded: ${path}`), { code: "DIRECTORY_NOT_ALLOWED" });
    files.push(resolve(path));
  }
  return files;
}

async function runChat(page, task, mode = "handoff") {
  await prepareLanding(page);
  const field = await waitForGeminiPromptReady(page);
  const baseline = await captureModelBaseline(page);
  await field.fill("");
  await field.pressSequentially(`${task}${mode === "handoff" ? "\nReturn a compact result for a coding agent. Separate confirmed facts from hypotheses and omit intermediate reasoning." : ""}`, { delay: 0 });
  const send = await getGeminiSubmitControl(page);
  if (!send) throw Object.assign(new Error("Gemini Submit control was not ready."), { code: "GEMINI_SUBMIT_NOT_READY" });
  await send.click();
  await waitForGenerationStart(page, baseline);
  await waitForGenerationFinish(page, baseline, Boolean(await generationControl(page)));
  return compactText(await extractResponse(page, baseline));
}

async function clickSidebarAgent(page, name) {
  await prepareLanding(page);
  const current = new URL(page.url());
  const cid = current.pathname.match(/\/home\/cid\/([^/]+)/)?.[1];
  const route = /deep research/i.test(name) ? "research/-" : /gemini notebook/i.test(name) ? "notebook" : null;
  if (cid && route) {
    current.pathname = `/home/cid/${cid}/r/${route}`;
    await page.goto(current.href, { waitUntil: "domcontentloaded", timeout: 30000 });
    await waitForGeminiPromptReady(page, { timeoutMs: 30000 });
    return;
  }
  const link = page.locator("a[data-test-id='agent-list-item']").filter({ hasText: name }).first();
  if (await link.count() && await link.isVisible().catch(() => false)) {
    await link.click();
  } else {
    await page.getByRole("link", { name: "Agents", exact: true }).click();
    await page.waitForTimeout(700);
    const candidate = page.locator("a[data-test-id='agent-list-item']").filter({ hasText: name }).first();
    if (!await candidate.count()) throw Object.assign(new Error(`Agent not found: ${name}`), { code: "AGENT_NOT_FOUND" });
    await candidate.click();
  }
  await page.waitForTimeout(700);
}

async function runResearch(page, task) {
  await clickSidebarAgent(page, "Deep Research");
  const field = await waitForGeminiPromptReady(page, { timeoutMs: 30000 });
  const baseline = await captureModelBaseline(page);
  await field.fill("");
  await field.pressSequentially(task, { delay: 0 });
  const send = await getGeminiSubmitControl(page);
  if (!send) throw Object.assign(new Error("Deep Research Submit control was not ready."), { code: "GEMINI_SUBMIT_NOT_READY" });
  await send.click();
  let started = true;
  try {
    await waitForGenerationStart(page, baseline);
  } catch (error) {
    const completed = await visibleText(page);
    if (!/deep research response complete|research response complete|research complete/i.test(completed)) throw error;
    started = false;
  }
  if (started) await waitForGenerationFinish(page, baseline, Boolean(await generationControl(page)));
  const deadline = Date.now() + RESEARCH_TIMEOUT_MS;
  if (/deep research response complete|research response complete|research complete/i.test(await visibleText(page))) {
    const completedResponses = await getVisibleModelResponses(page);
    const completedResponse = completedResponses.at(-1);
    if (completedResponse) return compactText(await completedResponse.innerText().catch(() => ""));
  }
  while (Date.now() < deadline) {
    const text = await visibleText(page);
    if (/Start research/i.test(text)) {
      await deepClickText(page, "Start research");
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const latePlanText = await visibleText(page);
  if (Date.now() >= deadline && !/deep research response complete|research response complete|research complete/i.test(latePlanText)) throw Object.assign(new Error("Deep Research plan did not expose Start research."), { code: "RESEARCH_PLAN_TIMEOUT" });
  if (/deep research response complete|research response complete|research complete/i.test(latePlanText)) {
    const lateResponses = await getVisibleModelResponses(page);
    const lateResponse = lateResponses.at(-1);
    if (lateResponse) return compactText(await lateResponse.innerText().catch(() => ""));
  }
  const researchBaseline = await captureModelBaseline(page);
  await waitForGenerationStart(page, researchBaseline).catch(() => {});
  const researchDeadline = Date.now() + RESEARCH_TIMEOUT_MS;
  while (Date.now() < researchDeadline) {
    const text = await visibleText(page);
    if (/research response complete|research complete|reply ready/i.test(text)) break;
    const active = await generationControl(page);
    if (!active && (await getVisibleModelResponses(page)).length > researchBaseline.count) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const responses = await getVisibleModelResponses(page);
  if (!responses.length) throw Object.assign(new Error("Deep Research response was not found."), { code: "RESPONSE_NOT_FOUND" });
  return compactText(await responses[responses.length - 1].innerText().catch(() => ""));
}

async function notebookFrame(page) {
  await prepareLanding(page);
  const current = new URL(page.url());
  const cid = current.pathname.match(/\/home\/cid\/([^/]+)/)?.[1];
  if (!cid) throw Object.assign(new Error("Gemini Notebook preset is not available."), { code: "CAPABILITY_UNAVAILABLE" });
  current.search = "";
  current.pathname = `/home/cid/${cid}/r/notebook`;
  await page.goto(current.href, { waitUntil: "domcontentloaded", timeout: 30000 });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const frame = page.frames().find((candidate) => candidate.url().startsWith("https://notebooklm.cloud.google/"));
    if (frame) {
      const ready = await frame.getByRole("button", { name: "Create new notebook", exact: true }).count().catch(() => 0)
        || await frame.locator("textarea[aria-label='Query box']").count().catch(() => 0);
      if (ready) return frame;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw Object.assign(new Error("Gemini Notebook workspace did not load."), { code: "NOTEBOOK_NOT_READY" });
}

async function runNotebook(page, files, task) {
  const frame = await notebookFrame(page);
  const create = frame.getByRole("button", { name: "Create new notebook", exact: true });
  if (await create.count() && await create.isVisible().catch(() => false)) {
    await create.click();
    const openDeadline = Date.now() + 30000;
    while (Date.now() < openDeadline && !await frame.locator("textarea[aria-label='Query box']").count()) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (files.length) {
    const resolveUpload = () => frame.locator("button[aria-label*='Upload sources from your computer' i]");
    let upload = resolveUpload();
    const automaticDialogDeadline = Date.now() + 20000;
    while (Date.now() < automaticDialogDeadline) {
      if (await upload.count()) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!await upload.count()) {
      const addSource = frame.locator("button[aria-label*='upload source dialog' i]");
      if (await addSource.count()) await addSource.first().click();
      upload = resolveUpload();
      try { await upload.first().waitFor({ state: "visible", timeout: 30000 }); } catch {}
    }
    if (!await upload.count()) throw Object.assign(new Error("Notebook upload control was not found."), { code: "NOTEBOOK_UPLOAD_UNAVAILABLE" });
    const chooser = page.waitForEvent("filechooser", { timeout: 10000 });
    await upload.first().click();
    await (await chooser).setFiles(files);
  }
  const sourcesTab = frame.getByRole("tab", { name: "Sources", exact: true });
  if (await sourcesTab.count()) {
    await sourcesTab.click();
    const selectAll = frame.locator("input[type='checkbox'][aria-label='Select all sources']");
    try { await selectAll.first().waitFor({ state: "visible", timeout: 30000 }); } catch {}
    if (await selectAll.count() && !await selectAll.isChecked().catch(() => false)) await selectAll.check();
    const chatTab = frame.getByRole("tab", { name: "Chat", exact: true });
    if (await chatTab.count()) await chatTab.click();
  }
  const query = frame.locator("textarea[aria-label='Query box']");
  const deadline = Date.now() + NOTEBOOK_TIMEOUT_MS;
  while (Date.now() < deadline && (!await query.count() || await query.isDisabled().catch(() => true))) await new Promise((resolve) => setTimeout(resolve, 1000));
  if (!await query.count() || await query.isDisabled().catch(() => true)) throw Object.assign(new Error("Notebook sources did not finish processing."), { code: "NOTEBOOK_SOURCE_TIMEOUT" });
  const before = await frame.locator("body").innerText();
  await query.fill(task);
  await frame.getByRole("button", { name: "Submit" }).click();
  const answerDeadline = Date.now() + NOTEBOOK_TIMEOUT_MS;
  let after = before;
  while (Date.now() < answerDeadline) {
    after = await frame.locator("body").innerText();
    if (after.includes(task) && !/Thinking\.\.\.$/.test(after.slice(-40))) {
      const tail = after.slice(after.lastIndexOf(task) + task.length);
      if (tail.length > 40 && !tail.includes("Thinking...")) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const start = after.lastIndexOf(task);
  if (start < 0) throw Object.assign(new Error("Notebook answer was not found."), { code: "RESPONSE_NOT_FOUND" });
  let answer = after.slice(start + task.length);
  answer = answer.split(/\n\s*\d+ source(?:s)?\b/i)[0];
  return compactText(answer, 12000);
}

async function listAgents(page) {
  await prepareLanding(page);
  await page.getByRole("link", { name: "Agents", exact: true }).click();
  await page.waitForTimeout(1500);
  const agents = await page.evaluate(() => {
    const result = [];
    const walk = (root) => {
      for (const element of root.querySelectorAll("a[data-test-id='agent-list-item']")) result.push({ name: (element.innerText || element.textContent || "").replace(/\s+/g, " ").trim(), href: element.href.split("?")[0] });
      for (const element of root.querySelectorAll("[aria-label$=' agent']")) {
        const label = element.getAttribute("aria-label") || "";
        const name = label.replace(/ agent$/i, "").trim();
        if (name && !["New", "Deep Research", "Gemini Notebook"].includes(name)) result.push({ name, kind: "custom", routable: false });
      }
      if (root.querySelectorAll) for (const element of root.querySelectorAll("*")) if (element.shadowRoot) walk(element.shadowRoot);
    };
    walk(document);
    return result;
  });
  return { agents: agents.filter((agent, index) => agents.findIndex((other) => other.name === agent.name) === index) };
}

async function listLibrary(page, type) {
  await prepareLanding(page);
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await page.waitForTimeout(700);
  const media = await page.evaluate(() => {
    const items = [];
    const walk = (root) => {
      for (const element of root.querySelectorAll("img,video")) {
        const rect = element.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const kind = element.tagName.toLowerCase() === "video" ? "video" : "image";
        items.push({ kind, name: element.getAttribute("alt") || null, available: true });
      }
      for (const element of root.querySelectorAll("*")) if (element.shadowRoot) walk(element.shadowRoot);
    };
    walk(document);
    return items;
  });
  const filtered = type ? media.filter((item) => item.kind === type.replace(/s$/, "")) : media;
  return { type: type || "all", items: filtered };
}

async function generateMedia(page, kind, task) {
  await prepareLanding(page);
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await page.waitForTimeout(700);
  await deepClickText(page, kind === "video" ? "Generate a video" : "Generate an image", { exact: false });
  const field = await waitForGeminiPromptReady(page, { timeoutMs: 30000 });
  const baseline = await captureModelBaseline(page);
  await field.fill("");
  await field.pressSequentially(task, { delay: 0 });
  const send = await getGeminiSubmitControl(page);
  if (!send) throw Object.assign(new Error("Media Submit control was not ready."), { code: "GEMINI_SUBMIT_NOT_READY" });
  await send.click();
  await waitForGenerationStart(page, baseline);
  await waitForGenerationFinish(page, baseline, Boolean(await generationControl(page)));
  const media = await page.evaluate(() => {
    const items = [];
    const walk = (root) => {
      for (const element of root.querySelectorAll("img,video")) {
        const rect = element.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        if (element.tagName === "IMG" && /^blob:/.test(element.src)) items.push({ kind: "image", name: element.alt || null, available: true });
        if (element.tagName === "VIDEO" && element.src) items.push({ kind: "video", name: element.getAttribute("aria-label") || null, available: true });
      }
      for (const element of root.querySelectorAll("*")) if (element.shadowRoot) walk(element.shadowRoot);
    };
    walk(document);
    return items;
  });
  return { response: `Generated ${kind}.`, media: media.filter((item) => item.kind === kind) };
}

async function search(page, task) {
  await prepareLanding(page);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Search chats, agents, and more" });
  const input = dialog.locator("input").first();
  await input.fill(task);
  await page.waitForTimeout(700);
  const text = await dialog.innerText();
  return { query: task, results: compactText(text, 6000) };
}

async function listSkills(page) {
  await prepareLanding(page);
  const current = new URL(page.url());
  const cid = current.pathname.match(/\/home\/cid\/([^/]+)/)?.[1];
  if (!cid) throw Object.assign(new Error("Gemini Skills is not available."), { code: "CAPABILITY_UNAVAILABLE" });
  current.pathname = `/home/cid/${cid}/r/skills`;
  await page.goto(current.href, { waitUntil: "domcontentloaded", timeout: 30000 });
  const deadline = Date.now() + 30000;
  let text = "";
  while (Date.now() < deadline) {
    text = await visibleText(page);
    if (/Add your first skill|Browse skills/i.test(text)) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { installed: [], canCreate: /Create skill with Gemini/i.test(text), canBrowse: /Browse skills/i.test(text), summary: compactText(text, 2500) };
}

async function capabilities(page) {
  await prepareLanding(page);
  await page.waitForTimeout(1000);
  const labels = await page.evaluate(() => {
    const result = [];
    const walk = (root) => {
      for (const element of root.querySelectorAll("*")) {
        const label = element.getAttribute("aria-label");
        const text = (element.innerText || element.textContent || "").replace(/\s+/g, " ").trim();
        if (label) result.push(label);
        if (element.tagName === "A" && text) result.push(text);
        if (element.shadowRoot) walk(element.shadowRoot);
      }
    };
    walk(document);
    return result;
  });
  const hasLink = async (name) => Boolean(await page.getByRole("link", { name, exact: true }).count().catch(() => 0));
  const hasButton = async (name) => Boolean(await page.getByRole("button", { name, exact: true }).count().catch(() => 0));
  const deepResearch = (await page.locator("a[data-test-id='agent-list-item']").filter({ hasText: "Deep Research" }).count().catch(() => 0)) > 0;
  const notebook = (await page.locator("a[data-test-id='agent-list-item']").filter({ hasText: "Gemini Notebook" }).count().catch(() => 0)) > 0;
  const result = {
    chat: true,
    agents: { list: await hasLink("Agents"), run: deepResearch && notebook, create: true },
    presets: { deepResearch, notebook },
    search: await hasButton("Search"),
    skills: { list: await hasLink("Skills"), installed: false, create: false },
    library: { list: await hasLink("Library"), images: true, videos: true, retrieve: false },
    media: { image: true, video: true },
    files: { notebookUpload: true, supportedSources: ["pdf", "txt", "markdown", "docx", "pptx", "xlsx", "audio", "image"], maxNotebookSources: 300 }
  };
  return result;
}

async function main() {
  const started = Date.now();
  let session;
  try {
    const options = parse(process.argv.slice(2));
    if (options.help) return console.log(usage());
    if (options.command === "auto") options.command = options.files.length ? "analyze" : (/research|current|survey|compare/i.test(options.task || "") ? "research" : "chat");
    if (!["capabilities", "agent", "library", "search", "skills"].includes(options.command)) options.task = checkedTask(options.task);
    if (options.command === "analyze") options.files = await validateFiles(options.files);
    session = await openGeminiSession();
    let payload;
    if (options.command === "chat") payload = { response: await runChat(session.page, options.task, options.mode || "handoff"), capability: "chat" };
    else if (options.command === "research") payload = { response: await runResearch(session.page, options.task), capability: "deep-research" };
    else if (options.command === "analyze") payload = { response: await runNotebook(session.page, options.files, options.task), capability: "notebook", files: options.files.map((file) => basename(file)) };
    else if (options.command === "agent") {
      if (options.positionals?.[0] === "list" || options.task === "list") payload = { ...await listAgents(session.page), capability: "agents.list" };
      else if (options.positionals?.[0] === "run" || options.name) {
        const name = options.name || options.positionals?.[1];
        if (!name) throw Object.assign(new Error("Use agent run --name NAME --task TASK."), { code: "INVALID_ARGUMENT" });
        if (/deep research/i.test(name)) payload = { response: await runResearch(session.page, options.task), capability: "deep-research" };
        else if (/gemini notebook/i.test(name)) payload = { response: await runNotebook(session.page, [], options.task), capability: "notebook" };
        else throw Object.assign(new Error("Only the observed Google preset agents are currently routable; custom-agent authoring is not yet deterministic."), { code: "AGENT_UNSUPPORTED" });
      } else throw Object.assign(new Error("Use agent list or agent run --name NAME --task TASK."), { code: "INVALID_ARGUMENT" });
    } else if (options.command === "media") {
      const kind = options.positionals?.[0] === "video" || options.type === "video" ? "video" : "image";
      payload = { ...(await generateMedia(session.page, kind, options.task)), capability: `media.${kind}` };
    } else if (options.command === "library") payload = { ...(await listLibrary(session.page, options.type)), capability: "library" };
    else if (options.command === "search") payload = { ...(await search(session.page, checkedTask(options.task))), capability: "search" };
    else if (options.command === "skills") payload = { ...(await listSkills(session.page)), capability: "skills.list" };
    else if (options.command === "capabilities") payload = { capabilities: await capabilities(session.page) };
    else throw Object.assign(new Error(`Unknown command. ${usage()}`), { code: "INVALID_ARGUMENT" });
    process.stdout.write(`${JSON.stringify({ ok: true, ...payload, elapsedMs: Date.now() - started })}\n`);
  } catch (error) {
    fail(error.code || (error.name === "TimeoutError" ? "TIMEOUT" : "BRIDGE_FAILED"), error.message || String(error));
  } finally {
    await closeGeminiSession(session);
  }
}

if (process.argv[1] && new URL(import.meta.url).pathname.endsWith(process.argv[1].replaceAll("\\", "/").split("/").pop())) main();
