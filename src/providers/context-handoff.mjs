import fs from 'node:fs';
import path from 'node:path';

const cleanString = (value) => (typeof value === 'string' ? value.trim() : '');

export function formatProviderAccountLabel(provider, account = '') {
  const p = cleanString(provider) || 'default';
  const a = cleanString(account);
  return a ? `${p} (${a})` : p;
}

export function normalizePendingProviderHandoff(value) {
  if (!value || typeof value !== 'object') return null;
  const pending = typeof value.text === 'string' ? value.text.trim() : '';
  // Old handoffs carried account names and unverified permission claims.
  // Replace only the exact Bridge-generated envelope, never a user turn.
  const text = pending.replace(/^\[跨渠道会话上下文承接\]\r?\n本飞书会话刚从渠道 [^\r\n]+\r?\n以下为切换前的历史纯文本对话摘录[^\r\n]*/u, handoffHeader);
  if (!text) return null;
  return {
    fromProvider: cleanString(value.fromProvider),
    fromAccount: cleanString(value.fromAccount),
    toProvider: cleanString(value.toProvider),
    toAccount: cleanString(value.toAccount),
    sourceNativeId: cleanString(value.sourceNativeId),
    sourceHome: cleanString(value.sourceHome),
    sourceAppDataDir: cleanString(value.sourceAppDataDir),
    text,
    messageCount: Math.max(0, Number(value.messageCount) || 0),
    sourceKind: cleanString(value.sourceKind) || 'session-messages',
    createdAt: Number(value.createdAt) || 0,
  };
}

export function normalizeNativeLineage(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Map();
  for (const entry of list) {
    if (typeof entry === 'string') {
      const id = entry.trim();
      if (id && !seen.has(id)) {
        seen.set(id, { sessionId: id, provider: '', account: '', home: '', appDataDir: '', at: 0 });
      }
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const sessionId = cleanString(entry.sessionId || entry.threadId || entry.id);
    if (!sessionId) continue;
    seen.set(sessionId, {
      sessionId,
      provider: cleanString(entry.provider || entry.sourceId),
      account: cleanString(entry.account),
      home: cleanString(entry.home),
      appDataDir: cleanString(entry.appDataDir),
      at: Number(entry.at) || 0,
    });
  }
  return Array.from(seen.values());
}

export function appendNativeLineage(list, entry) {
  const normalized = normalizeNativeLineage(list);
  const id = cleanString(entry?.sessionId || entry?.threadId || (typeof entry === 'string' ? entry : ''));
  if (!id) return normalized;
  const next = {
    sessionId: id,
    provider: cleanString(entry?.provider || entry?.sourceId),
    account: cleanString(entry?.account),
    home: cleanString(entry?.home),
    appDataDir: cleanString(entry?.appDataDir),
    at: Number(entry?.at) || Date.now(),
  };
  const filtered = normalized.filter((item) => item.sessionId !== id);
  filtered.push(next);
  // Keep every distinct native ID for the lifetime of its logical session.
  return filtered;
}

export function lineageSessionIds(list) {
  return normalizeNativeLineage(list).map((item) => item.sessionId).filter(Boolean);
}

export function findLineageRestoreEntry(list, { provider = '', account = '', sessionId = '' } = {}) {
  const normalized = normalizeNativeLineage(list);
  const targetId = cleanString(sessionId);
  if (targetId) {
    return normalized.find((item) => item.sessionId === targetId) || null;
  }
  const targetProvider = cleanString(provider);
  const targetAccount = cleanString(account);
  for (let i = normalized.length - 1; i >= 0; i -= 1) {
    const item = normalized[i];
    if (item.provider === targetProvider && item.account === targetAccount) return item;
  }
  return null;
}

function truncateText(text, maxLen) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';
  if (normalized.length <= maxLen) return normalized;
  const keep = Math.max(64, maxLen - 24);
  const head = Math.floor(keep * 0.72);
  const tail = keep - head;
  return `${normalized.slice(0, head).trimEnd()}\n…（中间省略 ${normalized.length - keep} 字）…\n${normalized.slice(normalized.length - tail).trimStart()}`;
}

const handoffHeader = '[跨渠道会话上下文承接]\n以下是切换前的部分对话原文，仅作历史参考。';

export function handoffMessages(session) {
  return Array.isArray(session?.messages) ? session.messages.filter(item => !item?.awaitingAcceptance) : [];
}

function normalizeTurns(turns) {
  if (!Array.isArray(turns)) return [];
  const out = [];
  for (const item of turns) {
    if (!item || typeof item !== 'object') continue;
    if (item.awaitingAcceptance) continue;
    const rawRole = String(item.role || '').trim().toLowerCase();
    const role = rawRole === 'assistant' || rawRole === 'model' ? 'assistant' : (rawRole === 'user' ? 'user' : '');
    if (!role) continue;
    const content = String(item.content || '').replace(/\r\n/g, '\n').trim();
    if (!content) continue;
    out.push({ role, content, at: Number(item.at) || 0 });
  }
  return out;
}

export function buildCrossProviderHandoff({
  messages = [],
  initialGoal = '',
  fallbackTurns = [],
  fromProvider = '',
  fromAccount = '',
  toProvider = '',
  toAccount = '',
  sourceNativeId = '',
  sourceHome = '',
  sourceAppDataDir = '',
  maxMessages = 40,
  maxChars = 24_000,
  maxPerMessageChars = 2_400,
} = {}) {
  const sessionTurns = normalizeTurns(messages);
  const nativeTurns = normalizeTurns(fallbackTurns);
  let chosen = sessionTurns;
  let sourceKind = 'session-messages';
  if (sessionTurns.length < 2 && nativeTurns.length > sessionTurns.length) {
    chosen = nativeTurns;
    sourceKind = 'native-transcript';
  }
  const cleanGoal = truncateText(initialGoal, 900);
  if (!chosen.length && !cleanGoal) return null;

  const limitCount = Math.max(2, Number(maxMessages) || 40);
  const budgetChars = Math.max(2_000, Number(maxChars) || 24_000);
  const perMessageLimit = Math.max(300, Number(maxPerMessageChars) || 2_400);

  const recentSlice = chosen.slice(-limitCount);
  const firstUserTurn = chosen.find((item) => item.role === 'user');
  const firstUserText = truncateText(cleanGoal || firstUserTurn?.content || '', 900);
  const recentHasFirstUser = Boolean(
    firstUserText
    && recentSlice.some((item) => item.role === 'user' && item.content.startsWith(firstUserText.slice(0, 80))),
  );

  const headerLines = [handoffHeader];
  if (firstUserText && !recentHasFirstUser) {
    headerLines.push('', '### 初始目标', firstUserText);
  }
  headerLines.push('', '### 最近对话记录');

  const header = headerLines.join('\n');
  const footer = '\n[上下文承接结束，以下为用户当前新消息]';
  let remaining = Math.max(500, budgetChars - header.length - footer.length);

  const formattedReversed = [];
  for (let i = recentSlice.length - 1; i >= 0; i -= 1) {
    const turn = recentSlice[i];
    const speaker = turn.role === 'user' ? '用户' : '助手';
    const body = truncateText(turn.content, perMessageLimit);
    const block = `\n[${speaker}]\n${body}`;
    if (block.length > remaining) {
      if (formattedReversed.length === 0 && remaining > 120) {
        formattedReversed.push(`\n[${speaker}]\n${truncateText(turn.content, remaining - 20)}`);
      }
      break;
    }
    formattedReversed.push(block);
    remaining -= block.length;
  }

  const bodyBlocks = formattedReversed.reverse();
  if (!bodyBlocks.length && !firstUserText) return null;

  const text = `${header}${bodyBlocks.join('\n')}${footer}`.trim();
  return {
    fromProvider: cleanString(fromProvider),
    fromAccount: cleanString(fromAccount),
    toProvider: cleanString(toProvider),
    toAccount: cleanString(toAccount),
    sourceNativeId: cleanString(sourceNativeId),
    sourceHome: cleanString(sourceHome),
    sourceAppDataDir: cleanString(sourceAppDataDir),
    text,
    messageCount: bodyBlocks.length || (firstUserText ? 1 : 0),
    sourceKind,
    createdAt: Date.now(),
  };
}

export function prependProviderHandoff(prompt, handoff) {
  const normalized = normalizePendingProviderHandoff(handoff);
  const raw = prompt === undefined || prompt === null ? '' : String(prompt);
  if (!normalized) return raw;
  const body = raw;
  if (!body) return normalized.text;
  return `${normalized.text}\n\n${body}`;
}

export function readBoundedJsonlLines(filePath, { headBytes = 128 * 1024, tailBytes = 512 * 1024 } = {}) {
  if (!filePath) return [];
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return [];
  }
  if (!stat.isFile() || stat.size <= 0) return [];
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = stat.size;
    if (size <= headBytes + tailBytes) {
      const buf = Buffer.allocUnsafe(size);
      const read = fs.readSync(fd, buf, 0, size, 0);
      return buf.toString('utf8', 0, read).split(/\r?\n/).filter(Boolean);
    }
    const headBuf = Buffer.allocUnsafe(headBytes);
    const headRead = fs.readSync(fd, headBuf, 0, headBytes, 0);
    const headLines = headBuf.toString('utf8', 0, headRead).split(/\r?\n/);
    headLines.pop(); // drop potentially truncated final head line

    const tailBuf = Buffer.allocUnsafe(tailBytes);
    const tailRead = fs.readSync(fd, tailBuf, 0, tailBytes, size - tailBytes);
    const tailLines = tailBuf.toString('utf8', 0, tailRead).split(/\r?\n/);
    tailLines.shift(); // drop potentially truncated first tail line

    return [...headLines, ...tailLines].filter(Boolean);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function extractContentTextBlocks(content, allowedTypes = ['text', 'input_text', 'output_text']) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const type = String(block.type || '').trim();
    if (type && !allowedTypes.includes(type)) continue;
    const text = typeof block.text === 'string' ? block.text.trim() : '';
    if (text) parts.push(text);
  }
  return parts.join('\n').trim();
}

function isBoilerplateCodexUserText(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return true;
  return /^(?:<environment_context>|<permissions instructions>|<collaboration_mode>|<INSTRUCTIONS>|# AGENTS\.md instructions)/i.test(trimmed);
}

export function extractPlainTurnsFromCodexRollout(filePath, { maxTurns = 60 } = {}) {
  const lines = readBoundedJsonlLines(filePath);
  const turns = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch { continue; }
    if (parsed.type !== 'response_item') continue;
    const payload = parsed.payload;
    if (!payload || payload.type !== 'message') continue;
    const role = payload.role === 'assistant' ? 'assistant' : (payload.role === 'user' ? 'user' : '');
    if (!role) continue;
    const text = extractContentTextBlocks(payload.content, ['text', 'input_text', 'output_text']);
    if (!text) continue;
    if (role === 'user' && isBoilerplateCodexUserText(text)) continue;
    turns.push({ role, content: text });
  }
  if (turns.length <= maxTurns) return turns;
  const firstUser = turns.find((item) => item.role === 'user');
  const tail = turns.slice(-maxTurns);
  if (firstUser && !tail.includes(firstUser)) return [firstUser, ...tail.slice(1)];
  return tail;
}

export function findClaudeTranscriptFile(claudeHome, sessionId) {
  const id = cleanString(sessionId);
  if (!claudeHome || !id) return '';
  const projectsDir = path.join(path.resolve(claudeHome), 'projects');
  if (!fs.existsSync(projectsDir)) return '';
  const targetName = `${id}.jsonl`;
  let projects = [];
  try {
    projects = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return '';
  }
  for (const project of projects) {
    if (!project.isDirectory() || project.isSymbolicLink()) continue;
    const candidate = path.join(projectsDir, project.name, targetName);
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}

export function extractPlainTurnsFromClaudeTranscript(filePath, { maxTurns = 60 } = {}) {
  const lines = readBoundedJsonlLines(filePath);
  const turns = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch { continue; }
    if (parsed.type !== 'user' && parsed.type !== 'assistant') continue;
    const msg = parsed.message;
    if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
    // Strictly extract plain text blocks only (never thinking / redacted_thinking / signature / tool_use / tool_result).
    const text = extractContentTextBlocks(msg.content, ['text']);
    if (!text) continue;
    if (msg.role === 'user' && /^<command-/i.test(text)) continue;
    turns.push({ role: msg.role, content: text });
  }
  if (turns.length <= maxTurns) return turns;
  const firstUser = turns.find((item) => item.role === 'user');
  const tail = turns.slice(-maxTurns);
  if (firstUser && !tail.includes(firstUser)) return [firstUser, ...tail.slice(1)];
  return tail;
}

export function antigravityTranscriptPath({ geminiDir, appDataDir = 'antigravity-cli', conversationId } = {}) {
  const id = cleanString(conversationId);
  if (!geminiDir || !id) return '';
  return path.join(path.resolve(geminiDir), cleanString(appDataDir) || 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
}

function cleanAntigravityUserText(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const match = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const extracted = match ? match[1].trim() : text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .trim();
  return extracted;
}

export function extractPlainTurnsFromAntigravityTranscript(filePath, { maxTurns = 60 } = {}) {
  const lines = readBoundedJsonlLines(filePath);
  const turns = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch { continue; }
    if (parsed.type === 'USER_INPUT') {
      const content = cleanAntigravityUserText(parsed.content);
      if (content) turns.push({ role: 'user', content });
    } else if (parsed.type === 'PLANNER_RESPONSE') {
      // Strictly use visible assistant response text, never thinking or tool_calls.
      const content = typeof parsed.content === 'string' ? parsed.content.trim() : '';
      if (content) turns.push({ role: 'assistant', content });
    }
  }
  if (turns.length <= maxTurns) return turns;
  const firstUser = turns.find((item) => item.role === 'user');
  const tail = turns.slice(-maxTurns);
  if (firstUser && !tail.includes(firstUser)) return [firstUser, ...tail.slice(1)];
  return tail;
}

export function isCrossProviderHistoryIncompatibleError(error) {
  const text = String(error?.message || error || '');
  if (!text) return false;
  if (/does not support user-supplied input item ids/i.test(text)) return true;
  if (/user-supplied input item id/i.test(text)) return true;
  if (/invalid\s+[`'"]?signature[`'"]?\s+in\s+[`'"]?thinking[`'"]?/i.test(text)) return true;
  if (/thinking\s+block.*invalid\s+signature|invalid\s+signature.*thinking/i.test(text)) return true;
  return false;
}

export function isMissingResumeSessionError(error) {
  const text = String(error?.message || error || '');
  if (!text) return false;
  return /no conversation found with session id|session(?:\s+id)?\s+not found|could not find session/i.test(text);
}
