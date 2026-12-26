"use strict";

// Diagnostics only. Never apply a field heuristic to normal prompts or replies.
const field = /(?:^|[-_])(?:authorization|cookie|set-cookie|password|passwd|token|secret|privateKey|apiKey|accessToken|refreshToken|authToken|idToken|clientSecret|appSecret|api[-_]key|private[-_]key|device[-_]?code|encrypted_content|thinking|redacted_thinking|signature)$/i;
function diagnosticField(key, value) {
  if (field.test(key)) return "[redacted]";
  return typeof value === "string" ? redactDiagnosticFields(value) : value;
}

function redactDiagnosticFields(value, mark = "[redacted]") {
  return String(value ?? "")
    .replace(/-----BEGIN (?:[A-Z\d ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z\d ]+ )?PRIVATE KEY-----|$)/g, mark)
    .replace(/(:\/\/)[^/\s"@]+:[^/\s"@]*@/g, "$1" + mark + "@")
    .replace(/(\b(?:Bearer|Authorization[ \t]*:[ \t]*Basic)[ \t]+)[a-zA-Z0-9._~+/=-]+/gi, "$1" + mark)
    .replace(/(\b(?:set-cookie|cookie)\s*:[ \t]+)[^\s=;"\\]+=[^\\\r\n"]*/gi, "$1" + mark)
    .replace(/((?:^|[?&\s,{"'])-*(?:x[-_])?(?:(?:app|client|api|tenant|user|feishu|auth)[_-]?)?(?:api[_-]?key|password|passwd|(?:access|refresh|auth|id)[_-]?token|token|secret|device[_-]?code|private[_-]?key|authorization|(?:set-)?cookie)["']?[ \t]*[:=][ \t]*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&",;}\]\\]+)/gi,
      (all, prefix) => {
        const item = all.slice(prefix.length);
        if (item.startsWith('"')) return prefix + JSON.stringify(mark);
        if (item.startsWith("'")) return prefix + "'" + mark + "'";
        if (/["'][ \t]*[:=]/.test(prefix)) return prefix + JSON.stringify(mark);
        if (item.length < 8 && !/(?:_token|app_secret|[xX]-api-key|device_code)/i.test(prefix)) return all;
        return prefix + mark;
      })
    .replace(/(\b(?:--)?(?:app-secret|api-key|device-code)[ \t]+)["']?[^\s"']+/gi, "$1" + mark)
    .replace(/\b(?:(?:sk-|fc-|tvly-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}|AIza[\w-]{25,}|ya29\.[A-Za-z0-9._-]{10,}|eyJ[\w-]{8,}\.[\w-]+\.[\w-]+|1\/\/[\w-]{16,})/g, mark);
}
module.exports = { diagnosticField, redactDiagnosticFields };
