import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { browserArguments, closeOwnBrowser, launchReceipt, launchUrl, readyDocument } from "../src/browser-lifecycle.mjs";
import { traceString, traceUrl, traceSensitiveKey } from "../src/browser-privacy.mjs";
import { extensionFrames } from "../src/extension-frames.mjs";

function frame(opcode, final, payload) {
  const data = Buffer.from(payload);
  const size = data.length < 126 ? 0 : data.length < 65536 ? 2 : 8;
  const header = Buffer.alloc(2 + size);
  header[0] = opcode + (final ? 128 : 0);
  header[1] = 128 + (size === 8 ? 127 : size === 2 ? 126 : data.length);
  if (size === 2) header.writeUInt16BE(data.length, 2);
  if (size === 8) header.writeBigUInt64BE(BigInt(data.length), 2);
  const mask = Buffer.from([7, 9, 12, 4]);
  for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
  return Buffer.concat([header, mask, data]);
}

test("fragmented UTF-8 and large screenshot JSON survive split headers, ping and coalescing", () => {
  const sent = [];
  const decode = extensionFrames({ write: data => sent.push(data) }, assert.fail);
  const text = JSON.stringify({ message: "截图已就绪", image: Buffer.alloc(2 * 1024 * 1024, 97).toString("base64") });
  const bytes = Buffer.from(text);
  const boundary = text.indexOf("截") + 1;
  const wire = Buffer.concat([
    frame(1, false, bytes.subarray(0, boundary)), frame(9, true, "hi"),
    frame(0, false, bytes.subarray(boundary, 2000)), frame(0, true, bytes.subarray(2000)), frame(1, true, "{}"),
  ]);
  const output = [];
  for (let i = 0; i < wire.length;) {
    const n = i < 2100 ? 1 : 32761;
    output.push(...decode(wire.subarray(i, i + n)));
    i += n;
  }
  assert.deepEqual(output, [text, "{}"]);
  assert.deepEqual(sent, [Buffer.from([138, 2, 104, 105])]);
});

test("incomplete or unexpected fragments never count as a result", () => {
  const decode = extensionFrames({}, assert.fail);
  assert.deepEqual([...decode(frame(1, false, '{"ok":true}'))], []);
  assert.throws(() => [...decode(frame(1, true, "{}"))], /continuation/);
  const other = extensionFrames({}, assert.fail);
  assert.throws(() => [...other(frame(0, true, "a"))], /continuation/);
});

test("target readiness follows the loader and survives a redirect", async () => {
  let probes = 0;
  const cdp = { send: async method => method === "Page.getFrameTree"
    ? { frameTree: { frame: { id: "tab", loaderId: ++probes === 1 ? "old" : "new" } } }
    : { result: { value: { readyState: "complete", url: probes === 1 ? "about:blank" : "https://example.invalid/next" } } } };
  const page = await readyDocument(cdp, "https://example.invalid/", { frameId: "tab", loaderId: "new" }, 3000);
  assert.equal(page.url, "https://example.invalid/next");
  assert.ok(probes >= 3);
});

test("a failed debug handshake can only close its own fresh profile via the original child", async () => {
  let calls = 0;
  const child = Object.assign(new EventEmitter(), { pid: 42, kill() { calls++; this.emit("exit", 0); return true; } });
  const tracked = new Map();
  const entry = launchReceipt(child, { executable: "fixture", host: "localhost", userDataDir: "synthetic", freshProfile: true });
  tracked.set(4, entry);
  assert.equal(await closeOwnBrowser(tracked, 4, { ...entry }, "localhost", true), false);
  assert.equal(await closeOwnBrowser(tracked, 4, entry, "other", true), false);
  entry.freshProfile = false;
  assert.equal(await closeOwnBrowser(tracked, 4, entry, "localhost", true), false);
  assert.equal(calls, 0);
  entry.freshProfile = true;
  assert.equal(await closeOwnBrowser(tracked, 4, entry, "localhost", true), true);
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(entry).includes("child"), false);
});

test("launch controls cannot replace browser settings, normal display flags pass through", () => {
  assert.deepEqual(browserArguments(["--lang=zh-CN", "--window-size=800,600"]), ["--lang=zh-CN", "--window-size=800,600"]);
  for (const flag of ["--user-data-dir=other", "--remote-debugging-port=1", "--no-sandbox", "--disable-web-security"]) {
    assert.throws(() => browserArguments([flag]), /security/);
  }
  assert.throws(() => launchUrl("--profile-directory=other"), /absolute URL/);
  assert.equal(launchUrl("about:blank"), "about:blank");
});

test("trace metadata omits credentials, DOM content and free strings by default", () => {
  const secret = "synthetic-only";
  for (const key of ["value", "expression", "text", "error", "innerHTML", "postData", "arbitrary"]) {
    assert.ok(!JSON.stringify(traceString(secret, key)).includes(secret));
  }
  assert.equal(traceUrl("https://name:pass@example.invalid/private?a=1#b"), "https://example.invalid/[omitted]");
  assert.equal(traceUrl("data:text/plain,a"), "data:[omitted]");
  assert.equal(traceSensitiveKey("Authorization"), true);
});

test("restart settings cover every bridge env key and tab titles do not decide scriptability", async () => {
  const read = file => readFile(new URL(file, import.meta.url), "utf8");
  const server = await read("../src/server.mjs");
  const repair = await read("restart-extension-bridge.ps1");
  for (const key of new Set(server.match(/BROWSER_CONTROL_[A-Z0-9_]+/g))) assert.ok(repair.includes("'" + key + "'"), key);
  assert.doesNotMatch(await read("../extension/codex_browser_bridge/background.js"), /isScriptable\(t\.url\)\s*&&\s*!.*?\.title/);
});
