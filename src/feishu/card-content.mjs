// Incoming cards are reference material, never Bridge control commands.
export function isCardEvent(event) {
  const message = event?.event?.message || event?.message || event;
  return (event?.message_type || message?.message_type || message?.msg_type) === "interactive";
}

export function parseEventCommand(event, parseCommand) {
  if (isCardEvent(event) || event?.cardReference) return null;
  // A scheduled or retried prompt must never dispatch a Bridge control.
  if (event?.synthetic && (event.synthetic_source === "cron" || event.retryRunMessageId || event.literalPrompt)) return null;
  return parseCommand(event?.content, event);
}

function decodeEntities(value) {
  return String(value).replace(/&(#x[0-9a-f]+|#\d+|quot|apos|lt|gt|amp);/gi, (match, entity) => {
    const named = { quot: '"', apos: "'", lt: "<", gt: ">", amp: "&" };
    if (entity[0] !== "#") return named[entity.toLowerCase()] || match;
    const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

const VALID_CARD_IMAGE_KEY = /^img_[A-Za-z0-9_:-]+$/;
// Accept only the card converter's explicit image syntax. Markdown in an
// ordinary card paragraph can be a quoted example, never an upload request.
const CARD_IMAGE = /\(\s*img_key\s*:\s*(img_[\w:-]+)\s*\)|<img\b[^>]*\b(?:key|img_key|image_key)\s*=\s*["'](img_[\w:-]+)["'][^>]*>/gi;

function extractEnvelopeImageKeys(body, limit) {
  const keys = [];
  const seen = new Set();
  let truncated = false;
  const addKey = (candidate) => {
    const key = String(candidate || "").trim();
    if (!key || seen.has(key) || !VALID_CARD_IMAGE_KEY.test(key)) return;
    if (keys.length >= limit) { truncated = true; return; }
    seen.add(key);
    keys.push(key);
  };
  for (const match of String(body || "").matchAll(CARD_IMAGE)) {
    addKey(match[1] || match[2]);
  }
  return { keys, truncated };
}

export const ownerCardLimits = Object.freeze({ maxImages: Infinity, maxNodes: Infinity, maxDepth: Infinity });

export function extractCardContent(content, { maxChars = Infinity, maxNodes = 10000, maxDepth = 32, maxImages = 24 } = {}) {
  let nodes = 0;
  let size = 0;
  let truncated = false;
  let bodyParts = 0;
  let pictureParts = 0;
  const parts = [];
  const imageKeys = [];
  const seenImageKeys = new Set();
  const imageLimit = Math.max(0, Number(maxImages));
  const addImageKey = (candidate) => {
    const key = String(candidate || "").trim();
    if (!key || seenImageKeys.has(key) || !VALID_CARD_IMAGE_KEY.test(key)) return false;
    if (imageKeys.length >= imageLimit) { truncated = true; return false; }
    seenImageKeys.add(key);
    imageKeys.push(key);
    return true;
  };
  const add = (value, heading = false) => {
    const text = String(value ?? "");
    if (!text) return;
    const remaining = Math.max(0, maxChars - size);
    if (text.length > remaining) truncated = true;
    if (remaining) {
      parts.push(text.slice(0, remaining));
      size += Math.min(text.length, remaining) + 1;
      if (!heading) bodyParts++;
    }
  };
  function* children(value, depth = 0, heading = false) {
    if (value == null) return;
    if (++nodes > maxNodes || depth > maxDepth) { truncated = true; return; }
    if (typeof value === "string") { add(value, heading); return; }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (nodes > maxNodes || size >= maxChars) { truncated = true; break; }
        yield [item, depth + 1, heading];
      }
      return;
    }
    if (typeof value !== "object") return;
    // Do not read callback values, template IDs, configuration, or arbitrary metadata.
    if (value.tag === "hr") { add("---"); return; }
    if (["img", "image"].includes(value.tag)) {
      const key = String(value.img_key || value.image_key || "").trim();
      const label = String(value.title?.content || value.alt?.content || "").trim();
      if (key && VALID_CARD_IMAGE_KEY.test(key)) {
        addImageKey(key);
        pictureParts++;
        add(label ? `[卡片图片：${label}](img_key:${key})` : `[卡片图片](img_key:${key})`);
      } else {
        add("[卡片图片未读取]");
      }
      return;
    }
    if (["button", "action", "select_static", "input", "select_person", "overflow"].includes(value.tag)) return;
    if (value.tag === "a") {
      add(value.href ? `[${value.text || value.content || value.href}](${value.href})` : value.text);
      return;
    }
    if (value.tag === "table") {
      const columns = Array.isArray(value.columns) ? value.columns.filter((column) => column && typeof column === "object").slice(0, maxNodes) : [];
      if (value.columns?.length > columns.length) truncated = true;
      const rows = Array.isArray(value.rows) ? value.rows : [];
      const cell = (entry) => {
        const data = entry && typeof entry === "object" ? entry.text ?? entry.content : entry;
        return data == null || typeof data === "object" ? "" : String(data);
      };
      if (maxNodes === Infinity && columns.length) {
        // Preserve sparse tables without multiplying every header by the row
        // count. Project only visible columns, never button values or callbacks.
        const fields = new Map(columns.filter(c => typeof c.name === "string")
          .map(c => [c.name, cell(c.display_name || c.name)]));
        const records = rows.map(row => Object.fromEntries(Object.entries(row || {})
          .filter(([key]) => fields.has(key)).map(([key, value]) => [key, cell(value)])));
        add(JSON.stringify({ columns: Object.fromEntries(fields), rows: records }));
        return;
      }
      for (const row of rows) {
        if (++nodes > maxNodes || size >= maxChars) { truncated = true; break; }
        if (!row || typeof row !== "object") { add("[无法读取表格行]"); continue; }
        if (columns.length) {
          for (const column of columns) {
            if (++nodes > maxNodes || size >= maxChars) { truncated = true; break; }
            add(`${cell(column.display_name || column.name)}：${cell(row[column.name])}`);
          }
        } else {
          yield [row, depth + 1];
        }
      }
      return;
    }
    if (value.tag === "at") { add(value.user_name || "[提及用户]"); return; }
    // Cover received-card JSON, classic cards, and schema 2.0 cards.
    for (const key of ["header", "title", "text", "content", "card", "body", "elements", "fields", "columns", "items"]) {
      if (value[key]) yield [value[key], depth + 1, heading || key === "header" || key === "title"];
    }
  }

  let parsed = content;
  if (typeof content === "string") {
    const raw = content.trim();
    // lark-cli +messages-mget returns a readable <card> envelope.
    const envelope = raw.match(/^<card\b([^>]*)>([\s\S]*)<\/card>\s*$/i);
    if (envelope) {
      const title = envelope[1].match(/\btitle=(?:"([^"]*)"|'([^']*)')/i);
      if (!envelope[2].trim()) return { text: "", truncated: false, imageKeys: [] };
      if (title) add(decodeEntities(title[1] ?? title[2]));
      const body = decodeEntities(envelope[2].replace(/^\r?\n|\r?\n$/g, ""));
      add(body);
      const { keys, truncated: missingImages } = extractEnvelopeImageKeys(body, imageLimit);
      const onlyImages = keys.length && !body.replace(/🖼️?[^()\r\n]*\(img_key:img_[\w:-]+\)|<img\b[^>]*>/gu, "").trim();
      return { text: parts.join("\n"), truncated: truncated || missingImages, imageKeys: keys, ...(onlyImages ? { imageOnly: true } : {}) };
    }
    try { parsed = JSON.parse(raw); } catch { return { text: "", truncated: false, imageKeys: [] }; }
  }
  // An ID-only/template-only card cannot be reconstructed locally.
  // Keep traversal off the JS call stack. Track only the current ancestry
  // so repeated siblings retain their order and equal text.
  const active = new Set();
  const stack = [{ value: parsed, entries: children(parsed) }];
  active.add(parsed);
  while (stack.length) {
    const frame = stack.at(-1);
    const next = frame.entries.next();
    if (next.done) {
      active.delete(frame.value);
      stack.pop();
      continue;
    }
    const [value] = next.value;
    if (active.has(value)) { truncated = true; continue; }
    active.add(value);
    stack.push({ value, entries: children(...next.value) });
  }
  return { text: bodyParts ? parts.join("\n") : "", truncated, imageKeys,
    ...(imageKeys.length && pictureParts === bodyParts ? { imageOnly: true } : {}) };
}

export function prepareCardEvent(event, isOwnerDm) {
  if (!isCardEvent(event)) return event;
  const message = event?.event?.message || event?.message || event;
  const options = (event.chat_type || message.chat_type) === "p2p" && isOwnerDm?.(event.chat_id || message.chat_id, event) === true
    ? ownerCardLimits : undefined;
  let extracted = extractCardContent(event.content ?? message.content, options);
  if (!extracted.text && message !== event) extracted = extractCardContent(message.content, options);
  const cardImageKeys = Array.isArray(extracted.imageKeys) ? extracted.imageKeys : [];
  const included = new Set(cardImageKeys);
  const reference = cardImageKeys.length ? extracted.text.replace(CARD_IMAGE, (label, key, xmlKey) =>
    included.has(key || xmlKey) ? (xmlKey ? "[卡片图片]" : "") : label) : extracted.text;
  // Context marker only. Do not prescribe an answer, tool policy or action.
  // JSON quoting preserves the boundary even when the card contains code.
  const text = reference && !extracted.imageOnly ? JSON.stringify({
    source: "飞书卡片参考内容",
    text: reference,
    ...(extracted.truncated && { partial: true }),
    ...(cardImageKeys.length && { images: "实际附带的卡片图片以本轮附件清单为准" }),
  }) : "";
  return {
    ...event,
    message_id: event.message_id || message.message_id,
    chat_id: event.chat_id || message.chat_id,
    chat_type: event.chat_type || message.chat_type,
    message_type: "interactive",
    cardReference: true,
    ...(extracted.truncated && { cardPartial: true }),
    cardReadable: Boolean(text || cardImageKeys.length),
    cardHasBody: Boolean(text),
    cardImageKeys,
    content: JSON.stringify({ text }),
  };
}
