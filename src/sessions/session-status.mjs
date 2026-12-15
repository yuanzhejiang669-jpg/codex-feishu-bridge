import fs from 'node:fs';
import path from 'node:path';
import { findClaudeTranscriptFile } from '../providers/context-handoff.mjs';

function timestamp(value) {
  if (!value) return 0;
  const n = Number(value);
  const time = Number.isFinite(n) ? (n < 1e11 ? n * 1000 : n) : Date.parse(value);
  return time > 0 && time <= Date.now() + 60_000 ? time : 0;
}

function localDate(time, includeTime = false) {
  const d = new Date(time);
  const pad = n => String(n).padStart(2, '0');
  const date = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
  return includeTime ? `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}` : date;
}

export function sessionListDate(session) {
  const time = timestamp(session?.createdAt);
  return time ? ` · 登记 ${localDate(time)}` : '';
}

// Bound the additional status I/O, even for a multi-month conversation.
// Never read the contents of a native database or infer age from file copies.
function firstRecordTime(file) {
  if (!file) return 0;
  let fd;
  try {
    if (!fs.lstatSync(file).isFile()) return 0;
    fd = fs.openSync(file, 'r');
    const buf = Buffer.allocUnsafe(32 * 1024);
    const count = fs.readSync(fd, buf, 0, buf.length, 0);
    for (const line of buf.toString('utf8', 0, count).split('\n', 16)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        const time = timestamp(row.created_at || row.timestamp || row.createdAt);
        if (time) return time;
      } catch { break; }
    }
  } catch { /* deleted, locked or unavailable */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return 0;
}

function fileSize(file) {
  if (!file) return null;
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() ? stat.size : null;
  } catch { return null; }
}

export function nativeSessionInfo(session, { threadInfo, claudeHome, antigravity } = {}) {
  const result = { id: '', bytes: null, createdAt: 0, fromRecord: false };
  if (antigravity) {
    const { geminiDir, appDataDir } = antigravity;
    const id = result.id = session.antigravitySessionId || '';
    if (!geminiDir || !/^[\w-]+$/.test(id) || !/^[\w.-]+$/.test(appDataDir || '') || /^\.+$/.test(appDataDir)) return result;
    const base = path.resolve(geminiDir, appDataDir);
    const stem = path.join(base, 'conversations', id);
    result.bytes = fileSize(stem + '.db') ?? fileSize(stem + '.pb');
    result.createdAt = firstRecordTime(path.join(base, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'));
    result.fromRecord = true;
  } else if (claudeHome !== undefined) {
    const id = result.id = session.claudeSessionId || '';
    if (!/^[\w-]+$/.test(id)) return result;
    const file = findClaudeTranscriptFile(claudeHome, id);
    result.bytes = fileSize(file);
    result.createdAt = firstRecordTime(file);
    result.fromRecord = true;
  } else {
    result.id = session.codexThreadId || '';
    if (!result.id) return result;
    result.bytes = fileSize(threadInfo?.rolloutPath);
    result.createdAt = timestamp(threadInfo?.record?.created_at_ms) || timestamp(threadInfo?.record?.created_at);
    if (!result.createdAt) {
      result.createdAt = firstRecordTime(threadInfo?.rolloutPath);
      result.fromRecord = true;
    }
  }
  return result;
}

export function threadUsageSnapshot(session) {
  const { lastContextUsage, lastContextPeakUsage, lastTokenUsage, lastCompactedAt } = session;
  return { lastContextUsage, lastContextPeakUsage, lastTokenUsage, lastCompactedAt };
}

export function resetThreadUsage(session) {
  session.lastContextUsage = null;
  session.lastContextPeakUsage = null;
  session.lastTokenUsage = null;
  session.lastCompactedAt = null;
}

const number = n => Number(n).toLocaleString('en-US');
function windowLabel(usage) {
  if (usage?.usedTokens == null) return '等待引擎上报';
  if (!(usage.contextWindow > 0)) return `${number(usage.usedTokens)} tokens（容量未提供）`;
  const percent = (100 * usage.usedTokens / usage.contextWindow).toFixed(1);
  return `${percent}% / ${number(usage.usedTokens)} / ${number(usage.contextWindow)} tokens`;
}

export function sessionStatusLines(session, source) {
  const { id, bytes, createdAt, fromRecord } = nativeSessionInfo(session, source);
  const registered = timestamp(session.createdAt);
  const age = createdAt ? Math.max(0, Math.floor((Date.now() - createdAt) / 86_400_000)) : 0;
  const creation = createdAt
    ? `${localDate(createdAt, true)}（${age ? '已满 ' + age + ' 天' : '不足 1 天'}${fromRecord ? '，按首条记录估算' : ''}）`
    : id ? '未知' : '尚未创建';
  const size = bytes == null ? (id ? '未知' : '尚未创建') : bytes < 100_000
    ? `${number(bytes)} B` : `${(bytes / 1_000_000).toFixed(1)} MB`;
  const usage = session.lastContextUsage;
  const ratio = usage?.contextWindow > 0 ? usage.usedTokens / usage.contextWindow : 0;
  const compacted = timestamp(session.lastCompactedAt);
  const peak = session.lastContextPeakUsage;
  const lines = [
    `当前会话：\`${session.title || '未命名会话'}\` (${session.id})`,
    `会话创建：${creation}`,
    ...(!createdAt && registered ? [`Bridge 登记：${localDate(registered, true)}`] : []),
    `线程文件大小：${size}（本地记录）`,
    `当前窗口：${windowLabel(usage)}`,
    ...(peak?.usedTokens > usage?.usedTokens && peak.contextWindow === usage.contextWindow
      ? [`窗口峰值：${windowLabel(peak)}`] : []),
    `上次压缩：${compacted ? localDate(compacted, true) : '未观察到'}`,
  ];
  if (ratio >= 0.9) lines.push('窗口接近上限。可按需压缩，或在任务完成后另开新会话。');
  else if (ratio >= 0.75) lines.push('窗口已用至少 75%。下一个独立任务可另开新会话。');
  lines.push(`原生会话：${id ? '\`' + id + '\`' : '尚未创建'}`);
  return lines;
}
