import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { deliveryKey, messageIdOf } from "../src/feishu/events.mjs";
import { createSeenEventsStore } from "../src/runtime/seen-events.mjs";
import { createBridgeLifecycle } from "../src/runtime/lifecycle.mjs";
import { createEventDispatcher } from "../src/runtime/event-dispatcher.mjs";

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "receive-proof-"));
  const locks = path.join(dir, "locks");
  fs.mkdirSync(locks);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return { seenPath: path.join(dir, "seen.json"), eventLocksDir: locks };
}

test("S01 S14 an IM redelivery with a new event id cannot create a second run before, during or after a reconnect", async t => {
  const paths = workspace(t);
  const first = Promise.withResolvers();
  const next = Promise.withResolvers();
  const output = [], warnings = [], queued = [], calls = [];
  const dispatch = createEventDispatcher({
    maxConcurrent: 2, messageIdOf, chatIdOf: e => e.chat_id, eventIdOf: e => e.event_id,
    acknowledgeQueued: async e => queued.push(e.message_id),
    handleEvent: async (e, gate) => {
      if (!gate.commit()) return;
      calls.push(e.message_id);
      if (e.message_id === "one") await first.promise;
      if (e.message_id === "two") await next.promise;
      output.push(e.message_id);
    },
  });
  const children = [];
  function makeListener() {
    const shutdownCallbacks = new Set();
    const activeChildren = new Map();
    const controller = createBridgeLifecycle({
      CONFIG: { eventKeys: ["im.message.receive_v1"], workspace: path.dirname(paths.seenPath),
        larkCli: { command: "fixture", argsPrefix: [] } },
      eventReplayGuard: { inspect: () => ({ stale: false }) }, eventDispatcher: dispatch,
      ...createSeenEventsStore(paths), activeChildren, shutdownCallbacks,
      log: (level, label) => { if (level !== "INFO") warnings.push(label); },
    }, {
      optionalConsumerBackoffBaseMs: 50,
      spawnProcess: () => {
        const child = Object.assign(new EventEmitter(), { pid: 2000 + children.length,
          stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
        children.push(child);
        t.after(() => { child.stdout.end(); child.stderr.end(); child.stdin.end(); });
        return child;
      },
    });
    controller.startEventConsumer("im.message.receive_v1");
    return activeChildren;
  }
  const active = makeListener();
  let request = 0;
  function receive(id) {
    const event = { chat_id: "c1", message_id: id, event_id: "e" + (++request) };
    children.at(-1).stdout.write(JSON.stringify(event) + "\n");
  }
  receive("one"); receive("one"); receive("two"); receive("two");
  assert.deepEqual(queued, ["two"]);
  children[0].stderr.write("ENOTFOUND open.feishu.cn\n");
  children[0].emit("close", 1);
  for (let i = 0; i < 100 && children.length < 2; i++) await wait(10);
  assert.equal(children.length, 2);
  assert.equal(active.size, 1);
  receive("two");
  first.resolve();
  await wait(1);
  assert.deepEqual(calls, ["one", "two"]);
  receive("two");
  next.resolve();
  await wait(1);
  receive("two");
  assert.deepEqual(output, ["one", "two"]);
  makeListener(); // New in-memory store on the same durable state.
  receive("one"); receive("two"); receive("three");
  await wait(1);
  assert.deepEqual(calls, ["one", "two", "three"]);
  assert.deepEqual(output, calls);
  assert.equal(queued.length, 1);
  assert.equal(dispatch.pendingCount + dispatch.activeJobs, 0);
  assert.ok(warnings.some(x => x.includes("reconnecting listener")));
});

test("S01 separate actions remain distinct, including recalls, legacy lock replay and multiple clicks", t => {
  const root = workspace(t);
  const v1 = createSeenEventsStore(root);
  assert.equal(v1.rememberEvent("legacy", "om_test"), false);
  const v2 = createSeenEventsStore(root);
  assert.equal(v2.rememberEvent("im:om_test", "om_test", "legacy"), true);
  const evt = { message_id: "om_test", event_id: "e1" };
  for (const type of ["card.action.trigger", "application.bot.menu_v6", "drive.notice.comment_add_v1"]) {
    assert.equal(deliveryKey(evt, type), "e1");
    assert.equal(deliveryKey({ ...evt, event_id: "e2" }, type), "e2");
  }
  assert.equal(deliveryKey({ ...evt, synthetic: true, event_id: "synthetic_card_e1" }), "synthetic_card_e1");
  assert.equal(deliveryKey({ ...evt, event_type: "im.message.recalled_v1" }), "e1");
  assert.equal(deliveryKey({ header: { event_id: "e3" }, event: { message: { message_id: "om_test" } } }), "im:om_test");
});

test("S26 no memory-only delivery when both receipt stores are unavailable", t => {
  const paths = workspace(t);
  const locks = paths.eventLocksDir;
  const store = createSeenEventsStore({ seenPath: locks, eventLocksDir: path.join(locks, "missing") });
  assert.throws(() => store.rememberEvent("msg", "om_1"));
  assert.equal(store.seen.has("msg"), false);
  assert.equal(createSeenEventsStore(paths).rememberEvent("msg", "om_1"), false);
});
