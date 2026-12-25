// Card JSON 2.0 buttons appended to the bottom of every run card when features.cardButtons is on.
// A click arrives as a `card.action.trigger` event whose action_value is the `value` object below.
// Strictly uses 3 equal-width columns (weight=1) with <=4 CJK chars per button so mobile Feishu
// NEVER truncates labels into "...".
export const RUN_BUTTON_MARKER = "codex_bridge_run";

function buttonColumn(label, type, value) {
  return {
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
  };
}

export function buttonRow(buttons) {
  return {
    tag: "column_set",
    flex_mode: "none",
    horizontal_spacing: "small",
    columns: buttons.map(([label, type, value]) => buttonColumn(label, type, value)),
  };
}

export function runCardButtonElements(state, config) {
  if (!config?.features?.cardButtons) return [];
  const event = state?.event || {};
  const runMessageId = String(event.message_id || "");
  const chatId = String(event.chat_id || "");
  const chatType = String(event.chat_type || "");
  if (!runMessageId || !chatId || !["p2p", "group"].includes(chatType)) return [];
  const base = { bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: runMessageId, chat_id: chatId, chat_type: chatType };
  const controls = state.taskControls;

  if (state.terminal === "running") {
    if (controls) {
      const rows = [buttonRow([
        ["补充要求", "primary_filled", { ...base, action: "ask_steer" }],
        ["临时插问", "default", { ...base, action: "ask_btw" }],
        ["停止", "danger", { ...base, action: "stop" }],
      ])];
      if (controls.hasQueue?.()) rows.push(buttonRow([
        ["查看队列", "default", { ...base, action: "queue" }],
        ["只清队列", "default", { ...base, action: "ask_clear" }],
        ["停并清空", "default", { ...base, action: "ask_stop_clear" }],
      ]));
      return rows;
    }
    return [
      buttonRow([
        ["停止", "danger", { ...base, action: "stop" }],
        ["只清队列", "default", { ...base, action: "clear_queue" }],
        ["停并清空", "default", { ...base, action: "stop_queue" }],
      ]),
    ];
  }

  const isFailedOrStopped = state.terminal === "error" || state.terminal === "interrupted";
  const failed = state.terminal === "error";
  if (failed && state.failure?.kind === "goal_limit") {
    const token = chatType === "p2p" && controls?.goalAsMessage?.();
    return token ? [buttonRow([["单次发送", "primary_filled", { ...base, action: "goal_text", arg: token }]])] : [];
  }
  if (failed && state.failure?.kind === "fork_history_missing") {
    return [buttonRow([
      ["会话列表", "primary_filled", { ...base, action: "list" }],
      ["新会话", "default", { ...base, action: "new" }],
      ["命令帮助", "default", { ...base, action: "help" }],
    ])];
  }
  const stopped = controls && state.terminal === "interrupted";
  const usage = state.meta?.contextUsage;
  const nearlyFull = Number(usage?.percent) >= 85 || (usage?.contextWindow > 0 && usage.usedTokens >= 0.85 * usage.contextWindow);
  const bound = controls ? { ...base, scope: "run" } : base;
  const resubmit = ["sending", "accepted", "refused"].includes(state.inputStage) && state.attachmentStage !== "rejected";
  const firstBtn = !stopped && isFailedOrStopped && state.retryable === true
    ? [resubmit ? "重新提交" : "重试", resubmit ? "danger" : "primary_filled", { ...bound, action: "retry" }]
    : [stopped ? "继续执行" : "继续", controls?.changeId || nearlyFull ? "default" : "primary_filled", { ...bound, action: "continue" }];
  const infoId = failed && controls?.rememberFailure?.(state.failure);

  return [
    ...(controls?.changeId && !isFailedOrStopped ? [buttonRow([
      ["查看变化", "primary_filled", { ...base, action: "changes", arg: controls.changeId }],
      ["通俗解释", "default", { ...base, action: "explain_changes", arg: controls.changeId }],
      ["代码审查", "default", { ...base, action: "check_changes", arg: controls.changeId }],
    ])] : []),
    buttonRow([
      firstBtn,
      infoId ? ["查看原因", "default", { ...base, action: "failure_info", arg: infoId }]
        : stopped ? ["回顾进度", "default", { ...base, action: "recap" }]
          : ["新会话", "default", { ...base, action: "new" }],
      ["会话列表", "default", { ...base, action: "list" }],
    ]),
    buttonRow([
      ["压缩", nearlyFull ? "primary_filled" : "default", { ...base, action: "compact" }],
      ["模型列表", "default", { ...base, action: "model_list" }],
      ["渠道列表", "default", { ...base, action: "provider_list" }],
    ]),
    controls ? buttonRow([
      ["状态额度", "default", { ...base, action: "usage" }],
      ["先做计划", "default", { ...base, action: "ask_plan" }],
      ["更多操作", "default", { ...base, action: "more" }],
    ]) : buttonRow([
      ["查看状态", "default", { ...base, action: "status" }],
      ["定时任务", "default", { ...base, action: "cron_list" }],
      ["命令帮助", "default", { ...base, action: "help" }],
    ]),
  ];
}
