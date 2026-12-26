"use strict";
const fs = require("node:fs");
const path = require("node:path");

// Resolve the two dependency-free helpers from the same build of the engine.
const packaged = process.resourcesPath && path.join(process.resourcesPath, "engine", "src");
const root = packaged && fs.existsSync(path.join(packaged, "utils", "safe-toml.cjs"))
  ? packaged : path.resolve(__dirname, "../../../../../src");
const { safeToml } = require(path.join(root, "utils", "safe-toml.cjs"));
const { redactDiagnosticFields } = require(path.join(root, "logging", "diagnostic-redaction.cjs"));

module.exports = { TOML: safeToml(require("smol-toml")), redactDiagnosticFields };
