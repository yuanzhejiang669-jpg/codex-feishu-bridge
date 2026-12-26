// Per Bridge process. Only log/error sinks use this list. Never infer a
// secret from the content of an owner's conversation or a config example.
import { diagnosticField, redactDiagnosticFields } from "./diagnostic-redaction.cjs";
export { diagnosticField };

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
export function redactDiagnostics(value) {
  return redactDiagnosticFields(redactSecrets(value));
}
