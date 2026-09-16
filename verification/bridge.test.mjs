import test from "node:test";
import assert from "node:assert/strict";
import { checkedTask, parse, safePath } from "../.agents/skills/gemini-edu-bridge/scripts/bridge.mjs";

test("bridge parser keeps explicit files separate from the task", () => {
  const options = parse(["analyze", "--files", "a.md", "b.txt", "--task", "compare them"]);
  assert.deepEqual(options.files, ["a.md", "b.txt"]);
  assert.equal(options.task, "compare them");
});

test("bridge parser supports positional prompts", () => {
  const options = parse(["research", "current", "Node.js", "LTS"]);
  assert.equal(options.task, "current Node.js LTS");
});

test("bridge rejects credential-like prompt material", () => {
  assert.throws(() => checkedTask("Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456"), /rejected/i);
  assert.throws(() => checkedTask("-----BEGIN PRIVATE KEY-----"), /rejected/i);
});

test("bridge rejects sensitive upload paths", () => {
  assert.throws(() => safePath(".env"), /sensitive|excluded/i);
  assert.throws(() => safePath("profiles/chrome-profile/Cookies"), /sensitive|excluded/i);
  assert.doesNotThrow(() => safePath("verification/SMOKE_TEST.md"));
});
