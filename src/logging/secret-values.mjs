// Per Bridge process. Only log/error sinks use this list. Never infer a
// secret from the content of an owner's conversation or a config example.
const values = new Set();
let ordered = [];

export function registerSecret(value) {
  if (typeof value !== "string" || !value || values.has(value)) return;
  values.add(value);
  // Also match the representation inside serialized log metadata.
  values.add(JSON.stringify(value).slice(1, -1));
  ordered = [...values].sort((a, b) => b.length - a.length);
}

export function registerInjectedSecrets(environment) {
  for (const key of Object.keys(environment)) {
    if (/^(?:FEISHU_APP_SECRET|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_ACCOUNT_\w+_OAUTH_TOKEN|CFB_ANTIGRAVITY_\w+_KEY|\w+_API_KEY)$/i.test(key)) {
      registerSecret(environment[key]);
    }
  }
}

export function redactSecrets(value) {
  let text = String(value ?? "");
  for (const secret of ordered) {
    if (text.includes(secret)) text = text.replaceAll(secret, "[redacted]");
  }
  return text;
}

// Apply only to diagnostics and permission previews, never to the text
// submitted to the engine, its native tool arguments, or an answer.
export function diagnosticField(key, value) {
  return /^(?:.*[-_])?(?:authorization|cookie|set-cookie|password|passwd|token|secret|privateKey|apiKey|accessToken|refreshToken|authToken|idToken|clientSecret|appSecret|api[-_]key|private[-_]key|encrypted_content|thinking|redacted_thinking|signature)$/i.test(key)
    ? "[redacted]" : value;
}

export function redactDiagnostics(value) {
  return redactSecrets(value)
    .replace(/-----BEGIN (?:[A-Z\d ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z\d ]+ )?PRIVATE KEY-----|$)/g, "[redacted]")
    .replace(/(\b(?:Bearer|Authorization[ \t]*:[ \t]*Basic)[ \t]+)[a-zA-Z0-9._~+/=-]+/gi, "$1[redacted]")
    .replace(/(:\/\/)[^/\s"@]+:[^/\s"@]*@/g, "$1[redacted]@")
    .replace(/((?:^|[\s?&])(?:--?)?(?:api[_-]?key|password|passwd|(?:access|refresh|auth|id)[_-]?token|token|secret|client[_-]?secret)=)[^\s&"\\]{8,}/gi, "$1[redacted]")
    .replace(/(\b(?:set-cookie|cookie)\s*:[ \t]+)[^\s=;"\\]+=[^\\\r\n"]*/gi, "$1[redacted]")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{14,}/g, "[redacted]");
}
