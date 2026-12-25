import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { checkAuditReceipt } from "../scripts/check-audit-receipt.mjs";

const plan = {
  runId: "this-run", build: "test-build", cwd: process.cwd(), kind: "tap",
  notBefore: "2026-01-01T00:00:00Z",
};
function check(spec, report, patch = {}) {
  const data = Buffer.from(typeof report === "string" ? report : JSON.stringify(report));
  return checkAuditReceipt(spec, {
    kind: spec.kind, build: spec.build, runId: spec.runId, cwd: spec.cwd,
    startedAt: spec.notBefore, finishedAt: "2026-01-01T00:01:01Z",
    status: "completed", exitCode: 0, sha256: createHash("sha256").update(data).digest("hex"), ...patch,
  }, data, Date.parse("2026-01-01T00:02:00Z"));
}

test("S40 incomplete or mismatched test evidence cannot turn into a pass", () => {
  const tap = "TAP version 13\nok 1 - sample\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n";
  assert.equal(check(plan, tap).pass, 1);
  for (const patch of [
    { status: "partial" }, { status: "registered" }, { exitCode: 1 }, { build: "earlier" },
    { startedAt: "2025-12-31T23:59:00Z" }, { finishedAt: "2026-01-01T00:03:00Z" },
    { runId: "previous" }, { sha256: "" }, { cwd: path.join(plan.cwd, "other") },
  ]) assert.throws(() => check(plan, tap, patch));
  for (const missing of [
    "", "exit code 0", tap + tap, tap.replace("1..1", "1..2"), tap.replace("ok 1", "not ok 1"),
    tap.replace("tests 1", "tests 0").replace("pass 1", "pass 0"),
    tap.replace("pass 1", "pass 0").replace("skipped 0", "skipped 1"),
  ]) assert.throws(() => check(plan, missing));
});

test("S40 Windows recovery requires version, original instances, replacement processes and stability", () => {
  const spec = { ...plan, kind: "windows-upgrade", version: "1.0.2", instances: [{ name: "manual", processId: 12 }] };
  const row = { name: "manual", previousProcessId: 12, processId: 22, online: true, restarted: true };
  const result = {
    ok: true, desktopLaunch: "explorer", desktopProcessId: 20, installedVersion: "1.0.2.0", uninstallVersion: "1.0.2",
    recoveryMode: "restart-after-client-upgrade", managedBots: row, stableSeconds: 60,
  };
  assert.equal(check(spec, result).instances, 1);
  assert.equal(check(spec, { ...result, managedBots: [row] }).instances, 1);
  for (const change of [
    { status: "partial" }, { installedVersion: "1.0.1" }, { uninstallVersion: "1.0.0" }, { stableSeconds: 59 },
    { managedBots: [] }, { managedBots: [{ ...row, name: "other" }] }, { managedBots: { ...row, online: false } },
    { managedBots: { ...row, previousProcessId: 22 } }, { managedBots: { ...row, processId: 12 } },
  ]) assert.throws(() => check(spec, { ...result, ...change }));
  assert.throws(() => check(spec, { ok: true, exitCode: 0 }));
});
