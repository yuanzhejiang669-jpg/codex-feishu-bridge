import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { mockPlanRunner } from "./fixtures/plan-runner.mjs";
import { createTaskInteractions } from "../src/commands/task-interactions.mjs";
import { parseCommand } from "../src/commands/parser.mjs";
import { attachmentCard, confirmGoalCard, planCard, taskArg } from "../src/feishu/cards/task-controls.mjs";

const owner = { chat_id: "oc_a", sender_id: "ou_owner", chat_type: "p2p" };
const engines = ["codex", "claude", "antigravity"];
const control = (card, action) => card.body.elements.flatMap(e => e.columns || [])
  .flatMap(c => c.elements).map(b => b.behaviors?.[0]?.value).find(v => v?.action === action)?.arg;

function fixture(t, engine, idle) {
  let serial = 0;
  const runs = new Set(), cards = new Map(), requests = [], sessions = new Map(), notices = [], activeCodexJobs = new Map();
  const askSide = async (session, req) => {
    const gate = Promise.withResolvers();
    requests.push({ ...req, session, gate });
    req.signal.addEventListener("abort", () => gate.reject(new Error("stop")), { once: true });
    return gate.promise;
  };
  const send = async (chat, text) => notices.push({ chat, text });
  const runtime = {
    CONFIG: { engine, features: { cardButtons: true }, codexIdleTimeoutMs: idle },
    activeCodexJobs, isOwnerDm: (_, event) => event.sender_id === owner.sender_id && event.chat_type === "p2p",
    recordChatScope: () => ({}),
    getSession(chat) {
      if (!sessions.has(chat)) sessions.set(chat, { id: "sess_" + chat, engine, messages: [{ role: "user", content: "seed" }] });
      return sessions.get(chat);
    },
    effectiveSessionSettings: () => ({ model: "fixture", provider: "test" }),
    sendText: send, sendMarkdown: send, askSide, claudeBridge: { askSide }, antigravityBridge: { askSide },
    userTextFromContent: s => s,
    recordActiveRunSafely(run) { assert.ok(!runs.has(run.messageId)); runs.add(run.messageId); return true; },
    clearActiveRunSafely(id) { assert.ok(runs.delete(id)); },
    async larkJsonWithData(args, data) {
      const message_id = args[1] === "POST" ? "om_try_" + (++serial) : args[2].split("/").pop();
      const card = JSON.parse(data.content);
      assert.ok(Buffer.byteLength(data.content) <= 28000);
      cards.set(message_id, card);
      return { code: 0, data: { message_id } };
    },
  };
  mockPlanRunner(runtime);
  const tasks = createTaskInteractions(runtime);
  t.after(() => tasks.dispose());
  function sendMessage(text, extra = {}) {
    const event = { ...owner, message_id: "om_input_" + (++serial), message_type: "text", content: text, ...extra };
    const command = parseCommand(text, { engine });
    const take = tasks.takeChatInput(event, command);
    if (take) return take();
    assert.ok(command, "a card reply escaped to ordinary chat");
    return tasks.handleCommand(event, command, {});
  }
  function click(action, arg, extra = {}) {
    return tasks.handleCard({ action, arg, eventId: "evt_" + (++serial), chatId: owner.chat_id, chatType: "p2p",
      operatorOpenId: owner.sender_id, cardMessageId: "om_card", ...extra });
  }
  return { runtime, tasks, runs, requests, sessions, cards, notices, click, sendMessage };
}

for (const engine of engines) {
  test("H86-01 " + engine + " concurrent sibling questions, plan, recap and four other chats stay independent", async t => {
    const f = fixture(t, engine);
    const jobs = Array.from({ length: 8 }, (_, i) => f.sendMessage((i % 2 ? "/btw " : "/side ") + "question-" + i));
    jobs.push(f.sendMessage("/plan separate"), f.sendMessage("/recap"));
    for (let i = 0; i < 4; ++i) jobs.push(f.sendMessage("/btw other-" + i, { chat_id: "oc_other_" + i }));
    await tick();
    assert.equal(f.requests.length, 14);
    assert.equal(f.runs.size, 14);
    assert.equal(f.cards.size, 14);
    assert.equal(f.notices.length, 0);
    const waiting = [...f.cards.entries()];
    const firstId = control(waiting[0][1], "cancel_side");
    const lastId = control(waiting[7][1], "cancel_side");
    assert.ok(firstId && firstId !== lastId);
    await f.click("cancel_side", firstId, { chatId: "oc_other_1" });
    await f.click("cancel_side", firstId, { operatorOpenId: "ou_stranger" });
    await f.sendMessage("/btw cancel");
    assert.equal(f.requests.filter(x => x.signal.aborted).length, 0);
    await f.click("cancel_side", firstId);
    await jobs[0];
    assert.equal(f.runs.size, 13);
    assert.equal(f.requests.filter(x => x.signal.aborted).length, 1);
    assert.ok(f.runs.has("side_" + lastId));
    await f.click("cancel_side", firstId);
    await f.sendMessage("/plan another");
    assert.equal(f.requests.length, 14);
    // Finish siblings in reverse order. Confirming any one does not touch peers.
    for (const req of [...f.requests].reverse()) {
      if (!req.signal.aborted) req.gate.resolve("result-" + (req.prompt.match(/question-\d+/)?.[0] || req.kind));
    }
    await Promise.all(jobs);
    assert.equal(f.runs.size, 0);
    const answer = f.cards.get(waiting[7][0]);
    assert.match(JSON.stringify(answer), /result-question-7/);
    assert.equal(control(answer, "follow_btw"), lastId);
    await f.click("follow_btw", lastId);
    const follow = f.sendMessage("continue-7");
    await tick();
    assert.equal(f.requests.at(-1).prompt, "continue-7");
    const { sideContext } = f.requests.at(-1);
    assert.match(sideContext, /result-question-7/);
    assert.equal(JSON.parse(sideContext).previousSideExchanges.length, 1);
    assert.doesNotMatch(sideContext, /result-question-[0-6]|other-\d/);
    f.requests.at(-1).gate.resolve("done");
    await follow;
    assert.equal(f.runs.size, 0);
  });

  test("H86-02 " + engine + " activity extends idle expiry; UI refresh alone never does", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1740000000000 });
    const f = fixture(t, engine, 120000);
    const q = f.sendMessage("/btw long"), p = f.sendMessage("/plan sustained");
    await tick();
    for (let n = 0; n < 12; n++) {
      t.mock.timers.tick(60000);
      await tick();
      for (const req of f.requests) req.onProgress("generating");
    }
    assert.equal(f.runs.size, 2);
    assert.ok(f.requests.every(r => !r.signal.aborted));
    f.requests.find(r => r.kind === "btw").gate.resolve("answer");
    await q;
    f.requests.find(r => r.kind === "plan").onProgress("silent");
    t.mock.timers.tick(120001);
    await tick();
    await p;
    assert.match(JSON.stringify([...f.cards.values()]), /超时/);
    assert.equal(f.runs.size, 0);
    assert.equal(f.requests.length, 2);
  });

  test("H86-02 " + engine + " disabled idle timeout survives the old hard stops and disposal cancels all", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1740000000000 });
    const f = fixture(t, engine, 0);
    const work = ["/btw x", "/plan y", "/recap"].map(x => f.sendMessage(x));
    await tick();
    t.mock.timers.tick(2 * 60 * 60_000);
    await tick();
    assert.equal(f.runs.size, 3);
    f.tasks.dispose();
    await Promise.all(work);
    assert.ok(f.requests.every(r => r.signal.aborted));
    assert.equal(f.runs.size, 0);
  });
}

test("H86-03 65 independent answers cannot evict a live follow-up or leak history", async t => {
  const f = fixture(t, "codex");
  const burst = Array.from({ length: 65 }, (_, i) => f.sendMessage("/btw q-" + i + "-original"));
  await tick();
  assert.equal(f.requests.length, 65);
  for (const req of f.requests) req.gate.resolve("a-" + req.prompt.match(/q-\d+-original/)[0]);
  await Promise.all(burst);
  const first = [...f.cards.values()].find(c => JSON.stringify(c).includes("a-q-0-original"));
  let token = control(first, "follow_btw");
  for (let i = 0; i < 22; ++i) {
    await f.click("follow_btw", token);
    const work = f.sendMessage("continue-" + i);
    await tick();
    const request = f.requests.at(-1);
    assert.equal(request.prompt, "continue-" + i);
    const history = JSON.parse(request.sideContext).previousSideExchanges;
    assert.equal(history.length, i + 1);
    assert.equal(history[0].answer, "a-q-0-original");
    assert.doesNotMatch(request.sideContext, /a-q-1-original/);
    request.gate.resolve("reply-" + i);
    await work;
    token = control([...f.cards.values()].at(-1), "follow_btw");
    assert.ok(token);
  }
  assert.equal(f.runs.size, 0);
});

test("H86-04 plan prompts retain the correct slot, overflow options and long labels", async t => {
  const f = fixture(t, "codex");
  const p = f.sendMessage("/plan test");
  await tick();
  const long = "原文".repeat(120);
  const answers = f.requests[0].onQuestion(Array.from({ length: 6 }, (_, i) => ({
    id: "q" + i, question: "Which " + i, options: [{ label: long }, ...Array.from({ length: 8 }, (_, n) => ({ label: "item" + n }))],
  })));
  for (let i = 0; i < 6; i++) {
    await tick();
    assert.match(f.notices.at(-1).text, /item7/);
    assert.ok(f.notices.at(-1).text.includes(long));
    const choice = [...f.cards.values()].at(-1);
    if (i === 0) {
      const sibling = f.sendMessage("/btw independent");
      await tick();
      assert.equal(f.requests.length, 2);
      f.requests[1].gate.resolve("other answer");
      await sibling;
      await f.click("reply_choice", control(choice, "reply_choice"));
    } else await f.sendMessage("item7");
  }
  const result = await answers;
  assert.deepEqual(result.q0.answers, [long]);
  assert.deepEqual(result.q5.answers, ["item7"]);
  f.requests[0].gate.resolve("plan");
  await p;
  assert.equal(f.runs.size, 0);
});

test("H86-05 navigation still works at 401 files, without accepting invalid page numbers", () => {
  const token = "0123456789abcdef";
  const rows = Array.from({ length: 401 }, (_, i) => ({ state: "ready", id: token, file: { fileName: i + ".txt" } }));
  const page = attachmentCard(owner, token, "btw", rows, 99);
  const commands = page.body.elements.flatMap(e => e.columns || []).flatMap(c => c.elements)
    .map(b => b.behaviors?.[0]?.value).filter(v => v?.action === "file_page");
  assert.deepEqual(commands.map(c => taskArg(c.action, c.arg)), [token + ".98", token + ".100"]);
  for (const part of ["", "-1", "00", "2.1", "1a", "9007199254740992"]) assert.equal(taskArg("file_page", token + "." + part), null);
});

test("H86-05 hundreds of filenames stay out of callback payloads and under the card byte budget", () => {
  const files = Array.from({ length: 400 }, (_, i) => ({ fileName: "条目".repeat(18) + i + ".pdf", path: "PRIVATE_PATH" }));
  const body = "很长的原文".repeat(4500);
  for (const card of [confirmGoalCard(owner, "token", body, files),
    planCard(owner, { id: "id", text: body, files, fileNotice: body })]) {
    const serialized = JSON.stringify(card);
    assert.ok(Buffer.byteLength(serialized) <= 28000);
    assert.doesNotMatch(serialized, /PRIVATE_PATH/);
    assert.match(serialized, /400 份附件/);
  }
  assert.equal(files.length, 400);
});

test("H86-01 review, change explanation and side questions cannot cancel one another", async t => {
  const f = fixture(t, "codex");
  const event = { ...owner, message_id: "om_source" };
  const state = { event, session: f.runtime.getSession(owner.chat_id), terminal: "done" };
  f.tasks.prepareRun(state);
  state.captureChange("diff --git a/fixture.js b/fixture.js\n--- a/fixture.js\n+++ b/fixture.js\n@@ -1 +1 @@\n-a\n+b\n");
  f.tasks.finishRun(state);
  const instructions = "  请只检查以下换行\r\n\tsecret: 示例\n" + "段落".repeat(4000) + "  \n";
  const work = ["/review " + instructions, "/diff explain", "/btw parallel"].map(s => f.sendMessage(s));
  await tick();
  assert.deepEqual(f.requests.map(r => r.kind).sort(), ["btw", "explain", "review"]);
  assert.ok(f.requests.find(r => r.kind === "review").prompt.endsWith(instructions));
  assert.ok(!f.requests.find(r => r.kind === "explain").prompt.includes("请只检查以下换行"));
  await f.sendMessage("/btw cancel");
  for (const req of f.requests) {
    assert.equal(req.signal.aborted, req.kind === "btw");
    if (!req.signal.aborted) req.gate.resolve(req.kind + "-ok");
  }
  await Promise.all(work);
  assert.equal(f.runs.size, 0);
});

test("H86-03 Claude inherits the native 20 exchanges and expires stale follow-up controls", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1740000000000 });
  const f = fixture(t, "claude");
  for (let i = 0; i < 22; ++i) {
    const work = f.sendMessage("/btw private-" + i + "-marker");
    await tick();
    f.requests.at(-1).gate.resolve("answer-" + i + "-marker");
    await work;
  }
  assert.equal(f.requests.at(-1).prompt, "private-21-marker");
  const { sideContext } = f.requests.at(-1);
  assert.doesNotMatch(sideContext, /private-0-marker/);
  assert.match(sideContext, /private-1-marker/);
  assert.deepEqual(JSON.parse(sideContext).previousSideExchanges, Array.from({length: 20}, (_, i) =>
    ({ question: "private-" + (i + 1) + "-marker", answer: "answer-" + (i + 1) + "-marker" })));
  const last = control([...f.cards.values()].at(-1), "follow_btw");
  t.mock.timers.tick(1800001);
  await f.click("follow_btw", last);
  assert.match(f.notices.at(-1).text, /过期/);
  assert.equal(f.requests.length, 22);
});

test("H86-04 a late plan question cannot steal an open sibling form, even with timeouts disabled", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1740000000000 });
  const f = fixture(t, "codex", 0);
  const plan = f.sendMessage("/plan awaiting");
  await tick();
  await f.click("ask_btw");
  const choice = f.requests[0].onQuestion([{ id: "p", question: "plan choice?", options: [{ label: "X" }] }]);
  const expired = assert.rejects(choice, /cancelled/);
  await tick();
  const q = f.sendMessage("my side question");
  await tick();
  assert.equal(f.requests.at(-1).kind, "btw");
  assert.match(f.requests.at(-1).prompt, /my side question/);
  t.mock.timers.tick(600001);
  await tick();
  await expired;
  assert.equal(f.requests[0].signal.aborted, true);
  assert.equal(f.requests[1].signal.aborted, false);
  f.requests[1].gate.resolve("ok");
  await Promise.all([q, plan]);
  assert.equal(f.runs.size, 0);
});
