import { ambiguousWrite, canRetryLarkCall, cliRetryFloor, rateLimited } from "./write-outcome.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { parseJsonLoose } from "../utils/json.mjs";
import { buildLarkCliEnv } from "../config/env.mjs";
import { createDirectApi } from "./direct-api.mjs";
import {
  cardMarkdownContent,
  containsMarkdownTable,
  hasFencedCodeBlock,
  markdownElements,
} from "./cards/primitives.mjs";

async function directRequest(api, args, options, workspace, bodyOverride = undefined) {
  const flag = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  if (flag("--as") !== "bot") return null;
  const [group, command, route] = args;
  if (group === "api") {
    // Only the bridge's own card update shape. Do not turn arbitrary CLI
    // PATCH requests, file arguments or dry runs into direct writes.
    if (command === "PATCH") {
      if (args.length !== 5 || args[3] !== "--as" || !/^\/open-apis\/im\/v1\/messages\/om_[\w-]+$/.test(route) ||
          typeof bodyOverride?.content !== "string" || Object.keys(bodyOverride).length !== 1) return null;
      return api.request(route, { ...options, method: "PATCH", body: bodyOverride });
    }
    const endpoint = `${command} ${route}`;
    if (!/^(?:POST \/open-apis\/(?:im\/v1\/messages(?:\/[\w-]+\/reply)?|cardkit\/v1\/cards)|PUT \/open-apis\/cardkit\/v1\/cards\/[\w-]+|DELETE \/open-apis\/im\/v1\/messages\/[\w-]+|GET \/open-apis\/(?:contact\/v3\/users\/ou_\w+|im\/v1\/messages\/mget))$/.test(endpoint)) return null;
    const data = flag("--data");
    if (bodyOverride === undefined && data?.startsWith("@")) return null;
    const params = flag("--params");
    const query = params ? "?" + new URLSearchParams(JSON.parse(params)) : "";
    const body = bodyOverride !== undefined ? bodyOverride : (data ? JSON.parse(data === "-" ? options.stdin : data) : undefined);
    return api.request(route + query, { ...options, method: command, body });
  }
  if (group !== "im") return null;
  const messages = "/open-apis/im/v1/messages";
  if (command === "+messages-mget") {
    return api.request(`${messages}/mget?card_msg_content_type=raw_card_content&message_ids=${encodeURIComponent(flag("--message-ids"))}`, options);
  }
  if (command === "+messages-resources-download") {
    const id = encodeURIComponent(flag("--message-id"));
    const key = encodeURIComponent(flag("--file-key"));
    return api.request(`${messages}/${id}/resources/${key}?type=${encodeURIComponent(flag("--type"))}`, {
      ...options, output: path.resolve(options.cwd || workspace, flag("--output")),
    });
  }
  if (command === "images" && route === "create" && flag("--file")?.startsWith("image=")) {
    const file = path.resolve(options.cwd || workspace, flag("--file").slice(6));
    const body = new FormData();
    body.set("image_type", "message");
    body.set("image", await fs.openAsBlob(file), path.basename(file));
    return api.request("/open-apis/im/v1/images", { ...options, method: "POST", body });
  }
  if (["+messages-" + "send", "+messages-" + "reply"].includes(command) && flag("--content")) {
    const reply = command === "+messages-" + "reply";
    const body = {
      msg_type: flag("--msg-type"), content: flag("--content"), uuid: flag("--idempotency-key"),
      ...(!reply && { receive_id: flag("--chat-id") }),
      ...(reply && args.includes("--reply-in-thread") && { reply_in_thread: true }),
    };
    return api.request(messages + (reply ? `/${encodeURIComponent(flag("--message-id"))}/reply` : "?receive_id_type=chat_id"), {
      ...options, method: "POST", body,
    });
  }
  return null;
}

export function createLarkClient({
  larkCli,
  workspace = process.cwd(),
  appId, appSecret, brand,
  directApi = (appId && appSecret) ? createDirectApi({ appId, appSecret, brand }) : null,
  larkProfileHome = "",
  runTool,
  delay,
  splitText,
  idempotencyKey,
  maxReplyChars = 6000,
  useThreadReply = false,
  dataFileThreshold = 8000,
  dataTempDir,
  log = () => {},
} = {}) {
  async function runLark(args, options = {}) {
    // Use the same visible, structured card lookup over HTTP and the CLI.
    // +messages-mget alone can flatten a chart or omit a whole image group.
    if (options.visibleCard && args[0] === "im" && args[1] === "+messages-mget" &&
        args.includes("--message-ids") && args.includes("--as") && args[args.indexOf("--as") + 1] === "bot") {
      const params = { message_ids: args[args.indexOf("--message-ids") + 1], card_msg_content_type: "user_card_content" };
      args = ["api", "GET", "/open-apis/im/v1/messages/mget", "--as", "bot", "--params", JSON.stringify(params), "--format", "json"];
    }
    if (directApi) {
      const result = await directRequest(directApi, args, options, workspace);
      if (result) return result;
    }
    return runCli(args, options);
  }

  async function runCli(args, options) {
    // A multipart upload or CardKit create has no message UUID. A lost
    // acknowledgement is not evidence of rejection. GETs and tokenized IM
    // sends retain their retries, using the original message UUID throughout.
    const attempts = canRetryLarkCall(args, options) ? options.attempts ?? 3 : 1;
    const deadline = Date.now() + (options.timeoutMs || 60_000);
    let last;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const env = larkProfileHome
        ? buildLarkCliEnv(larkProfileHome, { ...process.env, ...(options.env || {}) })
        : options.env;
      last = await runTool(larkCli, args, {
        ...options,
        ...(env ? { env } : {}),
        timeoutMs: options.timeoutMs || 60_000,
      });
      if (last.code === 0) return last;
      if (attempt < attempts && isTransientLarkError(last)) {
        const wait = Math.max(cliRetryFloor(last) ?? 0, attempt === 1 ? 400 : 1000);
        if (wait > 0x7fffffff || Date.now() + wait >= deadline) return last;
        await delay(wait);
        continue;
      }
      return last;
    }
    return last;
  }

  async function sendText(chatId, text, idempotencySuffix, baseId = chatId) {
    const chunks = splitText(text, maxReplyChars);
    for (let i = 0; i < chunks.length; i += 1) {
      const body = {
        receive_id: chatId,
        msg_type: "text",
        content: JSON.stringify({ text: chunks[i] }),
        uuid: idempotencyKey(baseId, `${idempotencySuffix}-text-${i}`),
      };
      const result = await runLark([
        "api",
        "POST",
        "/open-apis/im/v1/messages",
        "--as",
        "bot",
        "--params",
        JSON.stringify({ receive_id_type: "chat_id" }),
        "--data",
        "-",
      ], { stdin: JSON.stringify(body) });
      if (result.code !== 0) throw new Error(`lark-cli send failed (${result.code}): ${result.stderr || result.stdout}`);
    }
  }

  async function sendReplyPages(chatId, pages, baseId) {
    for (const [i, page] of pages.entries()) {
      const response = await larkJsonWithData(["api", "POST", "/open-apis/im/v1/messages", "--as", "bot",
        "--params", JSON.stringify({ receive_id_type: "chat_id" })], {
        receive_id: chatId, msg_type: "interactive", content: JSON.stringify(page),
        uuid: idempotencyKey(baseId, "answer-page-" + (i + 2)),
      });
      if (response?.ok === false || (response?.code != null && response.code !== 0)) {
        throw new Error("飞书拒绝第 " + (i + 2) + " 段回复，未继续发送。");
      }
      if (!response?.data?.message_id && !response?.message_id) {
        throw Object.assign(new Error("Feishu write outcome unknown"), { code: "FEISHU_DELIVERY_UNKNOWN" });
      }
    }
  }

  async function sendMarkdown(chatId, markdown, idempotencySuffix, baseId = chatId) {
    const normalized = cardMarkdownContent(markdown);
    const chunks = splitText(normalized, maxReplyChars);
    const paramsJson = JSON.stringify({ receive_id_type: "chat_id" });
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      const preferCard = containsMarkdownTable(chunk) || hasFencedCodeBlock(chunk);
      if (preferCard) {
        const cardPayload = JSON.stringify({
          schema: "2.0",
          config: {},
          body: { elements: markdownElements(chunk) },
        });
        if (Buffer.byteLength(cardPayload, "utf8") <= 28_000) {
          const cardBody = {
            receive_id: chatId,
            msg_type: "interactive",
            content: cardPayload,
            uuid: idempotencyKey(baseId, `${idempotencySuffix}-md-${i}`),
          };
          const cardResult = await runLark([
            "api",
            "POST",
            "/open-apis/im/v1/messages",
            "--as",
            "bot",
            "--params",
            paramsJson,
            "--data",
            "-",
          ], { stdin: JSON.stringify(cardBody) });
          if (cardResult.code === 0) continue;
          if (rateLimited(cardResult)) {
            throw Object.assign(new Error("飞书限流，未改用其他格式重复发送。"), { code: "FEISHU_RATE_LIMITED" });
          }
          if (ambiguousWrite(cardResult.stderr || cardResult.stdout)) {
            throw Object.assign(new Error("Feishu write outcome unknown"), { code: "FEISHU_DELIVERY_UNKNOWN" });
          }
          log("WARN", "static Card 2.0 markdown send failed; falling back to post markdown", {
            chatId,
            chunk: i,
            error: String(cardResult.stderr || cardResult.stdout || "").slice(0, 500),
          });
          const fallbackBody = {
            receive_id: chatId,
            msg_type: "post",
            content: JSON.stringify({ zh_cn: { content: [[{ tag: "md", text: chunk }]] } }),
            uuid: idempotencyKey(baseId, `${idempotencySuffix}-md-fb-${i}`),
          };
          const fallbackResult = await runLark([
            "api",
            "POST",
            "/open-apis/im/v1/messages",
            "--as",
            "bot",
            "--params",
            paramsJson,
            "--data",
            "-",
          ], { stdin: JSON.stringify(fallbackBody) });
          if (fallbackResult.code !== 0) {
            throw new Error(`lark-cli markdown send failed (${fallbackResult.code}): ${fallbackResult.stderr || fallbackResult.stdout}`);
          }
          continue;
        }
      }
      const postBody = {
        receive_id: chatId,
        msg_type: "post",
        content: JSON.stringify({ zh_cn: { content: [[{ tag: "md", text: chunk }]] } }),
        uuid: idempotencyKey(baseId, `${idempotencySuffix}-md-${i}`),
      };
      const result = await runLark([
        "api",
        "POST",
        "/open-apis/im/v1/messages",
        "--as",
        "bot",
        "--params",
        paramsJson,
        "--data",
        "-",
      ], { stdin: JSON.stringify(postBody) });
      if (result.code !== 0) throw new Error(`lark-cli markdown send failed (${result.code}): ${result.stderr || result.stdout}`);
    }
  }

  async function recallMessage(messageId) {
    const id = String(messageId || "").trim();
    if (!id) return false;
    try {
      const result = await runLark([
        "api",
        "DELETE",
        `/open-apis/im/v1/messages/${encodeURIComponent(id)}`,
        "--as",
        "bot",
      ], { timeoutMs: 10_000, attempts: 1 });
      return result.code === 0;
    } catch {
      return false;
    }
  }

  async function replyFallback(messageId, text, idempotencySuffix) {
    const chunks = splitText(text, maxReplyChars);
    for (let i = 0; i < chunks.length; i += 1) {
      const body = {
        msg_type: "text",
        content: JSON.stringify({ text: chunks[i] }),
        uuid: idempotencyKey(messageId, `${idempotencySuffix}-${i}`),
        ...(useThreadReply ? { reply_in_thread: true } : {}),
      };
      const result = await runLark([
        "api",
        "POST",
        `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`,
        "--as",
        "bot",
        "--data",
        "-",
      ], { stdin: JSON.stringify(body) });
      if (result.code !== 0) throw new Error(`lark-cli reply failed (${result.code}): ${result.stderr || result.stdout}`);
    }
  }

  async function uploadImage(imagePath, options = {}) {
    const resolvedPath = path.resolve(String(imagePath || ""));
    if (!resolvedPath || !fs.existsSync(resolvedPath)) {
      throw new Error(`Image file is unavailable: ${resolvedPath || imagePath}`);
    }
    const result = await runLark([
      "im",
      "images",
      "create",
      "--as",
      "bot",
      "--data",
      "-",
      "--file",
      `image=${path.basename(resolvedPath)}`,
      "--format",
      "json",
    ], {
      cwd: path.dirname(resolvedPath),
      stdin: JSON.stringify({ image_type: "message" }),
      timeoutMs: options.timeoutMs || 60_000,
      attempts: options.attempts ?? 2,
    });
    if (result.code !== 0) {
      throw new Error(`lark-cli image upload failed (${result.code}): ${result.stderr || result.stdout}`);
    }
    const parsed = parseJsonLoose(result.stdout) || {};
    const imageKey = String(
      parsed?.data?.image_key
      || parsed?.image_key
      || findNestedValue(parsed, "image_key")
      || "",
    ).trim();
    if (!imageKey) {
      throw new Error(`lark-cli image upload returned no image_key: ${String(result.stdout || "").slice(0, 500)}`);
    }
    return imageKey;
  }

  async function larkJson(args, options = {}) {
    return parseResult(await runLark(args, options));
  }

  function parseResult(result) {
    if (result.code !== 0) {
      const error = new Error(`lark-cli failed (${result.code}): ${result.stderr || result.stdout}`);
      const wait = result.retryAfterMs ?? cliRetryFloor(result);
      if (wait != null) error.retryAfterMs = wait;
      throw error;
    }
    return parseJsonLoose(result.stdout) || {};
  }

  async function larkJsonWithData(args, data, options = {}) {
    if (directApi) {
      const result = await directRequest(directApi, args, options, workspace, data);
      if (result) return parseResult(result);
    }
    const payload = JSON.stringify(data);
    if (data?.uuid) options = { ...options, messageUuid: data.uuid };
    if (!shouldUseLarkDataFile(payload)) {
      return larkJson([...args, "--data", payload], options);
    }
    const dataFile = await writeLarkDataFile(payload);
    try {
      return await larkJson([...args, "--data", `@${path.basename(dataFile)}`], {
        ...options,
        cwd: path.dirname(dataFile),
      });
    } finally {
      await fs.promises.rm(dataFile, { force: true }).catch((error) => {
        log("WARN", "failed to remove temporary lark data file", {
          path: dataFile,
          error: String(error.message || error).slice(0, 500),
        });
      });
    }
  }

  function shouldUseLarkDataFile(payload) {
    const threshold = Math.max(0, Number(dataFileThreshold || 0));
    return threshold === 0 || Buffer.byteLength(String(payload || ""), "utf8") > threshold;
  }

  async function writeLarkDataFile(payload) {
    await fs.promises.mkdir(dataTempDir, { recursive: true });
    const fileName = `lark-data-${process.pid}-${Date.now()}-${crypto.randomUUID()}.json`;
    const dataFile = path.join(dataTempDir, fileName);
    await fs.promises.writeFile(dataFile, payload, { encoding: "utf8", flag: "wx" });
    return dataFile;
  }

  const unionIdCache = new Map();
  const unionIdInFlight = new Map();
  const UNION_ID_POSITIVE_TTL_MS = 24 * 60 * 60_000;
  const UNION_ID_NEGATIVE_TTL_MS = 60_000;
  const UNION_ID_CACHE_MAX = 2000;

  function cacheUnionId(id, unionId, ttl) {
    unionIdCache.delete(id);
    if (unionIdCache.size >= UNION_ID_CACHE_MAX) unionIdCache.delete(unionIdCache.keys().next().value);
    unionIdCache.set(id, { unionId, expiresAt: Date.now() + ttl });
    return unionId;
  }

  async function resolveUserUnionId(openId, options = {}) {
    const id = String(openId || "").trim();
    if (!/^ou_[A-Za-z0-9]+$/.test(id)) return "";
    const now = Date.now();
    const cached = unionIdCache.get(id);
    if (cached && cached.expiresAt > now) {
      return cached.unionId;
    }
    const existing = unionIdInFlight.get(id);
    if (existing) return existing;

    const pending = (async () => {
      try {
        const result = await runLark([
          "api",
          "GET",
          `/open-apis/contact/v3/users/${id}`,
          "--params",
          JSON.stringify({ user_id_type: "open_id" }),
          "--as",
          "bot",
        ], {
          timeoutMs: options.timeoutMs || 10_000,
          attempts: options.attempts ?? 1,
        });
        const parsed = parseJsonLoose(result.stdout || "") || {};
        if (result.code === 0 && (parsed.code === undefined || parsed.code === 0 || parsed.code === "0") && parsed.ok !== false) {
          const user = parsed.data?.user || parsed.user;
          const candidate = typeof user?.union_id === "string" ? user.union_id.trim() : "";
          if ((user?.open_id === undefined || user.open_id === id) && /^on_[A-Za-z0-9]+$/.test(candidate)) {
            return cacheUnionId(id, candidate, UNION_ID_POSITIVE_TTL_MS);
          }
        }
        // Do not interpret a substring of a message ID or trace ID as a permission denial.
        const denied = ["403", "99991672", "99991679"].includes(String(parsed.code)) ||
          /\bHTTP\s+403\b|\b(?:code|status)\s*[:=]?\s*(?:403|99991672|99991679)\b|permission denied|forbidden|权限不足/i.test(
            [result.stderr, parsed.msg, parsed.error?.message].join(" "));
        return cacheUnionId(id, "", denied ? 600_000 : UNION_ID_NEGATIVE_TTL_MS);
      } catch (error) {
        log("WARN", "failed to resolve Feishu user union_id", {
          openId: id,
          error: String(error?.message || error).slice(0, 500),
        });
        return cacheUnionId(id, "", UNION_ID_NEGATIVE_TTL_MS);
      } finally {
        unionIdInFlight.delete(id);
      }
    })();
    unionIdInFlight.set(id, pending);
    return pending;
  }

  return {
    larkJson,
    larkJsonWithData,
    parseJsonLoose,
    recallMessage,
    replyFallback,
    resolveUserUnionId,
    runLark,
    sendReplyPages,
    sendMarkdown,
    sendText,
    uploadImage,
  };
}

export function isTransientLarkError(result) {
  if (rateLimited(result)) return true;
  const text = `${result?.stderr || ""}\n${result?.stdout || ""}`;
  if (/\bHTTP\s*4(?:00|01|03|04|09|22)\b/i.test(text)) return false;
  return /connectex|ECONN(?:RESET|REFUSED|ABORTED)|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|TLS|\b(?:unexpected\s+)?EOF\b|i\/o timeout|connection reset|broken pipe|HTTP\s*(?:429|50[234])|tenant_access_token|cardid is invalid|ErrCode:\s*11310|"subtype"\s*:\s*"(?:server_error|timeout)"|"retryable"\s*:\s*true|"code"\s*:\s*2200\b|server time ?out error|context deadline exceeded/i.test(text);
}

function findNestedValue(value, key) {
  if (!value || typeof value !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(value, key)) return value[key];
  for (const child of Object.values(value)) {
    const found = findNestedValue(child, key);
    if (found !== undefined) return found;
  }
  return undefined;
}
