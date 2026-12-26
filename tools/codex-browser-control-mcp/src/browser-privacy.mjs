// Self-contained: the same predicate is serialized into the CDP and extension scans.
export function protectedField(el) {
  if (!el?.matches?.('input,textarea,select,[role="textbox"],[contenteditable]')) return false;
  try { if (el.matches(":-webkit-autofill")) return true; } catch {}
  const descriptor = [el.type, el.name, el.id, el.autocomplete, el.getAttribute("aria-label"), el.placeholder].join(" ");
  return /password|passwd|(?:^|[^a-z])(?:pwd|otp|pin|cvv|cvc)(?:$|[^a-z])|passcode|token|secret|credential|one.time.code|cc-(?:number|csc)|card.number|api.?key|验证码|密码|口令|银行卡/i.test(descriptor)
    || el.type === "hidden";
}

export function traceSensitiveKey(key = "") {
  return /password|passwd|pwd|token|secret|cookie|authorization|api[-_]?key|credential|session|private[-_]?key|one[-_]?time[-_]?code|^(?:auth|otp|pin|cvv|headers|postData|body|payload|formData|storageState|localStorage|sessionStorage|indexedDB|accessKey|clientSecret)$/i.test(String(key));
}

export function traceUrl(url) {
  if (!url) return "";
  try {
    const parsed = new URL(String(url));
    if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) return parsed.protocol + "[omitted]";
    return parsed.origin + (parsed.pathname === "/" ? "/" : "/[omitted]");
  } catch { return "[invalid URL]"; }
}

// Trace data is optional diagnostics. Never rewrite the live command or tool response.
export function traceString(value, key = "", redact = true) {
  if (/^(?:url|uri|href|src|tabUrl|webSocketDebuggerUrl)$/i.test(key)) return traceUrl(value);
  if (/^(?:script|expression|extraJs|functionDeclaration|code|data|html|content|value)$/i.test(key)) return { length: value.length };
  if (/^(?:method|cmd|type|tool|status|level|role|tag|readyState|state|backend|format|nameOfTool)$/.test(key)
      && /^[\w.-]{1,96}$/.test(value)) return value;
  if (redact || /(?:bearer\s+|(?:password|authorization|token|cookie|api[-_]?key|secret)\s*[=:]|:\/\/[^/\s]+@)/i.test(value)) {
    return { length: value.length };
  }
  return value;
}
