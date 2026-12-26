import { scheduleTimeout, cancelTimeout } from "../../runtime/duration-timer.mjs";
import { ambiguousWrite, rateLimited } from "../write-outcome.mjs";

// A progress/heartbeat update may precede the first visible answer. Measure
// the bridge wait and the Feishu API acknowledgement separately from model time.
export function observeRunText(state, card) {
  if (!state.firstBodyAt && state.blocks?.some(block => block.kind === "text" && /\S/.test(block.content || ""))) {
    state.firstBodyAt = Date.now();
  }
  if (card && state.firstBodyAt && !card.firstBodyAt) card.firstBodyAt = state.firstBodyAt;
}

export function createManagedCardClass({
  larkJson,
  larkJsonWithData,
  findDeepKey,
  idempotencyKey,
  useThreadReply = false,
  cardThrottleMs = 400,
  larkCliJson = null,
  log = () => {},
} = {}) {
  function sequenceFloor() {
    return Math.floor(Date.now() / 1000);
  }

  function isSequenceCompareError(error) {
    const text = String(error?.message || error || "");
    return text.includes("300317") || /sequence\s+number\s+compare\s+failed/i.test(text);
  }

  function isTransientCardError(error) {
    const text = String(error?.message || error || "");
    return /\b300308\b|Server Internal Error|\b(?:429|99991400)\b|\b50[0234]\b|Feishu write outcome unknown|ETIMEDOUT|ECONNRESET|timed? out/i.test(text);
  }

  return class ManagedCard {
    constructor(cardId, messageId) {
      this.cardId = cardId;
      this.messageId = messageId;
      this.sequence = 0;
      this.pendingCard = null;
      this.pendingTimer = null;
      this.inFlight = null;
      this.closed = false;
      this.lastFlushOk = true;
      this.consecutiveFailures = 0;
      this.backoffUntil = 0;
    }

    nextSequence(minimum = sequenceFloor()) {
      this.sequence = Math.max(this.sequence + 1, Math.floor(Number(minimum) || 0));
      return this.sequence;
    }

    static async open(chatId, replyToMessageId, initialCard, idempotencyBase) {
      const startedAt = Date.now();
      const created = await (larkCliJson || larkJsonWithData)([
        "api",
        "POST",
        "/open-apis/cardkit/v1/cards",
        "--as",
        "bot",
      ], { type: "card_json", data: JSON.stringify(initialCard) }, { timeoutMs: 12_000, attempts: 1 });

      const createdAt = Date.now();
      const cardId = findDeepKey(created, "card_id");
      if (!cardId) {
        throw new Error(`CardKit create returned no card_id: ${JSON.stringify(created).slice(0, 500)}`);
      }

      const content = JSON.stringify({ type: "card", data: { card_id: cardId } });
      let sent;
      if (replyToMessageId) {
        const args = [
          "im",
          "+messages-reply",
          "--as",
          "bot",
          "--message-id",
          replyToMessageId,
          "--msg-type",
          "interactive",
          "--content",
          content,
          "--idempotency-key",
          idempotencyKey(idempotencyBase, "card-reply"),
        ];
        if (useThreadReply) args.push("--reply-in-thread");
        try {
          sent = await larkJson(args, { timeoutMs: 12_000, attempts: 1 });
        } catch (error) {
          const errMsg = String(error?.message || error);
          const ambiguousOutcome = ambiguousWrite(errMsg);
          if (ambiguousOutcome || rateLimited({ stderr: errMsg })) {
            // Do not fall back to +messages-send with a different idempotency key when the reply outcome is unknown,
            // as Feishu may already have delivered the replied card.
            throw error;
          }
          log("WARN", "card reply failed; falling back to chat send", { error: errMsg });
        }
      }

      if (!sent) {
        sent = await larkJson([
          "im",
          "+messages-send",
          "--as",
          "bot",
          "--chat-id",
          chatId,
          "--msg-type",
          "interactive",
          "--content",
          content,
          "--idempotency-key",
          idempotencyKey(idempotencyBase, "card-send"),
        ], { timeoutMs: 12_000, attempts: 1 });
      }

      const messageId = findDeepKey(sent, "message_id") || "";
      const card = new ManagedCard(cardId, messageId);
      card.cardCreateMs = createdAt - startedAt;
      card.cardSendMs = Date.now() - createdAt;
      card.lastFlushAt = 0;
      return card;
    }

    update(card) {
      if (this.closed) return;
      this.pendingCard = card;
      if (this.inFlight) return;
      const nowMs = Date.now();
      const backoffWait = this.backoffUntil > nowMs ? this.backoffUntil - nowMs : 0;
      // Bypass the throttle once, without a concurrent PUT or a stale timer,
      // unless transient server errors (e.g. Feishu 300308) requested backoff.
      if (this.firstBodyAt && !this.firstBodyAttempted && backoffWait === 0) return void this.flush();
      if (this.pendingTimer) return;
      const throttleWait = this.lastFlushAt ? Math.max(0, cardThrottleMs - (nowMs - this.lastFlushAt)) : 0;
      const wait = Math.max(throttleWait, backoffWait);
      if (wait === 0) return void this.flush();
      this.pendingTimer = scheduleTimeout(() => {
        this.pendingTimer = null;
        void this.flush();
      }, wait);
    }

    async flush(card) {
      if (this.closed) return this.lastFlushOk;
      if (card) this.pendingCard = card;
      return this.flushPending();
    }

    async flushPending({ allowClosed = false } = {}) {
      if (this.pendingTimer) {
        cancelTimeout(this.pendingTimer);
        this.pendingTimer = null;
      }
      while (this.inFlight) {
        await this.inFlight.catch(() => {});
      }
      if (this.closed && !allowClosed) return this.lastFlushOk;
      // The previous writer may already have picked up and sent the final
      // frame while this flush was waiting. Return its actual delivery result.
      if (!this.pendingCard) return this.lastFlushOk;

      const next = this.pendingCard;
      this.pendingCard = null;
      this.inFlight = (async () => {
        this.lastFlushAt = Date.now();
        const started = this.lastFlushAt;
        const bodyAt = this.firstBodyAt && !this.firstBodyDelivered ? this.firstBodyAt : 0;
        if (bodyAt) this.firstBodyAttempted = true;
        const delivered = () => {
          this.lastFlushOk = true;
          this.lastFlushUnconfirmed = false;
          this.consecutiveFailures = 0;
          this.backoffUntil = 0;
          if (bodyAt) {
            this.firstBodyDelivered = true;
            log("INFO", "first answer card accepted", {
              cardId: this.cardId, firstBodyWaitMs: Math.max(0, started - bodyAt),
              firstBodyPutMs: Date.now() - started, firstBodyAckMs: Date.now() - bodyAt,
            });
          }
          return true;
        };
        let sequence = this.nextSequence();
        try {
          await this.putCard(next, sequence);
          return delivered();
        } catch (error) {
          let finalError = error;
          if (isSequenceCompareError(error)) {
            const retrySequence = this.nextSequence(sequence + 1000);
            log("WARN", "card update sequence conflict; retrying", {
              cardId: this.cardId,
              sequence,
              retrySequence,
              error: String(error.message || error).slice(0, 1000),
            });
            try {
              await this.putCard(next, retrySequence);
              return delivered();
            } catch (retryError) {
              sequence = retrySequence;
              finalError = retryError;
            }
          }
          this.lastFlushOk = false;
          this.lastFlushUnconfirmed = ambiguousWrite(finalError?.message || finalError) || finalError?.code === "FEISHU_DELIVERY_UNKNOWN";
          this.consecutiveFailures += 1;
          const transient = isTransientCardError(finalError);
          const backoffMs = transient
            ? Math.max(finalError?.retryAfterMs || 0,
              Math.min(30_000, Math.max(cardThrottleMs, 1000) * (2 ** Math.min(this.consecutiveFailures - 1, 5))))
            : 0;
          if (backoffMs > 0) this.backoffUntil = Date.now() + backoffMs;
          log("WARN", "card update failed", {
            cardId: this.cardId,
            sequence,
            ...(backoffMs > 0 ? { backoffMs, consecutiveFailures: this.consecutiveFailures } : {}),
            error: String(finalError.message || finalError).slice(0, 1000),
          });
          return false;
        }
      })();
      const ok = await this.inFlight;
      this.inFlight = null;
      if (this.pendingCard && !this.closed) this.update(this.pendingCard);
      return ok;
    }

    async putCard(card, sequence) {
      await larkJsonWithData([
        "api",
        "PUT",
        `/open-apis/cardkit/v1/cards/${this.cardId}`,
        "--as",
        "bot",
      ], {
        card: { type: "card_json", data: JSON.stringify(card) },
        sequence,
      }, { timeoutMs: 60_000, attempts: 2 });
    }

    close() {
      this.closed = true;
      return this.drainPromise ??= this.flushPending({ allowClosed: true });
    }
  };
}
