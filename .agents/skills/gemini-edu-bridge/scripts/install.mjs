#!/usr/bin/env node
import { cp, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import process from "node:process";
import { spawn } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const platform = process.argv[process.argv.indexOf("--platform") + 1];
const destinations = {
  claude: join(homedir(), ".claude", "skills", "gemini-edu-bridge"),
  hermes: join(homedir(), ".hermes", "skills", "gemini-edu-bridge")
};
const child = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--no-package-lock", "--ignore-scripts"], { cwd: root, stdio: "inherit" });
child.on("exit", (code) => {
  if (code !== 0) process.exitCode = code ?? 1;
  else {
    console.log("Dependencies installed. Use `node scripts/launch-browser.mjs`, authenticate manually, then run `node scripts/doctor.mjs`.");
    if (platform && destinations[platform]) copyToClaude(destinations[platform]).then(() => console.log(`Copied the complete skill to ${destinations[platform]}.`)).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
    if (platform && !destinations[platform]) console.log("Copilot and Codex use the canonical .agents/skills copy; Hermes/Claude support --platform hermes or --platform claude.");
  }
});

export async function copyToClaude(destination) {
  await mkdir(destination, { recursive: true });
  for (const entry of ["SKILL.md", "README.md", "package.json", "scripts", "references"]) {
    await cp(join(root, entry), join(destination, entry), { recursive: true, force: true });
  }
}
