// Only a short, local excerpt of an early owner prompt. No model call,
// filesystem access, transcript scan, or write to the native thread database.
const unnamed = /^(?:默认会话|新会话|新 Antigravity 会话|未命名会话|Untitled)?$/i;
const filler = /^(?:你好|您好|在吗|测试|继续|开始|好的?|可以|收到|谢谢|嗯+|看看|帮我看看|请问|hello|hi|ok|test|yes|go)(?:呀|啊|吧|呢|嘛)?[.。,，?!！？…\s]*$/i;
const privateText = /(?:密码|密钥|口令|验证码|私钥|银行卡|身份证|手机号|家庭住址|收货地址|bearer\s|token\b|api[\s_-]*key|password|secret|cookie|authorization|private key|sk-[\w-]{8}|gh[pousr]_|github_pat_|xox[baprs]-)/i;

function excerpt(input) {
  let text = String(input || "").slice(0, 1200).trim();
  if (!text || text.startsWith("/") || privateText.test(text) || /^(?:\d+ attachment\(s\)|\[(?:跨渠道|定时任务))/.test(text)) return "";
  text = text.replace(/(?:https?:\/\/|www\.|[a-z]:[\\/]|\\\\|\/(?:users|home|root)\/)\S+|[\w.+-]+@[\w.-]+|[\da-f]{20,}|\d(?:[\s-]?\d){6,}/gi, " ")
    .replace(/^\s*(?:你好[，,！!\s]+)?(?:麻烦你|能不能|可不可以|请你|请|帮我|给我|我想|我需要|你帮我|我想要|我希望|先帮我|把)+\s*/u, "")
    .replace(/[*#`<>[\]{}|]/g, " ").replace(/\s+/g, " ").trim();
  const part = text.split(/[。！？!?；;]/u).map(s => s.trim()).find(s => s && !filler.test(s));
  if (!part || !/[\p{Letter}]/u.test(part) || Array.from(part).length < 3) return "";
  return Array.from(part).slice(0, 24).join("").replace(/[，、,：:\s]+$/u, "");
}

export function suggestLocalTitle(session, text) {
  if (!session || session.userRenamed || session.codexRenamedThreadId || session.claudeForkFrom) return false;
  const title = String(session.title || "").trim();
  const initial = !session.messages?.length && !session.initialGoal;
  if (initial && unnamed.test(title) && !session.codexThreadId && !session.claudeSessionId && !session.antigravitySessionId) {
    session.localTitleSeed = title || "未命名会话";
  }
  else if (!session.localTitleSeed || session.localTitleSeed !== title) return false;
  // Only refine a short or placeholder title during the first three turns.
  if ((session.messages?.length || 0) > 4 || (!unnamed.test(title) && Array.from(title).length >= 8)) return false;
  const next = excerpt(text);
  if (!next || (!unnamed.test(title) && next.length < title.length + 4)) return false;
  session.title = next;
  session.localTitleSeed = next;
  return true;
}

export function selectionNote(getSettings, session) {
  try {
    const { provider, model } = getSettings(session);
    return `渠道 ${provider || "默认"} · 模型 ${model || "默认"}`;
  } catch { return "暂时无法读取渠道和模型，请查看详细状态。"; }
}
