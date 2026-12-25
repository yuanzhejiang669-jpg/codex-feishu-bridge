// Progress has a closed vocabulary. Never serialize tool arguments, thoughts,
// model deltas, attachment names, identifiers or the user's question here.
const PHASES = Object.freeze({
  preparing: "已收到，正在准备资料",
  attachments: "正在核对附件",
  connecting: "正在连接引擎",
  restoring: "正在读取会话记录",
  waiting: "正在等待模型响应",
  working: "模型正在处理",
  searching: "正在搜索网页",
  reading: "正在读取资料",
  command: "正在运行命令",
  editing: "正在修改文件",
  tool: "正在调用工具",
  approval: "等待你批准或拒绝本次工具调用",
  approved: "已允许本次工具调用，等待返回",
  toolDone: "工具已返回，等待模型继续",
  toolCancelled: "工具已取消，等待模型继续",
  parallel: "等待其余工具结果",
  toolFailed: "工具未完成，等待模型继续",
  generating: "正在生成回复",
  compacting: "正在压缩上下文",
  choice: "等你在问题卡片上作答",
  continuing: "已收到选择，正在继续规划",
  retry: "正在等待引擎重试",
  upstream_error: "原生引擎收到上游错误，等待后续状态",
  silent: "尚未收到模型的新输出",
});

const COMMANDS = new Map([
  ["fork", "新建分支"], ["usage", "查询状态和额度"], ["git", "读取工作区变化"],
  ["download", "发送补丁"], ["materials", "核对附件"], ["receiving", "正在接收附件"],
  ["/steer", "追加要求"], ["/list", "读取会话列表"], ["/sessions", "读取会话列表"],
  ["/switch", "切换会话"], ["/model", "读取或更新模型设置"], ["/effort", "核对思考强度"],
  ["/provider", "查询或切换渠道"], ["/context", "读取上下文用量"],
  ["/status", "读取详细状态"], ["/compact", "压缩会话"],
]);

export function slowCommand(name, rest = "") {
  if (name === "/model" && /^(?:list|refresh)?$/i.test(String(rest ?? "").trim())) return "读取模型列表";
  if (name === "/provider" && /^(?:list|refresh)?$/i.test(String(rest ?? "").trim())) return "读取渠道列表";
  return COMMANDS.get(name);
}

function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

// One writer per waiting message. Give a racing status PATCH time to finish
// before replacing the message, without blocking the answer on a hung write.
export function createRequestProgress({ engine, kind, now, active, render, log, delay = 0 }) {
  const name = { codex: "Codex", claude: "Claude", antigravity: "Antigravity" }[engine] || "引擎";
  const start = now();
  let phase = "preparing", lastEvent = start, lastSent = start, displayed = phase;
  let timer, due, pending, closed = false, failures = 0, count = 0;
  let revision = 0, displayedRevision = 0;
  function describe() {
    const time = now();
    const seconds = time - lastEvent;
    const field = kind === "receiving" ? "附件下载中，完成后请核对清单" : delay ? "等待操作结果" : PHASES[phase];
    const stale = !delay && phase !== "choice" && phase !== "approval" && seconds >= 15000
      ? ` · ${duration(seconds)}没有新进展` : "";
    return { field, note: `${name} · 已用 ${duration(time - start)}${stale}` };
  }
  function schedule(ms) {
    if (closed || pending) return;
    const next = now() + Math.max(0, ms);
    if (due != null && next >= due) return;
    due = next;
    clearTimeout(timer);
    timer = setTimeout(flush, Math.max(0, ms));
    timer.unref?.();
  }
  function heartbeat() {
    return now() - start < 60000 ? 10000 : 30000;
  }
  function stop() {
    closed = true;
    clearTimeout(timer);
    return Boolean(pending);
  }
  async function finish(opening, budgetMs = 1500) {
    stop();
    if (!opening && !pending) return true;
    if (budgetMs <= 0) return false;
    let deadline;
    try {
      return await Promise.race([
        Promise.all([opening, pending]).then(() => true),
        new Promise(resolve => {
          deadline = setTimeout(() => resolve(false), budgetMs);
          deadline.unref?.();
        }),
      ]);
    } finally { clearTimeout(deadline); }
  }
  function update(next, stepChanged = false) {
    if (closed || !Object.hasOwn(PHASES, next)) return;
    lastEvent = now();
    if (stepChanged) revision++;
    if (phase === next && !stepChanged) return;
    phase = next;
    // Give a short-lived phase (often one final text delta) time to finish
    // before issuing a redundant status write. Results never use this timer.
    if (!pending && !failures) schedule(Math.max(350, lastSent + 1500 - lastEvent));
  }
  function flush() {
    due = undefined;
    if (closed || pending) return;
    try { if (!active()) { stop(); return; } } catch { stop(); return; }
    // A burst may leave us in exactly the state that is already visible.
    const t = now();
    if (!delay && displayed === phase && displayedRevision === revision && t - lastSent < heartbeat()) {
      schedule(lastSent + heartbeat() - t);
      return;
    }
    lastSent = t;
    displayed = phase;
    displayedRevision = revision;
    pending = Promise.resolve().then(() => !closed && render(describe())).then(ok => {
      if (closed) return;
      if (ok) {
        failures = 0;
        if (count++ === 0) log("INFO", "first progress delivered", {
          engine, kind, progressWaitMs: t - start, progressPutMs: now() - t,
        });
      } else failures++;
    }).catch(() => { failures++; }).finally(() => {
      pending = null;
      if (failures >= 2) { stop(); return; }
      const period = failures ? 15000 : displayed !== phase || displayedRevision !== revision ? 1500 : heartbeat();
      schedule(Math.max(350, lastSent + period - now()));
    });
  }
  schedule(delay || heartbeat());
  return { describe, update, stop, finish, drain: () => pending, get phase() { return phase; } };
}
