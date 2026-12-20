import fs from 'node:fs';
import zlib from 'node:zlib';
import { codexRolloutId } from '../sessions/delete-plan.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const maxHeader = 4 * 1024 * 1024;

export function forkProtectionError(unknown = false) {
  return Object.assign(new Error(unknown
    ? '无法核实 Codex 原生分支的来源，已停止删除。请核对会话原件和压缩归档后重新预览。'
    : '所选会话或关联历史仍被 Codex 原生分支引用，已停止删除。请保留源会话，或先单独处理依赖它的分支，再重新预览。'),
  { code: 'CODEX_FORK_PROTECTED', userFacing: true });
}

// Paginated rollouts consist of a reference to an ancestor and a local
// suffix. The parent need not appear in threads or thread_spawn_edges.
// Only decode the session header, never the conversation or tool results.
async function readHeader(file) {
  const before = fs.lstatSync(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) throw forkProtectionError(true);
  const compressed = /\.zst$/i.test(file);
  const decoder = compressed ? zlib.createZstdDecompress() : null;
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let stream;
  try {
    const opened = await handle.stat({ bigint: true });
    if (before.dev !== opened.dev || before.ino !== opened.ino || opened.nlink !== 1n) throw forkProtectionError(true);
    stream = handle.createReadStream({ autoClose: false, highWaterMark: 16384, end: maxHeader });
    if (decoder) stream.on('error', error => decoder.destroy(error)).pipe(decoder);
    let size = 0;
    const chunks = [];
    for await (const bytes of decoder || stream) {
      const newline = bytes.indexOf(10);
      const part = newline < 0 ? bytes : bytes.subarray(0, newline);
      size += part.length;
      if (size > maxHeader) throw forkProtectionError(true);
      chunks.push(part);
      if (newline >= 0) break;
    }
    const row = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''));
    if (row?.type !== 'session_meta' || String(row.payload?.id || '').toLowerCase() !== codexRolloutId(file).toLowerCase()) {
      throw forkProtectionError(true);
    }
    return row.payload;
  } finally {
    decoder?.destroy();
    stream?.destroy();
    await handle.close();
  }
}

export async function referencedForkSources(files) {
  const parents = new Set();
  try {
    for (const file of files) {
      const meta = await readHeader(file);
      if (meta.history_base != null && !meta.history_base.thread_id) throw forkProtectionError(true);
      for (const id of [meta.forked_from_id, meta.history_base?.thread_id]) {
        if (id == null) continue;
        if (typeof id !== 'string' || !uuid.test(id)) throw forkProtectionError(true);
        parents.add(id.toLowerCase());
      }
    }
    return parents;
  } catch {
    // Do not echo paths or JSON parse errors (may contain conversation data).
    throw forkProtectionError(true);
  }
}
