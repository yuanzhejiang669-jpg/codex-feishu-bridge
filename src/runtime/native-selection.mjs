import { redactDiagnostics } from "../logging/secret-values.mjs";

// Only display scalar fields that are safe in both text and card Markdown.
// Never retain the raw init frame, command line, environment or credentials.
function label(value) {
  if (typeof value !== "string" || !value) return "";
  const text = redactDiagnostics(value);
  if (text !== value || !/^[\p{L}\p{N}._:+/-]{1,120}$/u.test(text) || text.includes("://")) return "（已隐藏）";
  return text;
}

function fields(source) {
  return [
    label(source?.model || source?.modelId),
    label(source?.effort ?? source?.reasoning ?? source?.reasoningEffort),
    label(source?.serviceTier),
  ];
}

function summary([model, effort, tier]) {
  return [model, effort && "思考 " + effort, tier && "服务 " + tier].filter(Boolean).join(" / ");
}

// A successful RPC acknowledges a request. It does not attest to how the
// provider processed that request. A thread default is not a turn setting.
export function selectionReceipt(settings, sent, echo, origin, stage = "传入", hint = "", debug = false) {
  const requested = fields({ ...settings, effort: settings?.requestedReasoning || settings?.reasoning });
  const forwarded = fields(sent);
  const returned = fields(echo);
  // Compare fields independently. The CLI may omit the tier in its echo or
  // acknowledge an unchanged option only through its current value.
  const differs = requested.some((value, i) =>
    (value && value !== (forwarded[i] || returned[i])) ||
    (forwarded[i] && returned[i] && forwarded[i] !== returned[i]));
  if (!debug && !hint && !differs) return "";
  const wanted = summary(requested);
  const passed = summary(forwarded);
  const observed = summary(returned);
  if (!wanted && !passed && !observed && !hint) return "";
  return [
    wanted && wanted !== passed && "选择 " + wanted,
    passed ? stage + " " + passed : (wanted ? "未单独传入参数" : "使用原生设置"),
    observed && origin + "回报 " + observed,
    hint,
    "服务端实际参数未确认",
  ].filter(Boolean).join(" · ");
}

export function claudeSelection(settings, client, initialized, warm, debug) {
  const flags = { model: client?.model, effort: client?.effort };
  const env = client?.environment?.CLAUDE_CODE_EFFORT_LEVEL;
  return selectionReceipt(settings, flags, initialized, "CLI 初始化", warm ? "沿用启动参数" : "启动参数",
    env && flags.effort && env !== flags.effort ? "环境中另有思考档位，优先级由 CLI 决定" : "", debug);
}

export function acpSelection(settings, runtime, warm, debug) {
  const selected = runtime?.selection;
  const echoed = selected?.observed || {};
  const ack = selected?.acknowledged || {};
  // No set request is needed when currentValue already matches. Do not
  // substitute an old menu or the user's preference for the missing echo.
  return selectionReceipt(settings, ack, echoed, warm ? "本会话上次配置" : "ACP 配置",
    warm ? "沿用已受理设置" : "设置已受理", "", debug);
}
