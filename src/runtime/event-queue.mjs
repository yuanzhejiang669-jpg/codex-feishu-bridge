export function createEventQueue({ chatIdOf, messageIdOf } = {}) {
  if (typeof chatIdOf !== "function" || typeof messageIdOf !== "function") {
    throw new Error("Event queue requires chatIdOf and messageIdOf accessors");
  }
  const events = [];
  const counts = new Map();
  function change(event, delta) {
    const key = chatIdOf(event) || "";
    const next = (counts.get(key) || 0) + delta;
    if (next) counts.set(key, next);
    else counts.delete(key);
  }
  const removed = event => change(event, -1);

  return {
    get length() {
      return events.length;
    },
    enqueue(event) {
      events.push(event);
      change(event, 1);
    },
    dequeue(predicate = () => true) {
      const index = events.findIndex(predicate);
      if (index < 0) return undefined;
      const item = events.splice(index, 1)[0];
      removed(item);
      return item;
    },
    forChat(chatId) {
      return chatId ? events.filter(event => chatIdOf(event) === chatId) : [];
    },
    removeByMessageId(messageId, onRemove) {
      const target = String(messageId || "").trim();
      if (!target) return 0;
      return removeMatching(events, event => messageIdOf(event) === target, event => { onRemove?.(event); removed(event); });
    },
    clearForChat(chatId, { all = false } = {}) {
      const target = String(chatId || "").trim();
      return removeMatching(events, (event) => all || (target && chatIdOf(event) === target), removed);
    },
    countForChat(chatId) {
      const target = String(chatId || "").trim();
      if (!target) return 0;
      return counts.get(target) || 0;
    },
    summary(chatId) {
      const target = String(chatId || "").trim();
      const parts = [`总队列 ${events.length}`];
      if (target) parts.push(`当前聊天 ${counts.get(target) || 0}`);
      const unknown = counts.get("") || 0;
      if (unknown) parts.push(`未知聊天 ${unknown}`);
      return parts.join("，");
    },
  };
}

function removeMatching(events, predicate, onRemove) {
  let removed = 0;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (!predicate(events[index])) continue;
    onRemove?.(events[index]);
    events.splice(index, 1);
    removed += 1;
  }
  return removed;
}
