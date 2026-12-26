// Shared by owner-only change previews and explicit ACP read approvals.
// Only known key stores are excluded. Ordinary config files stay visible.
export function isSystemKeyFile(file) {
  const name = String(file || "").replaceAll("\\", "/").replace(/[ .]+(?=\/|$)/g, "");
  return /(?:^|\/)(?:lark-secret|provider-secret)\.bin$/i.test(name)
    || /(?:^|\/)(?:(?:claude-|antigravity-)?provider-credentials|antigravity-account-credentials)\/[^/]+\.bin$/i.test(name)
    || /(?:^|\/)(?:codex-homes|bridge-openai-accounts|openai-accounts)\/(?:[^/]+\/)+auth\.json$/i.test(name)
    || /(?:^|\/)claude-accounts\/(?:[^/]+\/)+\.credentials\.json$/i.test(name)
    || /(?:^|\/)(?:\.codex\/auth\.json|\.claude\/\.credentials\.json|\.ssh\/id_(?:rsa|ed25519|ecdsa|dsa))$/i.test(name);
}
