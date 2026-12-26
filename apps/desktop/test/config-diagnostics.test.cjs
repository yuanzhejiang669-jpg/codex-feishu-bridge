const test = require("node:test");
const assert = require("node:assert/strict");
const { TOML } = require("../src/main/services/diagnostics.cjs");
const { redactLogText } = require("../src/main/services/bot-logs.cjs");

test("P0-03 desktop TOML errors exclude the input and keep usable diagnostics", () => {
  assert.throws(() => TOML.parse('field="demo-invalid-value'), err => {
    assert.match(err.message, /TOML/);
    assert.doesNotMatch(err.stack, /demo-invalid-value/);
    assert.equal(err.cause, undefined);
    return true;
  });
  assert.equal(TOML.parse(TOML.stringify({ model: "abc" })).model, "abc");
  assert.doesNotMatch(redactLogText('{"app_access_token": "unused-demo"}'), /unused-demo/);
});
