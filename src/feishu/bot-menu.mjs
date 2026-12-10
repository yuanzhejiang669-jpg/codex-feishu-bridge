// Bot menu items (configured in the Feishu console as "推送事件") are mapped by their event_key.
// Each item behaves exactly as if the owner had typed `text` into the DM with the bot.
export const BOT_MENU_ACTIONS = Object.freeze({
  bridge_stop: Object.freeze({ text: "/stop", anchor: "⏹ 菜单：停止当前任务" }),
  bridge_new: Object.freeze({ text: "/new", anchor: "🆕 菜单：新会话" }),
  bridge_status: Object.freeze({ text: "/status", anchor: "ℹ️ 菜单：查看状态" }),
  bridge_cron_list: Object.freeze({ text: "/cron list", anchor: "⏰ 菜单：定时任务列表" }),
});

export function createBotMenuHandler({ isOwner, sendAnchor, enqueueSynthetic, log = () => {} } = {}) {
  return async function handleBotMenu(event) {
    const eventKey = String(event?.event_key || "");
    const spec = Object.prototype.hasOwnProperty.call(BOT_MENU_ACTIONS, eventKey) ? BOT_MENU_ACTIONS[eventKey] : null;
    if (!spec) {
      log("INFO", "bot menu ignored: unknown event_key", { eventId: event?.event_id, eventKey });
      return;
    }
    const openId = String(event?.operator_open_id || event?.operator_id || "");
    const unionId = String(event?.operator_union_id || "");
    if (!openId || !(await isOwner({ openId, unionId }))) {
      log("WARN", "bot menu rejected: operator is not the bot owner", { eventId: event?.event_id, openId });
      return;
    }
    const anchor = await sendAnchor({
      receiveIdType: "open_id",
      receiveId: openId,
      text: spec.anchor,
      dedupeKey: `menu:${event?.event_id || `${eventKey}:${Date.now()}`}`,
    });
    enqueueSynthetic({ source: "menu", anchor, chatType: "p2p", senderOpenId: openId, senderUnionId: unionId, text: spec.text });
    log("INFO", "bot menu dispatched", { eventId: event?.event_id, eventKey, anchorMessageId: anchor.messageId });
  };
}
