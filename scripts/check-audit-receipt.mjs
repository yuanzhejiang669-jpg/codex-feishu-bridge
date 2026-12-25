#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

function requireEvidence(condition, message) {
  if (!condition) throw new Error(message);
}

function verifyTap(text) {
  const counts = {};
  for (const key of ["tests", "pass", "fail", "skipped", "cancelled", "todo"]) {
    const values = [...text.matchAll(new RegExp("^# " + key + " (\\d+)\\r?$", "gm"))];
    requireEvidence(values.length === 1, "缺少或混用了多套测试回执");
    counts[key] = Number(values[0][1]);
  }
  const plans = [...text.matchAll(/^1\.\.(\d+)\r?$/gm)];
  const cases = [...text.matchAll(/^ok (\d+) - /gm)];
  requireEvidence(plans.length === 1 && Number(plans[0][1]) === cases.length &&
    cases.every((match, index) => Number(match[1]) === index + 1), "TAP 结果不完整");
  requireEvidence(counts.tests > 0 && counts.pass > 0 && cases.length > 0, "空测试集或全部跳过");
  requireEvidence(!counts.fail && !counts.cancelled && !counts.todo && !/^(?:not ok |Bail out!)/m.test(text)
    && counts.pass + counts.skipped === counts.tests, "测试失败、取消或计数不一致");
  return counts;
}

function verifyUpgrade(plan, text, elapsedMs) {
  const result = JSON.parse(text);
  const version = v => String(v || "").replace(/^(\d+\.\d+\.\d+)\.0$/, "$1");
  const pid = value => Number.isInteger(value) && value > 0;
  requireEvidence(result.ok === true && (!result.status || result.status === "completed") &&
    result.desktopLaunch === "explorer" && pid(result.desktopProcessId) &&
    result.recoveryMode === "restart-after-client-upgrade", "缺少桌面启动或恢复完成回执");
  requireEvidence(plan.version && version(result.installedVersion) === version(plan.version) &&
    version(result.uninstallVersion) === version(plan.version), "目标、安装文件与注册表版本不一致");
  requireEvidence(Number.isFinite(result.stableSeconds) && result.stableSeconds >= 60 &&
    result.stableSeconds * 1000 <= elapsedMs, "未证实连续稳定运行");
  const expected = plan.instances;
  requireEvidence(Array.isArray(expected) && expected.length > 0 && new Set(expected.map(b => b.name)).size === expected.length,
    "需要升级前实际运行实例名单，空名单单独验收");
  // PowerShell serializes a single loop result as an object.
  const rows = Array.isArray(result.managedBots) ? result.managedBots : [result.managedBots];
  requireEvidence(rows.length === expected.length && new Set(rows.map(b => b?.processId)).size === expected.length,
    "恢复实例数或进程数不符");
  for (const { name, processId } of expected) {
    const row = rows.find(item => item?.name === name);
    requireEvidence(name && pid(processId) && row?.previousProcessId === processId && row.online === true &&
      row.restarted === true && pid(row.processId) && row.processId !== processId, "有实例未按原名单恢复");
  }
  return { instances: rows.length, stableSeconds: result.stableSeconds };
}

// The plan is captured independently BEFORE a run. This checks consistency,
// not authenticity. Never infer a successful installation from test output.
export function checkAuditReceipt(plan, receipt, data, now = Date.now()) {
  for (const key of ["kind", "runId", "build"]) {
    requireEvidence(typeof plan?.[key] === "string" && plan[key].trim() && plan[key] === receipt?.[key],
      "回执与本次任务不匹配 " + key);
  }
  requireEvidence(path.isAbsolute(plan.cwd) && path.isAbsolute(receipt.cwd) &&
    path.relative(plan.cwd, receipt.cwd) === "", "工作目录不一致");
  const start = Date.parse(receipt.startedAt), end = Date.parse(receipt.finishedAt);
  requireEvidence(start >= Date.parse(plan.notBefore) && end >= start && end <= now, "回执已过期或起止时间不符");
  requireEvidence(receipt.status === "completed" && receipt.exitCode === 0, "未确认完整执行");
  requireEvidence(data?.length && createHash("sha256").update(data).digest("hex") === receipt.sha256,
    "缺失报告或报告内容已变更");
  const text = data.toString("utf8").replace(/^\uFEFF/, "");
  if (plan.kind === "tap") return verifyTap(text);
  if (plan.kind === "windows-upgrade") return verifyUpgrade(plan, text, end - start);
  throw new Error("不支持的回执类型");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [spec, envelope, report] = process.argv.slice(2);
    const read = file => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    const counts = checkAuditReceipt(read(spec), read(envelope), fs.readFileSync(report));
    console.log(JSON.stringify({ ok: true, ...counts }));
  } catch (error) {
    // JSON parser errors can contain lines from the input.
    console.error(error instanceof SyntaxError ? "回执或报告不是有效的 JSON" : error.message);
    process.exitCode = 1;
  }
}
