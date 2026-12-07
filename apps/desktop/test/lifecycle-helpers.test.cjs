const assert = require("node:assert/strict");
const test = require("node:test");
const {
  bootstrapAutoStartBots,
  formatActiveQuitDetail,
  planDesktopQuit,
  runBoundedPool,
  stopAllManagedBotsOnQuit,
} = require("../src/main/services/lifecycle-helpers.cjs");

test("planDesktopQuit summarizes online bots and active runs accurately", () => {
  const plan = planDesktopQuit([
    { name: "bot-1", label: "助手 1", online: true, activeRunCount: 0 },
    { name: "bot-2", label: "助手 2", online: true, activeRunCount: 2 },
    { name: "bot-3", label: "助手 3", online: false, activeRunCount: 1 },
    { name: "bot-4", online: true, activeRunCount: 1 },
  ]);
  assert.deepEqual(plan.onlineNames, ["bot-1", "bot-2", "bot-4"]);
  assert.equal(plan.hasActiveRuns, true);
  assert.equal(plan.activeRunTotal, 3);
  assert.deepEqual(plan.activeBots, [
    { name: "bot-2", label: "助手 2", activeRunCount: 2 },
    { name: "bot-4", label: "bot-4", activeRunCount: 1 },
  ]);
  const detail = formatActiveQuitDetail(plan.activeBots);
  assert.match(detail, /助手 2 \(bot-2\)：2 个活动任务/);
  assert.match(detail, /bot-4：1 个活动任务/);
  assert.match(detail, /仅退出界面/);
});

test("bootstrapAutoStartBots starts only offline autoStart bots with bounded concurrency", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const startedOrder = [];
  const bots = [
    { name: "online-auto", autoStart: true, online: true },
    { name: "manual-off", autoStart: false, online: false },
    ...Array.from({ length: 10 }, (_, idx) => ({
      name: `bot-${idx + 1}`,
      autoStart: true,
      online: false,
    })),
  ];

  const result = await bootstrapAutoStartBots({
    inspectBots: async () => bots,
    concurrency: 4,
    startBot: async (name) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;
      if (name === "bot-3") throw new Error("mock start failure");
      startedOrder.push(name);
    },
  });

  assert.equal(result.total, 10);
  assert.equal(result.started.length, 9);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].name, "bot-3");
  assert.ok(maxInFlight <= 4 && maxInFlight >= 2, `expected bounded concurrency 2..4, got ${maxInFlight}`);
  assert.equal(startedOrder.includes("online-auto"), false);
  assert.equal(startedOrder.includes("manual-off"), false);
});

test("bootstrapAutoStartBots stops launching remaining bots once shouldAbort flips true", async () => {
  let aborted = false;
  const result = await bootstrapAutoStartBots({
    inspectBots: async () => [
      { name: "a", autoStart: true, online: false },
      { name: "b", autoStart: true, online: false },
      { name: "c", autoStart: true, online: false },
    ],
    concurrency: 1,
    shouldAbort: () => aborted,
    startBot: async (name) => {
      if (name === "a") aborted = true;
    },
  });
  assert.deepEqual(result.started, ["a"]);
  assert.deepEqual(result.skipped, ["b", "c"]);
});

test("stopAllManagedBotsOnQuit stops all online bots concurrently without mutating autoStart", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const calls = [];
  const bots = [
    { name: "offline-bot", online: false, autoStart: true },
    ...Array.from({ length: 8 }, (_, idx) => ({
      name: `live-${idx + 1}`,
      online: true,
      autoStart: true,
    })),
  ];

  const result = await stopAllManagedBotsOnQuit({
    inspectBots: async () => bots,
    force: true,
    concurrency: 4,
    stopBot: async (name, opts) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;
      calls.push({ name, force: opts.force });
      if (name === "live-2") throw new Error("already exited");
    },
  });

  assert.equal(result.total, 8);
  assert.equal(result.stopped.length, 7);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].name, "live-2");
  assert.ok(maxInFlight <= 4 && maxInFlight >= 2);
  assert.equal(calls.every((entry) => entry.force === true), true);
  assert.equal(bots.every((bot) => bot.autoStart === true), true);
});

test("runBoundedPool collects per-item errors without rejecting the pool", async () => {
  const settled = await runBoundedPool([1, 2, 3], 2, async (item) => {
    if (item === 2) throw new Error("boom");
    return item * 10;
  });
  assert.deepEqual(settled, [
    { item: 1, ok: true, value: 10 },
    { item: 2, ok: false, error: "boom" },
    { item: 3, ok: true, value: 30 },
  ]);
});
