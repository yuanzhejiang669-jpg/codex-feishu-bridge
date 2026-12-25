import {
  buildCrossProviderHandoff,
  handoffMessages,
  normalizePendingProviderHandoff,
} from '../providers/context-handoff.mjs';
import { resetThreadUsage, threadUsageSnapshot } from '../sessions/session-status.mjs';

const clean = (value) => (typeof value === 'string' ? value.trim() : '');

export function normalizeThreadContinuity(session) {
  const transition = session?.codexThreadTransition;
  return {
    codexThreadProvider: clean(session?.codexThreadProvider),
    codexThreadAccount: clean(session?.codexThreadAccount),
    codexThreadLineage: (Array.isArray(session?.codexThreadLineage) ? session.codexThreadLineage : [])
      .filter((x) => x && typeof x.threadId === 'string' && x.threadId.trim())
      .map((x) => ({
        threadId: x.threadId.trim(),
        provider: clean(x.provider),
        account: clean(x.account),
        fromThreadId: clean(x.fromThreadId),
        at: Number(x.at) || 0,
      })),
    codexThreadTransition: transition && transition.sourceThreadId && transition.targetProvider ? {
      id: clean(transition.id),
      sourceThreadId: clean(transition.sourceThreadId),
      sourceProvider: clean(transition.sourceProvider),
      targetProvider: clean(transition.targetProvider),
      targetKey: clean(transition.targetKey),
      candidateThreadId: clean(transition.candidateThreadId),
      sourceRevision: clean(transition.sourceRevision),
      phase: ['preparing', 'prepared', 'uncertain'].includes(transition.phase) ? transition.phase : 'uncertain',
      at: Number(transition.at) || 0,
    } : null,
  };
}

function appendCodexLineage(existing, entries) {
  const lineage = [...(Array.isArray(existing) ? existing : [])];
  for (const entry of entries) {
    if (!entry?.threadId) continue;
    const idx = lineage.findIndex((item) => item.threadId === entry.threadId);
    const normalized = {
      threadId: entry.threadId,
      provider: clean(entry.provider),
      account: clean(entry.account),
      fromThreadId: clean(entry.fromThreadId),
      at: Number(entry.at) || Date.now(),
    };
    if (idx >= 0) lineage[idx] = { ...lineage[idx], ...normalized };
    else lineage.push(normalized);
  }
  // The history also defines deletion scope. Do not drop older native IDs.
  return lineage;
}

// Prepares a thread binding on the target provider/account without mutating
// session overrides. Same-provider/same-account sessions stay on native
// thread/resume; cross-provider or cross-account switches start a clean native
// thread paired with a plain-text context handoff so external item IDs never
// leak across providers.
export async function prepareThreadContinuation({
  client,
  session,
  params,
  save,
  targetKey = params.modelProvider,
  targetAccount = '',
  timeoutMs = 60000,
  isBusy = () => false,
  isDeleted = () => false,
  loadFallbackTurns = null,
  deferNewThread = false,
  canRestoreOriginal = false,
}) {
  const provider = clean(params.modelProvider) || 'openai';
  const account = clean(targetAccount);
  const source = clean(session.codexThreadId);
  const existingHandoff = normalizePendingProviderHandoff(session.pendingProviderHandoff);

  const unavailable = error => /no rollout found|thread not found|not persisted|no saved rollout/i.test(String(error?.message || ""));
  const guard = id => {
    if (id && (isDeleted(id) || isBusy(id))) {
      throw Object.assign(new Error('原生会话仍有活动任务或已删除，已保留原绑定。'), { code: 'CODEX_BINDING_UNAVAILABLE' });
    }
  };
  guard(source);

  // If the user switched A -> B and switches back to A before sending a turn on B,
  // restore the original native thread A losslessly whenever possible.
  if (
    existingHandoff
    && existingHandoff.sourceNativeId
    && existingHandoff.fromProvider === provider
    && existingHandoff.fromAccount === account
    && (existingHandoff.toProvider !== provider || existingHandoff.toAccount !== account)
  ) {
    guard(existingHandoff.sourceNativeId);
    if (!client && deferNewThread && canRestoreOriginal) {
      const lineage = source && source !== existingHandoff.sourceNativeId
        ? appendCodexLineage(session.codexThreadLineage, [
            { threadId: source, provider: clean(session.codexThreadProvider), account: clean(session.codexThreadAccount), fromThreadId: existingHandoff.sourceNativeId, at: Date.now() },
            { threadId: existingHandoff.sourceNativeId, provider, account, fromThreadId: '', at: Date.now() },
          ])
        : (session.codexThreadLineage || []);
      return {
        threadId: existingHandoff.sourceNativeId,
        provider,
        account,
        lineage,
        transition: null,
        pendingProviderHandoff: null,
        handoffMode: 'restored-original',
      };
    }
    try {
      const restored = await client.request('thread/resume', { ...params, threadId: existingHandoff.sourceNativeId, excludeTurns: true }, timeoutMs);
      const restoredProvider = clean(restored.modelProvider || restored.thread?.modelProvider) || provider;
      if (restored?.thread?.id !== existingHandoff.sourceNativeId || restoredProvider !== provider) {
        throw Object.assign(new Error('原渠道返回的会话或 Provider 与目标不一致'), { code: 'CODEX_SESSION_MISMATCH' });
      }
      const lineage = source && source !== restored.thread.id
        ? appendCodexLineage(session.codexThreadLineage, [
            { threadId: source, provider: clean(session.codexThreadProvider), account: clean(session.codexThreadAccount), fromThreadId: existingHandoff.sourceNativeId, at: Date.now() },
            { threadId: restored.thread.id, provider, account, fromThreadId: '', at: Date.now() },
          ])
        : (session.codexThreadLineage || []);
      return {
        threadId: restored.thread.id,
        provider,
        account,
        lineage,
        transition: null,
        pendingProviderHandoff: null,
        handoffMode: 'restored-original',
      };
    } catch (error) {
      if (!unavailable(error)) throw error;
    }
  }

  if (!source) {
    if (deferNewThread) {
      const carriedHandoff = existingHandoff
        ? { ...existingHandoff, toProvider: provider, toAccount: account }
        : null;
      return {
        threadId: '',
        provider,
        account,
        lineage: session.codexThreadLineage || [],
        transition: null,
        pendingProviderHandoff: carriedHandoff,
        handoffMode: carriedHandoff ? 'clean-handoff' : 'fresh-start',
        targetKey,
      };
    }
    const started = await client.request('thread/start', params, timeoutMs);
    if (!started?.thread?.id) throw new Error('目标渠道未返回新 thread ID');
    const resolvedProvider = clean(started.modelProvider || started.thread?.modelProvider) || provider;
    if (resolvedProvider !== provider) throw new Error('新会话返回的 Provider 与目标不一致');
    const carriedHandoff = existingHandoff
      ? { ...existingHandoff, toProvider: resolvedProvider, toAccount: account }
      : null;
    const lineage = carriedHandoff
      ? appendCodexLineage(session.codexThreadLineage, [
          { threadId: started.thread.id, provider: resolvedProvider, account, fromThreadId: carriedHandoff.sourceNativeId, at: Date.now() },
        ])
      : (session.codexThreadLineage || []);
    return {
      threadId: started.thread.id,
      provider: resolvedProvider,
      account,
      lineage,
      transition: null,
      pendingProviderHandoff: carriedHandoff,
      handoffMode: carriedHandoff ? 'clean-handoff' : 'fresh-start',
    };
  }

  let sourceProvider = clean(session.codexThreadProvider);
  if (!sourceProvider) {
    const read = await client.request('thread/read', { threadId: source, includeTurns: false }, timeoutMs);
    sourceProvider = clean(read.thread?.modelProvider);
    if (!sourceProvider) throw new Error('原生会话没有返回 Provider，已保留原绑定');
  }
  const sourceAccount = clean(session.codexThreadAccount);

  if (sourceProvider === provider && sourceAccount === account) {
    try {
      const resumed = await client.request('thread/resume', { ...params, threadId: source, excludeTurns: true }, timeoutMs);
      if (resumed?.thread?.id !== source) throw Object.assign(new Error('恢复的会话与原绑定不一致'), { code: 'CODEX_SESSION_MISMATCH' });
      const resumedProvider = clean(resumed.modelProvider || resumed.thread?.modelProvider);
      if (resumedProvider && resumedProvider !== provider) throw new Error('恢复结果的 Provider 与目标不一致');
      return {
        threadId: resumed.thread.id,
        provider,
        account,
        lineage: session.codexThreadLineage || [],
        transition: session.codexThreadTransition || null,
        pendingProviderHandoff: existingHandoff,
        handoffMode: 'native-resume',
      };
    } catch (error) {
      if (!existingHandoff || !unavailable(error)) throw error;
      if (deferNewThread) {
        return {
          threadId: '',
          provider,
          account,
          lineage: session.codexThreadLineage || [],
          transition: null,
          pendingProviderHandoff: { ...existingHandoff, toProvider: provider, toAccount: account },
          handoffMode: 'clean-handoff',
          targetKey,
        };
      }
      const { threadId: _ignoredThreadId, ...startParams } = params;
      const started = await client.request('thread/start', startParams, timeoutMs);
      if (!started?.thread?.id) throw error;
      const resolvedProvider = clean(started.modelProvider || started.thread?.modelProvider) || provider;
      if (resolvedProvider !== provider) throw new Error('新会话返回的 Provider 与目标不一致');
      const lineage = appendCodexLineage(session.codexThreadLineage, [
        { threadId: started.thread.id, provider: resolvedProvider, account, fromThreadId: existingHandoff.sourceNativeId || '', at: Date.now() },
      ]);
      return {
        threadId: started.thread.id,
        provider: resolvedProvider,
        account,
        lineage,
        transition: null,
        pendingProviderHandoff: { ...existingHandoff, toProvider: resolvedProvider, toAccount: account },
        handoffMode: 'clean-handoff',
      };
    }
  }

  // Cross-provider or cross-account switch: always create a clean native thread
  // on the destination provider rather than thread/fork (which replays external
  // response_item IDs and triggers HTTP 400 on OpenAI official endpoints).
  // When deferNewThread is true (during /provider), leave codexThreadId empty
  // until the first real turn runs so Codex CLI does not mint an unpersisted
  // 0-turn thread ID that vanishes when the temporary app-server exits.
  const now = Date.now();
  let nextThreadId = '';
  let resolvedProvider = provider;
  if (!deferNewThread) {
    const { threadId: _ignoredThreadId, ...startParams } = params;
    const started = await client.request('thread/start', startParams, timeoutMs);
    if (!started?.thread?.id) throw new Error('目标渠道未返回新 thread ID');
    resolvedProvider = clean(started.modelProvider || started.thread?.modelProvider) || provider;
    if (resolvedProvider !== provider) throw new Error('新会话返回的 Provider 与目标不一致');
    nextThreadId = started.thread.id;
  }

  let pendingProviderHandoff = null;
  if (existingHandoff) {
    // Multi-hop switch A -> B -> C before user sends a message on B:
    // keep original context built from A and retarget destination to C.
    pendingProviderHandoff = {
      ...existingHandoff,
      toProvider: resolvedProvider,
      toAccount: account,
    };
  } else {
    let fallbackTurns = [];
    if (handoffMessages(session).length < 2 && typeof loadFallbackTurns === 'function') {
      try {
        fallbackTurns = await loadFallbackTurns(source);
      } catch {
        fallbackTurns = [];
      }
    }
    pendingProviderHandoff = buildCrossProviderHandoff({
      messages: handoffMessages(session),
      initialGoal: session.initialGoal,
      fallbackTurns,
      fromProvider: sourceProvider,
      fromAccount: sourceAccount,
      toProvider: resolvedProvider,
      toAccount: account,
      sourceNativeId: source,
    });
  }

  const lineageEntries = [
    { threadId: source, provider: sourceProvider, account: sourceAccount, fromThreadId: '', at: now },
  ];
  if (nextThreadId) {
    lineageEntries.push({ threadId: nextThreadId, provider: resolvedProvider, account, fromThreadId: source, at: now });
  }
  const lineage = appendCodexLineage(session.codexThreadLineage, lineageEntries);

  if (session.codexThreadTransition) {
    session.codexThreadTransition = null;
    if (typeof save === 'function') {
      try { save(); } catch {}
    }
  }

  return {
    threadId: nextThreadId,
    provider: resolvedProvider,
    account,
    lineage,
    transition: null,
    pendingProviderHandoff,
    handoffMode: 'clean-handoff',
    targetKey,
  };
}

export function commitThreadBinding(session, binding, save) {
  const previous = {
    ...normalizeThreadContinuity(session),
    ...threadUsageSnapshot(session),
    codexThreadId: session.codexThreadId,
    pendingProviderHandoff: session.pendingProviderHandoff || null,
    updatedAt: session.updatedAt,
  };
  if (binding.threadId !== session.codexThreadId) resetThreadUsage(session);
  Object.assign(session, {
    codexThreadId: binding.threadId,
    codexThreadProvider: binding.provider,
    codexThreadAccount: clean(binding.account),
    codexThreadLineage: binding.lineage,
    codexThreadTransition: binding.transition || null,
    ...(Object.prototype.hasOwnProperty.call(binding, 'pendingProviderHandoff')
      ? { pendingProviderHandoff: normalizePendingProviderHandoff(binding.pendingProviderHandoff) }
      : {}),
    updatedAt: Date.now(),
  });
  try {
    save();
  } catch (error) {
    Object.assign(session, previous);
    throw error;
  }
  return binding.threadId;
}

export function collapseContinuationEntries(entries, bindings) {
  const owners = new Map();
  for (const session of bindings.filter(Boolean)) {
    const pending = session.codexThreadTransition?.candidateThreadId;
    const internal = [...(session.codexThreadLineage || []), ...(pending ? [{ threadId: pending }] : [])];
    for (const native of internal) {
      if (native.threadId && native.threadId !== session.codexThreadId) {
        if (!owners.has(native.threadId)) owners.set(native.threadId, new Set());
        owners.get(native.threadId).add(session.id);
      }
    }
  }
  return entries.filter((entry) => !owners.has(entry.codexThreadId)
    || entry._codexOnly === false && entry.id && !owners.get(entry.codexThreadId).has(entry.id));
}
