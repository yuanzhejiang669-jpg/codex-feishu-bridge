import fs from "node:fs";
import { redactDiagnostics } from "../logging/secret-values.mjs";
import { writeJsonFileAtomicSync } from "../utils/json.mjs";

export const CRON_LIMITS = Object.freeze({
  maxJobs: 20,
  minIntervalMinutes: 10,
  maxIntervalMinutes: Math.floor(8.64e15 / 60_000), // JavaScript Date range, not a CLI policy
  catchUpMs: 6 * 60 * 60 * 1000,
  tickMs: 20_000,
  maxFiresPerTick: 3,
});

const SCHEDULE_KINDS = Object.freeze(["daily", "weekdays", "weekly", "interval", "once"]);
const WEEKDAY_BY_CHAR = Object.freeze({
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0,
  1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 0,
});
const WEEKDAY_LABEL = Object.freeze(["日", "一", "二", "三", "四", "五", "六"]);
const TIME = String.raw`(\d{1,2})[:：](\d{2})`;

function pad2(value) {
  return String(value).padStart(2, "0");
}

function parseTime(hourText, minuteText) {
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export function formatLocalTime(ms) {
  if (!ms) return "—";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())} 周${WEEKDAY_LABEL[d.getDay()]}`;
}

export function describeSchedule(schedule) {
  const hm = `${pad2(schedule?.hour)}:${pad2(schedule?.minute)}`;
  switch (schedule?.kind) {
    case "daily": return `每天 ${hm}`;
    case "weekdays": return `工作日 ${hm}`;
    case "weekly": return `每周${WEEKDAY_LABEL[schedule.weekday]} ${hm}`;
    case "interval": return schedule.minutes % 60 === 0 ? `每 ${schedule.minutes / 60} 小时` : `每 ${schedule.minutes} 分钟`;
    case "once": return `一次性 ${formatLocalTime(schedule.at)}`;
    default: return "未知计划";
  }
}

function finish(schedule, rawPrompt) {
  const prompt = String(rawPrompt ?? "");
  if (!prompt) return { error: "缺少要执行的提示词" };
  return { schedule, scheduleText: describeSchedule(schedule), prompt };
}

// Input is everything after "/cron add". Returns { schedule, scheduleText, prompt } or { error }.
export function parseCronAdd(input, nowMs = Date.now()) {
  const text = String(input ?? "").trimStart();
  if (!text) return { error: "缺少时间和提示词" };
  let m = text.match(new RegExp(String.raw`^(?:每天|每日)\s*${TIME}(?:\r\n|\s)([\s\S]+)$`));
  if (m) {
    const time = parseTime(m[1], m[2]);
    return time ? finish({ kind: "daily", ...time }, m[3]) : { error: "时间无效，请用 00:00–23:59" };
  }
  m = text.match(new RegExp(String.raw`^(?:工作日|每个工作日|每工作日)\s*${TIME}(?:\r\n|\s)([\s\S]+)$`));
  if (m) {
    const time = parseTime(m[1], m[2]);
    return time ? finish({ kind: "weekdays", ...time }, m[3]) : { error: "时间无效，请用 00:00–23:59" };
  }
  m = text.match(new RegExp(String.raw`^(?:每周|每星期|每礼拜)([一二三四五六日天1-7])\s*${TIME}(?:\r\n|\s)([\s\S]+)$`));
  if (m) {
    const time = parseTime(m[2], m[3]);
    return time ? finish({ kind: "weekly", weekday: WEEKDAY_BY_CHAR[m[1]], ...time }, m[4]) : { error: "时间无效，请用 00:00–23:59" };
  }
  m = text.match(/^每\s*(\d+)?\s*(分钟|小时)(?:\r\n|\s)([\s\S]+)$/);
  if (m) {
    const count = m[1] ? Number(m[1]) : 1;
    const minutes = m[2] === "小时" ? count * 60 : count;
    if (minutes < CRON_LIMITS.minIntervalMinutes) return { error: `间隔太短，最短 ${CRON_LIMITS.minIntervalMinutes} 分钟` };
    if (!Number.isSafeInteger(minutes) || minutes > CRON_LIMITS.maxIntervalMinutes || !Number.isFinite(new Date(nowMs + minutes * 60_000).getTime())) return { error: "间隔超出本机可表示的日期范围" };
    return finish({ kind: "interval", minutes }, m[3]);
  }
  m = text.match(new RegExp(String.raw`^(今天|明天|后天)\s*${TIME}(?:\r\n|\s)([\s\S]+)$`));
  if (m) {
    const time = parseTime(m[2], m[3]);
    if (!time) return { error: "时间无效，请用 00:00–23:59" };
    const base = new Date(nowMs);
    const dayOffset = { 今天: 0, 明天: 1, 后天: 2 }[m[1]];
    const at = new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, time.hour, time.minute, 0, 0).getTime();
    if (at <= nowMs) return { error: "这个时间已经过去了" };
    return finish({ kind: "once", at }, m[4]);
  }
  m = text.match(new RegExp(String.raw`^(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+${TIME}(?:\r\n|\s)([\s\S]+)$`));
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const time = parseTime(m[4], m[5]);
    if (!time) return { error: "时间无效，请用 00:00–23:59" };
    const date = new Date(year, month - 1, day, time.hour, time.minute, 0, 0);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return { error: "日期无效" };
    if (date.getTime() <= nowMs) return { error: "这个时间已经过去了" };
    return finish({ kind: "once", at: date.getTime() }, m[6]);
  }
  return { error: "无法识别时间格式" };
}

// Next fire time strictly after afterMs, or null when the schedule will never fire again.
export function nextRunAfter(schedule, afterMs) {
  switch (schedule?.kind) {
    case "once":
      return Number(schedule.at) > afterMs ? Number(schedule.at) : null;
    case "interval":
      return afterMs + Number(schedule.minutes) * 60_000;
    case "daily":
    case "weekdays":
    case "weekly": {
      const after = new Date(afterMs);
      for (let offset = 0; offset <= 8; offset += 1) {
        const candidate = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset, schedule.hour, schedule.minute, 0, 0);
        if (candidate.getTime() <= afterMs) continue;
        const weekday = candidate.getDay();
        if (schedule.kind === "weekdays" && (weekday === 0 || weekday === 6)) continue;
        if (schedule.kind === "weekly" && weekday !== schedule.weekday) continue;
        return candidate.getTime();
      }
      return null;
    }
    default:
      return null;
  }
}

function latestDue(schedule, first, now) {
  if (schedule.kind === "once") return first;
  if (schedule.kind === "interval") {
    const step = schedule.minutes * 60_000;
    return first + Math.floor((now - first) / step) * step;
  }
  // A calendar schedule can have at most one occurrence in the catch-up window.
  const recent = nextRunAfter(schedule, now - CRON_LIMITS.catchUpMs - 1);
  return recent && recent >= first && recent <= now ? recent : first;
}

function isValidSchedule(s) {
  if (!SCHEDULE_KINDS.includes(s?.kind)) return false;
  if (s.kind === "once") return Number.isSafeInteger(s.at) && s.at > 0;
  if (s.kind === "interval") return Number.isInteger(s.minutes)
    && s.minutes >= CRON_LIMITS.minIntervalMinutes && s.minutes <= CRON_LIMITS.maxIntervalMinutes;
  return Number.isInteger(s.hour) && Number.isInteger(s.minute) && parseTime(s.hour, s.minute)
    && (s.kind !== "weekly" || (Number.isInteger(s.weekday) && s.weekday >= 0 && s.weekday <= 6));
}

function isValidJob(job) {
  return Boolean(
    job
      && Number.isSafeInteger(job.id) && job.id > 0
      && typeof job.chatId === "string" && job.chatId
      && ["p2p", "group"].includes(job.chatType)
      && typeof job.prompt === "string" && job.prompt
      && (!Object.hasOwn(job, "materials") || (job.chatType === "p2p" && typeof job.materials?.scope === "string"
        && Array.isArray(job.materials.references) && job.materials.references.length > 0))
      && isValidSchedule(job.schedule) && typeof job.enabled === "boolean"
      && Number.isSafeInteger(job.nextRunAt) && job.nextRunAt >= (job.enabled ? 1 : 0)
      && (job.schedule.kind !== "once" || !job.enabled || job.schedule.at === job.nextRunAt),
  );
}

// File-backed job store. Every mutation is synchronous (read -> change -> atomic write),
// so the scheduler tick and /cron commands can never interleave inside one update.
export function createCronJobs({ file, now = () => Date.now() } = {}) {
  if (!file) throw new Error("cron store file is required");

  function read() {
    let raw;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return { version: 1, nextId: 1, jobs: [] };
      throw new Error("定时任务表读取失败，未修改原文件", { cause: error });
    }
    let data;
    try {
      data = JSON.parse(raw.replace(/^\uFEFF/, ""));
    } catch (error) {
      throw new Error("定时任务表解析失败，未修改原文件", { cause: error });
    }
    validate(data);
    return data;
  }

  function validate(data) {
    if (data?.version !== 1 || !Number.isSafeInteger(data.nextId) || data.nextId < 1
      || !Array.isArray(data.jobs) || !data.jobs.every(job => isValidJob(job) && job.id < data.nextId)
      || new Set(data.jobs.map(job => job.id)).size !== data.jobs.length) {
      throw new Error("定时任务表格式异常，未修改原文件");
    }
  }

  function write(data) {
    validate(data);
    writeJsonFileAtomicSync(file, data);
  }

  function list(chatId = "") {
    const { jobs } = read();
    return chatId ? jobs.filter((job) => job.chatId === chatId) : jobs;
  }

  function get(chatId, id) {
    return list(chatId).find((job) => job.id === Number(id)) || null;
  }

  function add({ chatId, chatType, creatorOpenId, creatorUnionId = "", schedule, prompt, materials }) {
    const data = read();
    if (data.jobs.length >= CRON_LIMITS.maxJobs) {
      throw new Error(`定时任务已达上限（${CRON_LIMITS.maxJobs} 个），请先用 /cron del <编号> 删除不用的任务`);
    }
    const createdAt = now();
    const nextRunAt = nextRunAfter(schedule, createdAt);
    if (!nextRunAt) throw new Error("这个时间已经过去了");
    const job = {
      id: data.nextId,
      chatId,
      chatType,
      creatorOpenId,
      creatorUnionId,
      schedule,
      scheduleText: describeSchedule(schedule),
      prompt,
        ...(materials && { materials }),
      enabled: true,
      createdAt,
      nextRunAt,
      lastRunAt: 0,
      lastStatus: "",
      runCount: 0,
    };
    data.jobs.push(job);
    data.nextId += 1;
    write(data);
    return job;
  }

  function remove(chatId, id) {
    const data = read();
    const before = data.jobs.length;
    data.jobs = data.jobs.filter((job) => !(job.chatId === chatId && job.id === Number(id)));
    if (data.jobs.length === before) return false;
    write(data);
    return true;
  }

  function setEnabled(chatId, id, enabled) {
    const data = read();
    const job = data.jobs.find((item) => item.chatId === chatId && item.id === Number(id));
    if (!job) return null;
    job.enabled = Boolean(enabled);
    if (job.enabled) {
      const next = nextRunAfter(job.schedule, now());
      job.nextRunAt = next || 0;
      if (!next) job.enabled = false;
    }
    write(data);
    return job;
  }

  function markResult(id, status) {
    const data = read();
    const job = data.jobs.find((item) => item.id === Number(id));
    if (!job) return;
    job.lastStatus = String(status || "").slice(0, 300);
    write(data);
  }

  // Claims due jobs and persists their NEXT run time before returning them,
  // so a crash right after this call can never fire the same occurrence twice.
  function takeDue(limit = CRON_LIMITS.maxFiresPerTick) {
    const data = read();
    const t = now();
    const due = [];
    let changed = false;
    for (const job of data.jobs) {
      if (!job.enabled || !Number(job.nextRunAt) || job.nextRunAt > t) continue;
      if (due.length >= limit) break;
      const scheduledAt = latestDue(job.schedule, job.nextRunAt, t);
      const missed = t - scheduledAt > CRON_LIMITS.catchUpMs;
      const next = nextRunAfter(job.schedule, job.schedule.kind === "interval" ? scheduledAt : t);
      job.nextRunAt = next || 0;
      if (job.schedule.kind === "once" || !next) job.enabled = false;
      changed = true;
      if (missed) {
        job.lastStatus = `missed ${formatLocalTime(scheduledAt)}`;
        continue;
      }
      job.lastRunAt = t;
      job.runCount = Number(job.runCount || 0) + 1;
      job.lastStatus = "firing";
      due.push({ ...job, scheduledAt });
    }
    if (changed) write(data);
    return due;
  }

  return { file, list, get, add, remove, setEnabled, markResult, takeDue };
}

export function startCronScheduler({ cronJobs, fire, tickMs = CRON_LIMITS.tickMs, isShuttingDown = () => false, log = () => {} } = {}) {
  let running = false;
  let stopped = false;

  async function tick() {
    if (running || isShuttingDown()) return 0;
    running = true;
    let fired = 0;
    try {
      // Claim immediately before dispatch. A later job may be paused while fire awaits I/O.
      let remaining = CRON_LIMITS.maxFiresPerTick;
      while (remaining > 0 && !stopped && !isShuttingDown()) {
        const batch = cronJobs.takeDue(1);
        if (!batch.length) break;
        for (const job of batch) {
          remaining -= 1;
          let status = "fired";
          try {
            await fire(job);
            fired += 1;
          } catch (error) {
            const message = redactDiagnostics(error?.message || error).slice(0, 200);
            status = `failed: ${message}`;
            log("WARN", "cron job fire failed", { jobId: job.id, chatId: job.chatId, error: message });
          }
          try {
            cronJobs.markResult(job.id, status);
          } catch (error) {
            log("ERROR", "cron result write failed", { jobId: job.id, status, error: redactDiagnostics(error) });
          }
        }
      }
    } catch (error) {
      log("ERROR", "cron scheduler tick failed", { error: redactDiagnostics(error?.stack || error) });
    } finally {
      running = false;
    }
    return fired;
  }

  const timer = setInterval(() => { void tick(); }, Math.max(1000, Number(tickMs) || CRON_LIMITS.tickMs));
  timer.unref?.();
  return { tick, stop: () => { stopped = true; clearInterval(timer); } };
}
