#!/usr/bin/env node
import { existsSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";

const port = Number(process.env.GEMINI_BRIDGE_CDP_PORT || 9222);
const profile = process.env.GEMINI_BRIDGE_PROFILE_DIR || join(homedir(), ".gemini-edu-bridge", "chrome-profile");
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
const child = spawn(executable, [`--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check"], { detached: true, stdio: "ignore" });
child.unref();
console.log(JSON.stringify({ ok: true, executable, profile, cdpUrl: `http://127.0.0.1:${port}`, message: "Authenticate manually in this dedicated browser, then configure GEMINI_ENTERPRISE_URL." }));
