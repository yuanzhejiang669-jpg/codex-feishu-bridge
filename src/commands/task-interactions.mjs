import { scheduleTimeout, cancelTimeout } from "../runtime/duration-timer.mjs";
import { bindPlanExecution, executePlanAction, planBinding, runPlanTurn } from "../runtime/native-plan.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { callFeishuTool } from "../claude/feishu-tools.mjs";
import { sendInteractiveCard } from "../feishu/cards/action-cards.mjs";
import { ambiguousWrite } from "../feishu/write-outcome.mjs";
import { deliveryNotice, failedDeliveryStage } from "../attachments/delivery.mjs";
import { attachmentList, changeCard, choiceCard, confirmGoalCard, planCard, taskForm, waitingCard, resultCard, sideFailureCard } from "../feishu/cards/task-controls.mjs";
import { sideFailure, sideNotice } from "./side-failure.mjs";
import { createAttachmentReceipt, waitForDelivery } from "./attachment-receipt.mjs";
import { createPendingFiles } from "./pending-files.mjs";
import { createRequestProgress, slowCommand } from "./request-progress.mjs";
import { createSideSteps } from "../feishu/cards/side-steps.mjs";
import { createChatInput } from "./chat-input.mjs";
import { createCronMaterials } from "./cron-materials.mjs";
import { cancelBtw, createSideMaterials } from "./side-materials.mjs";
import { createQueueControls } from "./queue-controls.mjs";
import { sliceSafeUtf16, wrapCodeBlock } from "../feishu/cards/primitives.mjs";
import { createChangeCollector, parseChanges, gitChanges, changeText, omittedChanges } from "./changes.mjs";
import { redactSecrets } from "../logging/secret-values.mjs";
import { inputReceipt } from "../logging/errors.mjs";
import { forkBinding, hasParentContext, liveSessionCheck, recentText, sessionStamp, sideHistoryText, sidePrompt, usageText } from "./task-context.mjs";
import { INTERACTIVE_COMMANDS } from "./parser.mjs";

const id = () => randomBytes(8).toString("hex");
const MIN = 60_000;
const EXPIRED = "这次操作已过期或会话已变化，请从当前会话重新打开。";
const BUSY = "当前有任务正在处理，请等它结束再操作。临时提问可以用 /btw。";
const inputHint = { steer: "/steer 补充要求", plan: "/plan 目标", btw: "/btw 问题", follow: "/btw 问题（请附上前文）", goal: "/goal 目标", adjust: "/plan adjust 修改意见" };

function timedMap(ttl, now, onRemove) {
  const data = new Map();
  let expiry;
  function remove(key) {
    const record = data.get(key);
    if (!data.delete(key)) return false;
    onRemove?.(record.value);
    return true;
  }
  function prune() {
    const at = now();
    for (const [key, record] of data) {
      if (record.until > at) break;
      remove(key);
    }
  }
  // Entries are inserted in expiry order. A history with no count ceiling
  // needs to release its oldest data even when the chat goes quiet.
  function scheduleExpiry() {
    if (!Number.isFinite(ttl) || expiry || !data.size) return;
    const until = data.values().next().value.until;
    expiry = setTimeout(() => {
      expiry = undefined;
      prune();
      scheduleExpiry();
    }, Math.max(1, until - now()));
    expiry.unref?.();
  }
  return {
    set(key, value) {
      prune();
      remove(key);
      data.set(key, { until: now() + ttl, value });
      scheduleExpiry();
    },
    get(key) { prune(); return data.get(key)?.value; },
    delete: remove,
    values() { prune(); return Array.from(data.values(), entry => entry.value).reverse(); },
    clear() {
      clearTimeout(expiry);
      expiry = undefined;
      if (onRemove) for (const key of data.keys()) remove(key);
      else data.clear();
    },
  };
}

export function createTaskInteractions(runtime, { enqueueSynthetic, sendAnchor, sendQuickActionsPanel,
  now = Date.now, deliver = callFeishuTool, readGit = gitChanges } = {}) {
  const { CONFIG: config, log = () => {} } = runtime;
  const engine = config?.engine || "codex";
  const service = engine === "claude" ? runtime.claudeBridge : engine === "antigravity" ? runtime.antigravityBridge : runtime;
  const drafts = timedMap(30 * MIN, now);
  const pendingResults = timedMap(30 * MIN, now);
  // A burst of unrelated answers must not invalidate a still-live follow-up.
  // Store each exchange once. Branches share the immutable chain of older turns.
  function releaseSide(entry) {
    const client = entry.continuation;
    entry.continuation = null;
    if (client) void Promise.resolve().then(() => client.close()).catch(() => log("WARN", "side session cleanup failed", { engine }));
  }
  const sideAnswers = timedMap(30 * MIN, now, releaseSide);
  function rememberExchange(previous, question, answer, origin, references) {
    // Claude's 20-exchange overlay applies to a new question or a branch
    // rebuilt from a card. A live "continue" has its own native history.
    const turn = { question, answer, origin, cardOrigins: references.map(ref => ref.messageId) };
    if (engine === "claude") return [...(previous || []), turn].slice(-20);
    return { ...turn, previous };
  }
  function sideHistory(tail) {
    if (engine === "claude") return tail || [];
    const turns = [];
    for (let turn = tail; turn; turn = turn.previous) turns.push(turn);
    return turns.reverse();
  }
  const approvedFiles = timedMap(30 * MIN, now);
  const materials = createSideMaterials(runtime, now, event => {
    const plan = drafts.get(event.chat_id);
    return Boolean(plan && plan.sender === event.sender_id && plan.guard === stamp(current(event)));
  });
  const forms = timedMap(10 * MIN, now);
  const pending = timedMap(10 * MIN, now);
  const tickets = timedMap(2 * MIN, now);
  const failures = timedMap(30 * MIN, now);
  const latest = timedMap(Infinity, now);
  const changes = timedMap(30 * MIN, now);
  const allowances = timedMap(30 * MIN, now);
  // A chat owns one draft and one unaddressed input slot, not a single
  // in-flight request. A sibling must never replace another request's key.
  const running = new Map();
  const inChat = (chat, kind) => [...running.values()].filter(job =>
    job.chat === chat && (!kind || job.kind === kind));
  const planIn = chat => inChat(chat, "plan")[0];
  const owns = (job, event, session) => job && job.chat === event.chat_id &&
    job.sender === event.sender_id && job.sessionId === session.id;
  const notices = new Set();
  const creating = new Set();
  const stamp = (s, progress = true) => sessionStamp(s, runtime.effectiveSessionSettings(s), { progress });
  const current = event => runtime.getSession(event.chat_id, runtime.eventAccessContext?.(event, event.chat_id));
  const busy = chat => Boolean(runtime.activeCodexJobs?.has(chat) || runtime.activeGoalRuns?.has(chat)
    || runtime.eventDispatcher?.isChatBusy?.(chat) || runtime.eventDispatcher?.countForChat?.(chat)
    || service?.hasBackground?.(chat));
  const allowed = event => event.chat_type === "p2p" && runtime.isOwnerDm?.(event.chat_id, event)
    && (!event.synthetic || event.synthetic_source === "card");
  const reply = (event, text, tag = "task-notice") =>
    runtime.sendText(event.chat_id, text, tag, event.message_id);
  const answer = (event, text, tag) =>
    runtime.sendMarkdown(event.chat_id, text, tag, event.message_id);
  const inbox = createChatInput({ runtime, pending, forms, allowed, current, validForm, input, reply, replace, receipt: resultCard, materials });
  const cronMaterials = createCronMaterials({ runtime, materials, allowed, current });
  const pendingFiles = createPendingFiles({ runtime, materials, id, allowed, current, show, replace, reply, now, log });
  const queue = createQueueControls({ runtime, tickets, id, stamp, allowed, current, reply, show, replace, enqueueSynthetic });
  function getRunGuard(parsed) {
    const run = latest.get(parsed.chatId);
    if (!run || run.sender !== parsed.operatorOpenId || run.messageId !== parsed.runMessageId) return "";
    // Checking a card cannot create a chat or change its saved selection.
    const chat = runtime.sessions?.chats?.[parsed.chatId];
    const session = runtime.sessions?.chats
      ? chat?.sessions?.find(item => item.id === chat.currentSessionId)
      : runtime.getSession(parsed.chatId);
    return session?.id === run.sessionId && run.guard === stamp(session, false) ? stamp(session) : "";
  }

  async function show(event, card, tag, onSent, terminal = false) {
    if (!config?.features?.cardButtons || !card || Buffer.byteLength(JSON.stringify(card)) > 28000) return false;
    return sendInteractiveCard(runtime.larkJsonWithData, {
      chatId: event.chat_id, card, onSent, terminal, dedupeKey: `${tag}:${event.event_id || event.message_id}`,
      log: level => log(level, "task card could not be delivered", { tag }),
    });
  }

  // Only patch a message ID returned by our own send, never an arbitrary
  // message from a callback. A failed update still has a fresh-send fallback.
  async function replace(messageId, card, terminal = false) {
    if (!/^om_[a-zA-Z0-9_-]+$/.test(messageId || "") || !card || Buffer.byteLength(JSON.stringify(card)) > 28000) return false;
    try {
      const result = await runtime.larkJsonWithData(["api", "PATCH", "/open-apis/im/v1/messages/" + messageId, "--as", "bot"],
        { content: JSON.stringify(card) }, { timeoutMs: 8000, attempts: 1 });
      if (terminal && result?.ok == null && result?.code == null && !result?.data) {
        throw Object.assign(new Error("Feishu write outcome unknown"), { code: "FEISHU_DELIVERY_UNKNOWN" });
      }
      return result?.ok !== false && (!result?.code || result.code === 0);
    } catch (error) {
      if (terminal && (error?.code === "FEISHU_DELIVERY_UNKNOWN" || ambiguousWrite(error))) throw error;
      return false;
    }
  }

  function closePlanCard(plan, reason) {
    if (!plan?.messageId) return;
    const text = sliceSafeUtf16(plan.text, 1800);
    void replace(plan.messageId, resultCard(reason, text === plan.text ? text : text + "…（预览）"));
  }

  function retirePlan(chat, reason) {
    const plan = drafts.get(chat);
    drafts.delete(chat);
    closePlanCard(plan, reason);
  }

  // The normal result still uses the original command channel. Only a long
  // wait warrants a separate status card, never an extra engine request.
  function watchCommand(event, name, rest) {
    const label = slowCommand(name, rest);
    if (!label || !config?.features?.cardButtons || !allowed(event)) return;
    let messageId, posted = false;
    const progress = createRequestProgress({ engine, kind: name, now, log,
      delay: name === "/compact" ? 10000 : 2500,
      active: () => allowed(event),
      render: async status => {
        const view = waitingCard(event, "", label, status);
        if (messageId) return replace(messageId, view);
        if (posted) return false;
        posted = true;
        return show(event, view, "wait-" + name, value => { messageId = value; });
      } });
    const finish = () => {
      if (!notices.delete(finish)) return;
      progress.stop();
      if (!posted) return;
      void Promise.resolve(progress.drain()).then(() => {
        if (messageId) return replace(messageId, resultCard(label + " · 等待结束", "请以这次操作的实际回复为准。"));
      }).catch(() => {});
    };
    notices.add(finish);
    return finish;
  }

  async function withNotice(event, name, work) {
    const finish = watchCommand(event, name);
    try { return await work(); } finally { finish?.(); }
  }

  function findChanges(chat, session, token = "") {
    const matches = item => item?.chat === chat && item.sessionId === session?.id;
    const item = token ? changes.get(token) : changes.values().find(item => !item.git && matches(item));
    if (!matches(item) || item.stamp !== stamp(session, false)) return null;
    return item;
  }
  function keepChanges(chat, session, value, git = false) {
    if (!value) return null;
    const item = { ...value, git, chat, sessionId: session.id, stamp: stamp(session, false), id: id() };
    changes.set(item.id, item);
    return item;
  }

  // Hooks live on the transient card state only. No patch, draft, or form text
  // is written into sessions.json, the logs, or button callback values.
  function prepareRun(state) {
    const { event, session } = state;
    if (!allowed(event)) return;
    latest.set(event.chat_id, { sender: event.sender_id, messageId: event.message_id, sessionId: session.id,
      guard: stamp(session, false) });
    inbox.cancel(event.chat_id, "主任务已开始，旧输入不再生效。");
    retirePlan(event.chat_id, "主任务已开始 · 旧计划已失效");
    const collector = engine === "codex" ? null : createChangeCollector();
    const turns = new Map();
    let length = 0, partial = false;
    const queueCount = () => runtime.eventDispatcher?.countForChat?.(event.chat_id) || 0;
    state.taskControls = { sessionId: session.id, queueCount, hasQueue: () => queueCount() > 0 };
    if (state.goalMode && state.submittedObjective) {
      let ticket;
      state.taskControls.goalAsMessage = () => ticket ||= rememberForm(event, session, "goal_text", {
        guard: stamp(session), runId: event.message_id, text: state.submittedObjective, files: event.attachments || [],
      });
    }
    let failureId;
    state.taskControls.rememberFailure = failure => {
      if (!failure || failureId) return failureId;
      failureId = id();
      const info = [failure.label, failure.message, failure.suggestion].filter(Boolean).join("\n");
      failures.set(failureId, { chat: event.chat_id, sender: event.sender_id, sessionId: session.id,
        text: sliceSafeUtf16(redactSecrets(info), 1200) || "请在当前任务的错误提示中核对原因。" });
      return failureId;
    };
    state.captureChange = (item, turnId = "turn") => {
      try {
        if (engine === "codex") {
          length -= turns.get(turnId)?.length || 0;
          if (typeof item !== "string" || length + item.length > 400000 || (turns.size >= 64 && !turns.has(turnId))) {
            turns.delete(turnId);
            partial = true;
          } else {
            turns.set(turnId, item);
            length += item.length;
          }
        }
        else if (engine === "claude") collector.claude(item);
        else collector.acp(item);
      } catch { log("WARN", "skipped malformed edit metadata"); }
    };
    state.captureLimit = info => {
      try {
        if (info) allowances.set(event.chat_id, { info, sessionId: session.id, provider: session.providerOverride,
          channel: runtime.effectiveSessionSettings(session).provider });
      } catch { allowances.delete(event.chat_id); }
    };
    state.completeChanges = () => {
      const value = collector ? collector.finish() : parseChanges([...turns.values()].join(""),
        state.goalMode ? "本次目标的分轮变更" : "本轮原生变更");
      if (value && partial) value.partial = true;
      const item = keepChanges(event.chat_id, session, value);
      if (item?.files.length) state.taskControls.changeId = item.id;
    };
  }
  function bindRunResult(state) {
    const run = latest.get(state?.event?.chat_id);
    // A new turn may acquire its CLI session id during execution. Seal it
    // once when the run finishes, never from settings at callback time.
    if (run && !run.sealed && run.messageId === state.event.message_id && run.sessionId === state.session?.id) {
      run.guard = stamp(state.session, false);
      run.sealed = true;
    }
  }

  function finishRun(state) {
    if (state?.terminal === "done") bindRunResult(state);
    if (state?.event && state.terminal === "done") endSteerInput(state.event.chat_id, state.event.message_id);
    if (!state?.completeChanges || state.terminal !== "done") return;
    try { state.completeChanges(); } catch { log("WARN", "edit preview unavailable"); }
    delete state.captureChange;
    delete state.captureLimit;
    delete state.completeChanges;
  }

  function endSteerInput(chat, messageId) {
    const form = forms.get(pending.get(chat)?.token);
    if (form?.kind === "steer" && form.runId && form.runId === messageId) {
      inbox.cancel(chat, "原任务已结束，未提交的补充要求和附件已取消。原文件保留，若仍需要请重发附件和要求。下一条为普通消息。");
    }
  }

  function rememberForm(event, session, kind, extra = {}) {
    const key = id();
    forms.set(key, { chat: event.chat_id, sender: event.sender_id, kind, sessionId: session.id, ...extra });
    return key;
  }
  function validForm(form, session) {
    return form.sessionId === session?.id && (form.matches ? form.matches(session) : form.guard === stamp(session))
      && (form.kind !== "steer" || runtime.activeCodexJobs?.get(form.chat)?.messageId === form.runId)
      && (form.kind !== "adjust" || drafts.get(form.chat)?.id === form.planId)
      && (form.kind !== "follow" || Boolean(sideAnswers.get(form.answerId)));
  }
  function conflict(chat, kind) {
    if (["plan", "goal", "adjust"].includes(kind) && busy(chat)) return BUSY;
    if (kind !== "plan" && kind !== "adjust") return "";
    const plan = planIn(chat);
    if (!plan) return "";
    if (plan.question) return "请先回答或取消当前规划问题。";
    return plan.finishing || plan.abort.signal.aborted ? "上一条规划正在收尾，请稍后重试。"
      : "已有规划正在处理，请等待回复或在对应卡片上取消。";
  }
  async function openForm(event, session, kind, extra = {}) {
    // Only a follow-up to THIS answer depends on its delivery acknowledgement.
    const priorJob = extra.answerId ? running.get(extra.answerId)
      : ["plan", "adjust"].includes(kind) ? planIn(event.chat_id) : null;
    if (priorJob?.publishing && kind !== "steer" && kind !== "goal" && !priorJob.abort.signal.aborted) {
      const guard = stamp(session, false);
      const slot = pending.get(event.chat_id);
      await waitForDelivery(priorJob.publishing);
      session = current(event);
      if (running.get(priorJob.id) === priorJob) return reply(event, "上一条回复正在收尾，本次未打开新输入。请稍后重试。");
      if (!allowed(event) || !session || guard !== stamp(session, false) || slot !== pending.get(event.chat_id)
          || priorJob.abort.signal.aborted || (extra.planId && drafts.get(event.chat_id)?.id !== extra.planId)
          || (extra.answerId && !sideAnswers.get(extra.answerId))) return reply(event, EXPIRED);
    }
    const reason = conflict(event.chat_id, kind);
    if (reason) return reply(event, reason + "本次未打开新输入。");
    const previous = forms.get(pending.get(event.chat_id)?.token);
    if (previous && validForm(previous, session)) {
      if (previous.kind === "answer") return reply(event, "输入框正在等待规划答复。可直接发 /btw 加问题并行插问。");
      if (previous.submitting) return reply(event, "正在核对上一条输入，请稍后重试。");
      if (previous.kind === kind && previous.answerId === extra.answerId && previous.planId === extra.planId) {
        previous.receipt?.refresh();
        return reply(event, "该输入已打开，请使用原卡片或在聊天框发送要求。");
      }
      if (previous.uploads?.length) return reply(event, "上一张输入卡还有附件，请先提交或取消。没有切换输入。");
    }
    const live = ["btw", "follow", "steer"].includes(kind);
    const token = rememberForm(event, session, kind, { ...extra, guard: stamp(session, !live),
      matches: live ? liveSessionCheck(runtime, event.chat_id, session, stamp) : null });
    const form = forms.get(token);
    const follow = kind === "follow" ? sideAnswers.get(form.answerId) : undefined;
    const prior = kind === "adjust" ? drafts.get(form.chat)?.files : follow?.files;
    materials.reserve(event, form, prior, follow?.references);
    inbox.start(event.chat_id, token, form);
    form.reuseSide = Boolean(follow?.continuation && !follow.continuation.closed);
    const description = kind === "adjust" ? "只提交新增内容。移除只影响本次清单，原会话仍保留此前的附件。需要排除旧资料请新建会话。" : !follow ? "" : form.reuseSide
      ? "沿用这条插问的上下文，只提交新内容。主任务有新进展时，可另发 /btw。移除历史附件会另开分支并重新提交保留的附件。"
      : "从这条回答另开分支，附上这条分支保留的问答。清单中保留的附件会重新提交，可先移除。";
    const opened = await show(event, taskForm(kind, token, description, event, engine), "input-" + token, msg => { form.messageId = msg; });
    if (opened && forms.get(token) !== form) {
      if (form.messageId) void replace(form.messageId, resultCard("输入已结束", "本卡片已失效，请查看最近的消息。"));
      return;
    }
    if (opened && materials.accepts(kind) && forms.get(token) === form) openReceipt(event, token, form);
    if (opened && event.buttonAt != null) log("INFO", "input card sent", { kind, buttonFormAckMs: now() - event.buttonAt });
    if (!opened) {
      if (!forms.get(token)) return;
      inbox.finish(event.chat_id, token, "输入卡未送达。");
      await reply(event, (form.uploads?.length ? "输入卡未送达，附件没有提交。请重新发送附件，再发 " : "请直接发送 ") + inputHint[kind]);
    }
  }

  function openReceipt(event, token, form) {
    form.receipt = createAttachmentReceipt({ event, form, token, materials, show, replace, reply, now, log,
      active: () => forms.get(token) === form && pending.get(form.chat)?.token === token && validForm(form, current(event)) });
    if (!form.uploads?.length) return;
    if (form.uploads.some(part => part.state !== "pending")) form.receipt.refresh();
    else form.receipt.pending();
  }

  function clearQuestion(job) {
    if (job.question) {
      clearTimeout(job.question.expiry);
      if (job.question.chat) inbox.finish(job.question.chat, job.question.ids[0], "这次提问已结束。");
      for (const key of job.question.ids) forms.delete(key);
      job.question.resolve(null);
      job.question = null;
    }
  }
  async function askQuestions(event, session, job, questions, signal) {
    if (!Array.isArray(questions) || !questions.length || job.question) throw new Error("invalid questions");
    const answers = Object.create(null);
    for (const question of questions) {
      if (!question?.id || question.isSecret || !question.question || job.abort.signal.aborted || signal?.aborted) throw new Error("invalid question");
      if (!allowed(event) || !job.matches(current(event)) || running.get(job.id) !== job) throw new Error("expired");
      const remember = value => rememberForm(event, session, "answer", { question: job.id, guard: stamp(session), value,
        ...(job.kind === "btw" && { matches: job.matches }) });
      const token = remember("");
      const options = (Array.isArray(question.options) ? question.options : []).filter(c => typeof c?.label === "string" && c.label);
      const choices = options.slice(0, 6).map(c => ({ label: sliceSafeUtf16(c.label, 160),
        description: sliceSafeUtf16(String(c.description || ""), 75), token: remember(c.label) }));
      const full = [question.question, ...options.map((c, i) => (i + 1) + ". " + c.label + "  " + (c.description || ""))].join("\n");
      const more = options.length > choices.length || full.length > 1800 ||
        options.some(c => c.label.length > 160 || String(c.description || "").length > 75);
      const wait = new Promise(resolve => { job.question = { resolve, chat: event.chat_id, ids: [token, ...choices.map(c => c.token)] }; });
      const cancel = () => { if (job.question?.ids[0] === token) clearQuestion(job); };
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        job.progress.update("choice");
        const form = forms.get(token);
        // A plan may ask a question after the user has already opened another
        // form. Do not discard that form or its files to steal the chat slot.
        const acceptText = job.kind === "plan" && !pending.get(event.chat_id);
        if (acceptText) {
          inbox.start(event.chat_id, token, form, () => abortJob(job));
          openReceipt(event, token, form);
        } else {
          job.question.expiry = setTimeout(() => abortJob(job), 10 * MIN);
          job.question.expiry.unref?.();
        }
        const sent = await show(event, choiceCard(event, question, token, choices, acceptText, more), "choice-" + token, msg => { form.messageId = msg; });
        if (signal?.aborted) throw new Error("cancelled");
        if (more || !sent) {
          await answer(event, full + "\n\n也可发 `/plan answer " + token + " 你的答复`，请填写所选内容。", "question-" + token);
        }
        const value = await wait;
        if (!value) throw new Error("cancelled");
        job.progress.update("continuing");
        answers[question.id] = { answers: [value] };
      } finally { signal?.removeEventListener("abort", cancel); cancel(); }
    }
    return answers;
  }

  async function submitAnswer(event, session, token, input) {
    const form = forms.get(token);
    const job = running.get(form?.question);
    if (!job?.question?.ids.includes(token) || form?.chat !== event.chat_id || form.question !== job.id
      || form.sender !== event.sender_id || form.sessionId !== session.id) {
      return reply(event, EXPIRED);
    }
    const question = job.question;
    const primary = forms.get(question.ids[0]);
    if (!primary || !validForm(primary, session) || primary.submitting) return reply(event, EXPIRED);
    if (!input?.trim()) {
      primary.retryable = true;
      return reply(event, "请填写答复后再提交，已选附件保留。");
    }
    if (primary.uploads?.length || materials.hasFile(event)) {
      if (job.kind !== "plan") return reply(event, "此提问只接收文字。附件没有提交，也没有转入普通暂存。");
      primary.submitting = true;
      try {
        materials.bindInline(event, primary);
        if (primary.verifyingEdits && !(await Promise.all([...primary.verifyingEdits])).every(Boolean)) throw new Error("stale");
        const files = await materials.collect(event, primary, job.files, session.id, primary.guard);
        const added = materials.references(primary);
        if (job.question !== question || job.abort.signal.aborted || !validForm(primary, current(event)) ||
            forms.get(question.ids[0]) !== primary || !allowed(event)) return reply(event, EXPIRED);
        // The native question protocol takes string answers only. Keep the
        // literal answer, then refresh the draft with a full multimodal turn.
        if (files.length > job.files.length || added.length) job.refreshPlan = event.message_id || event.event_id || randomUUID();
        job.references.push(...added);
        job.files = files;
      } catch {
        primary.retryable = true;
        primary.receipt?.refresh();
        return reply(event, "追问附件未能完整核对，答复未提交。请核对清单、移除失效项后重新回答。");
      } finally { primary.submitting = false; }
    }
    question.resolve(input);
    clearQuestion(job);
    if (job.kind === "btw") return reply(event, "已收到答复，正在继续本次插问。", "choice-" + token);
    return reply(event, job.refreshPlan ? "已收到选择。原生追问只接收文字，随后只把新增附件和卡片正文提交到原会话。"
      : "已收到选择，正在继续规划。", "choice-" + token);
  }

  function abortJob(job) {
    job.progress?.stop();
    clearQuestion(job);
    job.abort.abort();
  }

  function sideContextNotice(job) {
    if (job.kind !== "btw") return "";
    const origin = job.fallback && !job.resumed
      ? "未继承原生主会话，未附加主对话文字。需要背景时请直接补充。" : "";
    const prior = job.replayed ? `本次另开分支，附带 ${job.replayed} 组此前插问和回答。` : "";
    return [origin, prior].filter(Boolean).join("\n");
  }

  const fileKey = f => JSON.stringify([f.messageId, f.fileKey, f.imageKey, f.path, f.sideStamp]);
  // Only a side question can reopen a branch with a different selection.
  const retainedPrefix = (old, next) => old.every((file, i) => next[i] && file.messageId === next[i].messageId
    && file.path === next[i].path && file.sideStamp === next[i].sideStamp);

  async function ask(event, session, job, input) {
    const request = async (data, messageId) => {
      job.abort.signal.throwIfAborted();
      if (!allowed(event) || !job.matches(current(event))) throw new Error("expired");
      // A native answer can lead to a separate request with new files.
      // Never borrow the first request's acknowledgement or read evidence.
      if (job.kind === "plan" && job.clients.length) {
        job.inputStage = "local";
        job.attachmentDelivery = job.fileReadNotice = job.selection = "";
        job.previousPlanReturned = true;
      }
      // Only the native adapter builds file inputs. Keep the side prompt free
      // of file contents, including when a plan is revised or answered.
      if (job.files.length) job.files = await materials.checked(job.files);
      const selectedFiles = job.files;
      let attachments = selectedFiles.slice(job.carried);
      if (job.primary && job.contextFiles) {
        // Unselecting a previously submitted file removes it from this
        // selection only. It cannot erase anything from a native thread.
        const prior = new Set(job.contextFiles.map(fileKey));
        attachments = selectedFiles.filter(file => !prior.has(fileKey(file)));
        job.carried = selectedFiles.length - attachments.length;
        if (job.carried < job.contextFiles.length) job.removedPrior = true;
      }
      const callbacks = {
        selectedFiles,
        cardReferences: materials.checkReferences(job.references.slice(job.carriedReferences)),
        isCurrent: () => running.get(job.id) === job && allowed(event) && job.matches(current(event)),
        onApproval: waiting => {
          job.approvals = Math.max(0, (job.approvals || 0) + (waiting ? 1 : -1));
          job.progress.update(job.progress.phase, true);
        },
        attachments,
        onProgress: job.progress.update, onTool: job.onTool,
        onAttachments: label => { job.attachmentDelivery = label; },
        onRestriction: label => {
          if (!label) return;
          const counts = job.restrictionCounts ??= new Map();
          counts.set(label, (counts.get(label) || 0) + 1);
          job.restriction = Array.from(counts, ([text, n]) => n > 1 ? text + "（" + n + " 次）" : text).join("\n");
        },
        onInputStage: stage => {
          job.inputStage = stage;
          if (job.primary && stage !== "local") job.stopPreflightWatch?.();
        },
        onSelection: notice => { job.selection = notice; },
        onPartial: notice => { job.partial = notice; },
        onRead: notice => { job.fileReadNotice = notice; },
        onSearch: () => { job.searched = true; },
        onReview: native => { job.nativeReview = native; },
        ...(job.kind === "recap" && { hasRecentText: Boolean(recentText(session)), onRecap: route => { job.recap = route; } }),
        signal: job.abort.signal, onQuestion: (questions, signal) => askQuestions(event, session, job, questions, signal) };
      if (job.primary) {
        job.carriedReferences = job.references.length;
        // The CLI already owns the full conversation. Add only this input,
        // including an empty string for a media-only follow-up.
        const source = messageId ? { ...event, message_id: messageId } : event;
        const turn = runPlanTurn(runtime, source, session, { ...callbacks,
          prompt: data }, job.cursor, id => job.primary.bind(id, current(event)));
        job.clients.push(turn);
        const result = await turn;
        job.cursor = result.planCursor;
        job.contextFiles = selectedFiles;
        job.proposed = result.proposed !== false && runtime.effectiveSessionSettings(session).permissionMode !== "plan";
        return result.text;
      }
      const previous = job.resumed ? [] : sideHistory(job.previous)
        .filter(turn => (!turn.origin || !runtime.isMessageRecalled?.(turn.origin)) &&
          !turn.cardOrigins?.some(mid => runtime.isMessageRecalled?.(mid)));
      const question = job.kind === "btw";
      const prompt = sidePrompt(job.kind, data, session);
      // Only an explicit recap distinguishes local from inherited main text.
      // Never construct the transcript or replay files for an active leaf.
      const inheritedPrompt = job.kind === "recap"
        ? sidePrompt(job.kind, data, session, { inherited: true }) : prompt;
      if (question) job.replayed = previous.length;
      // Only a validated final result may race teardown, never a text delta.
      const { promise: ready, resolve: publish } = Promise.withResolvers();
      const closed = Promise.resolve(service.askSide(session, { ...callbacks, kind: job.kind, sideId: job.id,
        onResult: publish, onFallback: () => { job.fallback = true; },
        prompt, inheritedPrompt,
        ...(question && {
          ownerEvent: event, continuation: job.continuation,
          sideInput: data, sideContext: sideHistoryText(previous),
          needsParentHistory: !job.resumed && hasParentContext(session),
          onContinuation(client) {
            if (job.abort.signal.aborted || job.finishing || !callbacks.isCurrent()) return false;
            job.continuation = client;
            job.renewed = true;
            return true;
          },
        }),
      }));
      job.clients.push(closed);
      return Promise.race([ready, closed]);
    };
    let response = await request(input);
    while (job.refreshPlan && !job.partial && job.inputStage !== "refused") {
      const messageId = job.refreshPlan;
      job.refreshPlan = null;
      response = await request("", messageId);
    }
    // Only a native question request can open a choice. JSON in a model
    // answer is ordinary output and must not create another turn.
    return response;
  }

  async function side(event, session, kind, input, { form, files = [], previous, follow, draft } = {}) {
    const chat = event.chat_id;
    const reason = conflict(chat, kind);
    if (reason) return reply(event, reason + "本次没有提交。");
    const guard = stamp(session, kind === "plan");
    const primary = kind === "plan" ? planBinding(runtime, session, stamp, (from, to) => {
      for (const sibling of inChat(chat)) {
        if (owns(sibling, event, session)) sibling.matches.firstPlanBinding?.(from, to);
      }
    }) : null;
    if (primary && (!runtime.runCodex || !runtime.eventDispatcher?.reserveTurn)) {
      return reply(event, "当前未连接原生主会话，规划没有提交。");
    }
    const job = { primary, cursor: draft?.cursor, id: id(), chat, sender: event.sender_id, sessionId: session.id, kind, carried: 0,
      inputStage: "local", abort: new AbortController(), previous, files: [], clients: [], references: [], carriedReferences: 0,
      matches: primary ? primary.matches : kind === "btw" || kind === "recap" ? liveSessionCheck(runtime, chat, session, stamp) : s => guard === stamp(s, kind === "plan") };
    running.set(job.id, job);
    if (kind === "plan") {
      if (draft) job.contextFiles = draft.files;
      retirePlan(chat, "正在重新规划 · 旧方案已失效");
    }
    // Count actual engine progress only. Card refreshes and "still waiting"
    // notices cannot keep a silent request alive. Zero explicitly disables it.
    // The configured idle window guards material intake and engine setup.
    // Once a primary turn is submitted the CLI's own watcher takes over.
    const idleMs = Number(config.codexIdleTimeoutMs ?? 0);
    let timeout, lastActivity = now();
    function checkIdle() {
      if (job.finishing || job.abort.signal.aborted) return;
      const remaining = idleMs - (now() - lastActivity);
      const paused = job.question || job.approvals > 0;
      if (remaining <= 0 && !paused) { job.expired = true; abortJob(job); return; }
      timeout = scheduleTimeout(checkIdle, paused ? idleMs : remaining);
      timeout.unref?.();
    }
    if (idleMs > 0) checkIdle();
    if (primary) job.stopPreflightWatch = () => cancelTimeout(timeout);
    const key = "side_" + job.id;
    const recorded = runtime.recordActiveRunSafely?.({ chatId: chat, messageId: key, sessionId: session.id,
      startedAt: now(), cardId: "", cardMessageId: "" }, "independent-start");
    const label = { plan: "正在规划", btw: "正在回答插问", recap: "正在回顾进度", review: "正在审查代码", explain: "正在解释变化" }[kind];
    const steps = ["btw", "plan"].includes(kind) ? createSideSteps(config) : null;
    const resultViewFor = view => steps ? steps.decorate(view, true) : view;
    const planGrant = engine === "antigravity" && kind === "plan" && runtime.effectiveSessionSettings(session).ownerPlanExecution === true;
    const viewFor = status => {
      if (planGrant) status = { ...status, note: status.note + "\n已单独授权规划工具，确认方案前也可能执行命令、改文件。" };
      // Other tools may report progress while one or more decisions are pending.
      if (job.approvals > 0) {
        const pending = "待处理的原生请求 " + job.approvals + " 项，请核对请求码和回执尾号。" +
          (engine === "antigravity" && kind === "plan" ? "每次许可仅对一项调用有效。" : "");
        status = job.question ? { ...status, note: status.note + "\n" + pending } : { ...status, field: pending };
      }
      const view = waitingCard(event, job.id, label, kind === "btw"
        ? { ...status, note: status.note + "\n插问编号 " + job.id } : status);
      return steps ? steps.decorate(view) : view;
    };
    const progress = job.progress = createRequestProgress({ engine, kind, now, log,
      active: () => running.get(job.id) === job && allowed(event) && job.matches(current(event)),
      render: async status => (await waiting) && !!job.messageId && !job.finishing && !job.abort.signal.aborted
        && replace(job.messageId, viewFor(status)) });
    const update = progress.update;
    progress.update = (phase, changed) => {
      if (phase !== "silent") lastActivity = now();
      if (steps?.hasRunning() && ["toolDone", "toolFailed", "toolCancelled"].includes(phase)) phase = "parallel";
      return update(phase, changed);
    };
    if (steps) job.onTool = (item, completed) => {
      if (!job.finishing && !job.abort.signal.aborted && steps.record(item, completed)) progress.update(progress.phase, true);
    };
    const openedAt = now();
    let opening = true;
    const waiting = show(event, viewFor(progress.describe()), key, value => { job.messageId = value; })
      .then(sent => {
        opening = false;
        if (!sent || !job.messageId) progress.stop();
        return sent;
      });
    let settled = false, sentElsewhere = false, deliveredCard = false, replacementId, resultAt, putAt;
    // Only the ID from this request's initial POST is eligible for recall.
    // A user message, callback or newly sent result can never be the target.
    async function retireWaiting() {
      if (settled || !job.messageId || job.messageId === replacementId) return;
      if (sentElsewhere && /^om_[\w-]+$/.test(job.messageId) && job.messageId !== event.message_id &&
          job.messageId !== event.reply_to_message_id && runtime.recallMessage) {
        try { if (await runtime.recallMessage(job.messageId)) return; } catch {}
        log("WARN", "side waiting card recall failed", { engine, kind });
      }
      const notice = job.expired ? "本次请求已超时。" : job.abort.signal.aborted ? (primary ? "已请求停止规划，请核对原会话。" : "本次请求已停止。") :
        sentElsewhere ? "结果已另行发送。" : "本次请求已结束。";
      await replace(job.messageId, resultViewFor(job.failureTitle
        ? sideFailureCard(job.failureTitle, "请查看本次失败说明。") : resultCard("独立请求", notice)));
    }
    function delivered(via) {
      sentElsewhere = via !== "patch";
      deliveredCard = via === "patch" || via === "card";
      const at = now();
      log("INFO", "side result delivered", { engine, kind, via,
        sideResultWaitMs: putAt - resultAt, sideResultPutMs: at - putAt, sideResultAckMs: at - resultAt });
    }
    try {
      if (kind === "btw" || kind === "plan") {
        progress.update("attachments");
        job.files = await materials.collect(event, form, files, session.id, form?.guard || guard);
        job.references = materials.references(form);
        // Consume a native leaf once. An earlier card, a concurrent sibling
        // or a changed selection must never see the later/removed material.
        if (follow) {
          if (sideAnswers.get(form.answerId) !== follow) throw new Error("expired");
          const previousCards = follow.references || [];
          const unchanged = retainedPrefix(files, job.files) && previousCards.every((ref, i) => ref === job.references[i]);
          if (form.reuseSide && unchanged && (!follow.continuation || follow.continuation.closed)) throw new Error("expired");
          if (unchanged && follow.continuation && !follow.continuation.closed) {
            job.resumed = true;
            job.carried = files.length;
            job.carriedReferences = previousCards.length;
            job.continuation = follow.continuation;
            follow.continuation = null;
          } else if (files.length) {
            const prior = new Set(files.map(fileKey));
            job.repeated = job.files.filter(file => prior.has(fileKey(file))).length;
          }
        }
        if (!job.matches(current(event)) || (kind === "plan" && busy(chat))) return reply(event, EXPIRED);
      }
      if (primary) {
        job.releaseTurn = runtime.eventDispatcher.reserveTurn(event);
        if (!job.releaseTurn) return reply(event, BUSY);
      }
      progress.update("connecting");
      const result = await ask(event, session, job, input);
      if (!primary && job.inputStage !== "refused") job.inputStage = "accepted";
      resultAt = now();
      cancelTimeout(timeout);
      job.finishing = true;
      const patchBusy = !await progress.finish(opening && waiting, opening ? 1500 - (resultAt - openedAt) : 1500);
      job.abort.signal.throwIfAborted();
      if (!job.matches(current(event))) return reply(event, EXPIRED);
      let text = String(result || "");
      const historyNotice = job.carried
        ? `沿用原${kind === "plan" ? "计划" : "插问"}中的 ${job.carried} 份附件，本轮新增 ${job.files.length - job.carried} 份。`
        : job.repeated ? `本次重新提交所选旧附件 ${job.repeated} 份，新增 ${job.files.length - job.repeated} 份。` : "";
      // Receipts and routing notices belong to Feishu only. Keep them out of
      // the follow-up history, prior draft and confirmed execution payload.
      const fileNotice = [sideContextNotice(job), historyNotice,
        job.removedPrior && "已从本次清单移除部分附件，原会话仍保留历史。需要排除旧资料请新建会话。",
        deliveryNotice(job.attachmentDelivery, job.inputStage, job.fileReadNotice),
        job.restriction, job.selection].filter(Boolean).join("\n");
      if (job.partial || job.inputStage === "refused") {
        job.publishing = Promise.withResolvers();
        const body = [fileNotice, job.partial || inputReceipt("refused"), text].filter(Boolean).join("\n\n");
        job.output = body;
        settled = !patchBusy && await replace(job.messageId, resultViewFor(resultCard(job.partial ? "返回部分结果" : "模型拒绝回答", body)), true);
        if (!settled) {
          await answer(event, body, key + (job.partial ? "-partial" : "-refused"));
          sentElsewhere = true;
        }
        return;
      }
      if (!text.trim()) throw new Error("empty reply");
      if (kind === "recap") text += "\n\n" + (job.recap === "claude" ? "来自 Claude Code 原生 /recap。"
        : job.recap === "codex" ? "依据 Codex 近期原生对话，由临时会话生成。" : "依据飞桥保存的近期文字生成。");
      if (kind !== "plan") {
        const name = { btw: "临时插问", recap: "进度回顾", review: job.nativeReview ? "Codex 原生审查" : "代码审查", explain: "变化说明" }[kind];
        if (kind === "review") {
          const scope = input.partial ? "仅审查已显示的部分差异。" : "仅审查本次变更片段。";
          text += "\n\n" + (job.nativeReview === false ? "当前接口不支持原生审查，已改用文字审查。" : "") + scope;
        }
        const follow = kind === "btw";
        const display = fileNotice ? fileNotice + "\n\n" + text : text;
        job.output = display;
        let resultView = resultViewFor(resultCard(name, text, follow ? event : null, job.id, job.searched, fileNotice));
        if (follow) {
          sideAnswers.set(job.id, { id: job.id, guard: stamp(current(event), false), chat, sender: event.sender_id, sessionId: session.id, origin: event.message_id, files: job.files, references: job.references,
            continuation: job.renewed ? job.continuation : null, tail: rememberExchange(previous, input, text, event.message_id, job.references) });
          job.continuation = null;
        }
        job.publishing = Promise.withResolvers();
        putAt = now();
        const separate = follow && Buffer.byteLength(JSON.stringify(resultView)) > 28000;
        if (separate) {
          await answer(event, display, key + "-answer");
          sentElsewhere = true;
          resultView = resultViewFor(resultCard(name, "完整回答已另行发送。可继续这次插问。", event, job.id, job.searched));
        }
        settled = !patchBusy && await replace(job.messageId, resultView, true);
        if (settled) delivered("patch");
        else if ((separate || patchBusy || (job.messageId && follow)) &&
            await show(event, resultView, key + "-follow", msg => { replacementId = msg; }, true)) delivered("card");
        else if (!separate) {
          await answer(event, `**${name}**\n\n${display}`, key + "-answer");
          delivered("markdown");
        }
        return;
      }
      const plan = { id: id(), guard: stamp(current(event)), cursor: job.cursor, proposed: job.proposed, text,
        references: [...(draft?.references || []), ...job.references],
        fileNotice, request: draft?.request ?? input, sender: event.sender_id, files: job.files };
      drafts.set(chat, plan);
      const view = resultViewFor(planCard(event, plan));
      job.publishing = Promise.withResolvers();
      putAt = now();
      job.output = planPreview(plan);
      settled = !patchBusy && await replace(job.messageId, view, true);
      if (settled) { plan.messageId = job.messageId; delivered("patch"); }
      else if (await show(event, view, "plan-" + plan.id, msg => { replacementId = plan.messageId = msg; }, true)) delivered("card");
      else {
        await answer(event, planPreview(plan), "plan-" + plan.id);
        delivered("markdown");
      }
    } catch (error) {
      const patchBusy = progress.stop();
      cancelTimeout(timeout);
      job.finishing = true;
      if (!job.abort.signal.aborted || job.expired) {
        if (job.publishing && job.output) {
          // Never overwrite a result that may already be visible or submit a
          // second POST with a different UUID. An explicit retrieval sends
          // only the cached answer, without re-opening the native task.
          settled = true;
          if (allowed(event) && job.matches(current(event))) {
            if (!keepResult(event, session, job.output, "side", job.id, [...job.files, ...job.references])) return;
            const notice = inputReceipt("delivery", error) + " 请先核对消息。若未收到，可在 30 分钟内发送 /btw result " +
              job.id + " 取回已有回复，不会重新执行。";
            const uncertain = error?.code === "FEISHU_DELIVERY_UNKNOWN" || ambiguousWrite(error);
            const replaced = !uncertain && !patchBusy && !opening && !sentElsewhere &&
              await replace(job.messageId, sideFailureCard("回复投递未完成", notice));
            if (!replaced) await reply(event, notice, key + "-delivery").catch(() => {});
          }
          log("WARN", "side reply delivery not confirmed", { engine, kind, ref: job.id.slice(0, 8) });
          return;
        }
        const reason = sideFailure(error, job);
        const ref = job.id.slice(0, 8);
        const title = { btw: "临时插问", plan: "生成计划", recap: "进度回顾", review: "代码审查", explain: "变化说明" }[kind] + "未完成";
        const receipt = inputReceipt(job.publishing ? "delivery" : job.inputStage, error);
        const filesNotice = deliveryNotice(job.attachmentDelivery, failedDeliveryStage(job.inputStage, error), job.fileReadNotice);
        const notice = [job.previousPlanReturned && "上一步规划已返回。以下状态仅指后续补充，尚未确认执行。",
          receipt, filesNotice, job.restriction, job.inputStage !== "local" && sideContextNotice(job),
          sideNotice(reason, progress.describe().field, ref, Boolean(primary))].filter(Boolean).join("\n");
        log("WARN", "side request failed", { engine, kind, ref, reason, phase: progress.phase, elapsedMs: now() - openedAt });
        job.failureTitle = title;
        if (error?.code === "SIDE_INPUT") {
          job.failureTitle = title.replace(/未完成$/, "未提交");
          await reply(event, error.platformLimit ? "本次未提交。" + error.message
            : "附件已撤回、失效或读取不完整。本次未提交，请重新发送附件和要求。", "side-input");
          return;
        }
        // A late status PATCH cannot be allowed to overwrite the error.
        settled = !opening && !patchBusy && await replace(job.messageId, resultViewFor(sideFailureCard(title, notice)));
        if (!settled) {
          await reply(event, title + "\n" + notice, key + "-failed");
          sentElsewhere = true;
        }
      }
    } finally {
      progress.stop();
      cancelTimeout(timeout);
      clearQuestion(job);
      running.delete(job.id);
      job.releaseTurn?.();
      releaseSide(job);
      if (!deliveredCard) sideAnswers.delete(job.id);
      job.publishing?.resolve();
      await waiting;
      await progress.drain();
      await retireWaiting();
      const ends = await Promise.allSettled(job.clients);
      if (settled && !job.failureTitle && ends.some(end => end.status === "rejected")) log("WARN", "side client closed with an error", { engine, kind });
      if (recorded) runtime.clearActiveRunSafely?.(key, "independent-finished");
    }
  }

  async function enqueueChecked(event, session, text, label, guard, { titleHint = "", files = [], literal = false, cursor, references = [] } = {}) {
    if (guard !== stamp(session) || busy(event.chat_id)) return reply(event, EXPIRED);
    const anchor = await sendAnchor({ receiveIdType: "chat_id", receiveId: event.chat_id,
      text: label, dedupeKey: "task:" + (event.event_id || event.message_id) });
    if (anchor?.chatId !== event.chat_id || guard !== stamp(current(event)) || busy(event.chat_id)) return reply(event, EXPIRED);
    const planInputId = files.length || cursor || references.length ? id() : "";
    if (planInputId) approvedFiles.set(planInputId, { chat: event.chat_id, sender: event.sender_id, guard, files, cursor, references });
    enqueueSynthetic({ source: "card", senderOpenId: event.sender_id, senderUnionId: event.sender_union_id,
      chatType: "p2p", anchor, text, sessionGuard: guard, titleHint, planInputId, literal });
  }

  // Only a verified scheduler run can mint a one-use attachment ticket.
  async function scheduledInput(job) {
    if (!job.materials) return {};
    const { files, session } = await cronMaterials.resolveScheduledFiles(job);
    const planInputId = id(), sessionGuard = stamp(session, false);
    approvedFiles.set(planInputId, { source: "cron", chat: job.chatId, sender: job.creatorOpenId, guard: sessionGuard, files });
    return { planInputId, sessionGuard };
  }

  // Delivery tickets live in memory. A card carries no paths or file keys.
  async function takePlanFiles(event) {
    const entry = approvedFiles.get(event.planInputId);
    if (!entry || event.synthetic_source !== (entry.source || "card") || !event.synthetic || event.chat_type !== "p2p" ||
        entry.chat !== event.chat_id || entry.sender !== event.sender_id || entry.guard !== event.sessionGuard ||
        entry.guard !== stamp(current(event), entry.source !== "cron")) return null;
    approvedFiles.delete(event.planInputId);
    try {
      const checked = await materials.checked(entry.files);
      if (entry.references?.length) {
        materials.checkReferences(entry.references);
        if (!entry.cursor) event.cardReferences = entry.references;
      }
      if (!entry.cursor) return checked;
      if (!allowed(event) || entry.guard !== stamp(current(event))) return null;
      const target = stamp(current(event), false);
      bindPlanExecution(event, entry.cursor, () => allowed(event) && stamp(current(event), false) === target);
      return []; // The plan's attachments are already in this same native session.
    } catch { return null; }
  }

  async function enqueueGoal(event, session, form, once) {
    let files;
    try {
      files = await materials.checked(form.files || []);
      materials.checkReferences(form.references);
    }
    catch { return reply(event, "目标附件已撤回、改变或过期，目标未提交。请重新核对附件。"); }
    const label = once ? "按普通消息单次发送全文，不启动持续目标" : "已确认持续目标";
    return enqueueChecked(event, session, once ? form.text : "/goal " + form.text,
      label + (files.length ? "，含 " + files.length + " 份附件" : ""), form.guard, { files, literal: once, references: form.references });
  }

  // Codex /goal is routed before ordinary message intake. A confirmed card
  // consumes the same single-use attachment ticket as an approved plan.
  async function goalFiles(event, session) {
    if (!event.planInputId && !materials.selected(event)) return [];
    if (!allowed(event)) return null;
    const guard = stamp(session);
    const files = event.synthetic ? await takePlanFiles(event) : await materials.collect(event, null, [], session.id, guard);
    if (files?.length) await materials.warnDemotion(event, files);
    return guard === stamp(current(event)) && !runtime.isMessageRecalled?.(event.message_id) ? files : null;
  }

  function planPreview(plan) {
    const attachments = plan.files.length ? `\n\n含 ${plan.files.length} 份附件\n${wrapCodeBlock(attachmentList(plan.files))}` : "";
    const action = plan.proposed ? `\n确认后只向原会话发送「${executePlanAction}」。确认请发 /plan confirm ${plan.id}` : "";
    return `**原会话规划**\n\n${wrapCodeBlock(plan.text)}${attachments}\n${plan.fileNotice || ""}${action}\n调整请发 /plan adjust 修改意见，取消请发 /plan cancel`;
  }

  async function revise(event, session, action, token, extra = "", form) {
    const chat = event.chat_id;
    const plan = drafts.get(chat);
    if (!plan || (token && token !== plan.id) || event.sender_id !== plan.sender || stamp(session) !== plan.guard) return reply(event, EXPIRED);
    if (action === "cancel") {
      retirePlan(chat, "计划已取消 · 未提交确认");
      return reply(event, "计划已取消，未提交执行。已经进入原会话的记录仍然保留。");
    }
    if (busy(chat)) return reply(event, BUSY);
    if (action === "adjust" && !extra) return openForm(event, session, "adjust", { planId: plan.id });
    if (action === "adjust") return side(event, session, "plan", extra,
      { form, files: plan.files, draft: plan });
    if (token !== plan.id || !plan.cursor || !plan.proposed) return reply(event, EXPIRED);
    if (runtime.effectiveSessionSettings(session).permissionMode === "plan") {
      return reply(event, "当前持续权限模式为 plan。请先自行选择执行权限，再核对原会话，飞桥没有代你切换。");
    }
    drafts.delete(chat);
    let files;
    try {
      files = plan.files?.length ? await materials.checked(plan.files) : [];
      materials.checkReferences(plan.references);
    }
    catch {
      closePlanCard(plan, "计划附件失效 · 未提交确认");
      return reply(event, "计划附件已撤回、改变或不可用，未提交执行。请带上最新附件重新规划。");
    }
    closePlanCard(plan, "计划已确认 · 请查看执行结果");
    await enqueueChecked(event, session, executePlanAction, "已确认计划，准备执行",
      plan.guard, { titleHint: plan.request, files, literal: true, cursor: plan.cursor, references: plan.references });
  }

  async function fork(event, session, title, ctx) {
    const chat = event.chat_id;
    if (busy(chat) || creating.has(chat) || inChat(chat).length) return reply(event, BUSY);
    const summary = /^summary(?:\s|$)/i.test(title);
    const guard = stamp(session);
    const clean = title.replace(/^summary(?:\s|$)/i, "").trim();
    const label = sliceSafeUtf16((clean || "分支 · " + session.title).replace(/[\r\n\0]/g, " "), 70);
    creating.add(chat);
    try {
      const binding = await withNotice(event, "fork", () => forkBinding(runtime, event, session, summary));
      if (!binding) return reply(event, "还没有可继承的记录。请先在源会话完成一次对话。");
      if (guard !== stamp(current(event)) || busy(chat)) return reply(event, EXPIRED);
      const shared = runtime.sessionStore?.shared;
      let child;
      if (shared?.bindNativeSession) {
        child = shared.bindNativeSession(chat, { title: label, ...binding }, ctx);
      } else {
        child = runtime.resetSession(chat, label, ctx);
        Object.assign(child, binding);
        runtime.saveSessions();
      }
      retirePlan(chat, "会话已切换 · 旧计划已失效");
      const detail = summary ? "仅承接近期文字。"
        : engine === "claude" ? "首条消息将从原记录创建独立 Claude 分支，在此之前请保留源记录。"
        : engine === "codex" ? "原生分支可能依赖源会话的历史文件，请保留源会话。" : "已取得独立原生会话。";
      return await reply(event, `已切换至「${label}」(${child.id})。${detail}文件仍在同一个工作区。返回原会话请发 /resume ${session.id}。`, "fork");
    } catch {
      return reply(event, "未能确认分支创建成功。请先用 /list 核对。原生分支不可用时可发 /fork summary 标题，仅继承近期文字。", "fork-error");
    } finally { creating.delete(chat); }
  }

  async function download(event, value) {
    if (!value || value.hidden || value.partial || !value.files.length) return reply(event, "差异不完整，不能导出补丁。" + (value ? omittedChanges(value) : ""));
    const dir = await fs.mkdtemp(path.join(config.stateDir, "diff-"));
    const file = path.join(dir, "changes-" + value.id + ".diff");
    try {
      await fs.writeFile(file, changeText(value), { flag: "wx", mode: 0o600 });
      await deliver("send_file", { file_path: file }, { chatId: event.chat_id, messageId: event.message_id,
        workspace: dir, larkCli: config.larkCli, larkProfileHome: config.larkProfileHome, maxBytes: 512 * 1024 });
    } finally {
      await fs.unlink(file).catch(() => log("WARN", "temporary patch could not be removed"));
      await fs.rmdir(dir).catch(() => {});
    }
  }

  async function diff(event, session, op = "", token = "", instructions = "") {
    const chat = event.chat_id;
    let [key, file = 0, page = 0] = token.split(".");
    let value;
    if (op === "git") {
      const cwd = session.codexWorkspace || session.claudeWorkspace || session.antigravityWorkspace || config.workspace;
      try { value = keepChanges(chat, session, await withNotice(event, "git", () => readGit(cwd)), true); }
      catch { return reply(event, "当前工作区根目录没有可用的 Git 基线，或改动过大。未读取上级目录。"); }
    } else {
      value = findChanges(chat, session, key);
    }
    if (!value) return reply(event, key ? EXPIRED : op === "git" ? "Git 没有返回已跟踪文件的变化。" :
      "当前会话没有可用的近期差异。引擎未回传、快照过期或程序重启时，可用 /diff git 核对整个仓库的已跟踪改动。");
    if (!value.files.length) return reply(event, "没有可展示的文本差异。" + omittedChanges(value));
    if (op === "download") return withNotice(event, "download", () => download(event, value));
    if (op === "review" || op === "explain") {
      const text = changeText(value);
      const partial = Boolean(value.partial || value.hidden);
      if (partial) await reply(event, "本次只分析可展示的差异，未覆盖全部改动。" + omittedChanges(value), "partial-diff");
      return side(event, session, op, { source: value.source, partial, patch: text, instructions });
    }
    if (op && op !== "git") {
      const match = /^(\d{1,3})(?:\s+(\d{1,4}))?$/.exec(op);
      if (!match) return reply(event, "用法：/diff、/diff 2 1、/diff explain、/diff download 或 /diff git");
      file = Number(match[1]) - 1; page = Number(match[2] || 1) - 1;
    }
    const view = changeCard(event, value, Number(file), Number(page));
    if (!view) return reply(event, "文件或页码超出范围，请从 /diff 重新查看。");
    if (key && value.messageId && value.messageId === event.reply_to_message_id && await replace(value.messageId, view)) return;
    if (!await show(event, view, `diff-${value.id}-${file}-${page}`, messageId => { value.messageId = messageId; })) {
      const entry = value.files[Number(file)];
      await answer(event, `${[value.source, omittedChanges(value)].filter(Boolean).join(" · ")} · ${Number(file) + 1}/${value.files.length} 项 · ${Number(page) + 1}/${entry.pages.length} 页\n\n`
        + wrapCodeBlock(entry.pages[Number(page)], "diff"), "diff-text");
    }
  }

  async function usage(event, session) {
    const selected = runtime.effectiveSessionSettings(session);
    let limits = null;
    if (engine === "claude") {
      const cached = allowances.get(event.chat_id);
      if (cached?.sessionId === session.id && cached.provider === session.providerOverride && cached.channel === selected.provider) limits = cached;
    } else if (engine === "antigravity" || selected.provider === "openai") {
      try { limits = await withNotice(event, "usage", () => service.askSide(session, { kind: "quota", signal: AbortSignal.timeout(18000) })); }
      catch { /* Never show a stale estimate or a raw account error. */ }
    }
    await answer(event, usageText(session, selected, engine, limits, busy(event.chat_id)), "usage");
  }

  async function input(event, session, token, text, fromChat = false) {
    const form = forms.get(token);
    if (!form || form.chat !== event.chat_id || form.sender !== event.sender_id) return reply(event, EXPIRED);
    if (form.sessionId !== session.id) {
      inbox.finish(event.chat_id, token, EXPIRED);
      return reply(event, EXPIRED);
    }
    if (!fromChat && text?.length >= 980 && !form.value) {
      void reply(event, "本次表单接近飞书 1000 字符上限。飞桥收到的末尾为「" + Array.from(text).slice(-24).join("") +
        "」。请核对，缺失内容可在底部聊天框补发。", "form-limit")
        .catch(() => log("WARN", "input form size notice failed"));
    }
    if (form.kind === "answer") return submitAnswer(event, session, token, form.value || text);
    const expired = form.kind === "steer" && (form.uploads?.length || materials.hasFile(event))
      ? EXPIRED + " 补充附件未发送，原文件保留。请在新任务中重新发送附件和要求。" : EXPIRED;
    if (!validForm(form, session)) {
      inbox.finish(event.chat_id, token, expired);
      return reply(event, expired);
    }
    if (form.submitting) return reply(event, "正在核对附件，请勿重复提交。");
    form.retryable = false;
    if (!text?.trim()) {
      form.retryable = true;
      return reply(event, "请填写文字后再提交，已选附件保留。");
    }
    // Keep the input and its original deadline until admission succeeds.
    materials.bindInline(event, form);
    // A slow download can race cancellation, a new turn or a second request.
    let verified = true;
    if (form.verifyingEdits?.size || form.uploads?.some(part => part.state === "pending")) {
      form.submitting = true;
      try {
        const [edits] = await withNotice(event, "materials", () => Promise.all([
          Promise.all(form.verifyingEdits || []), Promise.all((form.uploads || []).map(part => part.wait)),
        ]));
        verified = edits.every(Boolean);
      } finally { form.submitting = false; }
      if (forms.get(token) !== form) return;
      session = current(event);
      if (!allowed(event) || !validForm(form, session) || runtime.isMessageRecalled?.(event.message_id)) {
        inbox.finish(event.chat_id, token, expired);
        return reply(event, expired);
      }
    }
    const problem = conflict(event.chat_id, form.kind)
      || ((!verified || form.verifyingEdits?.size) && "移除结果尚未确认，请核对最新清单。") || materials.problem(form);
    if (problem) {
      form.retryable = true;
      form.receipt?.refresh();
      return reply(event, problem + "本次未提交，输入卡和清单保留，请处理后重新提交文字。");
    }
    const inputName = { btw: "临时插问", follow: "继续插问", plan: "计划", adjust: "计划调整", steer: "补充要求", goal: "目标" }[form.kind];
    if (form.kind !== "goal") inbox.finish(event.chat_id, token,
      `已收到${inputName || "本次"}输入，处理结果请看后续消息。下一条为普通消息。`);
    if (form.kind === "steer") {
      let steerAttachments, cardReferences;
      try {
        steerAttachments = await withNotice(event, "materials", () => materials.collect(event, form, [], session.id, form.guard));
        cardReferences = materials.references(form);
      }
      catch { return reply(event, "补充资料不可用，未追加要求。请重新发送。"); }
      if (!form.matches(current(event)) || runtime.activeCodexJobs?.get(event.chat_id)?.messageId !== form.runId) {
        return reply(event, expired);
      }
      return enqueueSynthetic({ source: "card", senderOpenId: event.sender_id, senderUnionId: event.sender_union_id,
        chatType: "p2p", anchor: { chatId: event.chat_id, messageId: event.message_id },
        replyToMessageId: fromChat ? event.message_id : event.reply_to_message_id, targetRunMessageId: form.runId, steerAttachments, cardReferences, text: "/steer " + text });
    }
    if (form.kind === "goal") {
      // Hold the input slot across a mixed post's download. A second file
      // must never fall through to ordinary intake in the confirmation gap.
      form.submitting = true;
      let files, references;
      try {
        files = await withNotice(event, "materials", () => materials.collect(event, form, [], session.id, form.guard));
        references = materials.references(form);
      }
      catch (error) {
        if (forms.get(token) !== form) return;
        form.submitting = false;
        form.retryable = true;
        form.receipt?.refresh();
        return reply(event, (error?.code === "SIDE_INPUT" ? error.message : "目标附件不可用。") +
          "目标未提交，原清单保留。请核对清单后重新发送要求及本条图文中的附件。");
      }
      if (forms.get(token) !== form) return;
      if (!allowed(event) || !validForm(form, current(event)) || busy(event.chat_id) || runtime.isMessageRecalled?.(event.message_id)) {
        inbox.finish(event.chat_id, token, EXPIRED);
        return reply(event, EXPIRED);
      }
      inbox.finish(event.chat_id, token, "已收到目标，请核对下一张确认卡。");
      const key = rememberForm(event, session, "confirm_goal", { guard: form.guard, text, files, references });
      const proposal = forms.get(key);
      inbox.confirm(event.chat_id, key);
      if (!await show(event, confirmGoalCard(event, key, text, files, references.length), "goal-" + key, msg => { proposal.messageId = msg; })) {
        inbox.finish(event.chat_id, key, "确认卡未送达。");
        await reply(event, "未能发送确认卡，目标没有执行。请重新打开「持续执行」。");
      }
      return;
    }
    if (form.kind === "adjust") return revise(event, session, "adjust", form.planId, text, form);
    if (form.kind === "plan") return side(event, session, "plan", text, { form });
    if (form.kind === "btw" || form.kind === "follow") return askBtw(event, session, text, form);
    return reply(event, EXPIRED);
  }

  function canRepeatTaskAction(parsed) {
    const { action, chatId, cardMessageId, operatorOpenId, arg } = parsed;
    // Navigation rechecks the current receipt before selecting a page.
    if (action === "file_page") return true;
    if (action === "file_drop" || action === "file_clear") {
      const [token, fileId] = arg.split(".");
      const form = forms.get(token);
      return form ? form.chat === chatId && form.sender === operatorOpenId && form.receipt?.matches(cardMessageId)
        && (action === "file_clear" ? materials.revision(form) === fileId : materials.rows(form).some(row => row.id === fileId))
        : pendingFiles.canRetry(parsed, token, fileId);
    }
    const slot = pending.get(chatId);
    if (action === "task_input") {
      const form = forms.get(arg);
      return Boolean(form?.retryable && !form.submitting && slot?.token === arg && !slot.claimed &&
        form.sender === operatorOpenId && form.chat === chatId && form.messageId === cardMessageId);
    }
    // Opening an input never submits it. Its ordinary busy/run checks still
    // apply after the previous input closed or an opener was refused.
    return !slot && ["ask_steer", "ask_btw", "ask_plan", "ask_goal", "plan_edit", "follow_btw"].includes(action);
  }

  async function handleCard(parsed) {
    const { chatId: chat, runMessageId, action, arg = "" } = parsed;
    const event = {
      chat_id: chat, chat_type: parsed.chatType, sender_id: parsed.operatorOpenId, sender_union_id: parsed.operatorUnionId,
      message_id: "synthetic_action_" + (parsed.eventId || randomUUID()), event_id: parsed.eventId,
      reply_to_message_id: parsed.cardMessageId, synthetic: true, synthetic_source: "card", buttonAt: parsed.receivedAt,
    };
    try {
      if (!event.sender_union_id && runtime.attachSenderUnionId) Object.assign(event, await runtime.attachSenderUnionId(event));
      if (!allowed(event)) return;
      const ctx = runtime.recordChatScope(chat, event);
      const session = runtime.getSession(chat, ctx);
      switch (action) {
        case "failure_info": {
          const item = failures.get(arg);
          if (item?.chat !== chat || item.sender !== event.sender_id || item.sessionId !== session.id) return reply(event, EXPIRED);
          return await reply(event, item.text + "\n本次只查看原因，没有重新执行。");
        }
        case "queue_drop":
        case "queue_page":
        case "queue_confirm":
        case "queue_cancel":
        case "ask_clear":
        case "ask_stop_clear": return await queue.handle(event, parsed);
        case "ask_steer":
          if (runtime.activeCodexJobs?.get(chat)?.messageId !== runMessageId) return await reply(event, "找不到这条正在运行的任务，尚未追加要求。");
          return await openForm(event, session, "steer", { runId: runMessageId });
        case "ask_btw": return await openForm(event, session, "btw");
        case "follow_btw": {
          const entry = sideAnswers.get(arg);
          if (!entry || entry.chat !== chat || entry.sender !== event.sender_id || entry.guard !== stamp(session, false)) {
            return await reply(event, EXPIRED);
          }
          return await openForm(event, session, "follow", { answerId: arg });
        }
        case "ask_goal": return await openForm(event, session, "goal");
        case "ask_plan": return await openForm(event, session, "plan");
        case "file_page":
        case "file_clear":
        case "file_drop": {
          const [token, fileId] = arg.split(".");
          const form = forms.get(token);
          if (!form && await pendingFiles.act(event, parsed, token, fileId)) return;
          if (!form || form.chat !== chat || form.sender !== event.sender_id || !validForm(form, session)) {
            return await reply(event, "附件已移除或清单已失效，请查看最新清单。");
          }
          const apply = () => allowed(event) && forms.get(token) === form && validForm(form, current(event))
            && form.receipt?.matches(parsed.cardMessageId)
            && (action === "file_page" ? form.receipt.jump(Number(fileId))
              : action === "file_clear" ? materials.dropAll(form, fileId) : materials.drop(form, fileId));
          const delivery = form.receipt?.pendingDelivery(parsed.cardMessageId);
          let applied;
          if (delivery) {
            const check = delivery.then(apply).catch(() => false);
            if (action !== "file_page") (form.verifyingEdits ||= new Set()).add(check);
            try { applied = await check; } finally { form.verifyingEdits?.delete(check); }
          } else applied = apply();
          if (!applied) {
            return await reply(event, "附件已移除或清单已失效，请查看最新清单。");
          }
          if (action !== "file_page") form.receipt.refresh();
          return;
        }
        case "input_cancel":
        case "goal_ok": {
          const form = forms.get(arg);
          if (!form || form.chat !== chat || form.sender !== event.sender_id || form.sessionId !== session.id) return reply(event, EXPIRED);
          if (form.kind === "answer") {
            const job = running.get(form.question);
            if (action !== "input_cancel" || job?.kind !== "plan" || !job.question?.ids.includes(arg)) return reply(event, EXPIRED);
            abortJob(job);
            return await reply(event, "已取消规划，主任务不受影响。");
          }
          if (action === "input_cancel") {
            inbox.finish(chat, arg, "已取消，没有提交。");
            return reply(event, "已取消输入，没有提交任务。");
          }
          if (form.kind !== "confirm_goal") return reply(event, EXPIRED);
          inbox.finish(chat, arg, "已收到确认。");
          return await enqueueGoal(event, session, form, false);
        }
        case "goal_text": {
          const form = forms.get(arg);
          if (form?.kind !== "goal_text" || form.chat !== chat || form.sender !== event.sender_id ||
              form.runId !== runMessageId || latest.get(chat)?.messageId !== runMessageId || !validForm(form, session) ||
              runtime.isMessageRecalled?.(runMessageId)) return reply(event, EXPIRED);
          if (busy(chat)) return reply(event, BUSY);
          forms.delete(arg);
          return await enqueueGoal(event, session, form, true);
        }
        case "plan_ok": return await revise(event, session, "confirm", arg);
        case "plan_edit": return await revise(event, session, "adjust", arg);
        case "plan_cancel": return await revise(event, session, "cancel", arg);
        case "task_input":
        case "reply_choice": return await input(event, session, arg, parsed.input);
        case "cancel_side": {
          const job = running.get(arg);
          if (!owns(job, event, session) || job.finishing || job.abort.signal.aborted) return await reply(event, "这次请求已经结束。");
          abortJob(job);
          return await reply(event, "独立请求已取消，主任务不受影响。");
        }
        case "changes": return await diff(event, session, "", arg);
        case "check_changes": return await diff(event, session, "review", arg);
        case "explain_changes": return await diff(event, session, "explain", arg);
        case "get_patch": return await diff(event, session, "download", arg);
        case "usage": return await usage(event, session);
        case "branch": return await (arg === session.id ? fork(event, session, "", ctx) : reply(event, EXPIRED));
        case "recap": return await recap(event, session);
      }
      return await reply(event, EXPIRED);
    } catch {
      return reply(event, "未能确认操作完成，请查看当前会话状态或发送 /actions。", "interaction-failed");
    }
  }

  function askBtw(event, session, text, form) {
    const guard = stamp(session, false);
    const matches = item => item?.chat === event.chat_id && item.sender === event.sender_id &&
      item.sessionId === session.id && item.guard === guard && !runtime.isMessageRecalled?.(item.origin);
    const entry = form?.answerId ? sideAnswers.get(form.answerId) : null;
    if (form?.answerId && !matches(entry)) return reply(event, EXPIRED);
    // A selected leaf uses its own chain. A fresh Claude /btw uses the terminal's
    // last 20 exchanges, in completion order, not the tree of the last finisher.
    const previous = !entry && engine === "claude"
      ? sideAnswers.values().filter(matches).slice(0, 20).reverse().map(item => item.tail.at(-1))
      : entry?.tail;
    return side(event, session, "btw", text, { form, previous, files: entry?.files || [],
      follow: form?.answerId ? entry : null });
  }

  function recap(event, session) {
    const nativeHistory = engine === "codex" ? session.codexThreadId :
      engine === "claude" && (session.claudeSessionId || session.claudeForkFrom);
    if (!nativeHistory && !recentText(session)) return reply(event, "这条会话暂时没有可回顾的文字。");
    return side(event, session, "recap", "");
  }

  function keepResult(event, session, text, kind = "main", key = id(), files = []) {
    if (!allowed(event) || !text || !session?.id) return "";
    const origins = [event.message_id, event.retryOriginalMessageId, ...(event.attachments || []).map(f => f.messageId),
      ...(event.cardReferences || []).map(ref => ref.messageId),
      ...files.map(f => f.messageId)].filter(Boolean);
    if (origins.some(mid => runtime.isMessageRecalled?.(mid))) return "";
    pendingResults.set(key, { kind, id: key, chat: event.chat_id, sender: event.sender_id, sessionId: session.id,
      guard: stamp(session, false), text, origins });
    return key;
  }
  async function retrieveResult(event, key, kind = "main") {
    if (!allowed(event) || event.synthetic) return reply(event, EXPIRED);
    const session = current(event);
    const matches = item => owns(item, event, session) && item.kind === kind && stamp(session, false) === item.guard &&
      !item.origins.some(mid => runtime.isMessageRecalled?.(mid));
    if (!key) {
      const list = pendingResults.values().filter(matches).map(item => "/status result " + item.id);
      return reply(event, list.length ? "待确认的主会话回复，发送对应命令仅取回结果。\n" + list.join("\n") : "当前会话没有待取回的主任务回复。");
    }
    const entry = pendingResults.get(key);
    if (!matches(entry)) return reply(event, EXPIRED);
    if (entry.sending) return reply(event, "正在取回答复，请等待飞书回执。");
    entry.sending = true;
    try {
      await answer(event, entry.text, kind + "-deliver-" + key);
      pendingResults.delete(key);
    } catch {
      await reply(event, "未确认答复送达。请先查看当前对话，原生任务没有重新执行。");
    } finally { entry.sending = false; }
  }

  async function handleCommand(event, cmd, ctx) {
    if (!INTERACTIVE_COMMANDS.has(cmd.name)) return false;
    if (!allowed(event)) {
      await reply(event, "此操作需要在主用户与 Bot 的私聊中发起。");
      return true;
    }
    const chat = event.chat_id;
    const session = runtime.getSession(chat, ctx);
    const rest = cmd.rest || "";
    const active = planIn(chat);
    const job = owns(active, event, session) && !active.finishing && !active.abort.signal.aborted ? active : undefined;
    switch (cmd.name) {
      case "/actions":
        if (!await sendQuickActionsPanel({ sourceEvent: event, chatId: chat, chatType: event.chat_type, runMessageId: event.message_id, eventId: event.event_id })) {
          await reply(event, "快捷卡片不可用，请直接发送 /help。");
        }
        break;
      case "/usage": await usage(event, session); break;
      case "/recap": await recap(event, session); break;
      case "/diff": await diff(event, session, rest); break;
      case "/review": await diff(event, session, "review", "", rest); break;
      case "/branch":
      case "/fork": await fork(event, session, rest, ctx); break;
      case "/side":
      case "/btw": {
        const retrieve = /^result ([a-f0-9]{16})$/u.exec(rest);
        if (retrieve) {
          await retrieveResult(event, retrieve[1], "side");
          break;
        }
        const questions = inChat(chat, "btw").filter(q => owns(q, event, session) && !q.abort.signal.aborted);
        const cancel = cancelBtw.exec(rest);
        if (cancel) {
          const live = questions.filter(q => !q.finishing);
          if (!cancel[1] && live.length > 1) {
            await answer(event, "有 " + live.length + " 条插问在运行，本次没有停止任何请求。请点对应卡片的「取消」，或按发起顺序选择一条命令。\n\n" +
              live.map(q => "`/btw cancel " + q.id + "`").join("\n"), "btw-cancel-list");
            break;
          }
          const target = cancel[1] ? live.find(q => q.id === cancel[1]) : live[0];
          if (!target) await reply(event, "当前没有匹配的正在回答的插问。");
          else { abortJob(target); await reply(event, "插问已取消，其他插问和主任务继续。"); }
        } else if (rest === "clear") {
          if (questions.length) { await reply(event, "请等待插问结束，或在对应卡片上取消后再清除记忆。"); break; }
          for (const item of pendingResults.values()) if (item.kind === "side" && owns(item, event, session)) pendingResults.delete(item.id);
          for (const item of sideAnswers.values()) {
            if (item.chat === chat && item.sender === event.sender_id && item.sessionId === session.id) sideAnswers.delete(item.id);
          }
          await reply(event, "已清除本会话在飞桥中的临时插问记忆，原对话和飞书消息保留。");
        } else if (rest) await askBtw(event, session, rest);
        else await openForm(event, session, "btw");
        break;
      }
      case "/plan": {
        const plan = drafts.get(chat);
        const arg = /^(confirm|adjust|answer|cancel)(?:(?:\r\n|\s)([\s\S]*))?$/.exec(rest);
        if (rest === "full" && plan && plan.sender === event.sender_id && stamp(session) === plan.guard) {
          await answer(event, planPreview(plan), "full-" + plan.id);
        } else if (!rest && plan && stamp(session) === plan.guard) {
          if (!await show(event, planCard(event, plan), "preview")) await answer(event, planPreview(plan), "preview");
        } else if (!rest) await openForm(event, session, "plan");
        else if (arg?.[1] === "cancel" && job?.kind === "plan") {
          abortJob(job); await reply(event, "已请求停止规划，没有发送执行确认。请在原会话核对最终状态。");
        } else if (arg?.[1] === "answer") {
          const parts = /^([a-f0-9]{16})(?:\r\n|\s)([\s\S]+)$/.exec(arg[2] || "");
          await submitAnswer(event, session, parts?.[1], parts?.[2]);
        } else if (arg) await revise(event, session, arg[1], arg[1] === "confirm" ? arg[2] : plan?.id, arg[2]);
        else await side(event, session, "plan", rest);
        break;
      }
      default: return false;
    }
    return true;
  }

  function attachmentRecalled(chatId, messageId) {
    materials.forget(chatId, new Set([messageId]));
    for (const entry of pendingResults.values()) {
      if (entry.chat === chatId && entry.origins.includes(messageId)) pendingResults.delete(entry.id);
    }
    const draft = drafts.get(chatId);
    const includesMessage = item => item.files.some(file => file.messageId === messageId) ||
      item.references?.some(reference => reference.messageId === messageId);
    if (draft && includesMessage(draft)) retirePlan(chatId, "计划附件已撤回 · 未提交执行");
    for (const entry of sideAnswers.values()) {
      if (entry.chat === chatId && includesMessage(entry)) releaseSide(entry);
    }
    const form = forms.get(pending.get(chatId)?.token);
    if (form?.receipt && materials.rows(form).some(row => row.messageId === messageId)) {
      form.receipt.refresh();
    }
  }

  function dispose() {
    pendingFiles.dispose();
    for (const finish of notices) finish();
    for (const job of running.values()) abortJob(job);
    inbox.dispose();
    for (const map of [drafts, sideAnswers, pendingResults, approvedFiles, forms, pending, tickets, failures, changes, allowances, latest]) map.clear();
  }
  return { handleCard, canRepeatTaskAction, handleCommand, keepResult, retrieveResult, bindRunResult, prepareRun, finishRun, endSteerInput, dispose, watchCommand, takeChatInput: inbox.take, pendingFiles, queue, getRunGuard, takePlanFiles, goalFiles, checkedFiles: materials.checked, attachmentRecalled,
    ignoresInlineFiles: (event, command) => !event.synthetic && materials.hasFile(event) && allowed(event)
      && !materials.acceptsCommand(event, command),
    captureCronFiles: cronMaterials.capture, scheduledInput, beforeSteer: materials.beforeSteer, beforeMessage: materials.beforeMessage,
    selectionGuard: chatId => {
      const chat = runtime.sessions?.chats?.[chatId];
      const selected = chat?.sessions?.find(s => s.id === chat.currentSessionId);
      return selected ? stamp(selected, false) : "";
    },
    matches: (event, session) => event.synthetic && (event.synthetic_source === "doc_comment" || (event.synthetic_source === "cron" && event.planInputId))
      ? event.chat_type === "p2p" && runtime.isOwnerDm?.(event.chat_id, event) && event.sessionGuard === stamp(session, false)
      : allowed(event) && event.sessionGuard === stamp(session),
    hasChanges: (chat, session) => Boolean(session && findChanges(chat, session)?.files.length) };
}
