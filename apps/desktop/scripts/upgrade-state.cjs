const { inspectUpgradeState, inspectUpgradeCoverage } = require("../src/main/services/upgrade-guard.cjs");

module.exports = { inspectUpgradeState };
if (require.main === module) {
  try {
    const inspect = process.argv[3] === "--coverage-only" ? inspectUpgradeCoverage : inspectUpgradeState;
    console.log(JSON.stringify(inspect(process.argv[2])));
  }
  catch (error) {
    console.error(error instanceof SyntaxError ? "Unreadable managed Bot JSON" : error.message);
    process.exitCode = 1;
  }
}
