import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { claudeHelpMarkdown } from "../src/claude/commands.mjs";
import { FEATURE_DEFAULTS } from "../src/runtime/features.mjs";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("v0.10.45 /help parity: Codex, Claude, and Antigravity all document /cron help", () => {
  const codexRouter = fs.readFileSync(path.join(ROOT, "src", "commands", "router.mjs"), "utf8");
  const antigravityRunner = fs.readFileSync(path.join(ROOT, "src", "antigravity", "bridge-runner.mjs"), "utf8");
  const claudeHelp = claudeHelpMarkdown({ shared: true });

  assert.match(codexRouter, /`\/cron help`/, "Codex /help should document /cron help");
  assert.match(claudeHelp, /`\/cron help`/, "Claude /help should document /cron help");
  assert.match(antigravityRunner, /`\/cron help`/, "Antigravity /help should document /cron help");
});

test("v0.10.45 desktop bot-features defaults stay in exact parity with runtime FEATURE_DEFAULTS", () => {
  const desktopFeatures = require(path.join(ROOT, "apps", "desktop", "src", "main", "services", "bot-features.cjs"));
  assert.deepEqual(desktopFeatures.FEATURE_DEFAULTS, FEATURE_DEFAULTS);
});
