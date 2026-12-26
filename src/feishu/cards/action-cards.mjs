import { randomBytes } from "node:crypto";
import { escapeInlineMarkdown, idempotencyKey, markdownElements, noteMd, sliceSafeUtf16, truncateCardTextByBytes } from "./primitives.mjs";
import { ambiguousWrite } from "../write-outcome.mjs";
import { RUN_BUTTON_MARKER } from "./run-card-buttons.mjs";

const MAX_ACTION_CARD_BYTES = 28_000;
const MAX_SELECT_OPTIONS = 100;
const VALID_CHAT_TYPES = new Set(["p2p", "group"]);
export const DELETE_CONFIRM_ARG_PATTERN = /^[0-9,\-\s]{1,64}$/;
export const SWITCH_SESSION_ARG_PATTERN = /^[1-9]\d*$/;
export const MODEL_ID_ARG_PATTERN = /^(?!-)[A-Za-z0-9._:@\/+\[\]-]{1,128}$/;
export const MODEL_CHOICE_TOKEN = /^~m\.[a-f0-9]{24}$/;
// Keep form values short. The opaque choices belong to one bridge process,
// chat and session, and cannot be used as model IDs after they expire.
export function createModelChoices(context, now = Date.now) {
  const choices = new Map();
  function prune() {
    const cutoff = now() - 30 * 60_000;
    for (const [token, entry] of choices) {
      if (entry.at > cutoff) break;
      choices.delete(token);
    }
  }
  return {
    encode(chat, id) {
      if (/^(?!-)[A-Za-z0-9._:@\/-]{1,128}$/.test(id)) return id;
      prune();
      const token = "~m." + randomBytes(12).toString("hex");
      choices.set(token, { chat, context: context(chat), id, at: now() });
      return token;
    },
    resolve(chat, token) {
      prune();
      const entry = choices.get(token);
      return entry?.chat === chat && context(chat) === entry.context ? entry.id : "";
    },
    clear: () => choices.clear(),
  };
}
export const PROVIDER_ID_ARG_PATTERN = /^[A-Za-z0-9._:@\/+-]{1,160}$/;
export const EFFORT_ARG_VALUES = Object.freeze([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
]);
export const EFFORT_ARG_SET = new Set(EFFORT_ARG_VALUES);

// Keep old buttons working. Future native levels are tagged separately and
// revalidated against the active engine by the regular command path.
function encodeEffort(value) {
  return EFFORT_ARG_SET.has(value) ? value : "native@" + value;
}

export function decodeEffort(value) {
  if (EFFORT_ARG_SET.has(value)) return value;
  const raw = value.startsWith("native@") ? value.slice(7) : "";
  return /^[a-z0-9][a-z0-9._-]*$/.test(raw) && !["save", "clear", "reset", "default", "view", "status"].includes(raw)
    ? raw : null;
}
export const KEEP_EFFORT_SENTINEL = "__keep__";
export const FORM_SUBMIT_NAMES = Object.freeze({
  model_p2p: "cfb_model_p2p",
  model_group: "cfb_model_group",
  provider_p2p: "cfb_provider_p2p",
  provider_group: "cfb_provider_group",
});

function buttonColumn(label, type, value) {
  return {
    tag: "column",
    width: "auto",
    elements: [
      {
        tag: "button",
        text: { tag: "plain_text", content: label },
        type,
        size: "small",
        behaviors: [{ type: "callback", value }],
      },
    ],
  };
}

function buttonRow(buttons) {
  return {
    tag: "column_set",
    flex_mode: "none",
    horizontal_spacing: "8px",
    columns: buttons.map(([label, type, value]) => buttonColumn(label, type, value)),
  };
}

function weightedButtonRow(buttons) {
  return {
    tag: "column_set",
    flex_mode: "none",
    horizontal_spacing: "small",
    columns: buttons.map(([label, type, value]) => ({
      tag: "column",
      width: "weighted",
      weight: 1,
      elements: [
        {
          tag: "button",
          text: { tag: "plain_text", content: label },
          type,
          size: "small",
          width: "fill",
          behaviors: [{ type: "callback", value }],
        },
      ],
    })),
  };
}

function baseValue({ chatId, chatType, runMessageId }) {
  return {
    bridge: RUN_BUTTON_MARKER,
    v: 1,
    run_message_id: String(runMessageId || `card_${Date.now()}`),
    chat_id: String(chatId || ""),
    chat_type: String(chatType || ""),
  };
}

function withinByteBudget(card) {
  return Buffer.byteLength(JSON.stringify(card), "utf8") <= MAX_ACTION_CARD_BYTES;
}

function clipOptionText(text, max = 48) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${sliceSafeUtf16(clean, Math.max(0, max - 1))}…` : clean;
}

export function buildQuickActionsCard({ chatId, chatType, runMessageId = "", engine = "", sessionId = "", compactMenu = false, hasChanges = false } = {}) {
  const safeChatId = String(chatId || "").trim();
  const safeChatType = String(chatType || "").trim();
  if (!safeChatId || !VALID_CHAT_TYPES.has(safeChatType)) return null;
  const base = baseValue({ chatId: safeChatId, chatType: safeChatType, runMessageId: runMessageId || `panel_${Date.now()}` });
  const extra = engine && chatType === "p2p" ? [
    weightedButtonRow([
      ["持续执行", "default", { ...base, action: "ask_goal" }],
      ["新建分支", "default", { ...base, action: "branch", arg: sessionId }],
      ["回顾进度", "default", { ...base, action: "recap" }],
    ]),
    weightedButtonRow([
      ["临时插问", "default", { ...base, action: "ask_btw" }],
      hasChanges ? ["查看变化", "default", { ...base, action: "changes" }]
        : ["状态额度", "default", { ...base, action: "usage" }],
      ["查看队列", "default", { ...base, action: "queue" }],
    ]),
  ] : [];
  if (extra.length && compactMenu) {
    return {
      schema: "2.0", config: { summary: { content: "更多操作" } },
      header: { title: { tag: "plain_text", content: "更多操作" }, template: "blue" },
      body: { elements: [...extra, weightedButtonRow([
        ["定时任务", "default", { ...base, action: "cron_list" }],
        ["详细状态", "default", { ...base, action: "status" }],
        ["命令帮助", "default", { ...base, action: "help" }],
      ]), noteMd("分支共用工作区。发送 /actions 可打开完整面板。")] },
    };
  }
  const card = {
    schema: "2.0",
    config: {
      summary: { content: "⚡ 快捷操作" },
    },
    header: {
      title: { tag: "plain_text", content: "⚡ 快捷操作" },
      template: "blue",
    },
    body: {
      elements: [
        ...extra,
        weightedButtonRow([
          ["停止", "danger", { ...base, action: "stop", scope: "chat" }],
          ["会话列表", "primary_filled", { ...base, action: "list" }],
          ["模型列表", "default", { ...base, action: "model_list" }],
        ]),
        weightedButtonRow([
          ["渠道列表", "default", { ...base, action: "provider_list" }],
          ["压缩会话", "default", { ...base, action: "compact" }],
          ["查看状态", "default", { ...base, action: "status" }],
        ]),
        weightedButtonRow([
          ["定时任务", "default", { ...base, action: "cron_list" }],
          extra.length ? ["先做计划", "default", { ...base, action: "ask_plan" }] : ["查看队列", "default", { ...base, action: "queue" }],
          ["清空队列", "default", { ...base, action: extra.length ? "ask_chat_clear" : "clear_queue" }],
        ]),
        weightedButtonRow([
          ["清空重置", "danger", { ...base, action: "reset_request" }],
          ["全部帮助", "default", { ...base, action: "help" }],
          ["新会话", "default", { ...base, action: "new" }],
        ]),
        noteMd(engine && chatType === "p2p"
          ? "计划使用当前会话。请单独核对原生审批。新分支与原会话共用工作区。删除仍需预览和确认。"
          : "带参数命令需手动输入：/switch <序号> · /delete <区间> · /steer <补充> · /cron add <时间> <提示词>"),
      ],
    },
  };
  return withinByteBudget(card) ? card : null;
}

export function buildResetConfirmCard({ chatId, chatType, runMessageId = "" } = {}) {
  const safeChatId = String(chatId || "").trim();
  const safeChatType = String(chatType || "").trim();
  if (!safeChatId || !VALID_CHAT_TYPES.has(safeChatType)) return null;
  const base = baseValue({ chatId: safeChatId, chatType: safeChatType, runMessageId: runMessageId || `reset_${Date.now()}` });
  return {
    schema: "2.0",
    config: { summary: { content: "⚠️ 清空会话确认" } },
    header: { title: { tag: "plain_text", content: "⚠️ 确认清空当前会话上下文？" }, template: "orange" },
    body: { elements: [weightedButtonRow([
      ["确认清空", "danger", { ...base, action: "reset_confirm" }],
      ["取消", "default", { ...base, action: "reset_cancel" }],
    ])] },
  };
}

function normalizeSwitchOptions({ switchOptions = [], switchIndexes = [] } = {}) {
  const seen = new Set();
  const normalized = [];

  if (Array.isArray(switchOptions) && switchOptions.length) {
    for (const raw of switchOptions) {
      const idx = Number(raw?.index);
      if (!Number.isSafeInteger(idx) || idx < 1 || seen.has(idx)) continue;
      seen.add(idx);
      const title = clipOptionText(raw?.title || raw?.label || `会话 #${idx}`, 44);
      normalized.push({
        index: idx,
        current: Boolean(raw?.current),
        label: clipOptionText(`${idx}. ${title}`, 48),
      });
      if (normalized.length >= MAX_SELECT_OPTIONS) break;
    }
  } else if (Array.isArray(switchIndexes) && switchIndexes.length) {
    for (const raw of switchIndexes) {
      const idx = Number(raw);
      if (!Number.isSafeInteger(idx) || idx < 1 || seen.has(idx)) continue;
      seen.add(idx);
      normalized.push({ index: idx, current: false, label: `${idx}. 会话 #${idx}` });
      if (normalized.length >= MAX_SELECT_OPTIONS) break;
    }
  }

  // Prefer excluding the already-active session so every option in the dropdown is actionable.
  const nonCurrent = normalized.filter((item) => !item.current);
  return nonCurrent.length ? nonCurrent : normalized;
}

// Session list card with a Card JSON 2.0 `select_static` dropdown covering all visible sessions (up to 100).
export function buildSessionListCard({
  markdownText,
  switchOptions = [],
  switchIndexes = [],
  chatId,
  chatType,
  sourceMessageId = "",
} = {}) {
  const safeChatId = String(chatId || "").trim();
  const safeChatType = String(chatType || "").trim();
  const text = String(markdownText || "").trim();
  if (!safeChatId || !VALID_CHAT_TYPES.has(safeChatType) || !text) return null;

  const allOptions = normalizeSwitchOptions({ switchOptions, switchIndexes });
  if (!allOptions.length) return null;

  const base = baseValue({ chatId: safeChatId, chatType: safeChatType, runMessageId: sourceMessageId || `list_${Date.now()}` });
  const mdElements = markdownElements(text);
  const makeCard = (bodyMdElements, opts) => ({
    schema: "2.0",
    config: {
      summary: { content: "📋 会话列表" },
    },
    header: {
      title: { tag: "plain_text", content: "📋 会话列表" },
      template: "default",
    },
    body: {
      elements: [
        ...bodyMdElements,
        {
          tag: "select_static",
          width: "fill",
          placeholder: { tag: "plain_text", content: `选择要切换的会话（共 ${opts.length} 个可切换）` },
          behaviors: [{
            type: "callback",
            value: { ...base, action: "switch_session" },
          }],
          options: opts.map((item) => ({
            text: { tag: "plain_text", content: item.label },
            value: String(item.index),
          })),
        },
      ],
    },
  });

  // Fit within Feishu's 28 KB card budget by trimming tail options first, then shrinking markdown body
  // so long session lists still render an interactive switcher instead of dropping to plain markdown.
  let limit = allOptions.length;
  while (limit > 0) {
    const candidate = makeCard(mdElements, allOptions.slice(0, limit));
    if (withinByteBudget(candidate)) return candidate;
    limit = Math.floor(limit / 2);
  }
  let mdBudget = 20_000;
  while (mdBudget >= 512) {
    const trimmedMd = markdownElements(
      truncateCardTextByBytes(text, mdBudget, "\n\n...(会话列表较长，请直接使用下方下拉框切换)"),
    );
    let optLimit = allOptions.length;
    while (optLimit > 0) {
      const candidate = makeCard(trimmedMd, allOptions.slice(0, optLimit));
      if (withinByteBudget(candidate)) return candidate;
      optLimit = Math.floor(optLimit / 2);
    }
    mdBudget = Math.floor(mdBudget / 2);
  }
  return null;
}

// Delete preview warning card with a red one-tap confirmation button.
export function buildDeleteConfirmCard({ markdownText, confirmSpec, chatId, chatType, sourceMessageId = "" } = {}) {
  const safeChatId = String(chatId || "").trim();
  const safeChatType = String(chatType || "").trim();
  const text = String(markdownText || "").trim();
  const spec = String(confirmSpec ?? "").trim();
  if (!safeChatId || !VALID_CHAT_TYPES.has(safeChatType) || !text) return null;
  if (!spec || !DELETE_CONFIRM_ARG_PATTERN.test(spec) || !/\d/.test(spec)) return null;

  const base = baseValue({ chatId: safeChatId, chatType: safeChatType, runMessageId: sourceMessageId || `del_${Date.now()}` });
  const labelSpec = spec.length > 18 ? `${spec.slice(0, 18)}…` : spec;
  const card = {
    schema: "2.0",
    config: {
      summary: { content: `⚠️ 删除会话确认（${labelSpec}）` },
    },
    header: {
      title: { tag: "plain_text", content: "⚠️ 删除会话确认" },
      template: "orange",
    },
    body: {
      elements: [
        ...markdownElements(text),
        buttonRow([
          [`确认删除 ${labelSpec}`, "danger", { ...base, action: "confirm_delete", arg: spec }],
        ]),
      ],
    },
  };
  return withinByteBudget(card) ? card : null;
}

function normalizeEffortList(values = []) {
  const present = new Set();
  for (const raw of Array.isArray(values) ? values : []) {
    const val = String(raw || "").trim().toLowerCase();
    if (decodeEffort(encodeEffort(val))) present.add(val);
  }
  return [...new Set([...EFFORT_ARG_VALUES, ...present])].filter(effort => present.has(effort));
}

function normalizeModelOptions(models = [], active = "", encode) {
  const seen = new Set();
  const options = [];
  for (const raw of Array.isArray(models) ? models : []) {
    const id = String(typeof raw === "string" ? raw : (raw?.id || raw?.model || ""));
    if (!id || /^-|[\s\x00-\x1f\x7f]/u.test(id) || seen.has(id)) continue;
    if (!encode && !MODEL_ID_ARG_PATTERN.test(id)) continue;
    seen.add(id);
    const current = Boolean(active ? id === active : raw?.current);
    if (options.length >= MAX_SELECT_OPTIONS && !current) continue;
    const name = typeof raw === "object" && raw?.label && raw.label !== id ? String(raw.label).trim() : "";
    const label = [id, current && "(当前)", name && name.toLowerCase() !== id.toLowerCase() && "· " + name];
    const choice = { id, value: encode ? encode(id) : id, current, efforts: normalizeEffortList(raw?.efforts),
      label: clipOptionText(label.filter(Boolean).join(" "), 48) };
    if (current && options.length >= MAX_SELECT_OPTIONS) {
      options.pop();
      options.unshift(choice);
    } else options.push(choice);
  }
  return options;
}

function normalizeProviderOptions(providers = [], currentProvider = "") {
  const seen = new Set();
  const options = [];
  const active = String(currentProvider || "").trim();

  const pushEntry = (raw) => {
    const id = String(typeof raw === "string" ? raw : (raw?.id || raw?.alias || "")).trim();
    if (!id || !PROVIDER_ID_ARG_PATTERN.test(id) || seen.has(id)) return;
    seen.add(id);
    const isCurrent = Boolean(raw?.current || (active && id === active));
    const name = typeof raw === "object" && raw?.label && raw.label !== id ? String(raw.label).trim() : "";
    const parts = [id];
    if (isCurrent) parts.push("(当前)");
    if (name && name.toLowerCase() !== id.toLowerCase()) parts.push(`· ${name}`);
    options.push({
      id,
      current: isCurrent,
      label: clipOptionText(parts.join(" "), 48),
    });
  };

  for (const item of Array.isArray(providers) ? providers : []) {
    pushEntry(item);
    if (options.length >= MAX_SELECT_OPTIONS) break;
  }
  if (active && PROVIDER_ID_ARG_PATTERN.test(active) && !seen.has(active)) {
    options.unshift({
      id: active,
      current: true,
      label: clipOptionText(`${active} (当前)`, 48),
    });
    if (options.length > MAX_SELECT_OPTIONS) options.length = MAX_SELECT_OPTIONS;
  }
  return options;
}

function effortButtonRows(efforts, currentEffort, base) {
  if (!efforts.length) return [];
  const active = String(currentEffort || "").trim().toLowerCase();
  // Mobile Feishu cards truncate 6-char labels like "medium" when 4 columns share one row.
  // Use 1-3 columns for <=3 levels, symmetrical 2+2 for 4 levels, and 3 columns for 5+ levels.
  const perRow = efforts.length <= 3 ? efforts.length : (efforts.length === 4 ? 2 : 3);
  const rows = [];
  for (let i = 0; i < efforts.length; i += perRow) {
    const slice = efforts.slice(i, i + perRow);
    rows.push(weightedButtonRow(slice.map((effort) => [
      effort,
      effort === active ? "primary_filled" : "default",
      { ...base, action: "set_effort", arg: encodeEffort(effort) },
    ])));
  }
  return rows;
}

function collapsiblePanelElement(title, markdown, { expanded = false } = {}) {
  const headerTitle = String(title || "").trim();
  const bodyMd = String(markdown || "").trim();
  if (!headerTitle || !bodyMd) return null;
  return {
    tag: "collapsible_panel",
    expanded: Boolean(expanded),
    background_color: "grey-50",
    padding: "8px",
    border: { color: "grey-200", corner_radius: "6px" },
    header: {
      title: { tag: "plain_text", content: clipOptionText(headerTitle, 80) },
      vertical_align: "center",
    },
    elements: markdownElements(bodyMd),
  };
}

// Interactive Card JSON 2.0 for /model, /model list, /model refresh, /effort across all 3 engines.
export function buildModelControlCard({
  encodeModel,
  markdownText,
  models = [],
  currentModel = "",
  efforts = [],
  currentEffort = "",
  title = "🤖 模型与思考强度",
  collapsibleTitle = "",
  collapsibleMarkdown = "",
  collapsibleExpanded = false,
  usageNote = "",
  chatId,
  chatType,
  sourceMessageId = "",
} = {}) {
  const safeChatId = String(chatId || "").trim();
  const safeChatType = String(chatType || "").trim();
  const text = String(markdownText || "").trim();
  if (!safeChatId || !VALID_CHAT_TYPES.has(safeChatType) || !text) return null;

  const activeModel = String(currentModel || "").trim();
  const activeEffort = String(currentEffort || "").trim().toLowerCase();
  const allModels = normalizeModelOptions(models, activeModel, encodeModel);
  const missing = activeModel && !allModels.some(item => item.id === activeModel);
  const quickEfforts = normalizeEffortList(efforts);
  const formEfforts = normalizeEffortList([
    ...quickEfforts,
    missing ? "" : activeEffort,
    ...allModels.flatMap((m) => m.efforts || []),
  ]);
  if (!allModels.length && !formEfforts.length && !missing) return null;

  const base = baseValue({ chatId: safeChatId, chatType: safeChatType, runMessageId: sourceMessageId || `model_${Date.now()}` });
  const mdElements = markdownElements(text);
  if (missing) mdElements.push(noteMd("已配置 " + escapeInlineMarkdown(activeModel) +
    (allModels.length ? "，本次目录未列出" : "，本次未获得可选型号") + "，可用性未确认。未更改选择。"));
  const panelEl = collapsiblePanelElement(collapsibleTitle, collapsibleMarkdown, { expanded: collapsibleExpanded });
  const cleanUsage = String(usageNote || "").trim();
  const submitName = safeChatType === "group" ? FORM_SUBMIT_NAMES.model_group : FORM_SUBMIT_NAMES.model_p2p;

  const makeCard = (modelOpts, includePanel = true) => {
    const elements = [...mdElements];
    if (includePanel && panelEl) elements.push(panelEl);
    elements.push({ tag: "hr", margin: "4px 0" });

    if (quickEfforts.length) {
      elements.push(noteMd("⚡ 快捷切换思考强度（点击即刻应用到当前会话）："));
      elements.push(...effortButtonRows(quickEfforts, activeEffort, base));
    }

    const formElements = [];
    if (modelOpts.length) {
      const modelSelect = {
        tag: "select_static",
        name: "model",
        width: "fill",
        placeholder: { tag: "plain_text", content: `选择模型（共 ${modelOpts.length} 个）` },
        options: modelOpts.map((item) => ({
          text: { tag: "plain_text", content: item.label },
          value: item.value,
        })),
      };
      if (activeModel && modelOpts.some((item) => item.id === activeModel)) {
        modelSelect.initial_option = modelOpts.find(item => item.id === activeModel).value;
      }
      formElements.push(modelSelect);
    }

    if (formEfforts.length) {
      const effortOptions = [
        { text: { tag: "plain_text", content: "思考强度：保持当前 / 自动" }, value: KEEP_EFFORT_SENTINEL },
        ...formEfforts.map((effort) => ({
          text: { tag: "plain_text", content: effort === activeEffort ? `思考强度：${effort} (当前)` : `思考强度：${effort}` },
          value: encodeEffort(effort),
        })),
      ];
      formElements.push({
        tag: "select_static",
        name: "effort",
        width: "fill",
        placeholder: { tag: "plain_text", content: "选择思考强度" },
        initial_option: KEEP_EFFORT_SENTINEL,
        options: effortOptions,
      });
    }

    formElements.push({
      tag: "select_static",
      name: "scope",
      width: "fill",
      placeholder: { tag: "plain_text", content: "选择生效范围" },
      initial_option: "session",
      options: [
        { text: { tag: "plain_text", content: "生效范围：仅当前会话（/model）" }, value: "session" },
        { text: { tag: "plain_text", content: "生效范围：保存为全局默认（/model save）" }, value: "save" },
      ],
    });

    formElements.push({
      tag: "button",
      name: submitName,
      text: { tag: "plain_text", content: modelOpts.length ? "确认切换模型与强度" : "确认应用思考强度" },
      type: "primary_filled",
      size: "small",
      width: "fill",
      form_action_type: "submit",
    });

    if (modelOpts.length || formEfforts.length) elements.push({
      tag: "form",
      name: "cfb_model_form",
      direction: "vertical",
      elements: formElements,
    });

    elements.push(weightedButtonRow([
      ["存为全局", "default", { ...base, action: "save_model_current" }],
      ["恢复默认", "default", { ...base, action: "clear_model" }],
      ["刷新列表", "default", { ...base, action: "model_refresh" }],
    ]));

    if (cleanUsage) elements.push(noteMd(cleanUsage));

    return {
      schema: "2.0",
      config: {
        summary: { content: title },
      },
      header: {
        title: { tag: "plain_text", content: title },
        template: "blue",
      },
      body: { elements },
    };
  };

  for (const includePanel of panelEl ? [true, false] : [false]) {
    if (!allModels.length) {
      const candidate = makeCard([], includePanel);
      if (withinByteBudget(candidate)) return candidate;
      continue;
    }
    let limit = allModels.length;
    while (limit > 0) {
      const candidate = makeCard(allModels.slice(0, limit), includePanel);
      if (withinByteBudget(candidate)) return candidate;
      limit = Math.floor(limit / 2);
    }
    const minimal = makeCard([], includePanel);
    if (withinByteBudget(minimal)) return minimal;
  }
  return null;
}

// Interactive Card JSON 2.0 for /provider and /provider list across all 3 engines.
export function buildProviderControlCard({
  markdownText,
  providers = [],
  currentProvider = "",
  efforts = [],
  currentEffort = "",
  title = "🔌 渠道与默认设置",
  collapsibleTitle = "",
  collapsibleMarkdown = "",
  collapsibleExpanded = false,
  usageNote = "",
  chatId,
  chatType,
  sourceMessageId = "",
} = {}) {
  const safeChatId = String(chatId || "").trim();
  const safeChatType = String(chatType || "").trim();
  const text = String(markdownText || "").trim();
  if (!safeChatId || !VALID_CHAT_TYPES.has(safeChatType) || !text) return null;

  const activeProvider = String(currentProvider || "").trim();
  const activeEffort = String(currentEffort || "").trim().toLowerCase();
  const allProviders = normalizeProviderOptions(providers, activeProvider);
  if (!allProviders.length) return null;

  const formEfforts = normalizeEffortList([...efforts, activeEffort]);
  const base = baseValue({ chatId: safeChatId, chatType: safeChatType, runMessageId: sourceMessageId || `provider_${Date.now()}` });
  const mdElements = markdownElements(text);
  const panelEl = collapsiblePanelElement(collapsibleTitle, collapsibleMarkdown, { expanded: collapsibleExpanded });
  const cleanUsage = String(usageNote || "").trim();
  const submitName = safeChatType === "group" ? FORM_SUBMIT_NAMES.provider_group : FORM_SUBMIT_NAMES.provider_p2p;

  const makeCard = (providerOpts, includePanel = true) => {
    const formElements = [];
    const providerSelect = {
      tag: "select_static",
      name: "provider",
      width: "fill",
      placeholder: { tag: "plain_text", content: `选择渠道 / 账号（共 ${providerOpts.length} 个）` },
      options: providerOpts.map((item) => ({
        text: { tag: "plain_text", content: item.label },
        value: item.id,
      })),
    };
    if (activeProvider && providerOpts.some((item) => item.id === activeProvider)) {
      providerSelect.initial_option = activeProvider;
    }
    formElements.push(providerSelect);

    if (formEfforts.length) {
      formElements.push({
        tag: "select_static",
        name: "effort",
        width: "fill",
        placeholder: { tag: "plain_text", content: "切换后思考强度（可选）" },
        initial_option: KEEP_EFFORT_SENTINEL,
        options: [
          { text: { tag: "plain_text", content: "思考强度：保持当前 / 自动" }, value: KEEP_EFFORT_SENTINEL },
          ...formEfforts.map((effort) => ({
            text: { tag: "plain_text", content: `思考强度：${effort}` },
            value: encodeEffort(effort),
          })),
        ],
      });
    }

    formElements.push({
      tag: "select_static",
      name: "scope",
      width: "fill",
      placeholder: { tag: "plain_text", content: "选择生效范围" },
      initial_option: "session",
      options: [
        { text: { tag: "plain_text", content: "生效范围：仅当前会话（/provider）" }, value: "session" },
        { text: { tag: "plain_text", content: "生效范围：保存为全局默认（/provider save）" }, value: "save" },
      ],
    });

    formElements.push({
      tag: "button",
      name: submitName,
      text: { tag: "plain_text", content: "确认切换渠道" },
      type: "primary_filled",
      size: "small",
      width: "fill",
      form_action_type: "submit",
    });

    const elements = [...mdElements];
    if (includePanel && panelEl) elements.push(panelEl);
    elements.push({ tag: "hr", margin: "4px 0" });
    elements.push(
      {
        tag: "form",
        name: "cfb_provider_form",
        direction: "vertical",
        elements: formElements,
      },
      weightedButtonRow([
        ["存为全局", "default", { ...base, action: "save_provider_current" }],
        ["恢复默认", "default", { ...base, action: "clear_provider" }],
        ["模型列表", "default", { ...base, action: "model_list" }],
      ]),
    );
    if (cleanUsage) elements.push(noteMd(cleanUsage));

    return {
      schema: "2.0",
      config: {
        summary: { content: title },
      },
      header: {
        title: { tag: "plain_text", content: title },
        template: "indigo",
      },
      body: { elements },
    };
  };

  for (const includePanel of panelEl ? [true, false] : [false]) {
    let limit = allProviders.length;
    while (limit > 0) {
      const candidate = makeCard(allProviders.slice(0, limit), includePanel);
      if (withinByteBudget(candidate)) return candidate;
      limit = Math.floor(limit / 2);
    }
  }
  return null;
}

export async function sendInteractiveCard(larkJsonWithData, { chatId, card, dedupeKey = "", log = () => {}, onSent, terminal = false } = {}) {
  if (!larkJsonWithData || !chatId || !card) return false;
  try {
    const result = await larkJsonWithData(
      ["api", "POST", "/open-apis/im/v1/messages", "--as", "bot", "--params", JSON.stringify({ receive_id_type: "chat_id" })],
      {
        receive_id: chatId,
        msg_type: "interactive",
        content: JSON.stringify(card),
        uuid: idempotencyKey(String(dedupeKey || `${chatId}:${Date.now()}`), "action-card"),
      },
    );
    if (result?.ok === false || (result?.code && result.code !== 0)) return false;
    const messageId = result?.data?.message_id || result?.message_id || "";
    if (terminal && !messageId && result?.code !== 0 && result?.ok !== true) {
      throw Object.assign(new Error("Feishu write outcome unknown"), { code: "FEISHU_DELIVERY_UNKNOWN" });
    }
    onSent?.(messageId);
    return true;
  } catch (error) {
    if (terminal && (error?.code === "FEISHU_DELIVERY_UNKNOWN" || ambiguousWrite(error))) throw error;
    log("WARN", "interactive action card send failed", {
      chatId,
      error: String(error?.message || error).slice(0, 400),
    });
    return false;
  }
}
