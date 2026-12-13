const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

function larkSecretPath(dir) {
  return path.join(path.basename(dir) === "bot.json" ? path.dirname(dir) : dir, "lark-secret.bin");
}

function hasLarkSecret(dir) {
  try {
    const stat = fs.lstatSync(larkSecretPath(dir));
    return stat.isFile() && stat.size > 0;
  } catch { return false; }
}

function writeLarkSecret(dir, secret, encryptSecret) {
  if (!secret?.trim()) throw new Error("飞书 App Secret 不能为空");
  if (!encryptSecret) throw new Error("系统安全存储不可用");
  const encrypted = encryptSecret(secret.trim());
  if (!Buffer.isBuffer(encrypted) || !encrypted.length) {
    throw new Error("飞书密钥加密失败");
  }
  const file = larkSecretPath(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, encrypted, { flag: "wx", mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function saveRegistrationSecret(dir, secret, encryptSecret) {
  if (!encryptSecret) return;
  try { writeLarkSecret(dir, secret, encryptSecret); }
  catch { console.warn("WARN 飞书直连密钥未保存，将使用 lark-cli"); }
}

function readLarkSecret(dir, decryptSecret) {
  if (!hasLarkSecret(dir)) return "";
  const secret = decryptSecret(fs.readFileSync(larkSecretPath(dir)));
  if (typeof secret !== "string" || !secret.trim()) throw new Error("飞书密钥解密失败");
  return secret;
}

function deleteLarkSecret(dir) {
  fs.rmSync(larkSecretPath(dir), { force: true });
}

async function verifyFeishuAppSecret({ appId, appSecret, brand, timeoutMs = 8000, fetchImpl = fetch }) {
  if (!/^cli_[A-Za-z0-9]+$/.test(appId) || !appSecret?.trim()) throw new Error("飞书应用凭据无效");
  const host = brand === "lark" ? "open.larksuite.com" : "open.feishu.cn";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl("https://" + host + "/open-apis/auth/v3/tenant_access_token/internal", {
      method: "POST", redirect: "error", signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret.trim() }),
    });
    const data = await response.json();
    if (response.ok && data.code === 0 && data.tenant_access_token) return true;
  } catch {
    throw new Error(controller.signal.aborted ? "飞书校验超时" : "无法连接飞书校验服务");
  } finally {
    clearTimeout(timer);
  }
  throw new Error("飞书校验失败，请检查 App ID 和 App Secret");
}

module.exports = { larkSecretPath, hasLarkSecret, writeLarkSecret, readLarkSecret, deleteLarkSecret,
  saveRegistrationSecret, verifyFeishuAppSecret };
