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
function runNpm(destination) {
  return new Promise((resolve, reject) => {
    const command = process.platform === "win32" ? process.env.ComSpec : "npm";
    const args = process.platform === "win32"
      ? ["/d", "/s", "/c", "npm install --no-package-lock --ignore-scripts"]
      : ["install", "--no-package-lock", "--ignore-scripts"];
    const child = spawn(command, args, { cwd: destination, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`npm install failed in ${destination} with exit code ${code}.`)));
  });
}

export async function copySkill(destination) {
  await mkdir(destination, { recursive: true });
  for (const entry of ["SKILL.md", "README.md", "package.json", "scripts", "references"]) {
    await cp(join(root, entry), join(destination, entry), { recursive: true, force: true });
  }
  await runNpm(destination);
}

async function main() {
  await runNpm(root);
  console.log("Dependencies installed. Use `node scripts/launch-browser.mjs`, authenticate manually, then run `node scripts/doctor.mjs`.");
  if (platform && destinations[platform]) {
    await copySkill(destinations[platform]);
    console.log(`Copied the complete skill and installed its dependencies at ${destinations[platform]}.`);
  } else if (platform) {
    console.log("Copilot and Codex use the canonical .agents/skills copy; Hermes/Claude support --platform hermes or --platform claude.");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
