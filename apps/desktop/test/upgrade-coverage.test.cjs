const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { inspectUpgradeCoverage, inspectUpgradeState } = require("../src/main/services/upgrade-guard.cjs");

test("a read-only snapshot with zero subjects is unverified and cannot authorize an install", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "upgrade-coverage-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  fs.mkdirSync(path.join(root, "managed-bots"));
  assert.deepEqual(inspectUpgradeCoverage(root, () => []), { bots: [], active: 0, onlineVerification: "unverified-no-online-bots" });
  assert.throws(() => inspectUpgradeState(root, () => []), /No managed Bots/);
});
