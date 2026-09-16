#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { validateEntryUrl } from "./ask-gemini.mjs";

const port = Number(process.env.GEMINI_BRIDGE_CDP_PORT || 9222);
const profile = process.env.GEMINI_BRIDGE_PROFILE_DIR || join(homedir(), ".gemini-edu-bridge", "chrome-profile");
let entryUrl;
try {
  entryUrl = validateEntryUrl();
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: { code: error.code || "INVALID_URL", message: error.message } }));
  process.exit(1);
}
const candidates = [
  process.env.CHROME_PATH,
  join(process.env.PROGRAMFILES || "", "Google", "Chrome", "Application", "chrome.exe"),
  join(process.env["PROGRAMFILES(X86)"] || "", "Google", "Chrome", "Application", "chrome.exe"),
  join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
  join(process.env.PROGRAMFILES || "", "Microsoft", "Edge", "Application", "msedge.exe")
].filter(Boolean);
const executable = candidates.find(existsSync);
if (!executable) {
  console.error(JSON.stringify({ ok: false, error: { code: "CHROME_NOT_FOUND", message: "Set CHROME_PATH to chrome.exe or install Chrome/Edge." } }));
  process.exit(1);
}
mkdirSync(profile, { recursive: true });
const preferencesPath = join(profile, "Default", "Preferences");
mkdirSync(join(profile, "Default"), { recursive: true });
let preferences = {};
if (existsSync(preferencesPath)) {
  try { preferences = JSON.parse(readFileSync(preferencesPath, "utf8")); } catch { preferences = {}; }
}
preferences.credentials_enable_service = false;
preferences.profile = { ...(preferences.profile || {}), password_manager_enabled: false };
writeFileSync(preferencesPath, JSON.stringify(preferences));
const child = spawn(executable, [`--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", entryUrl.href], { detached: true, stdio: "ignore" });
child.unref();
console.log(JSON.stringify({ ok: true, executable, profile, cdpUrl: `http://127.0.0.1:${port}`, entryHost: entryUrl.hostname, message: "Authenticate manually in the dedicated HKUST browser." }));
