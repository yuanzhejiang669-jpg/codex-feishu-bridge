import { ATTACHMENTS_PER_PAGE, attachmentCard, resultCard } from "../feishu/cards/task-controls.mjs";

// A callback can reach the event consumer before the sending process has
// returned its acknowledgement. Wait only for that write, never for a model.
export async function waitForDelivery(delivery) {
  let timer;
  try {
    await Promise.race([delivery.promise, new Promise(resolve => {
      timer = setTimeout(resolve, 1800);
      timer.unref?.();
    })]);
  } finally { clearTimeout(timer); }
}

// Never patch the form while typing. A separate, short-lived receipt is
// updated in order, coalescing bursts without delaying submission or the model.
export function createAttachmentReceipt({ event, form, token, materials, active, show, replace, reply, now, log }) {
  let messageId = "", serial = 0, delay, sending = false, dirty = false, closed = false;
  let notice = "", last = "", warned = false;
  let page = 0, opening;
  function available() {
    try { return !closed && active(); } catch { return false; }
  }
  async function redraw() {
    if (sending) return;
    sending = true;
    try {
      while (dirty) {
        dirty = false;
        if (!available()) {
          if (messageId) await replace(messageId, resultCard("附件清单已关闭", notice || "输入已结束，旧按钮已失效。"));
          return;
        }
        const rows = materials.rows(form);
        if (!rows.length && !messageId) return;
        page = Math.min(page, Math.max(0, Math.ceil(rows.length / ATTACHMENTS_PER_PAGE) - 1));
        const state = page + "|" + rows.map(row => row.id + ":" + row.state).join(",");
        if (state === last && messageId) continue;
        const view = attachmentCard(event, token, form.kind, rows, page, materials.revision?.(form) || form.revision);
        const started = now();
        let updated = false;
        if (messageId) updated = await replace(messageId, view);
        if (!updated && available() && !dirty) {
          opening = Promise.withResolvers();
          try {
            updated = await show(event, view, "uploads-" + token + "-" + ++serial, id => { messageId = id; });
          } finally {
            opening.resolve();
            opening = null;
          }
        }
        if (!available()) {
          dirty = true; // Finish a POST that returned after cancellation.
        } else if (updated) {
          last = state;
          log("INFO", "attachment list delivered", { kind: form.kind, attachmentCount: rows.length,
            receiptAckMs: now() - started });
        } else if (!dirty && !warned) {
          warned = true;
          await reply(event, form.kind === "ordinary"
            ? `普通聊天已暂存 ${rows.length} 份附件，清单暂时无法显示。可发 /queue files 重看，或发文字提交。`
            : "附件清单暂时无法更新。请取消输入后重新打开并发送附件。", "uploads-" + token);
        }
      }
    } catch {
      log("WARN", "attachment list update failed", { kind: form.kind });
    } finally {
      sending = false;
    }
  }
  function refresh() {
    if (!available()) return;
    clearTimeout(delay);
    delay = null;
    dirty = true;
    void redraw();
  }
  function pending() {
    if (delay || !available()) return;
    // Fast downloads get a single, completed receipt. Slow ones show progress.
    delay = setTimeout(refresh, 250);
    delay.unref?.();
  }
  function close(note) {
    if (closed) return;
    clearTimeout(delay);
    notice = note;
    closed = true;
    opening?.resolve();
    if (sending || messageId) {
      dirty = true;
      void redraw();
    }
  }
  function jump(next) {
    if (!Number.isInteger(next) || next < 0 || next * ATTACHMENTS_PER_PAGE >= materials.rows(form).length) return false;
    page = next;
    refresh();
    return true;
  }
  // Never bind an id supplied by a callback. Recheck the returned id and
  // chat/form ownership after waiting, including when a POST replaces a card.
  function pendingDelivery(id) {
    if (id && id !== messageId && opening && available()) return waitForDelivery(opening);
  }
  return { refresh, pending, close, jump, pendingDelivery, matches: id => Boolean(id && id === messageId && available()) };
}
