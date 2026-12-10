// Card JSON 2.0 buttons appended to the bottom of every run card when features.cardButtons is on.
// A click arrives as a `card.action.trigger` event whose action_value is the `value` object below.
export const RUN_BUTTON_MARKER = "codex_bridge_run";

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

export function runCardButtonElements(state, config) {
  if (!config?.features?.cardButtons) return [];
  const event = state?.event || {};
  const runMessageId = String(event.message_id || "");
  const chatId = String(event.chat_id || "");
  const chatType = String(event.chat_type || "");
  if (!runMessageId || !chatId || !["p2p", "group"].includes(chatType)) return [];
  const base = { bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: runMessageId, chat_id: chatId, chat_type: chatType };

  if (state.terminal === "running") {
    return [
      buttonRow([
        ["停止", "danger", { ...base, action: "stop" }],
        ["清队列", "default", { ...base, action: "clear_queue" }],
        ["停并清队列", "default", { ...base, action: "stop_queue" }],
      ]),
    ];
  }

  const isFailedOrStopped = state.terminal === "error" || state.terminal === "interrupted";
  const firstBtn = isFailedOrStopped && state.retryable === true
    ? ["重试", "primary_filled", { ...base, action: "retry" }]
    : ["继续", "primary_filled", { ...base, action: "continue" }];

  return [
    buttonRow([
      firstBtn,
      ["新会话", "default", { ...base, action: "new" }],
      ["会话", "default", { ...base, action: "list" }],
      ["压缩", "default", { ...base, action: "compact" }],
      ["状态", "default", { ...base, action: "status" }],
    ]),
    buttonRow([
      ["模型", "default", { ...base, action: "model_list" }],
      ["定时", "default", { ...base, action: "cron_list" }],
      ["重置", "default", { ...base, action: "reset" }],
      ["清队列", "default", { ...base, action: "clear_queue" }],
      ["帮助", "default", { ...base, action: "help" }],
    ]),
  ];
}
