import fs from 'node:fs';
import { createHash } from 'node:crypto';

import path from 'node:path';
import { readJsonFile, writeJsonFileAtomicSync } from '../utils/json.mjs';
import { claudeSessionArtifacts } from './session-deletion.mjs';
import { lookupClaudeModelCapability } from './cli-client.mjs';
import {
  MODEL_USAGE_NOTE,
  PROVIDER_USAGE_NOTE,
  combineFallbackMarkdown,
  formatCompactModelCatalog,
  formatCompactProviderCatalog,
  formatModelStatusSummary,
  formatProviderStatusSummary,
  pickCompatibleEffort,
} from '../feishu/cards/control-card-format.mjs';
import nativeLock from '../sessions/native-lock.cjs';
import claudeDefaults from './defaults.cjs';
const { lockDirectoryAsync } = nativeLock;
const { claudeDataRootFromConfig, readClaudeEngineDefaults, writeClaudeEngineDefaults } = claudeDefaults;

export const CLAUDE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const effortOf = (value) => String(value || '').trim().toLowerCase();

export function claudeCompactionSettings(config) {
  const home = readJsonFile(path.join(config.claudeHome, 'settings.json')) || {};
  const raw = home.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? home.autoCompactWindow;
  const window = Number(raw);
  return { window: window > 0 && Number.isFinite(window) ? window : null,
    enabled: home.autoCompactEnabled !== false && !['1', 'true'].includes(String(home.env?.DISABLE_AUTO_COMPACT || '').toLowerCase()) };
}

export function claudeHelpMarkdown({ shared = false } = {}) {
  return [
    '**Claude Bot 命令**', '',
    '`/help` — 显示帮助',
    '`/status` — 查看内核、模型、渠道、权限和工具状态',
    '`/now` / `/how` — 查看工作区、当前会话、任务和队列',
    '`/context` — 查看原生会话、请求 tokens、配置压缩窗口和最近压缩时间',
    '`/new [标题]` — 创建独立会话',
    shared ? '`/list [all]` / `/sessions [all]` — 列出全部 Claude Bot 共用的会话（`/list all` 含本机原生 CLI 会话）；序号以最近一次列表为准' : '`/list [all]` / `/sessions` — 列出当前 Bot 的会话',
    '`/switch <序号或ID>` — 切换会话',
    '`/rename 新标题` / `/rename <序号> 新标题` — 修改当前或指定会话名称',
    '`/delete 序号或ID` — 预览删除，支持 `1 2 3`、`1-18`、`3-7 8-12`',
    shared ? '`/confirm delete <序号或区间>` — 从所有 Claude Bot 的共享会话库删除；保留工作区文件' : '`/confirm delete <序号或区间>` — 确认删除当前 Bot 的本地会话记录；保留工作区文件',
    '`/reset` — 清空当前会话上下文，保留模型与渠道设置',
    '`/provider` / `/provider list` — 查看当前渠道或全部 Claude 渠道',
    '`/provider <id>` / `/provider save <id>` / `/provider clear` — 切换渠道、保存为全部 Claude Bot 引擎默认或恢复默认',
    '`/provider shortcuts` — 查看渠道快捷方式',
    '`/model` / `/model list` / `/model capability` — 查看当前模型、刷新渠道模型或查看 CLI 强度选项',
    '`/model <模型ID> [强度]` — 切换当前会话模型和思考强度',
    '`/model effort <强度|clear>` / `/model reasoning <强度|clear>` / `/effort <强度|clear>` — 切换或清除强度覆盖',
    '`/model save [模型ID] [强度]` / `/model save effort <强度>` — 保存为全部 Claude Bot 引擎默认',
    '`/model clear` — 恢复 Claude 引擎默认模型与强度',
    '`/model test <模型ID>` — 独立短请求测活，不续写当前会话',
    '`/compact [保留重点]` — 调用 Claude 原生手动压缩；任务运行中请先等结束或 /stop',
    '`/steer <补充内容>` — 向运行中的同一个 Claude 任务追加指令，在工具调用结束后读取',
    '`/stop` — 停止当前任务',
    '`/stop queue` — 停止当前任务并清空当前聊天等待队列',
    '`/stop all` / `/stopall` — 停止当前任务并清空本 Bot 全部等待队列',
    '`/queue` / `/clearqueue [all]` / `/clearqueueall` — 查看或清空等待队列',
    '`/cron help` — 定时任务：例如 `/cron add 每天 09:00 <提示词>`、`/cron list`、`/cron del <编号>`',
    '`/approve 请求码` / `/deny 请求码` — 回答工具授权请求', '',
    `强度：low、medium、high、xhigh、max。切换自动保存于当前${shared ? '共享' : ''}会话；save 同步为全部 Claude Bot 引擎默认，下一轮生效。`,
    shared ? '各 Bot 当前选择独立；同一共享会话同时只允许一个 Bot 执行。' : '',
    '自定义 /技能名 交给 Claude 原生 CLI；普通消息正文原样传递。',
    'Codex 原生 Goal 与 Codex Fast 不适用于 Claude CLI；/goal、/fast 会说明这一限制。',
  ].join('\n');
}

export function createClaudeCommands({ config, settings, botConfiguration, providers, saveSessions,
  activeJobs, getChatState, getSession, queueSummary = () => '无', testModel,
  refreshModels = null, probeCapabilities = null, now = Date.now, sharedSessions, resolveSession, accessContextFor,
  onConfigChange = null, onProviderSwitched = null, hasWarm = null, hasBackground = null, backgroundTaskCount = null,
  getInteractionFeatures = null, log = null }) {
  const dataRoot = claudeDataRootFromConfig(config);
  const MODEL_LIST_TTL_MS = 5 * 60_000;
  const modelListCache = new Map();
  let catalogGeneration = 0;
  function modelListCacheKey(provider) {
    const credential = provider.envKey && process.env[provider.envKey];
    const credHash = credential ? createHash('sha256').update(credential).digest('hex').slice(0, 12) : '';
    return [provider.id, provider.authMode, provider.accountId || '', String(provider.baseUrl || '').replace(/\/+$/, ''), credHash, catalogGeneration].join('|');
  }
  function currentProvider(session) { return providers().find((p) => p.id === settings(session).provider); }
  function isProviderReady(p) {
    if (!p) return false;
    if (p.authMode === 'official') return p.credentialAvailable !== false && Boolean(p.oauthToken || p.authHome || process.env[p.envKey]);
    return Boolean(p.envKey && process.env[p.envKey]);
  }
  function liveEffortsFor(model, capabilitiesMap = {}) {
    const cap = lookupClaudeModelCapability(model, capabilitiesMap);
    if (cap && Array.isArray(cap.supportedEffortLevels) && cap.supportedEffortLevels.length) {
      return { efforts: cap.supportedEffortLevels, capability: cap, fromLive: true };
    }
    return { efforts: [...CLAUDE_EFFORTS], capability: null, fromLive: false };
  }
  async function sendModelCardOrReply(event, session, markdownText, reply, {
    models = null,
    capMap = null,
    title = '🤖 Claude 模型与思考强度',
    collapsibleTitle = '',
    collapsibleMarkdown = '',
    collapsibleExpanded = false,
    usageNote = MODEL_USAGE_NOTE,
  } = {}) {
    const selected = settings(session);
    const provider = currentProvider(session);
    const effectiveCapMap = capMap || provider?.modelCapabilities || {};
    const rawModels = Array.isArray(models) && models.length
      ? models
      : (Array.isArray(provider?.models) && provider.models.length ? provider.models : [selected.model]);
    const modelOptions = [...new Set(rawModels.filter(Boolean))].map((m) => {
      const cap = lookupClaudeModelCapability(m, effectiveCapMap);
      return {
        id: m,
        efforts: Array.isArray(cap?.supportedEffortLevels) ? cap.supportedEffortLevels : [],
        current: m === selected.model,
      };
    });
    const { efforts } = liveEffortsFor(selected.model, effectiveCapMap);
    const sentAsCard = await getInteractionFeatures?.()?.sendModelControlCard?.({
      chatId: event.chat_id,
      chatType: event.chat_type || '',
      sourceMessageId: event.message_id || event.id || '',
      markdownText,
      models: modelOptions,
      currentModel: selected.model,
      efforts,
      currentEffort: selected.reasoning,
      title,
      collapsibleTitle,
      collapsibleMarkdown,
      collapsibleExpanded,
      usageNote,
    });
    if (!sentAsCard) await reply(combineFallbackMarkdown(markdownText, collapsibleMarkdown, usageNote));
  }
  async function sendProviderCardOrReply(event, session, markdownText, reply, {
    title = '🔌 Claude 渠道与默认设置',
    collapsibleTitle = '',
    collapsibleMarkdown = '',
    collapsibleExpanded = false,
    usageNote = PROVIDER_USAGE_NOTE,
  } = {}) {
    const selected = settings(session);
    const providerOptions = providers().map((p) => ({
      id: p.id,
      label: p.authMode === 'official'
        ? `${p.name || '官方账号'}${isProviderReady(p) ? '' : ' (需重登)'}`
        : (p.name && p.name !== p.id ? p.name : ''),
      current: p.id === selected.provider,
    }));
    const sentAsCard = await getInteractionFeatures?.()?.sendProviderControlCard?.({
      chatId: event.chat_id,
      chatType: event.chat_type || '',
      sourceMessageId: event.message_id || event.id || '',
      markdownText,
      providers: providerOptions,
      currentProvider: selected.provider,
      efforts: [...CLAUDE_EFFORTS],
      currentEffort: selected.reasoning,
      title,
      collapsibleTitle,
      collapsibleMarkdown,
      collapsibleExpanded,
      usageNote,
    });
    if (!sentAsCard) await reply(combineFallbackMarkdown(markdownText, collapsibleMarkdown, usageNote));
  }
  function persistDefaults(patch, { enginePatch = null, providerMeta = null } = {}) {
    if (!config.claudeBotConfig) throw new Error('当前 Bot 没有可写的默认配置路径');
    const bot = botConfiguration();
    const provider = { ...bot.provider, ...patch };
    const nativePath = path.join(config.claudeHome, 'settings.json');
    const originalNative = readJsonFile(nativePath);
    const native = structuredClone(originalNative || {});
    if (provider.model) {
      native.model = provider.model;
      native.modelSettings = { ...native.modelSettings,
        [provider.model]: { ...native.modelSettings?.[provider.model], effortLevel: provider.reasoning || 'high' } };
    }
    const nowIso = new Date(now()).toISOString();
    // The Bot file is authoritative for subsequent launches. Preserve all unrelated settings.
    writeJsonFileAtomicSync(nativePath, native);
    try { writeJsonFileAtomicSync(config.claudeBotConfig, { ...bot, provider, configurationChangedAt: nowIso }); }
    catch (error) {
      // Roll back this operation's own native-settings write if the authoritative Bot write failed.
      if (originalNative) writeJsonFileAtomicSync(nativePath, originalNative);
      else fs.rmSync(nativePath, { force: true });
      throw error;
    }
    if (dataRoot) {
      writeClaudeEngineDefaults(dataRoot, enginePatch || patch, {
        currentBotConfig: config.claudeBotConfig,
        providerMeta,
        nowIso,
      });
    }
  }
  function changed(session) { session.updatedAt = now(); saveSessions(); }
  function validEffort(raw) {
    const value = effortOf(raw);
    if (!CLAUDE_EFFORTS.has(value)) throw new Error('Claude 可用强度：low、medium、high、xhigh、max');
    return value;
  }
  function modelStatus(session, notice = '', { capMap = null } = {}) {
    const selected = settings(session);
    const provider = currentProvider(session);
    const bot = botConfiguration();
    const engineDefaults = dataRoot ? readClaudeEngineDefaults(dataRoot) : null;
    const botTs = Date.parse(bot?.configurationChangedAt || '') || 0;
    const defTs = Date.parse(engineDefaults?.updatedAt || '') || 0;
    const botNewer = botTs > 0 && defTs > 0 && botTs > defTs;
    const modelFromEngine = !botNewer && Boolean(engineDefaults?.model)
      && (!engineDefaults.modelProvider || engineDefaults.modelProvider === selected.provider)
      && engineDefaults.model === selected.model;
    const effortFromEngine = !botNewer && Boolean(engineDefaults?.reasoning)
      && engineDefaults.reasoning === selected.reasoning;
    const permLabel = selected.permissionMode === 'bypassPermissions'
      ? '`完全授权（bypassPermissions）`'
      : `\`${selected.permissionMode}\``;
    const { efforts } = liveEffortsFor(selected.model, capMap || provider?.modelCapabilities || {});
    return formatModelStatusSummary({
      notice,
      sessionTitle: session?.title || '未命名会话',
      sessionId: session?.id || '-',
      model: selected.model,
      modelSource: session.modelOverride ? '会话覆盖' : modelFromEngine ? '引擎默认' : 'Bot 默认',
      effort: selected.reasoning,
      effortSource: session.reasoningOverride ? '会话覆盖' : effortFromEngine ? '引擎默认' : 'Bot 默认',
      efforts,
      provider: selected.provider,
      providerLabel: provider?.name || '',
      permissionLabel: permLabel,
    });
  }
  function providerStatus(session, notice = '') {
    const selected = settings(session);
    const p = currentProvider(session);
    const extraLines = [];
    if (p && !isProviderReady(p)) {
      extraLines.push('⚠️ 当前渠道凭据不可用，请在客户端配置或重新登录');
    }
    return formatProviderStatusSummary({
      notice,
      sessionTitle: session?.title || '未命名会话',
      sessionId: session?.id || '-',
      provider: p?.id || selected.provider,
      providerLabel: p?.name || '',
      providerSource: session.providerOverride ? '会话覆盖' : '默认配置',
      model: selected.model,
      effort: selected.reasoning,
      extraLines,
    });
  }
  async function fetchModels(provider, { forceRefresh = false } = {}) {
    if (provider?.authMode === 'official') {
      if (refreshModels) {
        const refreshed = await refreshModels(provider);
        return Array.isArray(refreshed) ? refreshed : (refreshed?.models || provider.models || [provider.model]);
      }
      if (!probeCapabilities) return provider.models || [provider.model];
      const probed = await probeCapabilities(provider, { forceRefresh });
      return probed.models?.length ? probed.models : (provider.models || [provider.model]);
    }
    if (refreshModels) return refreshModels(provider);
    const apiKey = process.env[provider.envKey];
    if (!apiKey) throw new Error('渠道密钥不可用，请在客户端配置并应用');
    const url = `${provider.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')}/v1/models`;
    const headers = { 'anthropic-version': '2023-06-01',
      ...(provider.auth === 'x-api-key' ? { 'x-api-key': apiKey } : { authorization: `Bearer ${apiKey}` }) };
    let response;
    try { response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) }); }
    catch { throw new Error('渠道 /models 查询超时或网络不可用'); }
    if (!response.ok) throw new Error(`渠道 /models 返回 HTTP ${response.status}`);
    let body;
    try { body = await response.json(); } catch { throw new Error('渠道 /models 未返回有效 JSON'); }
    const models = (body.data || body.models || []).map((m) => typeof m === 'string' ? m : m.id).filter((m) => typeof m === 'string' && m);
    if (!models.length) throw new Error('渠道 /models 没有返回模型');

    return [...new Set(models)];
  }
  async function fetchLiveCapabilities(provider, { forceRefresh = false } = {}) {
    if (!probeCapabilities || !provider) {
      return { ok: false, modelCapabilities: provider?.modelCapabilities || {}, models: provider?.models || [], error: '未启用实时探针' };
    }
    try {
      const probed = await probeCapabilities(provider, { forceRefresh });
      return {
        ok: true,
        fromCache: Boolean(probed.fromCache),
        models: probed.models || [],
        modelCapabilities: probed.modelCapabilities || {},
        account: probed.account || null,
        claudeCodeVersion: probed.claudeCodeVersion || '',
      };
    } catch (error) {
      return {
        ok: false,
        modelCapabilities: provider?.modelCapabilities || {},
        models: provider?.models || [],
        error: String(error?.message || error),
      };
    }
  }
  async function handle(event, command, reply) {
    const accessCtx = accessContextFor ? accessContextFor(event) : undefined;
    const args = command.rest.trim().split(/\s+/).filter(Boolean);
    const action = (args[0] || '').toLowerCase();
    if (command.name === '/help') { await reply(claudeHelpMarkdown({ shared: Boolean(sharedSessions) })); return true; }
    if (!['/status', '/context', '/how', '/now', '/rename', '/provider', '/model', '/effort'].includes(command.name)) return false;
    const session = getSession(event.chat_id, accessCtx);
    if (['/status', '/context', '/how', '/now'].includes(command.name)) {
      const selected = settings(session); const job = activeJobs.get(event.chat_id);
      const compact = claudeCompactionSettings(config);
      const runtime = readJsonFile(path.join(config.stateDir, 'claude-runtime.json')) || {};
      await reply([`**Claude Bot ${command.name === '/context' ? '上下文' : '状态'}**`,
        '',
        '内核：`Claude Code CLI`', `Bot：\`${config.larkProfile}\``, `工作区：\`${config.workspace}\``,
        `当前会话：\`${session.title || '未命名会话'}\` (${session.id})`, `原生会话：${session.claudeSessionId ? `\`${session.claudeSessionId}\`` : '尚未创建'}`,
        `会话索引：\`${sharedSessions?.catalogFile || path.join(config.stateDir, 'sessions.json')}\``,
        `会话模式：${sharedSessions ? '全部 Claude Bot 共用；当前选择各自独立' : '当前 Bot 独立'}`,
        `Claude Home：\`${config.claudeHome}\``,
        ...(sharedSessions ? [`原生会话 Home：\`${sharedSessions.sessionHome(session)}\``, `会话工作区：\`${session.claudeWorkspace || config.workspace}\``] : []),
        `渠道：\`${selected.provider}\``, `模型：\`${selected.model}\``, `思考强度：\`${selected.reasoning}\``,
        `权限模式：${selected.permissionMode === 'bypassPermissions' ? '`完全授权（bypassPermissions）`' : `\`${selected.permissionMode}\``}`,
        `任务：${job
          ? '运行中'
          : (hasBackground?.(event.chat_id)
            ? `后台保活中（${Math.max(1, Number(backgroundTaskCount?.(event.chat_id) || 0))} 个后台任务运行中，完成后会自动推送结果到本聊天；可发消息续问或 /stop 停止）`
            : `空闲${hasWarm?.(event.chat_id) ? '（温热保活就绪，下轮免冷启动）' : ''}`)}`, `队列：${queueSummary(event.chat_id)}`,
        (() => {
          const cu = session.lastContextUsage;
          if (cu?.usedTokens != null && Number(cu?.contextWindow || 0) > 0) {
            const pct = cu.percent != null ? `${cu.percent}% / ` : '';
            return `当前窗口：${pct}${Number(cu.usedTokens).toLocaleString('en-US')} / ${Number(cu.contextWindow).toLocaleString('en-US')} tokens`;
          }
          return `当前请求上下文：${cu?.usedTokens != null ? `${Number(cu.usedTokens).toLocaleString('en-US')} tokens（容量未提供）` : '未知'}`;
        })(),
        `配置压缩窗口：${compact.window ? `${compact.window.toLocaleString('en-US')} tokens` : '由 Claude Code 决定'}；自动压缩${compact.enabled ? '开启' : '关闭'}`,
        '实际触发时间由原生 CLI 决定，配置窗口不等于固定触发点。',
        `上次压缩：${session.lastCompactedAt ? new Date(session.lastCompactedAt).toLocaleString('zh-CN') : '未观察到'}`,
        `MCP：${runtime.mcpServers?.map((m) => `\`${m.name}\`（${m.status || '已发现'}）`).join('、') || '尚无本轮发现记录'}`,
        `Skills：${runtime.skills?.length ?? '未知'} 个；共享工具目录：${config.claudeToolsRoot ? `\`${config.claudeToolsRoot}\`` : '未配置'}`,
      ].join('\n')); return true;
    }
    if (command.name === '/rename') {
      if (activeJobs.has(event.chat_id)) throw new Error('当前会话正在运行，请等待本轮结束后再重命名。');
      const match = command.rest.trim().match(/^(\d+)\s+(.+)$/s);
      if (!command.rest.trim() || /^\d+$/.test(command.rest.trim())) {
        await reply('用法：/rename 新标题；或 /rename <list序号> 新标题。'); return true;
      }
      const target = match ? (resolveSession ? resolveSession(event, match[1]) : getChatState(event.chat_id, accessCtx).sessions[Number(match[1]) - 1]) : session;
      if (!target) throw new Error(`未找到可访问的会话：${match ? match[1] : ''}，请先发送 /list 查看可用序号。`);
      const title = (match ? match[2] : command.rest).trim().replace(/[\r\n]+/g, ' ').slice(0, 120);
      if (target.claudeSessionId) {
        for (const file of claudeSessionArtifacts(sharedSessions ? sharedSessions.sessionHome(target) : config.claudeHome, target.claudeSessionId).filter((p) => p.endsWith('.jsonl'))) {
          fs.appendFileSync(file, JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: target.claudeSessionId }) + '\n', 'utf8');
        }
      }
      target.title = title; changed(target); await reply(`会话已命名为：${title}`); return true;
    }
    if (command.name === '/provider') {
      if (!action || (action === 'list' && !args[1]) || ['status', 'view'].includes(action)) {
        const activeId = settings(session).provider;
        const providerView = formatCompactProviderCatalog({
          providers: providers().map((p) => ({
            id: p.id,
            name: p.name,
            tag: p.authMode === 'official'
              ? `官方订阅账号${p.subscriptionType ? ` (${p.subscriptionType})` : ''}`
              : '第三方渠道',
            warning: isProviderReady(p) ? '' : '需重登/未配置',
            current: p.id === activeId,
          })),
          activeProviderId: activeId,
        });
        const summaryMd = providerStatus(session);
        const bodyMd = providerView.inlineMarkdown ? `${summaryMd}\n\n${providerView.inlineMarkdown}` : summaryMd;
        await sendProviderCardOrReply(event, session, bodyMd, reply, {
          title: action === 'list' ? '🔌 Claude 渠道列表' : '🔌 Claude 渠道与默认设置',
          collapsibleTitle: providerView.collapsibleTitle,
          collapsibleMarkdown: providerView.collapsibleMarkdown,
          collapsibleExpanded: false,
        });
        return true;
      }
      if (['shortcuts', 'shortcut', 'bundles', 'bundle'].includes(action) || (action === 'list' && ['shortcuts', 'shortcut', 'bundles', 'bundle'].includes(args[1]))) {
        await reply('Claude 当前未配置旧渠道组合快捷方式。使用 /provider list 查看真实渠道与官方账号。'); return true;
      }
      if (activeJobs.has(event.chat_id)) throw new Error('请在当前任务结束后更换渠道');
      if (['clear', 'default', 'reset'].includes(action)) {
        const prevProviderId = (() => { try { return settings(session).provider; } catch { return ''; } })();
        await onConfigChange?.(event.chat_id, 'provider-change');
        session.providerOverride = ''; session.modelOverride = ''; session.reasoningOverride = '';
        const nextProviderId = (() => { try { return settings(session).provider; } catch { return ''; } })();
        const handoffMode = onProviderSwitched?.(session, nextProviderId, prevProviderId) || 'unchanged';
        changed(session);
        const clearTitle = handoffMode === 'clean-handoff'
          ? '已恢复 Claude 引擎默认渠道，并通过跨渠道上下文承接保留历史与工作区'
          : handoffMode === 'restored-original'
            ? '已恢复 Claude 引擎默认渠道，并无损恢复原原生会话'
            : '已恢复 Claude 引擎默认渠道、模型与强度';
        await sendProviderCardOrReply(event, session, providerStatus(session, clearTitle), reply); return true;
      }
      const persist = action === 'save';
      const tailArgs = persist ? args.slice(1) : [...args];
      if (persist && tailArgs.length === 0) {
        const current = settings(session);
        const p = currentProvider(session);
        if (!p || !isProviderReady(p)) throw new Error('Claude 渠道或官方账号凭据不可用，请在客户端配置并登录/应用');
        await onConfigChange?.(event.chat_id, 'provider-change');
        persistDefaults(
          { mode: 'claude', id: p.id, name: p.name, authMode: p.authMode || 'api-key',
            ...(p.authMode === 'official' ? { accountAlias: p.accountAlias || p.id, authKind: p.authKind || 'oauth-token', authHome: p.authHome || '' } : {}),
            baseUrl: p.baseUrl, envKey: p.envKey, wireApi: p.wireApi || 'anthropic-messages', model: current.model, reasoning: current.reasoning },
          { enginePatch: { provider: p.id, model: current.model, modelProvider: p.id, reasoning: current.reasoning }, providerMeta: p },
        );
        catalogGeneration += 1;
        modelListCache.clear();
        session.providerOverride = ''; session.modelOverride = ''; session.reasoningOverride = '';
        changed(session);
        await sendProviderCardOrReply(event, session, providerStatus(session, '已将当前渠道、模型与强度保存为全部 Claude Bot 引擎默认'), reply); return true;
      }
      if (!tailArgs[0] || tailArgs.length > 2) throw new Error('用法：/provider <id> [强度]；或 /provider save [id] [强度]');
      const cmdStartedAt = now();
      const id = tailArgs[0];
      const requestedEffort = tailArgs[1] ? validEffort(tailArgs[1]) : null;
      const p = providers().find((item) => item.id === id);
      if (!p || !isProviderReady(p)) throw new Error('Claude 渠道或官方账号凭据不可用，请在客户端配置并登录/应用');
      await onConfigChange?.(event.chat_id, 'provider-change');
      const prevSettings = settings(session);
      let targetModels = Array.isArray(p.models) && p.models.length ? [...p.models] : [p.model];
      let targetCaps = p.modelCapabilities || {};
      const [modelsOutcome, capsOutcome] = await Promise.allSettled([
        fetchModels(p, { forceRefresh: false }),
        fetchLiveCapabilities(p, { forceRefresh: false }),
      ]);
      if (modelsOutcome.status === 'fulfilled' && Array.isArray(modelsOutcome.value) && modelsOutcome.value.length) {
        targetModels = modelsOutcome.value;
      }
      const capRes = capsOutcome.status === 'fulfilled' && capsOutcome.value ? capsOutcome.value : { ok: false };
      if (capRes.ok && Object.keys(capRes.modelCapabilities || {}).length) {
        targetCaps = capRes.modelCapabilities;
        if (p.authMode === 'official' && capRes.models?.length) targetModels = capRes.models;
      }
      const modelCompatible = Boolean(prevSettings.model && targetModels.includes(prevSettings.model));
      const nextModel = modelCompatible ? prevSettings.model : (p.model || targetModels[0]);
      const { efforts: allowedEfforts, fromLive } = liveEffortsFor(nextModel, targetCaps);
      if (requestedEffort && fromLive && !allowedEfforts.includes(requestedEffort)) {
        throw new Error(`模型 ${nextModel} 当前实时支持的思考强度为：${allowedEfforts.join('、')}`);
      }
      const nextEffort = requestedEffort
        || (allowedEfforts.includes(prevSettings.reasoning)
          ? prevSettings.reasoning
          : (allowedEfforts.includes(p.effort) ? p.effort : (allowedEfforts.includes('high') ? 'high' : allowedEfforts[0] || 'high')));
      const compatNote = !modelCompatible && prevSettings.model && nextModel !== prevSettings.model
        ? `\n（原模型 \`${prevSettings.model}\` 不在目标渠道目录中，已自动切换为 \`${nextModel}\`）`
        : '';
      if (persist) {
        persistDefaults(
          { mode: 'claude', id: p.id, name: p.name, authMode: p.authMode || 'api-key',
            ...(p.authMode === 'official' ? { accountAlias: p.accountAlias || p.id, authKind: p.authKind || 'oauth-token', authHome: p.authHome || '' } : {}),
            baseUrl: p.baseUrl, envKey: p.envKey, wireApi: p.wireApi || 'anthropic-messages', model: nextModel, reasoning: nextEffort },
          { enginePatch: { provider: p.id, model: nextModel, modelProvider: p.id, reasoning: nextEffort }, providerMeta: p },
        );
        catalogGeneration += 1;
        modelListCache.clear();
        session.providerOverride = ''; session.modelOverride = ''; session.reasoningOverride = '';
      } else {
        session.providerOverride = p.id; session.modelOverride = nextModel; session.reasoningOverride = nextEffort;
      }
      const handoffMode = onProviderSwitched?.(session, p.id, prevSettings.provider) || 'unchanged';
      changed(session);
      const switchTitle = handoffMode === 'clean-handoff'
        ? (persist
          ? '已通过跨渠道上下文承接切换并保存为全部 Claude Bot 引擎默认渠道（历史与工作区保留）'
          : '已通过跨渠道上下文承接切换当前会话渠道（历史与工作区保留）')
        : handoffMode === 'restored-original'
          ? (persist
            ? '已切回原渠道并无损恢复原生会话，并保存为全部 Claude Bot 引擎默认渠道'
            : '已切回原渠道并无损恢复原生会话')
          : (persist
            ? '已切换并保存为全部 Claude Bot 引擎默认渠道'
            : '已切换当前会话渠道');
      await sendProviderCardOrReply(event, session, `${providerStatus(session, switchTitle)}${compatNote}`, reply);
      log?.('INFO', 'command completed', {
        command: '/provider',
        action: persist ? 'save' : 'switch',
        provider: p.id,
        model: nextModel,
        durationMs: Math.max(0, now() - cmdStartedAt),
        cacheHit: Boolean(capRes?.fromCache),
      });
      return true;
    }
    if (!['/model', '/effort'].includes(command.name)) return false;
    if (command.name === '/effort') {
      if (!action || ['status', 'view'].includes(action)) { await sendModelCardOrReply(event, session, modelStatus(session), reply); return true; }
      if (action === 'save') args.splice(0, 1, 'save', 'effort');
      else args.unshift('effort');
    }
    const op = (args[0] || '').toLowerCase();
    if (!op || ['status', 'view'].includes(op)) { await sendModelCardOrReply(event, session, modelStatus(session), reply); return true; }
    const provider = currentProvider(session);
    if (['list', 'refresh'].includes(op)) {
      let models = provider.models || [provider.model]; let notice = '';
      const force = op === 'refresh';
      const key = modelListCacheKey(provider);
      const cached = !force && modelListCache.get(key);
      const hit = cached && now() - cached.fetchedAt < MODEL_LIST_TTL_MS;
      let capRes = { ok: false, modelCapabilities: provider.modelCapabilities || {} };
      if (hit) {
        ({ models, capRes } = cached);
      } else try {
        if (provider.authMode === 'official' && !refreshModels) {
          capRes = await fetchLiveCapabilities(provider, { forceRefresh: force });
          if (capRes.models.length) models = capRes.models;
          if (!capRes.ok && probeCapabilities) throw new Error(capRes.error);
        } else {
          [models, capRes] = await Promise.all([
            fetchModels(provider, { forceRefresh: force }),
            fetchLiveCapabilities(provider, { forceRefresh: force }),
          ]);
        }
        modelListCache.set(key, { models, capRes, fetchedAt: now() });
        if (provider.authMode !== 'official' && config.claudeProviderCatalog && fs.existsSync(config.claudeProviderCatalog)) {
          // Hold the shared cross-process lock around catalog read-modify-write so desktop & bridge edits never clobber each other.
          const lockDir = path.join(path.dirname(config.claudeProviderCatalog), 'claude-providers.lock');
          const releaseLock = await lockDirectoryAsync(lockDir, { purpose: 'claude-providers', bot: config.larkProfile || 'bridge' }, 3000);
          try {
            const catalog = JSON.parse(fs.readFileSync(config.claudeProviderCatalog, 'utf8').replace(/^\uFEFF/, ''));
            const current = catalog.providers.find((p) => p.id === provider.id);
            if (current) {
              current.models = models;
              writeJsonFileAtomicSync(config.claudeProviderCatalog, catalog);
            }
          } finally {
            releaseLock();
          }
        }
      } catch (error) { notice = `\n查询失败：${error.message}；以下使用已保存的模型列表。`; }
      const capMap = capRes.modelCapabilities || provider.modelCapabilities || {};
      const activeModel = settings(session).model;
      const sourceLabel = provider.authMode === 'official'
        ? (capRes.ok ? '原生 CLI 实时探测' : '已保存目录')
        : (capRes.ok ? '渠道实时 /v1/models + 原生 CLI 实时能力' : '渠道实时 /v1/models');
      const summaryMd = modelStatus(session, '', { capMap });
      const catalogView = formatCompactModelCatalog({
        sourceLabel: hit ? sourceLabel + '（缓存）' : sourceLabel,
        models: models.map((m) => {
          const cap = lookupClaudeModelCapability(m, capMap);
          return {
            id: m,
            efforts: Array.isArray(cap?.supportedEffortLevels) ? cap.supportedEffortLevels : [],
            current: m === activeModel,
          };
        }),
        currentModel: activeModel,
        warningNote: notice.trim(),
      });
      await sendModelCardOrReply(event, session, summaryMd, reply, {
        models,
        capMap,
        title: '🤖 Claude 模型列表',
        collapsibleTitle: catalogView.collapsibleTitle,
        collapsibleMarkdown: catalogView.detailMarkdown,
        collapsibleExpanded: false,
      });
      return true;
    }
    if (['capability', 'capabilities'].includes(op)) {
      const activeModel = settings(session).model;
      const [modelsOutcome, capsOutcome] = await Promise.allSettled([
        fetchModels(provider, { forceRefresh: true }),
        fetchLiveCapabilities(provider, { forceRefresh: true }),
      ]);
      let liveLine = '';
      if (modelsOutcome.status === 'fulfilled') {
        const liveModels = modelsOutcome.value;
        liveLine = liveModels.includes(activeModel)
          ? `渠道实时核验：\`${activeModel}\` 在 \`${provider.id}\` 实时目录中可见（共 ${liveModels.length} 个模型）`
          : `渠道实时核验：⚠️ \`${activeModel}\` 当前不在 \`${provider.id}\` 实时目录中（共 ${liveModels.length} 个模型）`;
      } else {
        liveLine = `渠道实时核验：暂不可用（${modelsOutcome.reason?.message || modelsOutcome.reason}）`;
      }
      const capRes = capsOutcome.status === 'fulfilled' && capsOutcome.value ? capsOutcome.value : { ok: false, modelCapabilities: {} };
      const { efforts, capability, fromLive } = liveEffortsFor(activeModel, capRes.modelCapabilities);
      const effortSource = capRes.ok && fromLive
        ? `原生 CLI 实时探测（v${capRes.claudeCodeVersion || 'live'}）`
        : '本地默认兜底（CLI 实时探针暂不可用）';
      const detailParts = [];
      if (capability?.resolvedModel && capability.resolvedModel !== activeModel) detailParts.push(`映射模型 \`${capability.resolvedModel}\``);
      if (capability?.supportsAdaptiveThinking) detailParts.push('支持自适应思考');
      if (capability && capability.supportsThinkingOff === false) detailParts.push('不支持关闭思考');
      await reply([
        '**Claude 模型能力说明**',
        `当前模型：\`${activeModel}\` · 思考强度：\`${settings(session).reasoning}\` · 渠道：\`${provider.id}\``,
        liveLine,
        `实时支持强度：${efforts.map((e) => `\`${e}\``).join('、')}（来源：${effortSource}）`,
        ...(detailParts.length ? [`模型特性：${detailParts.join(' · ')}`] : []),
        '',
        '用法：`/model effort high`、`/effort high`、`/model <模型ID> high`、`/model test <模型ID>`',
      ].join('\n')); return true;
    }
    if (op === 'test') {
      const model = args[1] || settings(session).model;
      if (!(provider.models || [provider.model]).includes(model)) throw new Error('模型不在渠道列表中，请先 /model list');
      if (activeJobs.has(event.chat_id)) throw new Error('请在当前任务结束后测试模型');
      const result = await testModel(event, session, model);
      await reply(`Claude 模型测试成功\n模型：${model}\n渠道：${provider.id}\n耗时：${result.durationMs} ms\n结果：${result.text}`); return true;
    }
    if (activeJobs.has(event.chat_id)) throw new Error('当前任务运行中不能切换模型，请等待完成或 /stop 后再执行 /model。');
    if (['clear', 'default', 'reset'].includes(op)) {
      await onConfigChange?.(event.chat_id, 'model-change');
      session.modelOverride = ''; session.reasoningOverride = ''; changed(session);
      await sendModelCardOrReply(event, session, modelStatus(session, '已恢复 Claude 引擎默认模型与强度'), reply); return true;
    }
    const persist = op === 'save';
    if (persist) args.shift();
    if (persist && !args.length) {
      const current = settings(session);
      await onConfigChange?.(event.chat_id, 'model-change');
      persistDefaults(
        { mode: 'claude', id: provider.id, name: provider.name, authMode: provider.authMode || 'api-key',
          ...(provider.authMode === 'official' ? { accountAlias: provider.accountAlias || provider.id, authKind: provider.authKind || 'oauth-token', authHome: provider.authHome || '' } : {}),
          baseUrl: provider.baseUrl, envKey: provider.envKey, wireApi: provider.wireApi || 'anthropic-messages', model: current.model, reasoning: current.reasoning },
        { enginePatch: { model: current.model, modelProvider: provider.id, reasoning: current.reasoning } },
      );
      session.modelOverride = ''; session.reasoningOverride = '';
      changed(session);
      await sendModelCardOrReply(event, session, modelStatus(session, '已保存为全部 Claude Bot 引擎默认模型与强度'), reply);
      return true;
    }
    const effortOnly = ['effort', 'reasoning'].includes((args[0] || '').toLowerCase());
    if (!args[0] || args.length > 2) throw new Error('用法：/model <模型ID> [强度]；/model effort <强度|clear>；可加 save 保存为引擎默认');
    if (effortOnly && !persist && ['clear', 'default', 'reset'].includes(effortOf(args[1]))) {
      await onConfigChange?.(event.chat_id, 'effort-change');
      session.reasoningOverride = '';
      changed(session);
      await sendModelCardOrReply(event, session, modelStatus(session, '已清除会话思考强度覆盖，恢复默认'), reply);
      return true;
    }
    const model = effortOnly ? settings(session).model : args[0];
    let effort = effortOnly || args[1] ? validEffort(args[1]) : null;
    let autoEffortNote = '';
    let capResForCard = null;
    if (effort) {
      capResForCard = await fetchLiveCapabilities(provider, { forceRefresh: false });
      const { efforts: allowedEfforts, fromLive } = liveEffortsFor(model, capResForCard.modelCapabilities);
      if (fromLive && !allowedEfforts.includes(effort)) {
        throw new Error(`模型 ${model} 当前实时支持的思考强度为：${allowedEfforts.join('、')}`);
      }
    } else if (!effortOnly) {
      capResForCard = await fetchLiveCapabilities(provider, { forceRefresh: false });
      const { efforts: allowedEfforts, fromLive } = liveEffortsFor(model, capResForCard.modelCapabilities);
      if (fromLive) {
        const compat = pickCompatibleEffort(settings(session).reasoning, allowedEfforts);
        if (compat.adjusted) {
          effort = compat.effort;
          autoEffortNote = `（原强度 \`${compat.previous}\` 不适用于 \`${model}\`，已自动调整为 \`${compat.effort}\`）`;
        }
      }
    }
    if (!(provider.models || [provider.model]).includes(model)) {
      let liveModels = [];
      try { liveModels = await fetchModels(provider, { forceRefresh: true }); } catch {}
      if (!liveModels.includes(model)) throw new Error('模型不在该渠道列表中，请先 /model list');
    }
    await onConfigChange?.(event.chat_id, effortOnly ? 'effort-change' : 'model-change');
    if (persist) {
      if (effortOnly) {
        persistDefaults({ reasoning: effort }, { enginePatch: { reasoning: effort } });
        session.reasoningOverride = '';
      } else {
        const nextEffort = effort || settings(session).reasoning;
        persistDefaults(
          { mode: 'claude', id: provider.id, name: provider.name, authMode: provider.authMode || 'api-key',
            ...(provider.authMode === 'official' ? { accountAlias: provider.accountAlias || provider.id, authKind: provider.authKind || 'oauth-token', authHome: provider.authHome || '' } : {}),
            baseUrl: provider.baseUrl, envKey: provider.envKey, wireApi: provider.wireApi || 'anthropic-messages',
            model, reasoning: nextEffort },
          { enginePatch: { model, modelProvider: provider.id, reasoning: nextEffort } },
        );
        session.modelOverride = '';
        session.reasoningOverride = '';
      }
    } else {
      if (!effortOnly) session.modelOverride = model;
      if (effort) session.reasoningOverride = effort;
    }
    changed(session);
    await sendModelCardOrReply(
      event,
      session,
      modelStatus(session, `${persist ? '已切换并保存为全部 Claude Bot 引擎默认' : '已切换当前会话设置；下一轮生效'}${autoEffortNote}`, { capMap: capResForCard?.modelCapabilities || null }),
      reply,
      { capMap: capResForCard?.modelCapabilities || null },
    );
    return true;
  }
  return { handle };
}
