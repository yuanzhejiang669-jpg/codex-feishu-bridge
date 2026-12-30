const { inspectUpgradeState, inspectUpgradeCoverage } = require("../src/main/services/upgrade-guard.cjs");

const { executionFingerprint } = require("../src/main/services/execution-integrity.cjs");

module.exports = { inspectUpgradeState };
if (require.main === module) {
  try {
    const inspect = process.argv[3] === "--coverage-only" ? inspectUpgradeCoverage : inspectUpgradeState;
    const root = process.argv[2];
    console.log(JSON.stringify({ ...inspect(root), executionFingerprint: executionFingerprint(root) }));
  }
  catch (error) {
    console.error(error instanceof SyntaxError ? "Unreadable managed Bot JSON" : error.message);
    process.exitCode = 1;
  }
}
