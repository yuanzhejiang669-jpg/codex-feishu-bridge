import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const fields = {
  codex: ['codexThreadId', 'codexThreadLineage'],
  claude: ['claudeSessionId', 'claudeSessionLineage', 'claudeSessionHome'],
  antigravity: ['antigravitySessionId', 'antigravitySessionLineage', 'antigravityHome'],
};

const clean = (value) => String(value ?? '').trim();

// Match the final, complete UUID, never a parent directory or a backup suffix.
export function codexRolloutId(file) {
  return /^rollout-(?:.+-)?([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl(?:\.zst)?$/i.exec(path.basename(file))?.[1] || '';
}

// Only durable native references belong here. Never infer ownership from titles,
// text, file timestamps, a provider name, or a common working directory.
export function nativeRefs(session, engine) {
  const [idField, lineageField, homeField] = fields[engine];
  const currentId = clean(session?.[idField]);
  const pending = session?.pendingProviderHandoff;
  const refs = new Map();
  const add = (id, home = '', appDataDir = '') => {
    const nativeId = clean(id);
    if (!nativeId) return;
    const key = nativeId.toLowerCase();
    const previous = refs.get(key);
    refs.set(key, {
      nativeId,
      home: clean(home) || previous?.home || '',
      appDataDir: clean(appDataDir) || previous?.appDataDir || '',
      current: nativeId === currentId,
    });
  };
  for (const ref of session?.[lineageField] || []) {
    if (typeof ref === 'string') add(ref);
    else add(ref?.threadId || ref?.sessionId || ref?.id, ref?.home, ref?.appDataDir);
  }
  add(pending?.sourceNativeId, pending?.sourceHome, pending?.sourceAppDataDir);
  if (currentId) {
    refs.delete(currentId.toLowerCase());
    add(currentId, homeField ? session?.[homeField] : '', engine === 'antigravity' ? session?.antigravityAppDataDir : '');
  }
  return [...refs.values()];
}

export function historyCount(session, engine) {
  return nativeRefs(session, engine).filter((ref) => !ref.current).length;
}

export function assertExclusiveRefs(others, engine, refs) {
  const selected = new Set(refs.map((ref) => ref.nativeId.toLowerCase()));
  if (!selected.size) return;
  for (const other of others) {
    if (nativeRefs(other, engine).some((ref) => selected.has(ref.nativeId.toLowerCase()))) {
      throw new Error('原生会话仍被其他会话绑定，已拒绝删除。请核对共享会话与渠道历史。');
    }
  }
}

export function artifactRevision(files) {
  function stamp(file) {
    const stat = fs.lstatSync(file, { bigint: true });
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) throw new Error('会话路径包含链接或无效条目，已拒绝删除。');
    const identity = [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(':');
    if (!stat.isDirectory()) return identity;
    // A nested transcript can change without changing its parent's mtime.
    const digest = createHash('sha256').update(identity);
    for (const name of fs.readdirSync(file).sort()) digest.update(JSON.stringify([name, stamp(path.join(file, name))]));
    return digest.digest('hex');
  }
  return files.map(stamp);
}

export function requireSamePlan(before, after) {
  if (!before || JSON.stringify(before) !== JSON.stringify(after)) {
    const error = new Error('会话绑定、渠道历史或文件范围已变化，请重新 /list 并 /delete 预览。');
    error.code = 'DELETE_PLAN_CHANGED';
    throw error;
  }
}

// Shared homes are checked against the managed catalog. Without one, only
// configured roots may be used, even if persisted metadata contains a path.
export function trustedNativeHome({ engine, sharedSessions, config, home }) {
  const claude = engine === 'claude';
  const configured = claude ? config.claudeHome : config.antigravityHome;
  const desktop = claude ? config.claudeDesktopHome : config.antigravityDesktopGeminiDir;
  const target = home || configured;
  if (!target || !path.isAbsolute(target) || path.resolve(target) === path.parse(path.resolve(target)).root) {
    throw new Error('原生会话目录无效，已拒绝删除。');
  }
  if (sharedSessions?.sessionHome) {
    return sharedSessions.sessionHome({ [claude ? 'claudeSessionHome' : 'antigravityHome']: target });
  }
  if (![configured, desktop].some((base) => base && !path.relative(path.resolve(base), path.resolve(target)))) {
    throw new Error('原生会话目录不在受管范围内，已拒绝删除。');
  }
  return path.resolve(target);
}
