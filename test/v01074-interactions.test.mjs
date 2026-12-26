import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { createCardActionHandler, parseRunButtonAction } from "../src/feishu/card-actions.mjs";
import { mockPlanRunner } from "./fixtures/plan-runner.mjs";
import { createTaskInteractions } from "../src/commands/task-interactions.mjs";
import { createCommandRouter } from "../src/commands/router.mjs";
import { createChangeCollector, parseChanges, gitChanges, changeText } from "../src/commands/changes.mjs";
import { usageText, sessionStamp } from "../src/commands/task-context.mjs";
import { parseCommand, needsEngineQueue, LEVEL_A_COMMANDS } from "../src/commands/parser.mjs";
import { runCardButtonElements } from "../src/feishu/cards/run-card-buttons.mjs";
import { buildQuickActionsCard } from "../src/feishu/cards/action-cards.mjs";
import { changeCard, taskForm } from "../src/feishu/cards/task-controls.mjs";
import { buildSyntheticEvent } from "../src/runtime/synthetic-events.mjs";
import { askCodexSide } from "../src/codex/side-turn.mjs";
import { claudeArguments } from "../src/claude/cli-client.mjs";

const base = { chat_id: "oc_example", sender_id: "ou_owner", chat_type: "p2p", message_id: "om_1" };
const cid = base.chat_id;
const engines = ["codex", "claude", "antigravity"];
const patch = (name, body = "-old\n+new\n") =>
  `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -2 +2 @@\n${body}`;
const rows = elements => elements.filter(el => el.tag === "column_set").map(row => row.columns.map(c => c.elements[0]));
const labels = elements => rows(elements).map(row => row.map(b => b.text.content));
const button = (elements, label) => rows(elements).flat().find(b => b.text.content === label);
const input = fixture => fixture.cards.at(-1).body.elements.find(e => e.tag === "form").elements.at(-1);
const submit = (name, extra = {}) => ({ message_id: "om_card", event_id: randomUUID(), chat_id: cid,
  operator_id: base.sender_id, action_tag: "button", action_name: name, ...extra });
function fixture(t, engine = "codex") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feibridge-commands-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = {
    id: "dedec011", engine, title: "父会话", messages: [{ at: 5, role: "user", content: "讨论论文" }],
    [engine === "codex" ? "codexThreadId" : engine + "SessionId"]: randomUUID(),
    codexThreadLineage: [{ threadId: "never-inherit" }], initialGoal: "原始问题",
  };
  let tick = 1000000;
  const f = { source, session: source, output: [], cards: [], queued: [], deliveries: [], jobs: new Map(), questions: [],
    settings: { provider: "openai", model: "model-a", reasoning: "high" },
    advance: ms => { tick += ms; }, service: async () => "建议先列提纲，再动笔。", backlog: 0 };
  const answer = async (chat, text) => { assert.equal(chat, cid); f.output.push(text); };
  const side = async (s, req) => { f.questions.push(req); return f.service(req); };
  const rt = f.rt = {
    CONFIG: { engine, workspace: dir, stateDir: dir, features: { cardButtons: true } },
    activeCodexJobs: f.jobs, eventDispatcher: { countForChat: () => f.backlog },
    recordChatScope: () => ({}), getSession: () => f.session,
    resetSession: (chat, title) => (f.session = { id: "bada5501", title, engine, messages: [] }),
    saveSessions: () => {}, sendText: answer, sendMarkdown: answer,
    isOwnerDm: (chat, ev) => chat === cid && ev?.sender_id === base.sender_id && ev.chat_type === "p2p",
    effectiveSessionSettings: () => f.settings,
    askSide: side, claudeBridge: { askSide: side, handleCommand: () => false },
    antigravityBridge: { askSide: side, handleCommand: () => false, forkSession: async () => ({ antigravitySessionId: randomUUID() }) },
    forkCodexSession: async () => ({ codexThreadId: randomUUID() }),
    larkJsonWithData: async (_, data) => {
      assert.equal(data.receive_id, cid);
      assert.ok(Buffer.byteLength(data.content) <= 28000);
      f.cards.push(JSON.parse(data.content));
      return { code: 0 };
    },
    log() {},
  };
  mockPlanRunner(rt);
  const tasks = f.tasks = createTaskInteractions(rt, {
    now: () => tick,
    enqueueSynthetic: options => f.queued.push(buildSyntheticEvent(options)),
    sendAnchor: async () => ({ messageId: "om_anchor", chatId: cid }),
    deliver: async (tool, data, ctx) => {
      assert.equal(tool, "send_file");
      assert.equal(ctx.chatId, cid);
      f.deliveries.push(fs.readFileSync(data.file_path, "utf8"));
    },
  });
  t.after(() => tasks.dispose());
  rt.interactionFeatures = { tasks };
  const router = createCommandRouter(rt);
  const handler = createCardActionHandler({ isOwner: ({openId}) => openId === base.sender_id,
    handleTaskAction: tasks.handleCard, now: () => tick });
  f.cmd = (text, event = {}) => router.handleCommand({ ...base, ...event }, parseCommand(text, { engine }));
  f.click = (btn, extra) => handler(submit("", { action_value: JSON.stringify(btn.behaviors[0].value), ...extra }));
  f.type = (btn, text, extra) => handler(submit(btn.name, { form_value: JSON.stringify({ text }), ...extra }));
  f.start = () => {
    const state = { terminal: "running", event: { ...base }, session: f.session };
    tasks.prepareRun(state);
    return state;
  };
  f.grid = s => runCardButtonElements(s, rt.CONFIG);
  return f;
}

for (const engine of engines) {
  test(engine + " · integrated controls, native pass-through and dynamic phone layout", async t => {
    const f = fixture(t, engine);
    for (const cmd of ["/plan", "/btw", "/side", "/fork", "/branch", "/resume", "/recap", "/diff", "/review", "/usage", "/actions"]) {
      assert.equal(parseCommand(cmd, { engine }).name, cmd);
    }
    assert.equal(parseCommand("/custom-skill 123", { engine }), null);
    assert.equal(parseCommand("/btw  a\n   b", { engine }).rest, " a\n   b");
    assert.ok(LEVEL_A_COMMANDS.has("/btw"));
    assert.equal(needsEngineQueue(engine, { name: "/compact" }), engine !== "antigravity");
    const state = f.start();
    assert.deepEqual(labels(f.grid(state)), [["补充要求", "临时插问", "停止"]]);
    f.backlog = 1;
    assert.deepEqual(labels(f.grid(state))[1], ["查看队列", "只清队列", "停并清空"]);
    state.terminal = "done";
    const grid = f.grid(state);
    assert.deepEqual(labels(grid)[2], ["状态额度", "先做计划", "更多操作"]);
    assert.equal(grid.length, 3);
    const extra = buildQuickActionsCard({ chatId: cid, chatType: "p2p", sessionId: f.source.id, engine }).body.elements;
    assert.ok(button(extra, "持续执行"));
    assert.equal(Boolean(parseCommand("/goal test", { engine })), engine === "codex");
    for (const row of [...grid, ...extra].filter(e => e.tag === "column_set")) {
      assert.ok(row.columns.length <= 3);
      for (const col of row.columns) {
        assert.equal(col.weight, 1);
        assert.ok(col.elements[0].text.content.length <= 4);
      }
    }
    state.terminal = "error"; state.retryable = true;
    assert.equal(labels(f.grid(state))[0][0], "重试");
  });

  test(engine + " · BTW is independent and steer form can only target the original live job", async t => {
    const f = fixture(t, engine);
    f.jobs.set(cid, { messageId: base.message_id });
    const grid = f.grid(f.start());
    const original = JSON.stringify(f.source);
    await f.click(button(grid, "临时插问"));
    const ask = input(f);
    assert.equal(ask.form_action_type, "submit");
    assert.equal(ask.behaviors, undefined);
    await f.type(ask, "什么叫消融实验？");
    assert.equal(f.questions[0].kind, "btw");
    assert.match(f.questions[0].prompt, /消融实验/);
    assert.equal(f.queued.length, 0);
    assert.equal(JSON.stringify(f.source), original);
    assert.match(f.output.at(-1), /临时插问/);
    await f.click(button(grid, "补充要求"));
    await f.type(input(f), "保留参考文献");
    assert.equal(f.queued.length, 1);
    assert.equal(f.queued[0].targetRunMessageId, base.message_id);
    assert.equal(JSON.parse(f.queued[0].content).text, "/steer 保留参考文献");
    f.advance(3500);
    await f.click(button(grid, "补充要求"));
    f.jobs.set(cid, { messageId: "om_next" });
    await f.type(input(f), "不要转交");
    assert.equal(f.queued.length, 1);
    assert.match(f.output.at(-1), /过期/);
  });

  test(engine + " · plan / adjust / confirm once, including session recheck at queued execution", async t => {
    const f = fixture(t, engine);
    const state = f.start();
    state.terminal = "done";
    await f.click(button(f.grid(state), "先做计划"));
    await f.type(input(f), "为课题做一份报告");
    const first = f.cards.at(-1);
    assert.deepEqual(labels(first.body.elements), [["确认执行", "调整方案", "取消计划"]]);
    assert.equal(f.queued.length, 0);
    await f.click(button(first.body.elements, "调整方案"));
    await f.type(input(f), "限制六页");
    assert.match(f.questions.at(-1).prompt, /限制六页/);
    const last = f.cards.at(-1);
    await f.click(button(first.body.elements, "确认执行"));
    assert.equal(f.queued.length, 0);
    const ok = button(last.body.elements, "确认执行");
    await Promise.all([f.click(ok), f.click(ok)]);
    assert.equal(f.queued.length, 1);
    assert.ok(f.tasks.matches(f.queued[0], f.session));
    f.settings.provider = "other";
    assert.equal(f.tasks.matches(f.queued[0], f.session), false);
    assert.equal(JSON.parse(f.queued[0].content).text, "确认执行");
    assert.equal(f.questions[0].prompt, "为课题做一份报告");
  });

  test(engine + " H84-09 repeated plan edits and confirmation keep every literal user block in order", async t => {
    const f = fixture(t, engine);
    const inputs = ["original", "revision-1", "revision-2"].map(id =>
      " \t@" + id + "  token: example\r\n\n" + "    🧩\t# code\n".repeat(750) + id + "\t \r\n");
    await f.cmd("/plan " + inputs[0]);
    for (const value of inputs.slice(1)) {
      await f.click(button(f.cards.at(-1).body.elements, "调整方案"));
      await f.type(input(f), value);
      f.advance(3500);
    }
    assert.equal(f.queued.length, 0);
    const last = f.questions.at(-1);
    await f.click(button(f.cards.at(-1).body.elements, "确认执行"));
    assert.equal(f.queued.length, 1);
    assert.deepEqual(f.questions.map(q => q.prompt), inputs);
    assert.equal(last.inheritedPrompt, undefined);
    assert.equal(JSON.parse(f.queued[0].content).text, "确认执行");
  });

  test(engine + " · fork keeps files shared without copying parent delete targets or the goal", async t => {
    const f = fixture(t, engine);
    await f.cmd("/fork 科普版");
    assert.notEqual(f.session.id, f.source.id);
    assert.equal(f.session.initialGoal, undefined);
    assert.equal(f.session.codexThreadLineage, undefined);
    assert.equal(f.session.title, "科普版");
    assert.notEqual(f.session.messages, f.source.messages);
    if (engine === "claude") {
      assert.equal(f.session.claudeForkFrom, f.source.claudeSessionId);
      assert.equal(f.session.claudeSessionId, undefined);
    } else if (engine === "codex") assert.notEqual(f.session.codexThreadId, f.source.codexThreadId);
    else assert.notEqual(f.session.antigravitySessionId, f.source.antigravitySessionId);
    assert.match(f.output.at(-1), /\/resume dedec011/);
  });
}

for (const engine of engines) {
  test(engine + " H84-14 oversized side answers are sent once with a usable follow-up and intact context", async t => {
    const f = fixture(t, engine);
    const question = "  @前文 \n   token: " + "技术说明".repeat(3200) + "\r\n  ";
    const answer = "RESULT_BEGIN\n" + "内容🧩\n\t".repeat(4800) + "RESULT_END";
    f.service = async () => answer;
    await f.cmd("/btw " + question);
    assert.deepEqual(f.output, [answer]);
    const card = f.cards.at(-1);
    assert.ok(Buffer.byteLength(JSON.stringify(card)) <= 28000);
    await f.click(button(card.body.elements, "继续插问"));
    f.service = async () => "OK";
    await f.type(input(f), "接着说");
    assert.equal(f.questions.length, 2);
    const next = f.questions[1];
    assert.equal(next.prompt, "接着说");
    assert.equal(next.sideInput, next.prompt);
    assert.deepEqual(JSON.parse(next.sideContext), { previousSideExchanges: [{ question, answer }] });
  });
}

test("H84-09 huge plans keep actionable previews, full inspection and the exact confirmed text", async t => {
  const f = fixture(t);
  const request = "\t@name\r\n    token: " + "example".repeat(5000) + "\n  ";
  const plan = "PLAN_BEGIN\n" + '中文🧩\n\t"\\'.repeat(10000) + "PLAN_END";
  f.service = async () => plan;
  await f.cmd("/plan " + request);
  const card = f.cards.at(-1);
  assert.ok(Buffer.byteLength(JSON.stringify(card)) <= 28000);
  assert.match(JSON.stringify(card), /\/plan full/);
  await f.cmd("/plan full");
  assert.ok(f.output.at(-1).includes(plan));
  assert.equal(f.queued.length, 0);
  await f.click(button(card.body.elements, "确认执行"));
  const text = JSON.parse(f.queued[0].content).text;
  assert.equal(f.questions[0].prompt, request);
  assert.equal(text, "确认执行");
});

test("H84-10 a native length rejection offers a one-shot private send, preserving literal slash text", async t => {
  const f = fixture(t);
  const objective = "/delete 1\n" + "🧩".repeat(4500) + "\n    token: 示例\t  ";
  const state = { event: { ...base }, session: f.session, goalMode: true, submittedObjective: objective,
    terminal: "error", failure: { kind: "goal_limit" } };
  f.tasks.prepareRun(state);
  const view = f.grid(state);
  assert.ok(!JSON.stringify(view).includes("token: 示例"));
  assert.equal(f.queued.length, 0);
  const submit = button(view, "单次发送");
  assert.ok(submit);
  await f.click(submit, { operator_id: "ou_other" });
  assert.equal(f.queued.length, 0);
  await f.click(submit);
  assert.equal(f.queued.length, 1);
  assert.equal(f.queued[0].literalPrompt, true);
  assert.equal(JSON.parse(f.queued[0].content).text, objective);
  f.advance(60000);
  await f.click(submit);
  assert.equal(f.queued.length, 1);
});

test("H84-11 explicit model refusal never becomes an executable plan or a Bridge content rejection", async t => {
  for (const engine of engines) {
    const f = fixture(t, engine);
    f.service = async ({ onInputStage }) => { onInputStage("refused"); return "model-response-marker"; };
    await f.cmd("/plan token: 示例");
    const display = JSON.stringify([f.output, f.cards]);
    assert.match(display, /模型明确拒绝/);
    assert.match(display, /model-response-marker/);
    assert.doesNotMatch(display, /确认执行/);
    assert.equal(f.queued.length, 0);
  }
});

test("stale plan tokens, changed history, untrusted sender, cross-chat and reset are rejected", async t => {
  const f = fixture(t);
  await f.cmd("/plan 计划");
  const plan = button(f.cards.at(-1).body.elements, "确认执行");
  await f.click(plan, { operator_id: "ou_unknown" });
  await f.click(plan, { chat_id: "oc_wrong" });
  await f.cmd("/plan confirm");
  assert.equal(f.queued.length, 0);
  f.advance(31 * 60000);
  await f.click(plan);
  assert.equal(f.queued.length, 0);
  await f.cmd("/plan 计划");
  const newer = button(f.cards.at(-1).body.elements, "确认执行");
  f.session.messages.push({ role: "user", content: "new", at: 8 });
  await f.click(newer);
  await f.cmd("/plan 计划");
  const latest = button(f.cards.at(-1).body.elements, "确认执行");
  const before = f.session.codexThreadId;
  f.session.codexThreadId = randomUUID();
  await f.click(latest);
  assert.equal(f.queued.length, 0);
  assert.notEqual(f.session.codexThreadId, before);
  await f.cmd("/plan new", { chat_type: "group" });
  assert.match(f.output.at(-1), /私聊/);
  await f.cmd("/review", { synthetic: true, synthetic_source: "doc_comment" });
  assert.match(f.output.at(-1), /私聊/);
});

test("planning choices go to that one request only, never a tool approval", async t => {
  const f = fixture(t);
  let shown;
  const ready = new Promise(r => { shown = r; });
  f.service = async ({ onQuestion }) => {
    const pending = onQuestion([{ id: "audience", question: "听众是谁？", options: [{ label: "导师" }, { label: "同学" }] }]);
    shown();
    const answer = await pending;
    assert.deepEqual(answer.audience.answers, ["同学"]);
    return "按同学视角给出提纲";
  };
  const response = f.cmd("/plan 课题汇报");
  await ready;
  const select = button(f.cards.at(-1).body.elements, "选项 2");
  await f.click(select);
  await response;
  assert.equal(f.queued.length, 0);
  assert.ok(button(f.cards.at(-1).body.elements, "确认执行"));
  f.advance(3500);
  await f.click(select);
  assert.match(f.output.at(-1), /过期/);
});

test("cancelling a side request never touches the primary run or another chat", async t => {
  const f = fixture(t);
  const main = { messageId: "om_busy" };
  f.jobs.set(cid, main);
  f.service = ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled"))));
  const waiting = f.cmd("/btw 随便问一下");
  await new Promise(r => setImmediate(r));
  const sibling = f.cmd("/btw 另一个问题");
  await new Promise(r => setImmediate(r));
  assert.equal(f.questions.length, 2);
  await f.cmd("/btw cancel");
  assert.match(f.output.at(-1), /2 条插问.*没有停止/);
  assert.ok(f.questions.every(q => !q.signal.aborted));
  const targets = [...f.output.at(-1).matchAll(/cancel ([a-f0-9]{16})/g)];
  assert.equal(targets.length, 2);
  await f.cmd("/btw cancel " + targets[0][1]);
  await waiting;
  assert.equal(f.questions[0].signal.aborted, true);
  assert.equal(f.questions[1].signal.aborted, false);
  await f.cmd("/btw cancel");
  await sibling;
  assert.equal(f.jobs.get(cid), main);
  assert.equal(f.questions.length, 2);
  assert.match(f.output.at(-1), /已取消/);
});

test("native changes are isolated, page safely, export faithfully and remove temporary patch", async t => {
  const f = fixture(t);
  const raw = patch("one.js", "-a\n+" + "中文🚀".repeat(1200) + "\n") + patch("two.md");
  const state = f.start();
  state.captureChange(raw);
  state.terminal = "done";
  f.tasks.finishRun(state);
  assert.equal(state.captureChange, undefined);
  const view = f.grid(state);
  assert.deepEqual(labels(view)[0], ["查看变化", "通俗解释", "代码审查"]);
  assert.ok(button(buildQuickActionsCard({ chatId: cid, chatType: "p2p", sessionId: state.session.id, engine: "codex", compactMenu: true }).body.elements, "新建分支"));
  await f.click(button(view, "查看变化"));
  const first = f.cards.at(-1);
  assert.ok(JSON.stringify(first).includes("```diff"));
  assert.ok(JSON.stringify(first).includes("one.js"));
  await f.click(button(first.body.elements, "下一页"));
  assert.ok(JSON.stringify(f.cards.at(-1)).includes("第 2/"));
  await f.click(button(first.body.elements, "下个文件"));
  assert.ok(JSON.stringify(f.cards.at(-1)).includes("two.md"));
  await f.click(button(first.body.elements, "下载补丁"));
  assert.deepEqual(f.deliveries, [raw]);
  assert.deepEqual(fs.readdirSync(f.rt.CONFIG.stateDir), []);
  await f.cmd("/review");
  assert.equal(f.questions.at(-1).kind, "review");
  assert.match(f.questions.at(-1).prompt, /two\.md/);
  f.advance(5000);
  f.session = { ...f.session, id: "replacement" };
  await f.click(button(first.body.elements, "下载补丁"));
  assert.equal(f.deliveries.length, 1);
  await f.cmd("/diff");
  assert.match(f.output.at(-1), /没有可用/);
  f.session = f.source;
  f.advance(31 * 60000);
  assert.equal(f.tasks.hasChanges(cid, f.session), false);
});

test("H84-06 configuration examples are visible, system key stores and binary data have explicit omissions", () => {
  const names = [".env.local", "bot.json", "auth.json", ".codex/config.toml", "settings.local.json", ".ssh/config", ".npmrc",
    "example.key", "credentials/schema.bin", "credentials/format.json", "antigravity-provider-credentials/readme.md"];
  const plain = names.map(name => patch(name, "+password = 'not-a-real-value'\n+secret: 示例字段\n")).join("");
  const config = parseChanges(plain);
  assert.deepEqual(config.files.map(file => file.name), names);
  assert.equal(changeText(config), plain);
  assert.ok(button(changeCard(base, { ...config, id: "1234567890abcdef" }, 0, 0).body.elements, "下载补丁"));
  const s = parseChanges(patch("lark-secret.bin") + patch("provider-secret.bin") + patch(".codex/auth.json") +
    patch(".ssh/id_ed25519") + patch("clean.js") + "diff --git a/a.png b/a.png\nBinary files a/a.png and b/a.png differ\n");
  assert.equal(s.hidden, 5);
  assert.equal(s.files.length, 1);
  assert.equal(s.keyFiles, 4);
  assert.equal(changeText(s), patch("clean.js"));
  const view = changeCard(base, { ...s, id: "1234567890abcdef" }, 0, 0);
  assert.match(JSON.stringify(view), /已跳过 4 项系统密钥文件.*二进制/);
  assert.equal(button(view.body.elements, "下载补丁"), undefined);
  for (const dir of ["provider-credentials", "claude-provider-credentials", "antigravity-provider-credentials", "antigravity-account-credentials"]) {
    assert.equal(parseChanges(patch(dir + "/sample.bin")).keyFiles, 1);
  }
  assert.equal(parseChanges(patch("x", "x".repeat(450000))).partial, true);
  assert.equal(parseChanges(""), null);
  assert.equal(changeCard(base, s, 1, 1), null);
  const xml = parseChanges(patch("view.md", "+```\n+<at id=all></at>\n"));
  assert.match(changeCard(base, xml, 0, 0).body.elements[3].content, /^`{4}diff/);
});

for (const engine of ["codex", "claude", "antigravity"]) {
  test(engine + " H84-05 private plan, side questions and recap keep literal technical text", async t => {
    const f = fixture(t, engine);
    const text = "secret: 示例一 token: 示例二 cookie: 示例三";
    f.source.messages.push({ role: "user", content: text });
    f.service = async () => "请核对 " + text;
    await f.cmd("/btw " + text);
    assert.match(f.questions.at(-1).prompt, /secret: 示例一 token: 示例二 cookie: 示例三/);
    assert.ok(f.output.at(-1).includes(text));
    await f.cmd("/recap");
    assert.ok(f.questions.at(-1).prompt.includes(text));
    assert.ok(f.output.at(-1).includes(text));
    await f.cmd("/plan " + text);
    assert.ok(JSON.stringify(f.cards.at(-1)).includes(text));
    assert.ok(!JSON.stringify(f.cards).includes("已隐藏可能含凭据的内容"));
    const confirm = button(f.cards.at(-1).body.elements, "确认执行");
    assert.ok(!JSON.stringify(confirm).includes(text));
    await f.click(confirm);
    assert.equal(f.questions.at(-1).prompt, text);
    assert.equal(JSON.parse(f.queued.at(-1).content).text, "确认执行");
  });
}

test("H84-06 omitted-only private diff explains the exclusion and group requests cannot retrieve the preview", async t => {
  const f = fixture(t);
  const state = f.start();
  state.captureChange(patch("lark-secret.bin", "+virtual-test-payload\n"));
  state.terminal = "done";
  f.tasks.finishRun(state);
  await f.cmd("/diff");
  assert.match(f.output.at(-1), /跳过 1 项系统密钥文件/);
  await f.cmd("/diff download", { chat_type: "group" });
  assert.equal(f.deliveries.length, 0);
  assert.doesNotMatch(JSON.stringify([f.output, f.cards]), /virtual-test-payload/);
});

test("Claude and ACP require completed successful edit evidence, and respect ACP updates without content", () => {
  const collector = createChangeCollector();
  const change = { filePath: "a.js", structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }] };
  collector.claude({ type: "tool_end", error: true, change });
  collector.acp({ toolCallId: "failed", content: [{ type: "diff", path: "never.js", oldText: "", newText: "a" }] });
  collector.acp({ toolCallId: "failed", status: "failed" });
  assert.equal(collector.finish(), null);
  collector.claude({ type: "tool_end", error: false, change });
  collector.acp({ toolCallId: "ok", content: [{ type: "diff", path: "b.js", oldText: "old", newText: "new" }] });
  collector.acp({ toolCallId: "ok", status: "completed" });
  const snapshot = collector.finish();
  assert.deepEqual(snapshot.files.map(x => x.name), ["a.js", "b.js"]);
  assert.equal(snapshot.files[1].added, 1);
  assert.match(changeText(snapshot), /-old/);
});

test("workspace Git requires explicit root, never an ancestor or external diff command", async () => {
  await assert.rejects(gitChanges(path.resolve("child"), async () => ({ stdout: process.cwd() })), /workspace-root/);
  const seen = [];
  const result = await gitChanges(process.cwd(), async (cmd, args, opts) => {
    assert.equal(cmd, "git");
    assert.equal(opts.shell, undefined);
    seen.push(args);
    return { stdout: seen.length === 1 ? process.cwd() : patch("index.js") };
  });
  assert.equal(result.files.length, 1);
  assert.ok(seen[1].includes("--no-ext-diff") && seen[1].includes("--no-textconv") && seen[1].includes("HEAD"));
  assert.match(result.source, /其他任务/);
});

test("model quota and context stay distinct; unknown balances never turn into 0", () => {
  const s = {lastContextUsage:{ usedTokens: 123, contextWindow: 456 }};
  assert.match(usageText(s, {}, "codex", { rateLimits: { primary: { usedPercent: 17 } } }), /剩余 83%/);
  assert.match(usageText(s, {}, "claude", { info: { utilization: 0.1 } }), /剩余 90%/);
  assert.match(usageText(s, {}, "antigravity", { groups: [{ buckets: [{ name: "pro", remaining_fraction: 0.66 }] }] }), /剩余 66%/);
  assert.match(usageText(s, {}, "claude", null), /123 \/ 456 tokens[\s\S]*没有返回/);
  assert.notEqual(sessionStamp(s, { model: "a" }), sessionStamp(s, { model: "b" }));
});

test("Codex passive previews are ephemeral, plan cannot enter that route, Claude forks have fresh ids", async () => {
  const calls = [];
  const cli = { request: async (method, params) => {
    calls.push({ method, params });
    return method === "thread/start" ? { thread: { id: "s" }, modelProvider: "test", model: "m" } : { turn: { id: "t" } };
  }};
  const notifications = [
    { method: "item/completed", params: { threadId: "other", item: { type: "agentMessage", text: "Do not mix" } } },
    { method: "item/completed", params: { threadId: "s", item: { type: "agentMessage", text: "visible contents" } } },
    { method: "turn/completed", params: { threadId: "s", turn: { id: "t", status: "completed" } } },
  ];
  cli.nextNotification = () => notifications.shift();
  await assert.rejects(askCodexSide(cli, { kind: "plan", model: "m", provider: "test", prompt: "Question" }), { code: "PLAN_MODE" });
  assert.equal(calls.length, 0);
  assert.equal(await askCodexSide(cli, { kind: "explain", model: "m", provider: "test", prompt: "Question" }), "visible contents");
  const start = calls[0].params;
  assert.equal(start.ephemeral, true);
  assert.equal(start.isolatedDynamicTools, true);
  assert.deepEqual([start.dynamicTools, start.environments, start.selectedCapabilityRoots], [[], [], []]);
  assert.equal(calls[1].params.collaborationMode, undefined);
  const forkFrom = randomUUID(), sessionId = randomUUID();
  const args = claudeArguments({ model: "test", forkFrom, sessionId });
  assert.ok(args.includes("--fork-session"));
  assert.equal(args[args.indexOf("--session-id") + 1], sessionId);
  assert.equal(args[args.indexOf("--resume") + 1], forkFrom);
  assert.throws(() => claudeArguments({ model: "test", sessionId: forkFrom, forkFrom }), /分支/);
});

test("malformed task action payloads cannot be smuggled into message execution", () => {
  assert.equal(parseRunButtonAction(submit("cfb_task_bad", { form_value: '{"text":"/delete 1"}' })), null);
  const input = taskForm("plan", "aaaabbbbccccdddd").body.elements.at(-1).elements.at(-1);
  assert.equal(parseRunButtonAction(submit(input.name, { form_value: '{"text":""}' })), null);
  for (const [action, arg] of [["plan_ok", "1"], ["task_input", ""], ["changes", "foo;bar"], ["branch", "../../../"], ["get_patch", "file/path"]]) {
    const value = { bridge: "codex_bridge_run", chat_id: cid, chat_type: "p2p", action, arg, run_message_id: "om_1" };
    assert.equal(parseRunButtonAction(submit("", { action_value: value })), null);
  }
});

test("H74-05 Windows accounts for reused event buses, private memory and the sampler without double counting",
  { skip: process.platform !== "win32" }, async () => {
    const { spawnSync } = await import("node:child_process");
    const doc = fs.readFileSync(new URL("../docs/audit-and-upgrade-checklist.md", import.meta.url), "utf8");
    const part = doc.slice(doc.indexOf("$childrenByParent = @{}"), doc.indexOf("function Read-SharedLines("));
    assert.ok(part.includes("$busProcs") && !/Start-Process|Remove-Item|Stop-Process/i.test(part));
    const script = `$ErrorActionPreference='Stop'
function Make-ProcessRow($name,$num,$parent,$line,$exe='local',$born=1,$sessionId=2) {
  [pscustomobject]@{Name=$name;ProcessId=$num;ParentProcessId=$parent;CommandLine=$line;ExecutablePath=$exe;CreationDate=$born;SessionId=$sessionId}
}
$allProcs = @(
  Make-ProcessRow 'node.exe' 1 0 'node codex-feishu-bridge.mjs'
  Make-ProcessRow 'lark-cli.exe' 2 1 '--profile mock event consume im.message.receive_v1'
  Make-ProcessRow 'lark-cli.exe' 3 1 '--profile mock event consume card.action.trigger'
  Make-ProcessRow 'lark-cli.exe' 4 2 'event _bus --profile mock'
  Make-ProcessRow 'lark-cli.exe' 5 111 'event _bus --profile unrelated'
  Make-ProcessRow 'conhost.exe' 6 4 'console'
  Make-ProcessRow 'codex.exe' 7 1 'app-server'
  Make-ProcessRow 'node.exe' 8 0 'node codex-feishu-bridge.mjs'
  Make-ProcessRow 'lark-cli.exe' 9 8 '--profile "second bot" event consume im.message.receive_v1'
  Make-ProcessRow 'lark-cli.exe' 10 8 '--profile="second bot" event consume card.action.trigger'
  Make-ProcessRow 'lark-cli.exe' 11 111 'event _bus --profile "second bot" --domain example' 'LOCAL'
  Make-ProcessRow 'conhost.exe' 12 11 'console'
  Make-ProcessRow 'lark-cli.exe' 13 111 'event _bus --profile "second bot"' 'other'
  Make-ProcessRow 'lark-cli.exe' 14 111 'event _bus --profile mock-more'
  Make-ProcessRow 'lark-cli.exe' 15 111 'event _bus'
  Make-ProcessRow 'powershell.exe' $PID 7 'measure'
  Make-ProcessRow 'conhost.exe' 16 $PID 'sampler child'
  Make-ProcessRow 'lark-cli.exe' 17 111 'event _bus --profile mock' 'local' 1 3
  Make-ProcessRow 'other.exe' 18 0 'unrelated'
  Make-ProcessRow 'lark-cli.exe' 19 18 'event _bus --profile mock'
  Make-ProcessRow 'other.exe' 111 0 'PID reused after the bus started' 'other' 2
  Make-ProcessRow 'node.exe' 20 0 'node codex-feishu-bridge.mjs'
  Make-ProcessRow 'lark-cli.exe' 21 20 '--profile shared event consume primary'
  Make-ProcessRow 'node.exe' 22 0 'node codex-feishu-bridge.mjs'
  Make-ProcessRow 'lark-cli.exe' 23 22 '--profile shared event consume primary'
  Make-ProcessRow 'lark-cli.exe' 24 222 'event _bus --profile shared'
)
${part}
if (($larkProcs.ProcessId -join ',') -ne '2,3,9,10,21,23,4,11' -or ($conProcs.ProcessId -join ',') -ne '6,12' -or ($engProcs.ProcessId -join ',') -ne '7') {throw 'process-count mismatch'}
if ($reusedBusCount -ne 1 -or $larkMaxPerBot -ne 3) {throw 'wrong process attribution'}
$privateByPid = @{ 2 = 1MB; 3 = 512KB }
if ((Get-PrivateWorkingSetMiB @($larkProcs[0],$larkProcs[1])) -ne 1.5) {throw 'private working set unit mismatch'}
if ($null -ne (Get-PrivateWorkingSetMiB $larkProcs)) {throw 'missing counters counted as zero'}
if ((Get-PrivateWorkingSetMiB @()) -ne 0) {throw 'empty group mismatch'}`;
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script,"utf16le").toString("base64")],
      { windowsHide: true, timeout: 15000, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  });

test("H74-01 replacement plan is invalidated by cancel, and a consumed text form cannot be replayed", async t => {
  const f = fixture(t);
  await f.cmd("/plan");
  const btn = input(f);
  await f.type(btn, "第一版");
  const c = f.cards.at(-1).body.elements;
  await f.click(button(c, "取消计划"));
  await f.click(button(c, "确认执行"));
  f.advance(5000);
  await f.type(btn, "不能再提交");
  assert.equal(f.questions.length, 1);
  assert.equal(f.queued.length, 0);
});

test("H74-02 a native question can collect a choice without granting tools or starting another plan turn", async t => {
  for (const engine of engines) {
    const f = fixture(t, engine);
    let count = 0;
    f.service = async ({ prompt, inheritedPrompt, onQuestion }) => {
      count++;
      assert.equal(inheritedPrompt, undefined);
      assert.equal(prompt, "论文汇报");
      const response = await onQuestion([{ id: "length", question: "准备几页？",
        options: [{ label: "十页" }, { label: "六页" }] }]);
      assert.deepEqual(response.length, { answers: ["六页"] });
      return "汇报共六页。";
    };
    const p = f.cmd("/plan 论文汇报");
    await new Promise(resolve => setImmediate(resolve));
    await f.click(button(f.cards.at(-1).body.elements, "选项 2"));
    await p;
    assert.equal(count, 1);
    assert.equal(f.queued.length, 0);
    await f.click(button(f.cards.at(-1).body.elements, "确认执行"));
    assert.equal(f.queued.length, 1);
    assert.equal(JSON.parse(f.queued[0].content).text, "确认执行");
  }
});

test("H74-03 native request is isolated, card updates use the known message, and errors fall back to a new card", async t => {
  const f = fixture(t);
  const calls = [];
  let rejected = false;
  f.rt.larkJsonWithData = async (args, body) => {
    const card = JSON.parse(body.content);
    calls.push([args[1], args[2], card.header.title.content]);
    if (args[1] === "PATCH" && !rejected) {
      rejected = true;
      throw new Error("offline");
    }
    return { code: 0, data: { message_id: "om_verified" } };
  };
  await f.cmd("/plan 计划");
  assert.deepEqual(calls.slice(0, 3).map(x => x[0]), ["POST", "PATCH", "POST"]);
  assert.ok(calls.filter(c => c[0] === "PATCH").every(c => c[1].endsWith("/om_verified")));
  await f.cmd("/btw 示例");
  assert.deepEqual(calls.slice(-2).map(x => x[0]), ["POST", "PATCH"]);
  assert.equal(f.queued.length, 0);
});

test("H74-04 file selector stays bound to one snapshot and multiple goal turns retain only the latest per turn", async t => {
  const f = fixture(t);
  const state = f.start();
  state.goalMode = true;
  state.captureChange(patch("obsolete.js"), "t1");
  state.captureChange(patch("first.js"), "t1");
  state.captureChange(patch("second.js"), "t2");
  state.terminal = "done";
  f.tasks.finishRun(state);
  await f.cmd("/diff");
  const select = f.cards.at(-1).body.elements.find(el => el.tag === "select_static");
  assert.equal(select.options.length, 2);
  assert.ok(!JSON.stringify(select).includes("obsolete"));
  const ev = submit("", { action_tag: "select_static", action_value: select.behaviors[0].value, option: select.options[1].value });
  const parsed = parseRunButtonAction(ev);
  assert.equal(parsed.arg, ev.option);
  assert.equal(parseRunButtonAction({ ...ev, option: "0000000000000000.1.0" }), null);
  await f.tasks.handleCard(parsed);
  assert.ok(JSON.stringify(f.cards.at(-1)).includes("second.js"));
});

test("More is a short 3x3 menu; full panel and native goal submission remain reachable", async t => {
  for (const engine of engines) {
    const f = fixture(t, engine);
    const opts = { chatId:cid, chatType:"p2p", engine, sessionId:f.source.id };
    const grid = buildQuickActionsCard({ ...opts, compactMenu:true }).body.elements;
    assert.deepEqual(rows(grid).map(x => x.length), [3, 3, 3]);
    assert.ok(button(buildQuickActionsCard(opts).body.elements,"清空重置"));
    await f.click(button(grid, "持续执行"));
    const goal = "  \t核对示例字段\r\n  secret: 配置说明\n  token: 计数示例\n  cookie: 字段说明\n    ";
    await f.type(input(f), goal);
    assert.equal(f.queued.length, 0);
    assert.equal(f.cards.at(-1).body.elements[0].text.content, goal);
    await f.click(button(f.cards.at(-1).body.elements, "开始执行"));
    const command = JSON.parse(f.queued[0].content).text;
    assert.equal(command, "/goal " + goal);
    if (engine === "codex") assert.equal(parseCommand(command, { engine }).rest, goal);
    else assert.equal(parseCommand(command, { engine }), null);
    assert.ok(f.tasks.matches(f.queued[0], f.session));
  }
});
