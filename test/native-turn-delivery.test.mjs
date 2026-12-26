import { recordNativeProgress } from "../src/runtime/native-progress.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import fs from "node:fs";
import { createRunCardRenderer } from "../src/feishu/cards/run-card.mjs";
import { createSessionInventory } from "../src/sessions/inventory.mjs";
import { createAttachmentIntake } from "../src/attachments/intake.mjs";
import { createPendingAttachmentStore } from "../src/attachments/pending.mjs";
import { deliverTerminalCard } from "../src/feishu/cards/terminal-delivery.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { createCardActionHandler } from "../src/feishu/card-actions.mjs";

const source = fs.readFileSync(new URL("../codex-feishu-bridge.mjs", import.meta.url), "utf8").replaceAll("\r\n", "\n");
function part(start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i + 1);
  assert.ok(i >= 0 && j > i);
  return new vm.Script("(async () => {\n" + source.slice(i, j) + "\n})()");
}
const noop = () => {};
const event = { chat_id: "chat", message_id: "om_run", chat_type: "p2p", sender_id: "ou_owner", message_type: "text" };

test("P1-03 preflight failures restore original files to the same session exactly once", async () => {
  const run = part("  let pendingAttachments = [];", "  bridgeRuntime.startingRuns?.set(");
  for (const failure of ["sync", "read", "card", "scope", "history"]) {
    let scope = "s1";
    const store = createPendingAttachmentStore({ sessionForChat: () => scope });
    const file = { messageId: "om_file", path: "A", receivedAt: Date.now() };
    store.add("chat", [file]);
    const replies = [], fail = () => { throw new Error(failure); };
    let historyWrites = 0;
    const intake = createAttachmentIntake({ pendingAttachmentStore: store, sendText: async (_, text) => replies.push(text) });
    await run.runInNewContext({ event: { ...event }, chatId: "chat", messageId: "om_run", userContent: "test",
      attachmentScope: scope, downloadedAttachments: [], attachmentFailures: [], stats: {}, log: noop,
      takePendingAttachments: store.take, withAttachmentLock: store.withAttachmentLock, attachmentIntake: intake,
      bridgeRuntime: { pendingAttachmentStore: store }, recordChatScope: noop,
      syncChatSessionsWithCodex() { if (failure === "sync") fail(); if (failure === "scope") scope = "s2"; },
      getSession: failure === "read" ? fail : () => ({ id: scope }), createRunState: failure === "card" ? fail : () => ({}), isPlanExecution: () => false,
      isOwnerDm: () => true, appendHistory: () => { historyWrites++; fail(); },
      maybeRouteMessageToGoal: () => false });
    assert.equal(historyWrites, Number(failure === "history"));
    assert.equal(replies.length, 1);
    assert.match(replies[0], /未提交/);
    scope = "s2";
    assert.deepEqual(store.cleanup("chat"), []);
    scope = "s1";
    assert.deepEqual(store.take("chat"), [file]);
    assert.deepEqual(store.take("chat"), []);
  }
});

test("P2-03 expiry notifies the correct session once and honors recalls", async () => {
  let scope = "s1";
  const store = createPendingAttachmentStore({ sessionForChat: () => scope, pendingTtlMs: 100 });
  const replies = [];
  const intake = createAttachmentIntake({ pendingAttachmentStore: store, sendText: async (_, text) => replies.push(text) });
  store.add("chat", ["a", "b"].map(k => ({ messageId: k, fileName: k + ".pdf", receivedAt: Date.now() - 300 })));
  scope = "s2";
  assert.equal(await intake.canConsume(event, "test", scope), true);
  store.dropForMessage("b", "chat");
  scope = "s1";
  assert.equal(await intake.canConsume(event, "test", scope), false);
  assert.match(replies[0], /1 份.*a\.pdf.*未提交/);
  assert.doesNotMatch(replies[0], /b\.pdf/);
  assert.equal(await intake.canConsume(event, "test", scope), true);
  assert.equal(replies.length, 1);
});

test("P1-02 stop binds to the starting job and a stale click is not a ten-minute lock", async () => {
  for (const engine of ["codex", "claude", "antigravity"]) {
    let clock = 0;
    const stoppedJobs = new Set(), startingRuns = new Map(), activeCodexJobs = new Map(), notices = [];
    const router = createCommandRouter({ CONFIG: { engine, features: {} }, startingRuns, activeCodexJobs, stoppedJobs,
      getSession: () => ({ id: "s1" }), recordChatScope: () => ({}), syncChatSessionsWithCodex: async () => {},
      sendText: async (_, text) => notices.push(text), log: noop, claudeBridge: { handleCommand: async () => false },
      antigravityBridge: { handleCommand: async () => false } });
    let done;
    const handle = createCardActionHandler({ isOwner: async () => true, isRunActive: () => true, now: () => clock,
      notify: async (_, text) => notices.push(text), enqueueSynthetic: data => {
        done = router.handleCommand({ ...event, synthetic: true, synthetic_source: "card",
          targetRunMessageId: data.targetRunMessageId }, { name: "/stop", rest: "" });
      } });
    const click = async (id, target) => {
      await handle({ ...event, event_id: id, message_id: "om_card", action_tag: "button", operator_id: event.sender_id,
        action_value: { bridge: "codex_bridge_run", action: "stop", run_message_id: target, chat_id: "chat", chat_type: "p2p" } });
      await done;
    };
    await click("e1", "om_run");
    const state = { terminal: "running", inputStage: "local" };
    startingRuns.set("chat", { messageId: "om_run", state });
    clock += 5000;
    await click("e1", "om_run");
    await click("e2", "om_old");
    assert.equal(stoppedJobs.size, 0);
    await click("e3", "om_run");
    assert.equal(stoppedJobs.has("om_run"), true);
    assert.equal(state.stopRequested, true);
  }
});

test("P1-14 formula upgrades preserve the committed overflow and original on render failure", async () => {
  for (const mode of ["same", "changed", "failed", "throw"]) {
    const writes = [];
    const card = { flush: async body => { writes.push(body); return true; }, close() { this.closed = true; } };
    const state = { terminal: "done", blocks: [{ content: "source" }] };
    const service = { hasPlannedFormulas: () => true, async enrichBlocks() {
      if (mode === "throw") throw Error("render");
      return { blocks: [{ content: "image" }], stats: { rendered: 1, failed: Number(mode === "failed") } };
    } };
    await deliverTerminalCard({ state, card, log: noop, formulaImageService: service, renderRunCard(s) {
      const body = s.blocks[0].content;
      s.cardOverflowText = mode === "changed" && body === "image" ? "extra tail" : "tail";
      return body;
    } });
    await state.formulaRenderPromise;
    assert.equal(card.closed, true);
    assert.equal(state.cardOverflowText, "tail");
    assert.deepEqual(writes, mode === "same" ? ["source", "image"] : ["source"]);
  }
});

test("P1-12 creating a late card never acknowledges a pending final PUT", async () => {
  const run = part("  let card = null;\n  let activeRunRecorded = recordActiveRunSafely(", "\n}\n\nfunction cleanupClearedDownloads");
  for (const mode of ["success", "failure", "unknown"]) {
    const opening = Promise.withResolvers(), flushing = Promise.withResolvers(), entered = Promise.withResolvers();
    const stats = { answered: 0, failed: 0 }, fallback = [], notices = [];
    let dispatch = 0, grace;
    const card = { closed: false, update: noop, close() { this.closed = true; }, lastFlushUnconfirmed: mode === "unknown",
      flush() { entered.resolve(); return flushing.promise; } };
    const task = run.runInNewContext({ prepared: {}, session: {}, event, userContent: "test", tasks: { finishRun: noop, keepResult: () => "key" },
      cardState: { startedAt: Date.now(), terminal: "running", blocks: [] }, CONFIG: { useCards: true }, ENGINE_LABEL: "test",
      messageId: "om_run", chatId: "chat", stats, stoppedJobs: new Set(), bridgeRuntime: {}, codexRunner: {}, queueViews: new Map(),
      setTimeout: fn => { grace = fn; return {}; }, clearTimeout: noop, setInterval, clearInterval,
      recordActiveRunSafely: () => true, clearActiveRunSafely: noop, touchActiveRunSafely: noop,
      ManagedCard: { open: () => opening.promise }, renderRunCard: s => s.terminal, deliverTerminalCard,
      observeRunText: noop, formulaImageService: { hasPlannedFormulas: () => false },
      runCodex: async (_, session, state, update) => {
        dispatch++; state.terminal = "done"; await update(state); return { text: "result" };
      },
      formatAnswer: r => r.text, isOwnerDm: () => true, suggestLocalTitle: noop, recordNativeProgress, appendHistory: noop,
      markRunError(_, error) { throw error; }, inputReceipt: () => "unknown", errorText: e => e.message, log: noop,
      sendText: async (_, text) => notices.push(text), sendMarkdown: async (_, text) => fallback.push(text),
      recallMessage: async () => true, maybeSendThreadHealthReminder: async () => {} });
    await new Promise(setImmediate);
    opening.resolve(card);
    await entered.promise;
    grace();
    await new Promise(setImmediate);
    assert.equal(stats.answered, 0);
    flushing.resolve(mode === "success");
    await task;
    assert.equal(dispatch, 1);
    assert.equal(stats.answered, Number(mode !== "unknown"));
    assert.deepEqual(fallback, mode === "failure" ? ["result"] : []);
    if (mode === "unknown") assert.match(notices[0], /status result key/);
  }
});

import { flushBackgroundResult } from "../src/runtime/native-progress.mjs";
import { buildModelControlCard, createModelChoices, FORM_SUBMIT_NAMES } from "../src/feishu/cards/action-cards.mjs";
import { fetchCatalog } from "../src/providers/catalog-request.mjs";

test("P1-10 / P2-04 a failed storage or delivery observation cannot discard or re-run background work", async () => {
  for (const engine of ["Claude", "Antigravity"]) {
    const saved = [], log = [], tags = [], hints = [];
    const entry = { outOfTurnText: "  original\n", session: {}, event, chatId: event.chat_id, flushSeq: 0, flushChain: Promise.resolve() };
    const deps = { engine, saveSessions() { throw new Error("disk full"); }, log: (_, msg) => log.push(msg),
      sendMarkdown: async (_, text, tag) => {
        tags.push(tag);
        if (tags.length === 1) throw Object.assign(new Error("timeout"), { code: "FEISHU_DELIVERY_UNKNOWN" });
      },
      sendText: async (_, text) => hints.push(text),
      getInteractionFeatures: () => ({ tasks: { keepResult(e, s, text) {
        assert.equal(e, event); assert.equal(s, entry.session); saved.push(text); return "key";
      } } }) };
    flushBackgroundResult(entry, deps);
    entry.outOfTurnText = "next";
    await flushBackgroundResult(entry, deps);
    await flushBackgroundResult(entry, deps);
    assert.deepEqual(saved, ["  original\n"]);
    assert.deepEqual(entry.session.messages.map(item => item.content), [...saved, "next"]);
    assert.equal(new Set(tags).size, 2);
    assert.equal(log.length, 3);
    assert.match(hints[0], /未确认.*status result key/);
  }
});

test("P1-17 a credentialled model URL can redirect only within its origin", async () => {
  const urls = [];
  const request = { headers: { "x-api-key": "fixture" }, fetchImpl: async (url, init) => {
    assert.equal(init.redirect, "manual");
    urls.push(url);
    const location = urls.length === 1 ? "/v1/models/" : "https://other.invalid/v1/models";
    return { status: 302, headers: new Headers({ location }) };
  } };
  await assert.rejects(fetchCatalog("https://catalog.invalid/v1/models", request), { code: "MODEL_CATALOG_ORIGIN" });
  assert.deepEqual(urls, ["https://catalog.invalid/v1/models", "https://catalog.invalid/v1/models/"]);
});

test("P2-01 / P2-02 only discovered models enter the selector and aliases survive owner callbacks", async () => {
  let scope = "one";
  const store = createModelChoices(() => scope);
  const models = ["family[1m]", "custom+a", "x".repeat(190)];
  const make = models => buildModelControlCard({ chatId: "chat", chatType: "p2p", markdownText: "list", currentModel: "old-id",
    models, encodeModel: id => store.encode("chat", id) });
  for (const data of [models, []]) {
    const repr = JSON.stringify(make(data));
    assert.doesNotMatch(repr, /old-id \(当前\)/);
    assert.match(repr, /未确认/);
  }
  const options = make(models).body.elements.find(x => x.tag === "form").elements.find(x => x.name === "model").options;
  assert.equal(options.length, models.length);
  const sent = [], notices = [];
  const click = createCardActionHandler({ isOwner: async () => true, modelChoices: store, enqueueSynthetic: o => sent.push(o.text),
    notify: async (_, text) => notices.push(text) });
  let idx = 0;
  const send = choice => click({ ...event, event_id: "e" + (++idx), action_tag: "button", operator_id: event.sender_id,
    action_name: FORM_SUBMIT_NAMES.model_p2p, form_value: { model: choice.value, scope: "session", effort: "__keep__" } });
  for (const option of options) {
    assert.equal(store.resolve("other", option.value), "");
    await send(option);
  }
  assert.deepEqual(sent, models.map(model => "/model " + model));
  scope = "two";
  await send(make(models).body.elements.find(x => x.tag === "form").elements.find(x => x.name === "model").options[0]);
  assert.equal(sent.length, 4);
  scope = "three";
  await send({ value: store.encode("other", "long[1m]") });
  assert.equal(sent.length, 4);
  assert.match(notices[0], /失效/);
  assert.equal(store.resolve("chat", options[0].value), "");
});

import { EventEmitter } from "node:events";
import { superviseWatcher } from "../src/runtime/lifecycle.mjs";
import { startCardRecovery } from "../src/runtime/card-recovery.mjs";

test("P2-07 watch errors detach the failed handle while preserving the polling loop", () => {
  const w = new EventEmitter(), callbacks = new Set([noop]);
  let closed = 0;
  w.close = () => closed++;
  superviseWatcher(w, callbacks, noop, "stop");
  w.emit("error", new Error("missing path"));
  assert.equal(closed, 1);
  assert.deepEqual([...callbacks], [noop]);
});

test("P2-08 / P3-05 interrupted card recovery does not block or erase a fresh run", async () => {
  const prev = { messageId: "old", cardId: "a", bridgePid: 101 };
  const active = { messageId: "busy", bridgePid: 102 };
  const state = { runs: { old: prev, busy: active } };
  let retry, calls = 0, clock = 0;
  startCardRecovery({ state, now: () => clock, isAlive: pid => pid === 102, save: noop, log: noop, schedule: fn => { retry = fn; },
    update: async () => { if (calls++ === 0) throw new Error("offline"); } });
  assert.deepEqual(state.runs, { busy: active });
  assert.equal(calls, 0);
  state.runs.new = { messageId: "new" };
  await new Promise(setImmediate);
  assert.equal(state.pendingCardRepairs.old.repairAttempts, 1);
  clock = 5000;
  retry();
  await new Promise(setImmediate);
  assert.equal(state.pendingCardRepairs, undefined);
  assert.deepEqual(Object.keys(state.runs), ["busy", "new"]);
  assert.equal(calls, 2);
});

test("P1-03 storage errors before dispatch leave the full history and original title intact", () => {
  const prior = Array.from({ length: 40 }, (_, index) => ({ role: "assistant", content: String(index) }));
  const inventory = createSessionInventory({ saveSessions() { throw new Error("disk busy"); } });
  for (const messages of [[], prior]) {
    const session = { title: "未命名会话", updatedAt: 1, messages };
    const expected = structuredClone(session);
    assert.throws(() => inventory.appendHistory(session, "user", "完整原文", {
      awaitAcceptance: true, titleHint: "给项目做一次全面的核对"
    }), /disk busy/);
    assert.deepEqual(session, expected);
    assert.equal(session.messages, messages);
  }
});

test("P1-10 a failed observation keeps subsequent status, usage, completion and failure events", () => {
  const phases = [];
  const inventory = createSessionInventory({
    log: (_, __, meta) => phases.push(meta.phase),
    saveSessions() { throw Object.assign(new Error("disk busy"), { code: "EBUSY" }); }
  });
  const renderer = createRunCardRenderer({ ...inventory, CONFIG: { engine: "codex" } });
  const state = { meta: { engine: "codex" }, session: {}, blocks: [], terminal: "running", startedAt: Date.now() };
  const event = (method, params = {}) => renderer.reduceAppServerEvent(state, { method, params });
  event("thread/status/changed", { status: { type: "active" } });
  event("thread/tokenUsage/updated", { tokenUsage: { last: { inputTokens: 12 }, total: { totalTokens: 18 } } });
  event("thread/goal/updated", { goal: { objective: "check", status: "active" } });
  assert.equal(state.session.lastGoal.objective, "check");
  assert.equal(state.session.lastThreadStatus, "active");
  assert.equal(state.meta.totalTokens, 18);
  event("thread/compacted");
  assert.ok(state.session.lastCompactedAt);
  renderer.markRunError(state, new Error("transport interrupted"));
  assert.equal(state.terminal, "error");
  inventory.clearSessionFailure(state.session, state);
  assert.equal(state.session.lastFailure, null);
  assert.match(state.meta.persistenceWarning, /未能保存/);
  assert.deepEqual(phases, ["thread-status", "usage", "goal", "compaction", "failure", "clear-failure"]);
});

test("standalone attachments resolve the verified sender before binding bytes and respect mid-lookup recalls", async () => {
  for (const recalled of [true, false]) {
    const store = createPendingAttachmentStore({ sessionForChat: () => "s1" });
    const downloaded = [], lookups = [];
    let gone = false;
    const intake = createAttachmentIntake({
      log: noop, pendingAttachmentStore: store, enrichEvent: async e => e,
      userTextFromContent: () => "", isMessageRecalled: () => gone, isOwnerDm: () => false,
      async attachSenderUnionId(e) { lookups.push(e.message_id); gone = recalled; return { ...e, sender_union_id: "on_ok" }; },
      async downloadAllAttachments(e) {
        downloaded.push(e.sender_union_id);
        return [{ path: "A", messageId: e.message_id, receivedAt: Date.now() }];
      },
    });
    try {
      await intake.ingestAttachmentEvent({ ...event, message_type: "image", content: '{"image_key":"img_a"}' });
      assert.deepEqual(lookups, ["om_run"]);
      assert.deepEqual(downloaded, recalled ? [] : ["on_ok"]);
      assert.equal(store.take("chat").length, Number(!recalled));
      assert.equal(store.hasInFlightDownloads("chat"), false);
    } finally { intake.dispose(); }
  }
});

test("card recovery honors per-card cooldowns across restarts and never blocks startup on a transient save", async () => {
  const state = { runs: Object.fromEntries(["slow", "quick"].map(id =>
    [id, { messageId: id, cardId: id, bridgePid: 123 }])) };
  const updated = [], timers = [], stops = new Set();
  let clock = 10000, saves = 0;
  const deps = {
    state, isAlive: () => false, now: () => clock, log: noop, shutdownCallbacks: stops,
    save() { if (!saves++) throw new Error("busy"); },
    schedule(fn, ms) { timers.push([fn, ms]); },
    async update(item) {
      updated.push(item.messageId);
      if (!item.repairAttempts) throw Object.assign(new Error("offline"), { retryAfterMs: item.cardId === "slow" ? 80000 : 0 });
    },
  };
  startCardRecovery(deps);
  await new Promise(setImmediate);
  assert.ok(saves >= 2);
  assert.equal(timers[0][1], 5000);
  clock += 5000;
  timers.shift()[0]();
  await new Promise(setImmediate);
  assert.deepEqual(updated, ["slow", "quick", "quick"]);
  assert.equal(timers.shift()[1], 75000);
  for (const close of stops) close();
  const restored = structuredClone(state);
  clock += 1000;
  startCardRecovery({ ...deps, state: restored });
  await new Promise(setImmediate);
  assert.equal(updated.length, 3);
  const [next, wait] = timers.shift();
  assert.equal(wait, 74000);
  clock += wait;
  next();
  await new Promise(setImmediate);
  assert.deepEqual(updated, ["slow", "quick", "quick", "slow"]);
  assert.equal(restored.pendingCardRepairs, undefined);
  assert.equal(stops.size, 0);
});
