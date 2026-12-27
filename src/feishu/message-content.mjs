// Feishu returns structured paragraphs over OpenAPI. lark-cli renders the same
// message as a string before event delivery and on +messages-mget fallback.
// The order, routing decision and prompt must all see the same resources.
// lark-cli renders flat text fields. Mark the API envelope HERE, before
// routing, queueing or enriching. Never guess the source from a JSON value.
export function cliMessageContent(content, type) {
  return String(type || "").toLowerCase() === "text" && typeof content === "string"
    ? JSON.stringify({ text: content }) : content;
}

export function fromCliMessage(event) {
  if (typeof event?.content !== "string") return event;
  const content = cliMessageContent(event.content, event.message_type || event.msg_type);
  return content === event.content ? event : { ...event, content };
}

export function parseMessageContentJson(content) {
  if (content && typeof content === "object") return content;
  if (typeof content !== "string" || !/^\s*(?:\{|\[)/.test(content)) return null;
  try { return JSON.parse(content); } catch { return null; }
}

export function decodeXmlAttribute(value) {
  return String(value ?? "").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function attributes(tag) {
  const attrs = Object.create(null);
  for (const m of tag.matchAll(/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attrs[m[1].toLowerCase()] = decodeXmlAttribute(m[2] ?? m[3]);
  }
  return attrs;
}

export function xmlAttribute(tag, name) {
  return attributes(String(tag ?? ""))[name.toLowerCase()] || "";
}

const IMAGE_KEY = /^img_[\w:-]+$/;
const FILE_KEY = /^file_[\w:-]+$/;
const MEDIA = new Set(["file", "video", "media", "audio"]);
const DEDICATED = new Set(["image", ...MEDIA]);

// No global search for bare img_ / file_ IDs. A video thumbnail, a URL,
// a source code example and a file name are not independent attachments.
function resource(node, fallback = "") {
  if (!node || typeof node !== "object") return;
  const tag = String(node.tag || fallback).toLowerCase();
  const file = node.file_key || node.fileKey || (MEDIA.has(tag) && node.key);
  const image = node.image_key || node.img_key || node.imageKey || (["img", "image"].includes(tag) && node.key);
  if (typeof file === "string" && (!tag || MEDIA.has(tag)) && /^[\w:][\w.:-]*$/.test(file)) {
    if (node.is_folder === true || node.is_folder === "true") return;
    return { tag: tag || "file", file_key: file, file_name: node.file_name || node.fileName || node.name || "",
      duration: node.duration, cover_image_key: node.cover_image_key || (tag !== "file" && image) || "" };
  }
  if ((!tag || tag === "img" || tag === "image") && typeof image === "string" && /^[\w:][\w.:-]*$/.test(image)) {
    return { tag: "img", image_key: image };
  }
}

// Limit recognition to actual Feishu keys. Quoted XML attributes may contain
// spaces, slashes and >. Never parse a second tag out of a filename.
const MARKER = /(\x60+)|!\[(?:\\.|[^\[\]\\])*\]\([ \t]*(img_[\w:-]+)[ \t]*\)|\[(Image|File|Video|Audio|Media):[ \t]*((?:img|file)_[\w:-]+)\]|<(file|video|media|audio|img|image)\b(?:[^'"<>]|"[^"]*"|'[^']*')*\/?>/gi;
// The marker's first capture is always a backtick run. Use the same escape,
// inline-code and fence rules for card Markdown and rich message resources.
export function replaceVisibleMarkers(line, state, pattern, replace) {
  const fence = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
  if (fence) {
    if (!state.fence) state.fence = fence[1];
    else if (fence[1].startsWith(state.fence) && !fence[2].trim()) state.fence = "";
    return line;
  }
  if (state.fence) return line;
  let span = 0;
  return line.replace(pattern, (match, ticks, ...values) => {
    const at = values.at(-2);
    let i = at;
    while (i && line[i - 1] === "\\") i--;
    if ((at - i) % 2) return match;
    if (ticks) {
      if (!span) span = ticks.length;
      else if (span === ticks.length) span = 0;
      return match;
    }
    if (span) return match;
    return replace(match, ...values);
  });
}

function readLine(line, nodes, state) {
  let prefixEnd = 0, gaps = 0;
  const text = replaceVisibleMarkers(line, state, MARKER, (match, markdown, bracket, id, xml, at) => {
    const tag = (bracket || xml || "img").toLowerCase();
    const attrs = xml ? attributes(match) : {};
    const image = tag === "img" || tag === "image";
    const key = markdown || id || attrs.key || (image ? attrs.image_key || attrs.img_key : attrs.file_key);
    if (!(image ? IMAGE_KEY : FILE_KEY).test(key)) return match;
    // Separators *between* a leading run of resources belong to that run.
    // Never consume indentation before the first or after the last resource.
    if (!at || (prefixEnd && /^[ \t]*$/.test(line.slice(prefixEnd, at)))) {
      gaps += at - prefixEnd;
      prefixEnd = at + match.length;
    } else prefixEnd = 0;
    nodes.push(image ? { tag: "img", image_key: key } : { tag, file_key: key,
      file_name: attrs.name || attrs.file_name || "", duration: attrs.duration,
      cover_image_key: attrs.cover_image_key || attrs.image_key });
    return "";
  });
  return text.slice(gaps);
}

function flatText(raw, nodes, state, cli = false) {
  if (typeof raw !== "string") return "";
  const parts = raw.split(/(\r\n|\n|\r)/);
  const body = [];
  const start = nodes.length;
  for (let i = 0; i < parts.length; i += 2) {
    const before = nodes.length;
    const line = readLine(parts[i], nodes, state);
    if (nodes.length !== before && !line.trim()) continue;
    if (body.length) body.push(parts[i - 1]);
    body.push(line);
  }
  const text = body.join("");
  // lark-cli 1.0.101 emits this exact fallback for an empty rich body,
  // then appends the top-level files[] zone. It is not a general stop word.
  if (cli && /^\[Rich text message\](?:\r\n|\r|\n)[ \t]*<file\b/i.test(raw) && text.trim() === "[Rich text message]" &&
      nodes.length > start && nodes.slice(start).every(n => n.tag === "file")) return "";
  return text;
}

function selectBody(post) {
  if (!post || typeof post !== "object" || post.content || post.content_v2 || typeof post.text === "string") return post;
  return post.zh_cn || post.en_us || post.ja_jp ||
    Object.entries(post).find(([k, v]) => /^[a-z]{2}_[a-z]{2}$/i.test(k) && (v?.content || v?.content_v2))?.[1] || post;
}

export function isStructuredPost(value) {
  const body = selectBody(value?.post ?? value);
  return Array.isArray(body?.content_v2) || Array.isArray(body?.content);
}

function caption(node, item) {
  if (!node.text || node.text === item.file_name || node.text === item.image_key || node.text === item.file_key) return "";
  const labels = [];
  const text = flatText(String(node.text), labels, {});
  // A caption may repeat its own resource before the actual question.
  return labels.length && labels.every(n => (n.image_key || n.file_key) === (item.image_key || item.file_key))
    ? text : node.text;
}

function paragraphText(row, nodes, state) {
  return row.map(node => {
    if (typeof node === "string" || node?.tag === "md" || node?.tag === "markdown") {
      return flatText(typeof node === "string" ? node : node.text ?? node.content ?? "", nodes, state);
    }
    const item = resource(node);
    if (item) {
      nodes.push(item);
      return caption(node, item);
    }
    // A normal text or code_block node is literal user input, even if it
    // happens to illustrate Feishu resource syntax.
    if (node?.tag === "a") return [node.text, node.href !== node.text && node.href].filter(Boolean).join(" ");
    if (node?.tag === "at") return "@" + (node.user_name || node.user_id || "");
    if (node?.tag === "emotion") return node.emoji_type || "";
    if (node?.tag === "hr") return "---";
    return node?.text || "";
  }).join("");
}

export function messageParts(content, messageType = "") {
  const type = String(messageType || "").toLowerCase().trim();
  const value = parseMessageContentJson(content);
  const nodes = [];
  if (type === "text" || (type && type !== "post" && !DEDICATED.has(type))) {
    return { text: typeof value?.text === "string" ? value.text : String(content ?? ""), nodes };
  }
  const post = value?.post ?? value;
  const body = selectBody(post);
  const state = {};
  if (!body || typeof body === "string") {
    const raw = typeof body === "string" ? body : String(content ?? "");
    // A missing resource key can be recovered through mget. Never treat
    // the CLI's label for a dedicated attachment as a question.
    if (DEDICATED.has(type) && /^\[(?:Image|File|Media|Video|Audio|Voice(?:: \d+s)?)\]$/i.test(raw.trim())) return { nodes, text: "" };
    if (type === "image" && IMAGE_KEY.test(raw)) return { nodes: [{ tag: "img", image_key: raw }], text: "" };
    if (MEDIA.has(type) && FILE_KEY.test(raw)) return { nodes: [{ tag: type, file_key: raw }], text: "" };
    return { nodes, text: flatText(raw, nodes, state, type === "post" || !type) };
  }
  const lines = [];
  if (typeof body.title === "string" && body.title) lines.push(body.title);
  const modern = body.content_v2;
  const rows = Array.isArray(modern) && modern.some(row => Array.isArray(row) ? row.length : row)
    ? modern : body.content ?? modern;
  if (Array.isArray(rows)) {
    const separators = [];
    for (const row of rows) {
      const before = nodes.length;
      const paragraph = Array.isArray(row) ? row : [row];
      const text = paragraphText(paragraph, nodes, state);
      // An empty text node beside a resource is layout. It must not prefix
      // a subsequent slash command with an artificial blank paragraph.
      if (before !== nodes.length && !text.trim()) {
        if (text || paragraph.some(node => node?.tag === "text")) separators.push(text);
      } else lines.push(text);
    }
    if (!lines.length && separators.length) lines.push(separators.join("\n"));
  } else if (typeof rows === "string") {
    const text = flatText(rows, nodes, state, type === "post" || !type);
    if (text) lines.push(text);
  } else {
    const direct = resource(body, DEDICATED.has(type) ? type : "");
    if (direct) {
      nodes.push(direct);
      const text = caption(body, direct);
      if (text) lines.push(text);
    } else if (typeof body.text === "string") {
      lines.push(body.tag === "md" ? flatText(body.text, nodes, state) : body.text);
    }
  }
  // Some locales keep files beside zh_cn rather than inside the chosen
  // locale. Never traverse the other locale or both paragraph generations.
  for (const parent of new Set([body, post, value])) {
    for (const tag of ["file", "media", "video", "audio", "files"]) {
      const values = parent?.[tag];
      if (!values) continue;
      for (const v of Array.isArray(values) ? values : [values]) {
        const file = resource(v, tag === "files" ? "file" : tag);
        if (file) nodes.push(file);
      }
    }
  }
  if (!lines.length && !nodes.length && rows == null && !body.files && !post.files) {
    return { nodes, text: typeof content === "string" ? content : "" };
  }
  return { nodes, text: lines.join("\n") };
}
