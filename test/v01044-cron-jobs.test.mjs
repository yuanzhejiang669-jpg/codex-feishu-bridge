import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CRON_HELP, formatJobLine, handleCronCommand } from "../src/commands/cron-command.mjs";
import {
  CRON_LIMITS,
  createCronJobs,
  nextRunAfter,
  parseCronAdd,
  startCronScheduler,
} from "../src/runtime/cron-jobs.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";

const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

function nextWeekday(fromMs, weekday) {
  const d = new Date(fromMs);
  for (let i = 0; i < 8; i += 1) {
    const c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    if (c.getDay() === weekday) return c;
  }
  throw new Error("unreachable");
}

test("v0.10.44 cron: parseCronAdd accepts the documented formats", () => {
  const now = at(2026, 12, 10, 10, 0);
  assert.deepEqual(parseCronAdd("每天 09:00 总结 AI 新闻", now), {
    schedule: { kind: "daily", hour: 9, minute: 0 },
    scheduleText: "每天 09:00",
    prompt: "总结 AI 新闻",
  });
  assert.deepEqual(parseCronAdd("每日9：05 早报", now).schedule, { kind: "daily", hour: 9, minute: 5 });
  assert.deepEqual(parseCronAdd("工作日 18:30 写日报", now).schedule, { kind: "weekdays", hour: 18, minute: 30 });
  assert.deepEqual(parseCronAdd("每周一 09:00 周报", now).schedule, { kind: "weekly", weekday: 1, hour: 9, minute: 0 });
  assert.equal(parseCronAdd("每周日 10:00 复盘", now).schedule.weekday, 0);
  assert.equal(parseCronAdd("每周7 10:00 复盘", now).schedule.weekday, 0);
  assert.equal(parseCronAdd("每周一 09:00 周报", now).scheduleText, "每周一 09:00");
  assert.deepEqual(parseCronAdd("每30分钟 检查部署", now).schedule, { kind: "interval", minutes: 30 });
  assert.deepEqual(parseCronAdd("每小时 看邮件", now).schedule, { kind: "interval", minutes: 60 });
  assert.equal(parseCronAdd("每2小时 看邮件", now).scheduleText, "每 2 小时");
  assert.equal(parseCronAdd("每20160分钟 双周", now).schedule.minutes, 20160);
  assert.match(parseCronAdd("每999999999999999999999小时 日期溢出", now).error, /日期范围/);
  assert.deepEqual(parseCronAdd("明天 08:30 提醒我开会", now).schedule, { kind: "once", at: at(2026, 12, 11, 8, 30) });
  assert.deepEqual(parseCronAdd("2026-12-31 20:00 跨年总结", now).schedule, { kind: "once", at: at(2026, 12, 31, 20, 0) });
  assert.equal(parseCronAdd("2026/12/31 20:00 跨年总结", now).schedule.kind, "once");
  assert.equal(parseCronAdd("每天 09:00   多行\n提示词", now).prompt, "  多行\n提示词");
  const prompt = "\t  " + "长".repeat(12001) + "\r\n  ";
  assert.equal(parseCronAdd("每天 09:00 " + prompt, now).prompt, prompt);
});

test("v0.10.44 cron: parseCronAdd rejects invalid input with a Chinese reason", () => {
  const now = at(2026, 12, 10, 10, 0);
  assert.match(parseCronAdd("每5分钟 太频繁", now).error, /最短 10 分钟/);
  assert.match(parseCronAdd("今天 08:00 已经过了", now).error, /已经过去/);
  assert.match(parseCronAdd("2026-02-30 10:00 不存在的日期", now).error, /日期无效/);
  assert.match(parseCronAdd("每天 25:00 错误时间", now).error, /时间无效/);
  assert.match(parseCronAdd("每天 09:00", now).error, /无法识别/);
  assert.match(parseCronAdd("随便写写", now).error, /无法识别/);
  assert.match(parseCronAdd("", now).error, /缺少/);
});

test("v0.10.44 cron: nextRunAfter follows local calendar rules", () => {
  const morning = at(2026, 12, 10, 8, 0);
  assert.equal(nextRunAfter({ kind: "daily", hour: 9, minute: 0 }, morning), at(2026, 12, 10, 9, 0));
  assert.equal(nextRunAfter({ kind: "daily", hour: 9, minute: 0 }, at(2026, 12, 10, 9, 0)), at(2026, 12, 11, 9, 0), "strictly after");
  const friday = nextWeekday(morning, 5);
  const fridayNoon = new Date(friday.getFullYear(), friday.getMonth(), friday.getDate(), 12, 0).getTime();
  const monday = nextWeekday(fridayNoon, 1);
  assert.equal(nextRunAfter({ kind: "weekdays", hour: 9, minute: 0 }, fridayNoon), new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 9, 0).getTime());
  assert.equal(new Date(nextRunAfter({ kind: "weekly", weekday: 3, hour: 7, minute: 15 }, morning)).getDay(), 3);
  assert.equal(nextRunAfter({ kind: "interval", minutes: 30 }, morning), morning + 30 * 60_000);
  assert.equal(nextRunAfter({ kind: "once", at: morning }, morning), null);
  assert.equal(nextRunAfter({ kind: "bogus" }, morning), null);
});

test("v0.10.44 cron: store add/list/remove/pause/resume and limits", (t) => {
  const dir = tempDir(t, "cfb-cron-store-");
  let now = at(2026, 12, 10, 8, 0);
  const jobs = createCronJobs({ file: path.join(dir, "cron-jobs.json"), now: () => now });
  const base = { chatId: "oc_a", chatType: "p2p", creatorOpenId: "ou_owner", creatorUnionId: "on_owner" };
  const job = jobs.add({ ...base, schedule: { kind: "daily", hour: 9, minute: 0 }, prompt: "早报" });
  assert.equal(job.id, 1);
  assert.equal(job.nextRunAt, at(2026, 12, 10, 9, 0));
  assert.equal(job.scheduleText, "每天 09:00");
  assert.equal(jobs.list("oc_a").length, 1);
  assert.equal(jobs.list("oc_b").length, 0);
  assert.equal(jobs.get("oc_a", 1).prompt, "早报");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "cron-jobs.json"), "utf8")).nextId, 2);

  assert.equal(jobs.remove("oc_b", 1), false, "cannot delete another chat's job");
  assert.equal(jobs.setEnabled("oc_a", 1, false).enabled, false);
  now = at(2026, 12, 10, 10, 0);
  const resumed = jobs.setEnabled("oc_a", 1, true);
  assert.equal(resumed.enabled, true);
  assert.equal(resumed.nextRunAt, at(2026, 12, 11, 9, 0), "resume recomputes from now");
  assert.equal(jobs.remove("oc_a", 1), true);
  assert.equal(jobs.list().length, 0);

  for (let i = 0; i < CRON_LIMITS.maxJobs; i += 1) jobs.add({ ...base, schedule: { kind: "interval", minutes: 60 }, prompt: `p${i}` });
  assert.throws(() => jobs.add({ ...base, schedule: { kind: "interval", minutes: 60 }, prompt: "too many" }), /上限/);
  assert.equal(jobs.list()[0].id, 2, "ids are never reused");
});

test("v0.10.44 cron: takeDue claims due jobs once, skips stale ones and finishes one-shot jobs", (t) => {
  const dir = tempDir(t, "cfb-cron-due-");
  let now = at(2026, 12, 10, 8, 0);
  const jobs = createCronJobs({ file: path.join(dir, "cron-jobs.json"), now: () => now });
  const base = { chatId: "oc_a", chatType: "p2p", creatorOpenId: "ou_owner" };
  jobs.add({ ...base, schedule: { kind: "daily", hour: 9, minute: 0 }, prompt: "daily" });
  jobs.add({ ...base, schedule: { kind: "once", at: at(2026, 12, 10, 9, 30) }, prompt: "once" });

  now = at(2026, 12, 10, 9, 0, 0) + 5_000;
  const first = jobs.takeDue();
  assert.deepEqual(first.map((job) => job.prompt), ["daily"]);
  assert.equal(first[0].scheduledAt, at(2026, 12, 10, 9, 0));
  assert.equal(jobs.takeDue().length, 0, "the same occurrence is never returned twice");
  assert.equal(jobs.get("oc_a", 1).nextRunAt, at(2026, 12, 11, 9, 0));
  assert.equal(jobs.get("oc_a", 1).runCount, 1);

  now = at(2026, 12, 10, 9, 31);
  assert.deepEqual(jobs.takeDue().map((job) => job.prompt), ["once"]);
  assert.equal(jobs.get("oc_a", 2).enabled, false);
  assert.equal(jobs.get("oc_a", 2).nextRunAt, 0);

  now = at(2026, 12, 11, 9, 0) + 7 * 60 * 60 * 1000;
  assert.equal(jobs.takeDue().length, 0, "an occurrence older than 6 hours is skipped");
  assert.match(jobs.get("oc_a", 1).lastStatus, /^missed /);
  assert.equal(jobs.get("oc_a", 1).nextRunAt, at(2026, 12, 12, 9, 0));
});

test("v0.10.44 cron: at most maxFiresPerTick jobs fire per tick", (t) => {
  const dir = tempDir(t, "cfb-cron-burst-");
  let now = at(2026, 12, 10, 8, 0);
  const jobs = createCronJobs({ file: path.join(dir, "cron-jobs.json"), now: () => now });
  for (let i = 0; i < 5; i += 1) jobs.add({ chatId: "oc_a", chatType: "p2p", creatorOpenId: "ou", schedule: { kind: "daily", hour: 9, minute: 0 }, prompt: `p${i}` });
  now = at(2026, 12, 10, 9, 1);
  assert.equal(jobs.takeDue().length, CRON_LIMITS.maxFiresPerTick);
  assert.equal(jobs.takeDue().length, 5 - CRON_LIMITS.maxFiresPerTick);
});

test("v0.10.44 cron: scheduler tick fires due jobs and records failures", async () => {
  const claimed = [{ id: 1, chatId: "oc_a", prompt: "ok" }, { id: 2, chatId: "oc_a", prompt: "boom" }];
  const results = [];
  const scheduler = startCronScheduler({
    cronJobs: { takeDue: () => claimed.splice(0), markResult: (id, status) => results.push([id, status]) },
    fire: async (job) => { if (job.prompt === "boom") throw new Error("anchor failed"); },
    tickMs: 60_000,
  });
  try {
    assert.equal(await scheduler.tick(), 1);
    assert.deepEqual(results, [[1, "fired"], [2, "failed: anchor failed"]]);
    assert.equal(await scheduler.tick(), 0);
  } finally {
    scheduler.stop();
  }
});

test("S11 claims exactly once after restart at six hours, and skips the next second", t => {
  const dir = tempDir(t, "cron-claim-");
  const due = at(2026, 12, 10, 8);
  let now = due - 60_000;
  const open = file => createCronJobs({ file: path.join(dir, file + ".json"), now: () => now });
  for (const name of ["limit", "late"]) {
    const jobs = open(name);
    for (let n = 0; n < 5; n++) jobs.add({ chatId: "oc_s11", chatType: "p2p", creatorOpenId: "ou",
      prompt: String(n), schedule: { kind: "once", at: due } });
  }
  now = due + 6 * 60 * 60 * 1000;
  const first = open("limit").takeDue();
  assert.equal(first.length, CRON_LIMITS.maxFiresPerTick);
  const second = open("limit").takeDue();
  assert.deepEqual([...first, ...second].map(job => job.prompt), ["0", "1", "2", "3", "4"]);
  assert.deepEqual(open("limit").takeDue(), []);
  now += 1000;
  assert.deepEqual(open("late").takeDue(), []);
  for (const item of open("late").list()) {
    assert.match(item.lastStatus, /^missed /);
    assert.match(formatJobLine(item), /错过/);
  }
});

test("a cron claim, dispatch and dispatch failure never imply a completed native task", async t => {
  const dir = tempDir(t, "cron-status-");
  let now = at(2026, 12, 10, 8);
  const jobs = createCronJobs({ file: path.join(dir, "jobs.json"), now: () => now });
  for (const prompt of ["success", "failure"]) jobs.add({ chatId: "oc_s11", chatType: "p2p", creatorOpenId: "ou",
    schedule: { kind: "once", at: now + 1000 }, prompt });
  now += 1000;
  const lines = [];
  const scheduler = startCronScheduler({ cronJobs: jobs, fire: async job => {
    lines.push(formatJobLine(job));
    if (job.id === 2) throw new Error("network Authorization: Bearer SYNTHETIC_VALUE");
  } });
  try { assert.equal(await scheduler.tick(), 1); }
  finally { scheduler.stop(); }
  assert.equal(lines.length, 2);
  for (const line of lines) assert.match(line, /已领取.*未确认/);
  assert.match(formatJobLine(jobs.get("oc_s11", 1)), /已派发.*任务回复/);
  assert.match(formatJobLine(jobs.get("oc_s11", 2)), /派发失败/);
  assert.doesNotMatch(JSON.stringify(jobs.list()), /SYNTHETIC_VALUE/);
  for (const job of jobs.list()) assert.doesNotMatch(formatJobLine(job), /已执行完毕/);
});

function cronHarness(t, { owner = true } = {}) {
  const dir = tempDir(t, "cfb-cron-cmd-");
  const texts = [];
  const markdowns = [];
  const fired = [];
  const cronJobs = createCronJobs({ file: path.join(dir, "cron-jobs.json") });
  const run = (rest, extra = {}) => handleCronCommand({
    event: { chat_id: "oc_a", chat_type: "p2p", message_id: "om_cmd", sender_id: "ou_owner", sender_union_id: "on_owner", ...extra },
    command: { name: "/cron", rest, text: `/cron ${rest}` },
    cronJobs,
    isOwner: async () => owner,
    fireNow: async (job) => { fired.push(job); },
    sendText: async (_chatId, text) => { texts.push(text); },
    sendMarkdown: async (_chatId, markdown) => { markdowns.push(markdown); },
  });
  return { cronJobs, texts, markdowns, fired, run };
}

test("v0.10.44 /cron command: owner-only, add/list/pause/resume/run/del", async (t) => {
  const denied = cronHarness(t, { owner: false });
  await denied.run("list");
  assert.match(denied.texts.at(-1), /只有机器人主人/);

  const h = cronHarness(t);
  await h.run("");
  assert.match(h.markdowns.at(-1), /还没有定时任务/);
  await h.run("add 每天 09:00 总结昨天的 AI 新闻");
  assert.match(h.texts.at(-1), /已创建定时任务 #1：每天 09:00/);
  assert.equal(h.cronJobs.get("oc_a", 1).creatorUnionId, "on_owner");
  await h.run("add 每天 9点 不支持的写法");
  assert.match(h.texts.at(-1), /没有创建：无法识别时间格式/);
  await h.run("list");
  assert.match(h.markdowns.at(-1), /\*\*#1\*\* 每天 09:00/);
  await h.run("pause 1");
  assert.match(h.texts.at(-1), /已暂停定时任务 #1/);
  await h.run("resume 1");
  assert.match(h.texts.at(-1), /已恢复定时任务 #1/);
  await h.run("run 1");
  assert.equal(h.fired.length, 1);
  assert.equal(h.fired[0].prompt, "总结昨天的 AI 新闻");
  assert.ok(h.fired[0].scheduledAt > 0);
  await h.run("del 9");
  assert.match(h.texts.at(-1), /没有编号为 9/);
  await h.run("del 1");
  assert.match(h.texts.at(-1), /已删除定时任务 #1/);
  await h.run("help");
  assert.equal(h.markdowns.at(-1), CRON_HELP);
  await h.run("whatever");
  assert.equal(h.markdowns.at(-1), CRON_HELP);
});

function fakeRuntime(t, { features = { cronJobs: true, cardButtons: true, docComments: true, botMenu: true }, ownerOpenId = "ou_owner" } = {}) {
  const dir = tempDir(t, "cfb-runtime-");
  const lark = [];
  const enqueued = [];
  const texts = [];
  const runtime = {
    CONFIG: { features, stateDir: dir, eventKeys: ["im.message.receive_v1"], ownerOpenId, ownerUnionId: "" },
    log: () => {},
    activeOwnerFile: () => path.join(dir, "owner.json"),
    larkClient: { resolveUserUnionId: async () => "" },
    larkJsonWithData: async (args, data) => {
      lark.push({ args, data });
      if (args.includes("/open-apis/im/v1/messages")) {
        return { code: 0, data: { message_id: `om_anchor_${lark.length}`, chat_id: data.receive_id.startsWith("oc_") ? data.receive_id : "oc_dm" } };
      }
      return { code: 0, data: {} };
    },
    sendText: async (chatId, text) => { texts.push({ chatId, text }); },
    sendMarkdown: async (chatId, text) => { texts.push({ chatId, text }); },
    eventDispatcher: { enqueue: (event) => enqueued.push(event) },
    activeRuns: { runs: {} },
    shutdownCallbacks: new Set(),
    isShuttingDown: () => false,
  };
  const controller = createInteractionFeatures(runtime);
  t.after(() => controller.dispose());
  return { runtime, controller, lark, enqueued, texts };
}

test("v0.10.44 controller: /cron run sends an anchor and enqueues a synthetic owner message", async (t) => {
  const { controller, lark, enqueued, texts } = fakeRuntime(t);
  const event = { chat_id: "oc_a", chat_type: "group", message_id: "om_cmd", sender_id: "ou_owner" };
  await controller.handleCronCommand(event, { name: "/cron", rest: "add 每2小时 检查 CI", text: "" });
  assert.match(texts.at(-1).text, /已创建定时任务 #1/);
  await controller.handleCronCommand(event, { name: "/cron", rest: "run 1", text: "" });
  assert.equal(lark.length, 1);
  assert.equal(lark[0].data.receive_id, "oc_a");
  assert.match(JSON.parse(lark[0].data.content).text, /^⏰ 定时任务 #1（每 2 小时）准备执行：检查 CI/);
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].synthetic_source, "cron");
  assert.equal(enqueued[0].chat_type, "group");
  assert.equal(enqueued[0].sender_id, "ou_owner");
  assert.equal(enqueued[0].message_id, "om_anchor_1");
  assert.deepEqual(JSON.parse(enqueued[0].content), { text: "检查 CI" });
});

test("v0.10.44 controller: disabled cron feature answers instead of silently ignoring", async (t) => {
  const { controller, texts } = fakeRuntime(t, { features: { cronJobs: false } });
  await controller.handleCronCommand({ chat_id: "oc_a", message_id: "om" }, { name: "/cron", rest: "list" });
  assert.match(texts.at(-1).text, /定时任务功能未开启/);
});

for (const engine of ["codex", "claude", "antigravity"]) {
  test(engine + " H84-15 scheduled owner files survive restart, remain scoped and never silently disappear", async t => {
    const { runtime, controller, texts, enqueued } = fakeRuntime(t);
    const root = runtime.attachmentDir = path.join(runtime.CONFIG.stateDir, "downloads");
    const dir = path.join(root, "2026-12-20", "om_add");
    fs.mkdirSync(dir, { recursive: true });
    const event = { chat_id: "oc_test", chat_type: "p2p", message_id: "om_add", sender_id: "ou_owner",
      message_type: "post", content: JSON.stringify({ file_key: "file_fake" }) };
    const session = { id: "session-1", engine };
    const settings = { provider: "default" };
    const selected = ["photo.png", "study.pdf", "clip.mp4", "sound.mp3", "table.xlsx"].map((fileName, index) => {
      const file = path.join(dir, "0" + index + "-" + fileName);
      fs.writeFileSync(file, "synthetic " + index);
      return { path: file, messageId: "om_add", fileKey: "file_fake_" + index, fileName,
        type: ["image", "file", "video", "audio", "file"][index], receivedAt: Date.now() };
    });
    Object.assign(runtime.CONFIG, { engine, larkProfile: "test_bot" });
    Object.assign(runtime, { getSession: () => session, effectiveSessionSettings: () => settings,
      isOwnerDm: (_, e) => e.sender_id === "ou_owner" && e.chat_type === "p2p",
      downloadAllAttachments: async () => selected, enrichEvent: async () => event });
    const prompt = "  \t设置\r\n    token: 测试\n ";
    const command = { name: "/cron", rest: "add 每2小时 " + prompt };
    for (const pending of [{ cleanup: () => selected }, { hasInFlightDownloads: () => true }]) {
      runtime.pendingAttachmentStore = pending;
      await controller.handleCronCommand({ ...event, message_type: "text", content: "" }, command);
      assert.equal(controller.cronJobs.list().length, 0);
      assert.match(texts.at(-1).text, /附件.*任务没有创建/);
    }
    delete runtime.pendingAttachmentStore;
    await controller.handleCronCommand({ ...event, chat_type: "group" }, command);
    assert.equal(controller.cronJobs.list().length, 0);
    await controller.handleCronCommand(event, command);
    assert.match(texts.at(-1).text, /5 份附件/);
    const stored = controller.cronJobs.get(event.chat_id, 1);
    assert.equal(stored.prompt, prompt);
    assert.equal(stored.materials.references.length, 5);
    assert.doesNotMatch(JSON.stringify(stored), /file_fake|synthetic |downloads/);
    const later = createInteractionFeatures(runtime);
    t.after(() => later.dispose());
    const execute = () => later.handleCronCommand({ ...event, message_id: "om_run" }, { name: "/cron", rest: "run 1" });
    await execute();
    assert.equal(enqueued.length, 1);
    const task = enqueued[0];
    assert.ok(later.tasks.matches(task, session));
    assert.equal(JSON.parse(task.content).text, prompt);
    assert.doesNotMatch(JSON.stringify(task), /photo\.png|downloads|file_fake/);
    assert.equal(await later.tasks.takePlanFiles({ ...task, synthetic_source: "card" }), null);
    assert.deepEqual((await later.tasks.takePlanFiles(task)).map(x => x.path), selected.map(x => x.path));
    assert.equal(await later.tasks.takePlanFiles(task), null);
    for (const fault of ["chat", "recall", "lookup", "provider", "session", "replace"]) {
      later.cronJobs.setEnabled(event.chat_id, 1, true);
      runtime.enrichEvent = async () => fault === "lookup" ? {} : { ...event,
        recalled: fault === "recall", chat_id: fault === "chat" ? "oc_elsewhere" : event.chat_id };
      settings.provider = fault === "provider" ? "other" : "default";
      session.id = fault === "session" ? "other" : "session-1";
      if (fault === "replace") fs.writeFileSync(selected[0].path, "changed");
      await execute();
      assert.match(texts.at(-1).text, /已暂停.*未提交/);
      assert.equal(later.cronJobs.get(event.chat_id, 1).enabled, false);
      assert.equal(enqueued.length, 1);
    }
    assert.ok(selected.every(x => fs.existsSync(x.path)));
  });
}
