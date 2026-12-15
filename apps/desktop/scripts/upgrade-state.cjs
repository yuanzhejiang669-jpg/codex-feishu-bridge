const { inspectUpgradeState } = require("../src/main/services/upgrade-guard.cjs");

module.exports = { inspectUpgradeState };
if (require.main === module) {
  try { console.log(JSON.stringify(inspectUpgradeState(process.argv[2]))); }
  catch (error) {
    console.error(error instanceof SyntaxError ? "Unreadable managed Bot JSON" : error.message);
    process.exitCode = 1;
  }
}
