import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { attachmentName, addDetectedSuffix, reserveDownloadPath, checkedDownload } from "../src/attachments/download-path.mjs";
import { createAttachmentManager } from "../src/feishu/attachments.mjs";
import { acceptExecThread, execBinding } from "../src/codex/exec-session.mjs";
import { classifyCodexFailure } from "../src/logging/errors.mjs";

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-storage-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("preserve Chinese names, extension, Unicode boundaries, normalized original and destination bytes", t => {
  const root = workspace(t);
  const raw = "多张表格 (1) 🪐.xlsx";
  assert.equal(attachmentName(raw), raw);
  const name = attachmentName("../批次\\😀".repeat(45) + ".docx");
  assert.doesNotMatch(name, /[\\/\uFFFD]/);
  assert.ok(Buffer.byteLength(name) <= 220 && name.endsWith(".docx"));
  const dir = "uploads/2026-12-23/om_sample";
  const rel = dir + "/01-" + raw;
  const dest = path.join(root, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, "original");
  const fresh = reserveDownloadPath(root, rel);
  assert.notEqual(rel, fresh);
  assert.ok(fresh.endsWith(raw));
  assert.equal(checkedDownload(root, rel, { saved_path: dest, size_bytes: "8" }), dest);
  for (const data of [{ saved_path: "../some-file" }, { saved_path: path.join(root, fresh) }, { size_bytes: 7 }]) {
    assert.throws(() => checkedDownload(root, rel, data), { code: "SIDE_INPUT" });
  }
  assert.throws(() => reserveDownloadPath(root, "uploads/../../outside"), { code: "SIDE_INPUT" });
  fs.writeFileSync(dest + ".png", "unchanged");
  assert.equal(addDetectedSuffix(dest, ".png"), dest);
  assert.equal(fs.readFileSync(dest, "utf8"), "original");
  assert.equal(fs.readFileSync(dest + ".png", "utf8"), "unchanged");
  fs.linkSync(dest, path.join(root, fresh));
  assert.throws(() => checkedDownload(root, rel, { saved_path: dest }), { code: "SIDE_INPUT" });
});

test("never rename or remove a foreign file returned by a bad receipt, regardless of owner and size", async t => {
  const root = workspace(t);
  const foreign = path.join(root, "unrelated");
  const bytes = Buffer.from([137,80,78,71,13,10,26,10,1,2,3]);
  fs.writeFileSync(foreign, bytes);
  for (const owner of [true, false]) {
    const mgr = createAttachmentManager({ CONFIG: { workspace: root, attachmentRelDir: "uploads", maxFileAttachmentBytes: 1 },
      safeFilePart: s => s, isOwnerDm: () => owner, log() {}, runLark: async () => ({
        code: 0, stdout: JSON.stringify({ data: { saved_path: foreign, size_bytes: bytes.length } }),
      }) });
    for (const [kind, data] of [["file", { file_key: "file_001", file_name: "数据.bin" }], ["image", { image_key: "img_001" }]]) {
      const event = { message_type: kind, content: JSON.stringify(data), sender_id: "u", chat_id: "c", chat_type: "p2p", message_id: "om_x" };
      assert.deepEqual(await mgr.downloadAllAttachments(event), []);
      assert.equal(event.attachmentFailures.length, 1);
      assert.deepEqual(fs.readFileSync(foreign), bytes);
      assert.ok(!fs.existsSync(foreign + ".png"));
    }
  }
});

test("a directory junction cannot redirect downloads from the chosen workspace", t => {
  const root = workspace(t);
  const foreign = workspace(t);
  fs.symlinkSync(foreign, path.join(root, "uploads"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => reserveDownloadPath(root, "uploads/2026-12-23/om_a/01-x"), { code: "SIDE_INPUT" });
});

const tid = "020ea290-1234-7269-aaaa-123456789101";
test("exec creates a binding once, resumes by UUID and never silently forks or takes another writer", async () => {
  const s = {};
  const provider = "fixture";
  const cwd = process.cwd();
  const options = { workspace: cwd, deleted: () => false, busy: () => false,
    load: async id => ({ resumeable: true, record: { id, cwd, model_provider: provider } }) };
  const first = await execBinding(s, { provider }, options);
  let saved = 0;
  assert.equal(first.threadId, "");
  acceptExecThread(s, first, tid, () => ++saved);
  assert.equal(s.codexThreadId, tid);
  const bound = await execBinding(s, { provider }, options);
  assert.equal(bound.threadId, tid);
  acceptExecThread(s, bound, tid, () => ++saved);
  assert.equal(saved, 1);
  assert.throws(() => acceptExecThread(s, bound, "020ea290-1234-7269-aaaa-123456789102", () => {}), { code: "NATIVE_ACK_UNKNOWN" });
  assert.equal(s.codexThreadId, tid);
  for (const other of [{ codexThreadId: "--last" }, { codexThreadAccount: "other" }, { codexThreadProvider: "p" },
    { codexWorkspace: path.dirname(cwd) }, { codexThreadTransition: {} }]) {
    await assert.rejects(execBinding({ ...s, ...other }, { provider }, options), { code: "EXEC_BINDING" });
  }
  for (const changed of [{ deleted: () => true }, { busy: () => true }, { load: async () => null }]) {
    await assert.rejects(execBinding(s, { provider }, { ...options, ...changed }), { code: "EXEC_BINDING" });
  }
  assert.equal(classifyCodexFailure({ code: "EXEC_BINDING" }).kind, "session_binding");
});
