const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { writeAtomicFile } = require("../src/main/services/atomic-file.cjs");
const { markerPath, readRecoveryMarker, restoreUpdateBots, writeRecoveryMarker } = require("../src/main/services/update-recovery.cjs");
const { createCredentialStore } = require("../src/main/services/credential-store.cjs");
const { writeDesktopSettings } = require("../src/main/services/desktop-settings.cjs");
const { migrateDesktopData } = require("../src/main/services/data-migrations.cjs");
const { setManagedBotAutoStart, clearManagedBotActiveRuns, managedRuntimeRoot } = require("../src/main/services/supervisor.cjs");
const { trustCodexHome, readTrustedCodexHomes, registryPath } = require("../src/main/services/trusted-codex-homes.cjs");
const { inspectUpgradeState } = require("../src/main/services/upgrade-guard.cjs");
const { createWindowsStartup } = require("../src/main/services/windows-startup.cjs");
const { queueCodexBotReload } = require("../src/main/services/codex-reconfiguration.cjs");
const { queueClaudeReconfiguration } = require("../src/main/services/claude-reconfiguration.cjs");
// The desktop jobs install only desktop dependencies. Exercise the real
// packaged module, which resolves its own engine lockfile dependencies.
const staged = path.resolve(__dirname, "../generated/engine");
const { writeAtomic: writeSource } = require(path.join(staged, "src/codex/model-source.cjs"));

test("atomic writes exercise the exact engine source and its own TOML dependency", () => {
  for (const file of ["src/codex/model-source.cjs", "src/utils/safe-toml.cjs", "src/utils/atomic-write.cjs"]) {
    assert.deepEqual(fs.readFileSync(path.join(staged, file)), fs.readFileSync(path.resolve(__dirname, "../../..", file)), file);
  }
  const from = path.join(staged, "src/codex");
  const resolved = require.resolve("smol-toml", { paths: [from] });
  assert.ok(resolved.startsWith(path.join(staged, "node_modules", "smol-toml") + path.sep), resolved);
});

function folder(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-atomic-"));
  t.after(() => {
    if (process.env.CFB_TEST_FILE_AUDIT) {
      const files = fs.readdirSync(root, { recursive: true }).map((name) => path.join(root, name));
      fs.appendFileSync(process.env.CFB_TEST_FILE_AUDIT, JSON.stringify({
        temporaryRoot: root, filesBeforeCleanup: files.filter((name) => fs.statSync(name).isFile()),
      }) + "\n");
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function ioError(code) { return Object.assign(new Error("simulated " + code), { code }); }

test("H68-05 / H71-01 partial recovery retries a transient marker lock without restarting successful Bots", async t => {
  const root = folder(t);
  const names = ["manual", "online"];
  writeRecoveryMarker(root, names, "update", { recoveryId: "retry-only", exclusive: true });
  const rename = fs.renameSync;
  let attempts = 0;
  const move = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === markerPath(root) && ++attempts === 1) throw ioError("EPERM");
    return rename(from, to);
  });
  const starts = [];
  await restoreUpdateBots(root, async name => {
    starts.push(name);
    if (name === "manual") throw Error("offline");
  });
  assert.equal(attempts, 2);
  assert.deepEqual(starts, names);
  assert.deepEqual(readRecoveryMarker(root, true).botNames, ["manual"]);
  assert.equal(readRecoveryMarker(root, true).recoveryId, "retry-only");
  move.mock.restore();
  const permanentlyBusy = t.mock.method(fs, "renameSync", () => { throw ioError("EBUSY"); });
  await assert.rejects(restoreUpdateBots(root, async () => { throw Error("offline"); }), {
    code: "EBUSY",
    failedBotNames: ["manual"],
    message: /^本轮未恢复 manual。恢复名单更新失败（EBUSY），请核对在线状态和原名单。$/,
  });
  assert.equal(permanentlyBusy.mock.callCount(), 12);
  assert.deepEqual(readRecoveryMarker(root, true).botNames, ["manual"]);
  assert.deepEqual(fs.readdirSync(root), [path.basename(markerPath(root))]);
});

for (const phase of ["after-sync", "between-renames"]) {
  test("H68-05 recovery respects a new batch " + phase, async t => {
    const root = folder(t);
    const starts = [];
    writeRecoveryMarker(root, ["manual", "unavailable"], "old", { recoveryId: "first", exclusive: true });
    let replacement;
    function replaceBatch() {
      replacement = writeRecoveryMarker(root, ["new-manual"], "next", { recoveryId: "second" });
    }
    let changed = false;
    if (phase === "after-sync") {
      const sync = fs.fsyncSync;
      t.mock.method(fs, "fsyncSync", fd => {
        sync(fd);
        if (!changed) {
          changed = true;
          replaceBatch();
        }
      });
    } else {
      const rename = fs.renameSync;
      t.mock.method(fs, "renameSync", (from, to) => {
        if (!changed && to === markerPath(root)) {
          changed = true;
          replaceBatch();
          throw ioError("EPERM");
        }
        return rename(from, to);
      });
    }
    await assert.rejects(restoreUpdateBots(root, async name => {
      starts.push(name);
      if (name === "unavailable") throw Error("not started");
    }), /恢复记录已变化/);
    assert.equal(changed, true);
    assert.deepEqual(starts, ["manual", "unavailable"]);
    assert.deepEqual(readRecoveryMarker(root, true), replacement);
    assert.deepEqual(fs.readdirSync(root), [path.basename(markerPath(root))]);
  });
}

test("H68-05 / S26 longer marker contention retries persistence only and preserves a replacement marker", async t => {
  const root = folder(t);
  writeRecoveryMarker(root, ["A", "B"], "v1", { recoveryId: "old" });
  let busy = true, moves = 0;
  const original = fs.renameSync;
  const starts = [];
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === markerPath(root) && busy && ++moves <= 3) {
      if (moves === 3) setImmediate(() => { busy = false; });
      throw ioError("EPERM");
    }
    return original(from, to);
  });
  const restored = await restoreUpdateBots(root, async name => {
    starts.push(name);
    if (name === "B") throw Error("offline");
  });
  assert.deepEqual(starts, ["A", "B"]);
  assert.deepEqual(restored.restored, ["A"]);
  assert.deepEqual(readRecoveryMarker(root, true).botNames, ["B"]);
  assert.equal(readRecoveryMarker(root, true).recoveryId, "old");

  // Another writer replaces the marker while the old batch is finishing.
  await assert.rejects(restoreUpdateBots(root, async () => {
    writeRecoveryMarker(root, ["C"], "v2", { recoveryId: "new" });
  }), /恢复记录已变化/);
  assert.equal(readRecoveryMarker(root, true).recoveryId, "new");
  assert.deepEqual(readRecoveryMarker(root, true).botNames, ["C"]);
});

test("H71-01 / S26 replacement failure retains the protected value even after restarting", async (t) => {
  const root = folder(t);
  const name = "CFB_TEST_TEMPORARY_VALUE";
  const k = crypto.randomBytes(32);
  const store = createCredentialStore({
    root,
    encrypt(value) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", k, iv);
      return Buffer.concat([iv, cipher.update(value), cipher.final(), cipher.getAuthTag()]);
    },
    decrypt(bytes) {
      const cipher = crypto.createDecipheriv("aes-256-gcm", k, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString();
    },
  });
  t.after(() => { delete process.env[name]; });
  const first = crypto.randomUUID(), second = crypto.randomUUID();
  await store.set(name, first);
  const file = store.credentialPath(name), before = fs.readFileSync(file);
  assert.equal(before.includes(first), false);
  const move = t.mock.method(fs, "renameSync", () => { throw ioError("EACCES"); });
  await assert.rejects(store.set(name, second), /EACCES/);
  assert.equal(move.mock.callCount(), 3);
  move.mock.restore();
  assert.equal(process.env[name], first);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(root), [path.basename(file)]);
  delete process.env[name];
  assert.equal(await store.read(name), first);
  await store.set(name, second);
  assert.equal(await store.read(name), second);
});

test("H71-01 / S30 unavailable encryption and decryption keep the existing store intact", async (t) => {
  const root = folder(t), name = "CFB_TEST_OFFLINE_STORE";
  let available = true;
  const coding = (buffer) => {
    if (!available) throw new Error("storage unavailable");
    return Buffer.from(buffer).reverse();
  };
  const store = createCredentialStore({ root, encrypt: coding, decrypt: (bytes) => coding(bytes).toString() });
  t.after(() => { delete process.env[name]; });
  const value = crypto.randomUUID();
  await store.set(name, value);
  delete process.env[name];
  available = false;
  await assert.rejects(store.set(name, "replacement"), /storage unavailable/);
  await assert.rejects(store.read(name), /storage unavailable/);
  assert.equal(JSON.stringify(store.hydrate()).includes(value), false);
  assert.equal(process.env[name], undefined);
  available = true;
  assert.equal(await store.read(name), value);
  assert.equal(store.hydrate().failed.length, 0);
  assert.equal(process.env[name], value);
});

test("H71-02 / S26 ENOSPC, a short write and a temporary file lock preserve complete states", (t) => {
  const root = folder(t), file = path.join(root, "config.json");
  writeAtomicFile(file, "旧");
  for (const fail of ["ENOSPC", "short"]) {
    const write = t.mock.method(fs, "writeFileSync", (fd) => {
      fs.writeSync(fd, "x");
      if (fail === "ENOSPC") throw ioError(fail);
    });
    assert.throws(() => writeAtomicFile(file, "new"), /ENOSPC|Incomplete file write/);
    write.mock.restore();
    assert.equal(fs.readFileSync(file, "utf8"), "旧");
    assert.deepEqual(fs.readdirSync(root), ["config.json"]);
  }
  const rename = fs.renameSync;
  let attempts = 0;
  t.mock.method(fs, "renameSync", (src, dest) => {
    assert.equal(fs.readFileSync(dest, "utf8"), "旧");
    if (++attempts === 1) throw ioError("EBUSY");
    return rename(src, dest);
  });
  writeAtomicFile(file, "完整新数据");
  assert.equal(attempts, 2);
  assert.equal(fs.readFileSync(file, "utf8"), "完整新数据");
});

test("H71-02 / S25 abrupt exit during write and either side of rename leaves a usable session catalog", (t) => {
  const root = folder(t);
  const modulePath = require.resolve("../src/main/services/atomic-file.cjs");
  const record = (id) => JSON.stringify({ sessions: [{ id, thread: "thread-" + id }] });
  const hash = (data) => crypto.createHash("sha256").update(data).digest("hex");
  for (const phase of ["write", "before", "after"]) {
    const file = path.join(root, phase + ".json");
    writeAtomicFile(file, record("old"));
    const child = spawnSync(process.execPath, ["-e", [
      'const [phase,file,source,data]=process.argv.slice(1),fs=require("node:fs");',
      'const {writeAtomicFile}=require(source),rename=fs.renameSync;',
      'if(phase==="write")fs.writeFileSync=(fd)=>{fs.writeSync(fd,"{");process.exit(73)};',
      'fs.renameSync=(s,d)=>{if(phase==="before")process.exit(73);rename(s,d);process.exit(73)};',
      'writeAtomicFile(file,data);',
    ].join("\n"), phase, file, modulePath, record("new")], { windowsHide: true, timeout: 10000 });
    assert.equal(child.status, 73);
    const actual = fs.readFileSync(file, "utf8");
    const expected = record(phase === "after" ? "new" : "old");
    assert.equal(hash(actual), hash(expected));
    assert.deepEqual(JSON.parse(actual), JSON.parse(expected));
  }
});

test("H71-02 / S28 failed replacement preserves settings, auto-start, active runs, migrations and provider config", (t) => {
  const dataRoot = folder(t);
  const opts = { dataRoot, localAppData: path.join(dataRoot, "runtime-localappdata") };
  const bot = path.join(dataRoot, "managed-bots", "one", "bot.json");
  const runs = path.join(managedRuntimeRoot(opts.localAppData, "one"), "state", "active-runs.json");
  const config = path.join(dataRoot, "config.toml");
  const startup = createWindowsStartup({ isPackaged: true }, { platform: "linux", home: dataRoot, executablePath: "/opt/test" });
  const login = startup.setEnabled(true).path;
  writeAtomicFile(bot, JSON.stringify({ name: "one", autoStart: true }));
  writeAtomicFile(runs, JSON.stringify({ runs: { current: { at: 1 } } }));
  writeSource(config, 'model_provider = "first"\n');
  writeDesktopSettings(dataRoot, { closeToTray: false });
  migrateDesktopData(dataRoot, { appVersion: "0.10.69" });
  const readAll = () => Object.fromEntries(fs.readdirSync(dataRoot, { recursive: true })
    .filter((name) => fs.statSync(path.join(dataRoot, name)).isFile())
    .map((name) => [name, fs.readFileSync(path.join(dataRoot, name), "utf8")]));
  const original = readAll();
  assert.ok(Object.keys(original).length >= 6);
  const rename = t.mock.method(fs, "renameSync", (src, dest) => {
    assert.equal(fs.existsSync(dest), true);
    throw ioError("EIO");
  });
  for (const operation of [
    () => setManagedBotAutoStart("one", false, opts), () => clearManagedBotActiveRuns("one", opts),
    () => writeDesktopSettings(dataRoot, { closeToTray: true }), () => startup.setEnabled(true),
    () => writeSource(config, 'model_provider = "second"\n'),
    () => migrateDesktopData(dataRoot, { appVersion: "0.10.71" }),
  ]) {
    assert.throws(operation, /simulated EIO/);
    assert.deepEqual(readAll(), original);
  }
  rename.mock.restore();
  assert.equal(fs.existsSync(login), true);
  assert.equal(setManagedBotAutoStart("one", false, opts).autoStart, false);
  assert.equal(clearManagedBotActiveRuns("one", opts), 1);
  migrateDesktopData(dataRoot, { appVersion: "0.10.71" });
  const after = readAll();
  migrateDesktopData(dataRoot, { appVersion: "0.10.71" });
  assert.deepEqual(readAll(), after);
});

test("H71-03 / S27 queues accept a BOM and retain malformed states on disk for all engines", (t) => {
  const root = folder(t);
  for (const engine of ["codex", "claude", "antigravity"]) {
    const file = path.join(root, engine + (engine === "codex" ? "-pending-reloads.json" : "-pending-restarts.json"));
    const queue = () => engine === "codex" ? queueCodexBotReload(root, ["new"]) : queueClaudeReconfiguration(root, ["new"], engine);
    for (const broken of ["{", "\uFEFF", '{"bots":[]}', '{"bots":{"x":null}}', "null"]) {
      fs.writeFileSync(file, broken);
      assert.throws(queue);
      assert.equal(fs.readFileSync(file, "utf8"), broken);
    }
    fs.writeFileSync(file, '\uFEFF{"bots":{"other":{"revision":"keep"}}}');
    queue();
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(parsed.bots.other.revision, "keep");
    assert.ok(parsed.bots.new.revision);
  }
  const home = path.join(root, "home");
  writeAtomicFile(path.join(home, "config.toml"), '\uFEFFmodel = "example"\n');
  const registry = registryPath(root), opts = { dataRoot: root, discoveredHomes: [{ codexHome: home }] };
  writeAtomicFile(registry, "{");
  assert.throws(() => trustCodexHome(home, opts), /未覆盖/);
  assert.equal(fs.readFileSync(registry, "utf8"), "{");
  writeAtomicFile(registry, '\uFEFF{"schemaVersion":1,"homes":[]}');
  assert.equal(trustCodexHome(home, opts).trusted, true);
  assert.equal(readTrustedCodexHomes(root)[0].codexHome, home);
});

test("H71-03 / S27 upgrade inspection never treats broken or BOM-only run data as idle", (t) => {
  const root = folder(t), name = "bot-1";
  const state = path.join(managedRuntimeRoot(path.join(root, "runtime-localappdata"), name), "state");
  const active = path.join(state, "active-runs.json");
  writeAtomicFile(path.join(root, "managed-bots", name, "bot.json"), JSON.stringify({ name, autoStart: true }));
  writeAtomicFile(path.join(state, "bridge.pid"), "123");
  writeAtomicFile(path.join(state, "bridge.lock.json"), JSON.stringify({ pid: 123, instance: name, entryPath: "fixture", tracksActiveRuns: true }));
  const inspect = () => inspectUpgradeState(root, () => [{ pid: 123, status: "alive" }]);
  assert.throws(inspect, /Missing active/);
  for (const raw of ["{", "\uFEFF", '{"runs":[]}', '{"runs":null}']) {
    writeAtomicFile(active, raw);
    assert.throws(inspect);
    assert.equal(fs.readFileSync(active, "utf8"), raw);
  }
  writeAtomicFile(active, '\uFEFF{"runs":{"current":{},"done":null}}');
  assert.equal(inspect().active, 1);
});

test("H68-05 a sharing violation lasting 1.35 seconds retries the marker only", async t => {
  const root = folder(t);
  writeRecoveryMarker(root, ["available", "pending"], "mock", { recoveryId: "same-batch", exclusive: true });
  const rename = fs.renameSync;
  let first = null;
  const starts = [];
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === markerPath(root)) {
      first ??= performance.now();
      if (performance.now() - first < 1350) throw ioError("EPERM");
    }
    return rename(from, to);
  });
  await restoreUpdateBots(root, async name => {
    starts.push(name);
    if (name === "pending") throw Error("offline");
  });
  assert.notEqual(first, null);
  assert.deepEqual(starts, ["available", "pending"]);
  const saved = readRecoveryMarker(root, true);
  assert.equal(saved.recoveryId, "same-batch");
  assert.deepEqual(saved.botNames, ["pending"]);
});
