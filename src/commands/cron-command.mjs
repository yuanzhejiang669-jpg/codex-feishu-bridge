import { CRON_LIMITS, formatLocalTime, parseCronAdd } from "../runtime/cron-jobs.mjs";

export const CRON_HELP = [
  "**定时任务 /cron**",
  "",
  "`/cron add 每天 09:00 <提示词>` — 每天定时执行",
  "`/cron add 工作日 09:00 <提示词>` — 周一到周五执行",
  "`/cron add 每周一 09:00 <提示词>` — 每周固定一天（一 二 三 四 五 六 日）",
  `\`/cron add 每30分钟 <提示词>\` / \`/cron add 每2小时 <提示词>\` — 固定间隔（最短 ${CRON_LIMITS.minIntervalMinutes} 分钟）`,
  "`/cron add 明天 08:30 <提示词>` / `/cron add 2026-12-31 20:00 <提示词>` — 只执行一次",
  "`/cron list` — 查看本聊天的定时任务",
  "`/cron del <编号>` — 删除；`/cron pause <编号>` / `/cron resume <编号>` — 暂停 / 恢复",
  "`/cron run <编号>` — 立即执行一次（不影响原计划）",
  "",
  `时间按运行 Bridge 的电脑本地时区计算；每个 Bot 最多 ${CRON_LIMITS.maxJobs} 个任务；只有机器人主人可以使用。`,
  "关机或 Bot 停止期间错过多次时，只补跑最近 6 小时内的最后一次。已发出的任务不会因暂停或删除而中断。",
  "主人私聊可先发附件，核对后紧接着发 /cron add。每次执行重新核对原消息、当前会话、渠道和本地文件。核对失败会暂停任务。",
].join("\n");

function clip(text, max) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function formatJobLine(job) {
  // The scheduler only knows whether the event was handed to the dispatcher.
  // The native task can still be queued, running, refused or unconfirmed.
  const once = job.schedule?.kind === "once";
  const result = String(job.lastStatus || "");
  const missed = result.startsWith("missed ");
  const state = job.enabled ? `下次 ${formatLocalTime(job.nextRunAt)}`
    : once && (job.runCount || missed) ? "一次性计划已到期" : "已暂停";
  const outcome = result === "fired" ? "已派发，执行结果见任务回复"
    : result === "firing" ? "已领取，派发未确认"
    : result.startsWith("failed:") ? "派发失败，请核对任务消息和日志"
    : missed ? "已错过补跑时间" : result ? "状态未确认" : "";
  const last = outcome ? ` · 上次${outcome}` : "";
  const files = job.materials ? " · " + job.materials.references.length + " 份附件" : "";
  return `**#${job.id}** ${job.scheduleText} · ${state}${files}${last}\n> ${clip(job.prompt, 80)}`;
}

// Handles every `/cron ...` command. Only the bot owner may use it (read-only owner check).
export async function handleCronCommand({ event, command, cronJobs, isOwner, fireNow, sendText, sendMarkdown, captureFiles, now = () => Date.now() }) {
  const chatId = String(event?.chat_id || "");
  const messageId = String(event?.message_id || chatId);
  const reply = (text, suffix) => sendText(chatId, text, `cron-${suffix}`, messageId);

  const owner = await isOwner({ openId: event?.sender_id, unionId: event?.sender_union_id });
  if (!owner) {
    await reply("只有机器人主人可以使用 /cron。", "denied");
    return;
  }

  const rest = String(command?.rest || "").trimStart();
  const sub = (rest.split(/\s+/)[0] || "list").toLowerCase();
  const tail = rest.slice(sub.length);
  const arg = sub === "add" ? tail.trimStart() : tail.trim();

  switch (sub) {
    case "help":
    case "帮助":
      await sendMarkdown(chatId, CRON_HELP, "cron-help", messageId);
      return;
    case "list":
    case "ls": {
      const jobs = cronJobs.list(chatId);
      await sendMarkdown(
        chatId,
        jobs.length ? ["**本聊天的定时任务**", "", ...jobs.map(formatJobLine)].join("\n\n") : "本聊天还没有定时任务。发送 `/cron help` 查看用法。",
        "cron-list",
        messageId,
      );
      return;
    }
    case "add": {
      const parsed = parseCronAdd(arg, now());
      if (parsed.error) {
        await reply(`没有创建：${parsed.error}。\n示例：/cron add 每天 09:00 总结昨天的 AI 新闻\n发送 /cron help 查看全部格式。`, "add-invalid");
        return;
      }
      const chatType = String(event?.chat_type || "");
      if (!["p2p", "group"].includes(chatType)) {
        await reply("没有创建：无法识别当前聊天类型，请在单聊或群聊里重新发送。", "add-chat-type");
        return;
      }
      let materials;
      try { materials = await captureFiles?.(event); }
      catch {
        await reply("定时附件未能完整核对，任务没有创建。请在主人私聊中重新发送附件并核对清单。", "files-invalid");
        return;
      }
      const job = cronJobs.add({
        chatId,
        chatType,
        creatorOpenId: String(event?.sender_id || ""),
        creatorUnionId: String(event?.sender_union_id || ""),
        schedule: parsed.schedule,
        prompt: parsed.prompt,
        ...(materials && { materials }),
      });
      const scope = materials ? "\n每次执行携带 " + materials.references.length + " 份附件，仅限当前会话和渠道。请保留原文件。" : "";
      await reply(`已创建定时任务 #${job.id}：${job.scheduleText}\n下次执行：${formatLocalTime(job.nextRunAt)}\n内容：${clip(job.prompt, 120)}${scope}`, "add-ok");
      return;
    }
    case "del":
    case "delete":
    case "rm": {
      const ok = cronJobs.remove(chatId, Number(arg));
      await reply(ok ? `已删除定时任务 #${Number(arg)}。` : `本聊天没有编号为 ${arg || "（空）"} 的定时任务。`, "del");
      return;
    }
    case "pause":
    case "resume": {
      const job = cronJobs.setEnabled(chatId, Number(arg), sub === "resume");
      if (!job) {
        await reply(`本聊天没有编号为 ${arg || "（空）"} 的定时任务。`, `${sub}-missing`);
        return;
      }
      await reply(
        sub === "pause"
          ? `已暂停定时任务 #${job.id}。`
          : (job.enabled ? `已恢复定时任务 #${job.id}，下次执行：${formatLocalTime(job.nextRunAt)}` : `定时任务 #${job.id} 的时间已过，无法恢复。`),
        sub,
      );
      return;
    }
    case "run": {
      const job = cronJobs.get(chatId, Number(arg));
      if (!job) {
        await reply(`本聊天没有编号为 ${arg || "（空）"} 的定时任务。`, "run-missing");
        return;
      }
      try { await fireNow({ ...job, scheduledAt: now() }); }
      catch (error) { if (error?.code !== "CRON_FILES_NOTIFIED") throw error; }
      return;
    }
    default:
      await sendMarkdown(chatId, CRON_HELP, "cron-help", messageId);
  }
}
