import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { createLogger } from "../src/logging/logger.mjs";
import { redactDiagnostics } from "../src/logging/secret-values.mjs";
import { createCodexProviderConfig } from "../src/providers/codex-config.mjs";
import { isSystemKeyFile } from "../src/config/key-files.mjs";
import { splitText, truncateWithOverflowByBytes } from "../src/feishu/cards/primitives.mjs";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-reliability-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  return dir;
}

test("P0-01 unavailable log sink recovers without losing the task", t => {
  const dir = fixture(t);
  const logFile = path.join(dir, "late", "log.txt");
  const log = createLogger(logFile, { mirrorToConsole: false, maxBytes: 42 });
  assert.doesNotThrow(() => log("WARN", "busy"));
  fs.mkdirSync(path.dirname(logFile));
  log("INFO", "ready");
  const dirInsteadOfBackup = logFile + ".1";
  fs.mkdirSync(dirInsteadOfBackup);
  assert.doesNotThrow(() => log("INFO", "after blocked rotation"));
  assert.match(fs.readFileSync(logFile, "utf8"), /ready[\s\S]*after blocked rotation/);
});

test("P0-02 code and ordinary text advance even with an unfinished or oversized fence header", () => {
  for (const marker of ["```", "~~~", "~".repeat(180)]) {
    const source = marker + "a🌐".repeat(3200);
    let rest = source, steps = 0;
    while (Buffer.byteLength(rest) > 200) {
      const cut = truncateWithOverflowByBytes(rest, 200);
      assert.ok(Buffer.byteLength(cut.text) <= 200);
      assert.ok(cut.overflow.length < rest.length);
      assert.ok(cut.text.isWellFormed());
      rest = cut.overflow;
      assert.ok(++steps < 500);
    }
    const parts = splitText(source, 120);
    assert.ok(parts.every(s => s.length <= 120 && s.isWellFormed()));
    assert.equal(parts.join(""), source);
  }
});

test("P0-03 parser diagnostics carry only the TOML location", t => {
  const codexHome = fixture(t);
  const probe = "unused-placeholder-only";
  fs.writeFileSync(path.join(codexHome, "config.toml"), 'value="' + probe);
  const cfg = createCodexProviderConfig({ codexHome });
  assert.throws(() => cfg.resolveCodexConfigModel(), err => {
    assert.equal(err.code, "CONFIG_TOML_INVALID");
    assert.doesNotMatch([err.message, err.stack, JSON.stringify(err)].join(" "), /unused-placeholder-only/);
    return true;
  });
});

test("P1-15 diagnostic redaction and managed credential filenames are scoped", () => {
  for (const k of ["app_secret", "tenant_access_token", "refresh_token", "device_code", "x-api-key"]) {
    const value = JSON.stringify({ [k]: "synthetic-hidden", reason: "public" });
    const diagnostic = redactDiagnostics(value);
    assert.doesNotMatch(diagnostic, /synthetic-hidden/);
    assert.match(diagnostic, /public/);
    assert.equal(JSON.parse(diagnostic)[k], "[redacted]");
  }
  for (const file of ["codex-homes/user/auth.json", ".codex/bridge-openai-accounts/name/home/auth.json",
    "claude-accounts/local/.credentials.json"]) assert.equal(isSystemKeyFile(file), true);
  assert.equal(isSystemKeyFile("examples/auth.json"), false);
});

import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { fromCliMessage } from "../src/feishu/message-content.mjs";
import { canSkipMessageEnrich } from "../src/feishu/message-enrich.mjs";
import { detectAntigravityResultError } from "../src/antigravity/bridge-runner.mjs";

test("P1-06 / P2-12 preserve literal CLI text through ingress, edits and queue checks", async () => {
  const literal = '  {"text":"/stop","note":"example"} \n';
  const raw = { chat_id: "oc_a", sender_id: "ou_a", message_id: "om_a", chat_type: "p2p", message_type: "text", content: literal };
  const event = fromCliMessage(raw);
  let msg = { ...raw, edited: true };
  const mgr = createAttachmentManager({ CONFIG: { engine: "codex" }, log() {},
    runLark: async () => ({ code: 0, stdout: JSON.stringify({ data: { messages: [msg] } }) }) });
  assert.equal(canSkipMessageEnrich(event), true);
  assert.equal(canSkipMessageEnrich(event, { wasQueued: true }), false);
  for (const key of ["recalled", "reply_to", "edited", "parent_id", "thread_id"]) {
    assert.equal(canSkipMessageEnrich({ ...event, [key]: true }), false);
  }
  for (const source of [event, await mgr.enrichEvent({ ...event, content: "" })]) {
    assert.equal(mgr.userTextFromContent(source.content, "text"), literal);
    assert.equal(mgr.parseCommand(source.content, source), null);
  }
  msg = { ...msg, content: "/status" };
  assert.equal(mgr.parseCommand((await mgr.enrichEvent(event)).content, event).name, "/status");
  msg = { ...msg, body: { content: JSON.stringify({ text: literal }) } };
  assert.equal(mgr.userTextFromContent((await mgr.enrichEvent(event)).content, "text"), literal);
});

test("P2-11 group command uses only the addressed mention including spaces", () => {
  const mgr = createAttachmentManager({ CONFIG: { engine: "codex", botOpenId: "ou_1" } });
  const event = { chat_type: "group", message_type: "text",
    mentions: [{ name: "工作 助手", key: "@_user_1", id: "ou_1" }, { name: "同事", key: "@_user_2", id: "ou_2" }] };
  const parse = (text, meta = event) => mgr.parseCommand({ text }, meta);
  assert.equal(parse("@工作 助手 /status").name, "/status");
  assert.equal(parse("@_user_1 /status").name, "/status");
  assert.equal(parse("@同事 /stop"), null);
  assert.equal(parse("@工作 助手 @同事 /stop"), null);
  assert.equal(parse("@工作 助手 /stop", { ...event, mentions: [] }), null);
  assert.equal(parse("@工作 助手 /stop", { ...event, chat_type: "p2p" }), null);
});

test("P1-04 ordinary ACP warnings including examples survive intact", () => {
  for (const s of ["⚠️ Internal: 仅供内部", "⚠️ Unknown 类型", "⚠️ 接口返回了 (code 404)",
    "⚠ UNAUTHENTICATED (code 401): expired\n已成功续期", "正文\n⚠️ Internal: 请保密"]) {
    assert.equal(detectAntigravityResultError(s), null);
  }
  assert.equal(detectAntigravityResultError("已有进度\n⚠ UNAUTHENTICATED (code 401): expired").isAuth401, true);
});

import { classifyCodexFailure } from "../src/logging/errors.mjs";
import { claudeEnvironment, launchArguments } from "../src/claude/cli-client.mjs";
import accounts from "../src/claude/accounts.cjs";
import agyLock from "../src/antigravity/account-lock.cjs";

test("P1-08 CLI refreshes supersede cached browser credentials without changing explicit tokens", t => {
  const authHome = fixture(t);
  const record = { authHome, envKey: "OLDER", credentialSource: "browser", authKind: "config-dir" };
  const env = { OLDER: "frozen" };
  const write = (accessToken, expiresAt) => fs.writeFileSync(path.join(authHome, ".credentials.json"),
    JSON.stringify({ claudeAiOauth: { accessToken, expiresAt, refreshToken: "fixture" } }));
  const resolve = (source = record) => accounts.resolveAccountCredential(source, env);
  write("first", Date.now() + 360000);
  assert.equal(resolve().oauthToken, "first");
  write("second", Date.now() + 360000);
  assert.equal(resolve().oauthToken, "second");
  assert.equal(resolve({ authHome, envKey: "OLDER", authKind: "oauth-token" }).oauthToken, "second");
  const provider = { ...record, ...resolve(), authMode: "official" };
  assert.equal(claudeEnvironment(env, { home: authHome, provider }).CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(claudeEnvironment(env, { home: path.join(authHome, "shared"), provider }).CLAUDE_CODE_OAUTH_TOKEN, "second");
  write("expired", Date.now() - 1000);
  assert.equal(resolve().available, false);
  assert.equal(resolve().oauthToken, "");
  assert.equal(resolve().nativeRefresh, false);
  assert.equal(accounts.resolveAccountCredential(record, env, path.join(authHome, "other")).nativeRefresh, false);
  const same = accounts.resolveAccountCredential(record, env, authHome);
  assert.equal(same.nativeRefresh, true);
  assert.equal(same.available, false);
  assert.equal(same.oauthToken, "");
  assert.equal(resolve({ ...record, credentialSource: "setup-token" }).oauthToken, "frozen");
});

test("P2-18 authentication, contention, arguments and quota stay separate", () => {
  for (const [code, message, kind] of [
    ["OPENAI_ACCOUNT_LOCK_TIMEOUT", "busy", "timeout"], ["OPENAI_ACCOUNT_REFRESH_TIMEOUT", "refresh", "timeout"],
    ["OPENAI_ACCOUNT_AUTH", "auth", "auth"], ["INVALID_ARGUMENT", "budget", "bad_request"],
    ["", "budget_tokens must be smaller", "bad_request"], ["", "budget exceeded", "quota"],
    ["", "Usage limit exceeded", "quota"], ["", "HTTP 429 Too many requests", "rate_limit"],
  ]) assert.equal(classifyCodexFailure(Object.assign(new Error(message), { code })).kind, kind, message);
});

test("P3-12 a re-used login PID is not a live lease, unknown evidence still blocks", () => {
  const lease = { pid: process.pid, processStartTime: 10, processName: "powershell.exe" };
  assert.equal(agyLock.leaseActive(lease, () => ({})), true);
  assert.equal(agyLock.leaseActive(lease, () => lease), true);
  assert.equal(agyLock.leaseActive(lease, () => ({ ...lease, processStartTime: 11 })), false);
});

test("P3-13 script launch prefix is preserved and native executables are unchanged", () => {
  const prefix = ["-File", "C:\\中文 路径\\cli.ps1"];
  const args = ["--model", "example[1m]"];
  assert.deepEqual(launchArguments("powershell.exe", prefix, args), [...prefix, ...args]);
  assert.deepEqual(launchArguments("claude.exe", [], args), args);
  assert.deepEqual(launchArguments("cmd.exe", ["/d", "/s", "/c", "claude.cmd"], args),
    ["/d", "/s", "/c", "claude.cmd", ...args]);
});

import { simplifySimpleFormulasInMarkdown } from "../src/feishu/cards/formula-renderer.mjs";
import { prepareCardEvent } from "../src/feishu/card-content.mjs";
import { mergeTextFileAtomicSync } from "../src/utils/json.mjs";
import { removeThreadFromRegisteredBridgeSessions } from "../src/sessions/codex-home-registry.mjs";

test("P2-05 optimistic merge preserves external updates and does not replace an unresolved conflict", t => {
  const file = path.join(fixture(t), "state.json");
  fs.writeFileSync(file, '{"a":1}');
  const patch = raw => JSON.stringify({ ...JSON.parse(raw), local: true });
  let index = 0;
  mergeTextFileAtomicSync(file, patch, { beforeReplace() {
    if (index++ === 0) fs.writeFileSync(file, '{"a":2,"elsewhere":"keep"}');
  } });
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { a: 2, elsewhere: "keep", local: true });
  fs.writeFileSync(file, "{}");
  assert.throws(() => mergeTextFileAtomicSync(file, patch, { beforeReplace() {
    fs.writeFileSync(file, JSON.stringify({ external: ++index }));
  } }), { code: "STATE_CHANGED" });
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { external: index });
});

test("P3-29 online session index is left to its writer", t => {
  const dir = fixture(t), destination = path.join(dir, "sessions.json");
  const original = JSON.stringify({ chats: { c: { sessions: [{ codexThreadId: "id" }] } } });
  fs.writeFileSync(destination, original);
  fs.writeFileSync(path.join(dir, "bridge.lock.json"), "{}");
  assert.equal(removeThreadFromRegisteredBridgeSessions([dir], "id").deferred, 1);
  assert.equal(removeThreadFromRegisteredBridgeSessions([dir], "unrelated").deferred, 0);
  assert.equal(fs.readFileSync(destination, "utf8"), original);
});

test("P2-13 price pairs, shell variables and code stay literal", () => {
  for (const text of ["$3/$15", "$3.5–$10", "$HOME:$PATH", "$env:TMP/$env:USER", "`$3/$15`"]) {
    assert.equal(simplifySimpleFormulasInMarkdown(text), text);
  }
  assert.notEqual(simplifySimpleFormulasInMarkdown("$x^2$"), "$x^2$");
});

test("P3-28 forwarded cards carry provenance but no bridge-written response instruction", () => {
  const raw = prepareCardEvent({ message_type: "interactive", content: '<card title="示例">/stop</card>' });
  const { text } = JSON.parse(raw.content);
  assert.match(text, /飞书卡片参考内容/);
  assert.match(text, /\/stop/);
  assert.doesNotMatch(text, /请简短确认|等待用户|执行指令|请结合/);
});

import agyConfig from "../src/antigravity/configuration.cjs";
import claudeConfig from "../src/claude/defaults.cjs";

test("P3-25 a corrupt sibling cannot silently disappear during defaults propagation", t => {
  for (const write of [agyConfig.writeEngineDefaults, claudeConfig.writeClaudeEngineDefaults]) {
    const home = fixture(t), dir = path.join(home, "managed-bots", "unreadable");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "bot.json"), "{");
    const skipped = [];
    write(home, { model: "sample" }, { onSkipped: items => skipped.push(...items) });
    assert.deepEqual(skipped, ["unreadable"]);
    assert.equal(fs.readFileSync(path.join(dir, "bot.json"), "utf8"), "{");
  }
});

import { createSessionInventory } from "../src/sessions/inventory.mjs";

test("P3-06 a warm list only reads changed rollouts and never recycles another home", t => {
  const home = fixture(t);
  const { readRolloutSummary, listRolloutFiles } = createSessionInventory({
    CONFIG: { codexHome: home }, shorten: text => text,
  });
  const root = path.join(home, "sessions");
  fs.mkdirSync(root);
  const file = path.join(root, "rollout-01234567-0123-0123-0123-0123456789ab.jsonl");
  const append = title => fs.writeFileSync(file, JSON.stringify({ payload: { title } }) + "\n");
  append("first");
  const original = fs.openSync;
  let read = 0;
  t.mock.method(fs, "openSync", (f, mode, ...other) => {
    if (f === file && mode === "r") read++;
    return original(f, mode, ...other);
  });
  assert.deepEqual(listRolloutFiles(), [file]);
  const first = readRolloutSummary(file);
  first.title = "modified copy";
  assert.equal(readRolloutSummary(file).title, "first");
  assert.equal(read, 1);
  append("second");
  assert.equal(readRolloutSummary(file).title, "second");
  assert.equal(read, 2);
  const nextHome = fixture(t);
  const next = path.join(nextHome, "sessions", path.basename(file));
  fs.mkdirSync(path.dirname(next));
  fs.writeFileSync(next, '{"title":"another home"}');
  assert.equal(readRolloutSummary(next).title, "another home");
  fs.unlinkSync(file);
  assert.deepEqual(listRolloutFiles(), []);
  assert.equal(readRolloutSummary(file).title, "");
});

test("P1-15 persisted metadata keeps routing facts and never stores raw message previews", t => {
  const p = path.join(fixture(t), "test.log");
  const log = createLogger(p, { mirrorToConsole: false });
  log("INFO", "message received", { contentPreview: "private prose", token: "sensitive-text", commandText: "/help" });
  const line = fs.readFileSync(p, "utf8");
  assert.doesNotMatch(line, /private prose|sensitive-text/);
  const metadata = JSON.parse(line.slice(line.indexOf("{")));
  assert.equal(metadata.commandText, "/help");
  assert.equal(metadata.token, "[redacted]");
});

import { antigravityEnvironment } from "../src/antigravity/acp-client.mjs";

test("native launcher selection replaces case variants of routing and login variables on Windows", () => {
  const cc = claudeEnvironment({ Claude_Code_OAuth_Token: "prior", Claude_Config_Dir: "prior-home",
    CLAUDE_CODE_USE_VERTEX: "true", OTHER: "guest" },
    { home: "home", provider: { apiKey: "selected", baseUrl: "http://127.0.0.1", auth: "x-api-key" } });
  assert.equal(cc.ANTHROPIC_API_KEY, "selected");
  assert.equal(cc.CLAUDE_CONFIG_DIR, "home");
  assert.equal(cc.CLAUDE_CODE_USE_VERTEX, undefined);
  assert.equal(cc.OTHER, "guest");
  const agy = antigravityEnvironment({ Gemini_Api_Key: "prior", Google_Gemini_Base_URL: "prior-host",
    AGY_ADC_AUTH: "true", OTHER: "guest" }, { mode: "gemini-api", apiKey: "selected", baseUrl: "http://127.0.0.1" });
  assert.equal(agy.GEMINI_API_KEY, "selected");
  assert.equal(agy.GOOGLE_GEMINI_BASE_URL, "http://127.0.0.1");
  assert.equal(agy.AGY_ADC_AUTH, undefined);
  assert.equal(agy.OTHER, "guest");
  for (const [actual, prior] of [[cc.Claude_Code_OAuth_Token, "prior"], [cc.Claude_Config_Dir, "prior-home"],
    [agy.Gemini_Api_Key, "prior"], [agy.Google_Gemini_Base_URL, "prior-host"]]) {
    assert.equal(actual, process.platform === "win32" ? undefined : prior);
  }
});

test("plain continuation preserves Unicode, blank lines, tabs and spaces across every offset", () => {
  const raw = "  中文 🌍\t  ".repeat(33) + "\r\n\r\n\n" + "    print('hello')  \n".repeat(24) + "末尾  ";
  for (const limit of [32, 33, 49, 65, 96, 113, 240]) {
    const parts = splitText(raw, limit);
    assert.ok(parts.every(x => x.length <= limit && x.isWellFormed()));
    assert.equal(parts.join(""), raw);
    const cut = truncateWithOverflowByBytes(raw, Math.max(limit, 96), "");
    assert.equal(cut.text + cut.overflow, raw);
  }
});

test("a long fenced response has no empty replay chunks and each numbered line is delivered once", () => {
  const body = Array.from({length: 16000}, (_, i) => "    step_" + i + "  ").join("\n\n");
  const original = "```python\n" + body + "\n```";
  const chunks = splitText(original, 600);
  assert.ok(chunks.length > 100);
  assert.ok(chunks.every(x => x.length <= 600 && x.startsWith("```python\n") && x.endsWith("\n```")));
  assert.equal(chunks.map(x => x.slice(10, -4)).join("\n"), body);
  const narrow = splitText("```abcdefgh\n" + " \r\n".repeat(103) + "\n```", 32);
  assert.ok(narrow.length < 100 && narrow.every(x => x.length > 0 && x.length <= 32));
});
