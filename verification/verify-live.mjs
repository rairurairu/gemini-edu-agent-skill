import { spawn } from "node:child_process";
import process from "node:process";

const skill = ".agents/skills/gemini-edu-bridge/scripts/";

function run(command, args, capture = false) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [command, ...args], { stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit", env: process.env });
    let stdout = "";
    let stderr = "";
    if (capture) {
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
    }
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

const doctor = await run(`${skill}doctor.mjs`, []);
if (doctor.code !== 0) process.exit(doctor.code || 1);
const result = await run(`${skill}ask-gemini.mjs`, ["--prompt", "Return exactly: LIVE_VERIFICATION_OK", "--mode", "general"], true);
if (result.code !== 0) {
  process.stderr.write(result.stderr);
  process.exit(result.code || 1);
}
try {
  const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length !== 1) throw new Error("Live CLI returned more than one output line.");
  const payload = JSON.parse(lines[0]);
  if (payload.ok !== true || typeof payload.response !== "string" || payload.response.trim() !== "LIVE_VERIFICATION_OK") {
    throw new Error("Live CLI response did not match LIVE_VERIFICATION_OK.");
  }
  console.log("Live verification passed.");
} catch (error) {
  console.error(`Live verification failed: ${error.message}`);
  process.exitCode = 1;
}
