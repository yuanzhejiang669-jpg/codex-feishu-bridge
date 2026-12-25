import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import defaults from "../src/config/engine-defaults.cjs";
import claude from "../src/claude/defaults.cjs";
import acp from "../src/antigravity/configuration.cjs";

for (const [engine, load, save, location] of [
  ["claude", claude.readClaudeEngineDefaults, claude.writeClaudeEngineDefaults, claude.claudeDefaultsPath],
  ["antigravity", acp.readEngineDefaults, acp.writeEngineDefaults, acp.defaultsPath],
]) {
  test(engine + " model/effort saves retain the provider timestamp and never rebind another channel", t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-scope-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
    const original = { schemaVersion: 1, provider: "old", model: "m1", modelProvider: "old",
      reasoning: "low", updatedAt: "2020-01-02T00:00:00Z" };
    fs.writeFileSync(location(dir), JSON.stringify(original));
    const file = id => path.join(dir, "managed-bots", id, "bot.json");
    for (const id of ["old", "new", "unrelated"]) {
      fs.mkdirSync(path.dirname(file(id)), { recursive: true });
      fs.writeFileSync(file(id), JSON.stringify({ engine, provider: { id, model: id, reasoning: "medium" },
        configurationChangedAt: "2020-02-15T00:00:00Z" }));
    }
    const before = fs.readFileSync(file("unrelated"), "utf8");
    const bot = id => JSON.parse(fs.readFileSync(file(id), "utf8"));
    save(dir, { modelProvider:"new", model:"m2", reasoning:"high" });
    assert.deepEqual(defaults.activeDefaults(bot("new"),load(dir)), { provider:"new", model:"m2", reasoning:"high" });
    assert.equal(load(dir).providerUpdatedAt, original.updatedAt);
    assert.equal(bot("old").provider.reasoning, "medium");
    assert.equal(bot("new").provider.reasoning, "high");
    save(dir, { reasoningProvider:"old", reasoning:"ultra" });
    assert.equal(bot("new").provider.reasoning, "high");
    assert.equal(bot("old").provider.reasoning, "ultra");
    assert.equal(load(dir).modelProvider, "new");
    assert.equal(load(dir).reasoningProvider, "old");
    assert.equal(fs.readFileSync(file("unrelated"),"utf8"),before);
    assert.deepEqual(defaults.activeDefaults(bot("unrelated"),load(dir)), { provider:"unrelated", model:"", reasoning:"" });
    const invalid = '{"provider": "hidden_marker"';
    fs.writeFileSync(location(dir), invalid);
    assert.throws(() => save(dir, { reasoning:"low" }), e => e.code === "NATIVE_CONFIG_INVALID" && !e.message.includes("hidden_marker"));
    assert.equal(fs.readFileSync(location(dir),"utf8"),invalid);
  });
}
