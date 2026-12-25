import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { retryFloorMs } from "./write-outcome.mjs";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";

const authPath = "/open-apis/auth/v3/tenant_access_token/internal";
const apps = new Map();

// An uploaded data file may itself contain a numeric "code" field. Only
// classify a known Feishu API envelope, never reserialize attachment bytes.
function resourceError(value) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Number.isInteger(value.code) && /^(?:23\d{4}|999\d{5})$/.test(String(value.code)) &&
    typeof value.msg === "string" &&
    Object.keys(value).every(key => ["code", "msg", "error", "data", "request_id"].includes(key));
}

function verifyLength(headers, size) {
  const declared = headers.get("content-length");
  if (!headers.get("content-encoding") && declared && Number(declared) !== size) {
    throw new Error("Incomplete Feishu resource");
  }
}

async function publishResource(temp, target) {
  try { await fs.promises.link(temp, target); }
  catch (error) {
    if (!["EXDEV", "ENOTSUP", "EPERM", "ENOSYS"].includes(error.code)) throw error;
    await fs.promises.copyFile(temp, target, fs.constants.COPYFILE_EXCL);
  }
}

async function saveBufferResource(buffer, target) {
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const temp = path.join(path.dirname(target), `${randomUUID()}.part`);
  try {
    await fs.promises.writeFile(temp, buffer, { flag: "wx" });
    await publishResource(temp, target);
    return { data: { saved_path: target, size_bytes: buffer.length } };
  } finally {
    await fs.promises.rm(temp, { force: true });
  }
}

async function saveResource(response, target, signal) {
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const temp = path.join(path.dirname(target), `${randomUUID()}.part`);
  try {
    await pipeline(response.body, fs.createWriteStream(temp, { flags: "wx" }), { signal });
    const size = (await fs.promises.stat(temp)).size;
    verifyLength(response.headers, size);
    await publishResource(temp, target);
    return { data: { saved_path: target, size_bytes: size } };
  } finally {
    await fs.promises.rm(temp, { force: true });
  }
}

function retryDelay(attempt) {
  return Math.min(2000, 300 * 2 ** attempt + Math.floor(Math.random() * 200));
}

export function createDirectApi({
  appId = process.env.FEISHU_APP_ID, appSecret = process.env.FEISHU_APP_SECRET,
  brand = process.env.FEISHU_BRAND, fetchImpl = fetch, delay = sleep,
} = {}) {
  appId = appId?.trim();
  appSecret = appSecret?.trim();
  if (!appId || !appSecret) return null;
  const origin = brand?.trim().toLowerCase() === "lark" ? "https://open.larksuite.com" : "https://open.feishu.cn";
  const key = origin + "/" + appId + "/" + createHash("sha256").update(appSecret).digest("hex").slice(0, 12);
  if (!apps.has(key)) apps.set(key, {});
  const state = apps.get(key);

  async function exchange(route, { method, body, output, token }, deadline, timeoutMs, attempts) {
    const multipart = body instanceof FormData;
    const canRetryTransport = method === "GET" || method === "DELETE" || method === "PUT" || route === authPath || Boolean(body?.uuid);
    for (let attempt = 0; ; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("Feishu deadline exceeded");
      const signal = AbortSignal.timeout(Math.min(timeoutMs, remaining));
      let response;
      let payload = null;
      try {
        response = await fetchImpl(origin + route, {
          method, signal, redirect: "error",
          headers: {
            ...(token && { Authorization: `Bearer ${token}` }),
            ...(body && !multipart && { "Content-Type": "application/json" }),
          },
          body: multipart ? body : JSON.stringify(body),
        });
        if (output && response.ok) {
          const contentType = String(response.headers.get("content-type") || "");
          const hasDisposition = Boolean(response.headers.get("content-disposition"));
          if (hasDisposition || !/application\/json/i.test(contentType)) {
            return { payload: await saveResource(response, output, signal) };
          }
          // With no disposition, keep the original bytes even for valid JSON data.
          const rawBytes = Buffer.from(await response.arrayBuffer());
          verifyLength(response.headers, rawBytes.length);
          let parsedJson = null;
          try { parsedJson = JSON.parse(rawBytes.toString("utf8")); } catch {}
          if (resourceError(parsedJson)) {
            payload = parsedJson;
          } else {
            return { payload: await saveBufferResource(rawBytes, output) };
          }
        } else {
          payload = await response.json().catch(() => null);
        }
      } catch (error) {
        const wait = retryDelay(attempt);
        if (canRetryTransport && attempt + 1 < attempts && Date.now() + wait < deadline) {
          await delay(wait);
          continue;
        }
        throw error;
      }
      const status = response.status;
      const code = Number(payload?.code || 0);
      if (response.ok && !code && payload) return { payload };
      const rejected = status === 401 || [99991663, 99991661, 99991668].includes(code);
      const retry = status === 429 || code === 99991400 || [500, 502, 503, 504].includes(status);
      const retryAfterMs = retryFloorMs(response.headers.get("retry-after"), response.headers.get("x-ogw-ratelimit-reset"));
      const wait = retryAfterMs ?? retryDelay(attempt);
      if (!rejected && retry && (canRetryTransport || status === 429 || code === 99991400) &&
          attempt + 1 < attempts && Date.now() + wait < deadline) {
        await delay(wait);
        continue;
      }
      if (!rejected && !canRetryTransport && (status >= 500 || response.ok && !payload)) {
        return { error: "Feishu write outcome unknown" };
      }
      let msg = String(payload?.msg || "").trim();
      for (const value of [appSecret, token, state.token, payload?.tenant_access_token]) {
        if (value) msg = msg.replaceAll(value, "[redacted]");
      }
      return { rejected, ...(retry && retryAfterMs != null && { retryAfterMs }), error: `Feishu HTTP ${status} code ${code}${msg ? `: ${msg}` : ""}` };
    }
  }

  async function getToken(deadline) {
    if (state.token && Date.now() < state.renewAt) return { token: state.token };
    if (!state.pending) {
      state.pending = exchange(authPath, {
        method: "POST", body: { app_id: appId, app_secret: appSecret },
      }, deadline, 10_000, 3).then(({ payload, error }) => {
        if (!payload?.tenant_access_token) return { error: error || "Feishu authentication failed" };
        state.token = payload.tenant_access_token;
        state.renewAt = Date.now() + (Number(payload.expire || 0) - 300) * 1000;
        return { token: state.token };
      }).finally(() => { state.pending = null; });
    }
    let timer;
    try {
      return await Promise.race([state.pending, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Feishu authentication timeout")), deadline - Date.now());
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function request(route, { method = "GET", body, output, timeoutMs = 60_000, attempts = 3 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let dispatched = false;
    try {
      for (let refresh = 0; ; refresh++) {
        const auth = await getToken(deadline);
        if (auth.error) return { code: 1, stderr: auth.error, stdout: "" };
        dispatched = true;
        const result = await exchange(route, { method, body, output, token: auth.token },
          deadline, output || body instanceof FormData ? timeoutMs : 15_000, attempts);
        if (result.rejected) {
          if (state.token === auth.token) state.token = null;
          if (!refresh) continue;
        }
        if (result.error) return { code: 1, stderr: result.error, stdout: "",
          ...(result.retryAfterMs != null && { retryAfterMs: result.retryAfterMs }) };
        const stdout = JSON.stringify(result.payload, (name, value) => {
          if (["app_secret", "appSecret", "tenant_access_token"].includes(name)) return undefined;
          return typeof value === "string" && (value.includes(auth.token) || value.includes(appSecret)) ? "[redacted]" : value;
        });
        return { code: 0, stdout, stderr: "" };
      }
    } catch {
      if (!dispatched || method === "GET" || body?.uuid) return null;
      return { code: 1, stdout: "", stderr: "Feishu write outcome unknown" };
    }
  }

  return { request };
}
