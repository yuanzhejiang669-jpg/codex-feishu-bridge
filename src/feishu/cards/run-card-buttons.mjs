import { normalizeContextUsage } from "../../sessions/normalize.mjs";

// Card JSON 2.0 buttons appended to the bottom of every run card when features.cardButtons is on.
// A click arrives as a `card.action.trigger` event whose action_value is the `value` object below.
export const RUN_BUTTON_MARKER = "codex_bridge_run";
export const COMPACT_HINT_PERCENT = 60;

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

function shouldShowCompactButton(state) {
  const usage = normalizeContextUsage(state?.meta?.contextUsage);
  const percent = Number(usage?.percent);
  return Number.isFinite(percent) && percent >= COMPACT_HINT_PERCENT;
}

export function runCardButtonElements(state, config) {
  if (!config?.features?.cardButtons) return [];
  const event = state?.event || {};
  const runMessageId = String(event.message_id || "");
  const chatId = String(event.chat_id || "");
  const chatType = String(event.chat_type || "");
  if (!runMessageId || !chatId || !["p2p", "group"].includes(chatType)) return [];
  const base = { bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: runMessageId, chat_id: chatId, chat_type: chatType };

  let columns;
  if (state.terminal === "running") {
    columns = [
      buttonColumn("停止", "danger", { ...base, action: "stop" }),
      buttonColumn("停并清队列", "default", { ...base, action: "stop_queue" }),
    ];
  } else if (state.terminal === "error" || state.terminal === "interrupted") {
    columns = [
      state.retryable === true
        ? buttonColumn("重试", "primary_filled", { ...base, action: "retry" })
        : buttonColumn("继续", "primary_filled", { ...base, action: "continue" }),
      buttonColumn("新会话", "default", { ...base, action: "new" }),
      buttonColumn("更多", "default", { ...base, action: "more" }),
    ];
  } else {
    columns = [
      buttonColumn("继续", "primary_filled", { ...base, action: "continue" }),
      ...(shouldShowCompactButton(state) ? [buttonColumn("压缩", "default", { ...base, action: "compact" })] : []),
      buttonColumn("新会话", "default", { ...base, action: "new" }),
      buttonColumn("更多", "default", { ...base, action: "more" }),
    ];
  }

  return [{ tag: "column_set", flex_mode: "none", horizontal_spacing: "8px", columns }];
}
