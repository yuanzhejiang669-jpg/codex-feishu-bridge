import { createHash } from "node:crypto";
import { inspectSensitiveContext, isPasswordLikeNode } from "./guard.mjs";

const BOUNDS_RE = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/;

function decodeXmlEntities(text) {
  if (!text) return "";
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseAttributes(rawAttrString) {
  const attrs = {};
  const attrRe = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let match;
  while ((match = attrRe.exec(rawAttrString)) !== null) {
    attrs[match[1]] = decodeXmlEntities(match[2]);
  }
  return attrs;
}

export function parseBounds(raw) {
  const m = BOUNDS_RE.exec(String(raw || "").trim());
  if (!m) return null;
  const x1 = Number(m[1]);
  const y1 = Number(m[2]);
  const x2 = Number(m[3]);
  const y2 = Number(m[4]);
  if (x2 <= x1 || y2 <= y1) return null;
  return [x1, y1, x2, y2];
}

function boolAttr(attrs, name) {
  return String(attrs[name] || "").toLowerCase() === "true";
}

function shortResourceId(resourceId) {
  const raw = String(resourceId || "").trim();
  if (!raw) return "";
  const idx = raw.indexOf(":id/");
  return idx >= 0 ? raw.slice(idx + 4) : raw;
}

function inferRole(className, attrs) {
  const cls = String(className || "").toLowerCase();
  if (cls.includes("edittext") || cls.includes("autocompletetextview")) return "input";
  if (cls.includes("switch") || cls.includes("togglebutton")) return "switch";
  if (cls.includes("checkbox")) return "checkbox";
  if (cls.includes("radiobutton")) return "radio";
  if (cls.includes("button") || cls.includes("imagebutton")) return "button";
  if (cls.includes("tab")) return "tab";
  if (cls.includes("recyclerview") || cls.includes("listview") || cls.includes("scrollview")) return "list";
  if (cls.includes("webview")) return "webview";
  if (cls.includes("imageview") || cls.includes("icon")) return attrs.clickable === "true" ? "icon_button" : "image";
  if (cls.includes("textview")) return attrs.clickable === "true" ? "button" : "text";
  if (attrs.clickable === "true") return "button";
  if (attrs.scrollable === "true") return "list";
  return "container";
}

export function parseUiHierarchyXml(xmlText) {
  const xml = String(xmlText || "");
  const startIdx = xml.indexOf("<hierarchy");
  if (startIdx < 0) return [];
  const slice = xml.slice(startIdx);
  const tagRe = /<(\/?)node\b([^>]*?)(\/?)>/g;
  const roots = [];
  const stack = [];
  let match;
  while ((match = tagRe.exec(slice)) !== null) {
    const isClosing = match[1] === "/";
    const rawAttrs = match[2] || "";
    const isSelfClosing = match[3] === "/";
    if (isClosing) {
      if (stack.length > 0) stack.pop();
      continue;
    }
    const attrs = parseAttributes(rawAttrs);
    const bounds = parseBounds(attrs.bounds);
    const node = {
      index: Number(attrs.index || 0),
      text: String(attrs.text || "").trim(),
      resource_id: String(attrs["resource-id"] || "").trim(),
      class_name: String(attrs.class || "").trim(),
      package: String(attrs.package || "").trim(),
      content_desc: String(attrs["content-desc"] || "").trim(),
      checkable: boolAttr(attrs, "checkable"),
      checked: boolAttr(attrs, "checked"),
      clickable: boolAttr(attrs, "clickable"),
      enabled: attrs.enabled === undefined ? true : boolAttr(attrs, "enabled"),
      focusable: boolAttr(attrs, "focusable"),
      focused: boolAttr(attrs, "focused"),
      scrollable: boolAttr(attrs, "scrollable"),
      long_clickable: boolAttr(attrs, "long-clickable"),
      password: boolAttr(attrs, "password"),
      selected: boolAttr(attrs, "selected"),
      bounds,
      children: [],
    };
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1].children.push(node);
    }
    if (!isSelfClosing) {
      stack.push(node);
    }
  }
  return roots;
}

function collectDescendantLabels(node, out = [], maxItems = 4) {
  if (!node || out.length >= maxItems) return out;
  const isPwd = isPasswordLikeNode(node);
  const ownLabel = isPwd ? "••••" : (node.text || node.content_desc || "");
  if (ownLabel && !out.includes(ownLabel)) {
    out.push(ownLabel);
  }
  for (const child of node.children || []) {
    if (out.length >= maxItems) break;
    // Do not absorb separate clickable nested buttons into parent label if parent already has enough context
    if (child.clickable && out.length >= 2) continue;
    collectDescendantLabels(child, out, maxItems);
  }
  return out;
}

function boxArea(b) {
  if (!b) return 0;
  return Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
}

function boxIou(a, b) {
  if (!a || !b) return 0;
  const ix1 = Math.max(a[0], b[0]);
  const iy1 = Math.max(a[1], b[1]);
  const ix2 = Math.min(a[2], b[2]);
  const iy2 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const union = boxArea(a) + boxArea(b) - inter;
  return union > 0 ? inter / union : 0;
}

export function extractCompactElements(xmlText, options = {}) {
  const maxElements = options.forGuard === true ? Infinity : Math.max(10, Math.min(250, Number(options.maxElements || 120)));
  const includeNonInteractiveText = options.includeText !== false;
  const screenWidth = Number(options.screenWidth || 0);
  const screenHeight = Number(options.screenHeight || 0);
  const screenArea = screenWidth > 0 && screenHeight > 0 ? screenWidth * screenHeight : 0;

  const roots = parseUiHierarchyXml(xmlText);
  const rawCandidates = [];

  function walk(node, depth = 0, ancestorClickable = false) {
    if (!node) return;
    const b = node.bounds;
    const width = b ? b[2] - b[0] : 0;
    const height = b ? b[3] - b[1] : 0;
    const hasValidBounds = Boolean(b && width >= 4 && height >= 4);
    const isOffscreen = hasValidBounds && screenWidth > 0 && screenHeight > 0
      && (b[2] <= 0 || b[3] <= 0 || b[0] >= screenWidth || b[1] >= screenHeight);

    const isPwd = isPasswordLikeNode(node);
    const role = inferRole(node.class_name, {
      clickable: node.clickable ? "true" : "false",
      scrollable: node.scrollable ? "true" : "false",
    });
    const editable = role === "input";
    const interactive = node.clickable || node.long_clickable || node.checkable || editable;
    const isFullScreenBackdrop = screenArea > 0 && hasValidBounds && (boxArea(b) / screenArea) >= 0.92 && !editable && !node.text && !node.content_desc;

    let label = isPwd ? "••••" : (node.text || node.content_desc || "");
    if (!label && interactive && node.children.length > 0) {
      const propagated = collectDescendantLabels(node, [], 3);
      if (propagated.length > 0) label = propagated.join(" | ");
    }

    const meaningfulText = !interactive && includeNonInteractiveText && Boolean(label) && !ancestorClickable;
    const meaningfulInteractive = interactive && !isFullScreenBackdrop && (Boolean(label) || Boolean(node.resource_id) || editable || role === "switch" || role === "checkbox" || role === "icon_button" || (width <= 260 && height <= 260));

    if (hasValidBounds && !isOffscreen && (meaningfulInteractive || meaningfulText)) {
      const cx = Math.round((b[0] + b[2]) / 2);
      const cy = Math.round((b[1] + b[3]) / 2);
      const safeText = isPwd ? (node.text ? "••••" : "") : node.text;
      const safeDesc = isPwd ? (node.content_desc ? "••••" : "") : node.content_desc;
      rawCandidates.push({
        role,
        name: label.slice(0, 120),
        text: safeText.slice(0, 120),
        content_desc: safeDesc.slice(0, 120),
        resource_id: shortResourceId(node.resource_id),
        full_resource_id: node.resource_id,
        class_name: node.class_name.split(".").pop() || node.class_name,
        package: node.package,
        bounds: b,
        center: [cx, cy],
        clickable: node.clickable,
        long_clickable: node.long_clickable,
        scrollable: node.scrollable,
        editable,
        checkable: node.checkable,
        checked: node.checked,
        selected: node.selected,
        enabled: node.enabled,
        focused: node.focused,
        is_password: isPwd,
        interactive,
        depth,
      });
    }

    for (const child of node.children || []) {
      walk(child, depth + 1, ancestorClickable || node.clickable);
    }
  }

  for (const root of roots) {
    walk(root, 0, false);
  }

  // Deduplicate heavily overlapping boxes (IoU >= 0.85), preferring interactive + named + deeper-specific nodes
  const deduped = [];
  for (const cand of rawCandidates) {
    let merged = false;
    for (let i = 0; i < deduped.length; i += 1) {
      const existing = deduped[i];
      if (boxIou(existing.bounds, cand.bounds) >= 0.85) {
        const existingScore = (existing.interactive ? 4 : 0) + (existing.editable ? 3 : 0) + (existing.name ? 2 : 0) + (existing.resource_id ? 1 : 0);
        const candScore = (cand.interactive ? 4 : 0) + (cand.editable ? 3 : 0) + (cand.name ? 2 : 0) + (cand.resource_id ? 1 : 0);
        if (candScore > existingScore) {
          deduped[i] = {
            ...cand,
            name: cand.name || existing.name,
            resource_id: cand.resource_id || existing.resource_id,
            full_resource_id: cand.full_resource_id || existing.full_resource_id,
            clickable: cand.clickable || existing.clickable,
            is_password: cand.is_password || existing.is_password,
          };
        } else {
          if (!existing.name && cand.name) existing.name = cand.name;
          if (!existing.resource_id && cand.resource_id) {
            existing.resource_id = cand.resource_id;
            existing.full_resource_id = cand.full_resource_id;
          }
          if (cand.clickable) existing.clickable = true;
          if (cand.is_password) existing.is_password = true;
        }
        merged = true;
        break;
      }
    }
    if (!merged) deduped.push(cand);
  }

  // Reading order sort: top-to-bottom (bucketed by 24px rows), then left-to-right
  deduped.sort((a, b) => {
    const rowA = Math.floor(a.bounds[1] / 24);
    const rowB = Math.floor(b.bounds[1] / 24);
    if (rowA !== rowB) return rowA - rowB;
    if (a.bounds[0] !== b.bounds[0]) return a.bounds[0] - b.bounds[0];
    return a.bounds[1] - b.bounds[1];
  });

  const limited = deduped.slice(0, maxElements).map((el, idx) => ({
    ref: `e${idx + 1}`,
    ...el,
  }));

  const dominantPackage = limited.find((el) => el.package)?.package
    || roots.find((r) => r.package)?.package
    || "";

  return {
    elements: limited,
    total_candidates: deduped.length,
    truncated: deduped.length > limited.length,
    package_name: dominantPackage,
  };
}

export function elementSignature(el) {
  return [
    el.role || "",
    el.name || "",
    el.resource_id || "",
    el.checked ? "1" : "0",
    el.selected ? "1" : "0",
    el.enabled ? "1" : "0",
    el.focused ? "1" : "0",
    (el.bounds || []).join(","),
  ].join("|");
}

export function snapshotFingerprint({ packageName = "", activity = "", elements = [] }) {
  const h = createHash("sha256");
  h.update(`${packageName}::${activity}\n`);
  for (const el of elements) {
    h.update(`${elementSignature(el)}\n`);
  }
  return h.digest("hex").slice(0, 20);
}

export class AndroidSnapshotCache {
  constructor(maxSnapshots = 30) {
    this.maxSnapshots = maxSnapshots;
    this.byId = new Map();
    this.latestByDevice = new Map();
    this.counter = 0;
  }

  store({ deviceId = "default", packageName = "", activity = "", screenSize = null, elements = [], screenshotPath = "", somPath = "" }) {
    this.counter += 1;
    const snapshotId = `asnap_${Date.now().toString(36)}_${this.counter}`;
    const fingerprint = snapshotFingerprint({ packageName, activity, elements });
    const prev = this.latestByDevice.get(deviceId) || null;
    const diff = this.computeDiff(prev, { packageName, activity, elements, fingerprint });
    const byRef = new Map();
    for (const el of elements) {
      byRef.set(el.ref, el);
    }
    // Bare eN references are usable while their meaning stays unique.
    const reused = new Set(prev?.reused);
    for (const [ref, old] of prev?.by_ref || []) {
      const next = byRef.get(ref);
      if (!next || prev.package_name !== packageName || prev.activity !== activity
          || old.full_resource_id !== next.full_resource_id || old.package !== next.package
          || old.is_password !== next.is_password || elementSignature(old) !== elementSignature(next)) reused.add(ref);
    }
    const guardContext = inspectSensitiveContext({ packageName, activity, elements });
    const entry = {
      snapshot_id: snapshotId,
      device_id: deviceId,
      created_at: new Date().toISOString(),
      package_name: packageName,
      activity,
      screen_size: screenSize,
      elements,
      by_ref: byRef,
      reused,
      fingerprint,
      screenshot_path: screenshotPath,
      som_path: somPath,
      guard_context: guardContext,
    };
    this.byId.set(snapshotId, entry);
    this.latestByDevice.set(deviceId, entry);
    while (this.byId.size > this.maxSnapshots) {
      const oldestKey = this.byId.keys().next().value;
      const oldest = this.byId.get(oldestKey);
      this.byId.delete(oldestKey);
      if (this.latestByDevice.get(oldest.device_id) === oldest) this.latestByDevice.delete(oldest.device_id);
    }
    return { entry, diff };
  }

  get(snapshotId, deviceId = "") {
    if (snapshotId) {
      const entry = this.byId.get(snapshotId);
      return entry && (!deviceId || entry.device_id === deviceId) ? entry : null;
    }
    if (deviceId && this.latestByDevice.has(deviceId)) {
      return this.latestByDevice.get(deviceId);
    }
    if (!snapshotId && !deviceId && this.byId.size > 0) {
      return [...this.byId.values()].at(-1);
    }
    return null;
  }

  findElementAtPoint(deviceId, x, y) {
    const snap = this.latestByDevice.get(deviceId || "default");
    if (!snap) return null;
    let best = null;
    let bestArea = Infinity;
    for (const el of snap.elements) {
      const [x1, y1, x2, y2] = el.bounds || [0, 0, 0, 0];
      if (x >= x1 && x <= x2 && y >= y1 && y <= y2) {
        const area = boxArea(el.bounds);
        if (area < bestArea) {
          bestArea = area;
          best = el;
        }
      }
    }
    return best;
  }

  computeDiff(prev, curr) {
    if (!prev) {
      return {
        has_previous: false,
        changed: true,
        package_changed: false,
        added_count: curr.elements.length,
        removed_count: 0,
        added: curr.elements,
        removed: [],
      };
    }
    if (prev.fingerprint === curr.fingerprint) {
      return {
        has_previous: true,
        changed: false,
        package_changed: false,
        added_count: 0,
        removed_count: 0,
        added: [],
        removed: [],
      };
    }
    const prevSigs = new Map(prev.elements.map((el) => [elementSignature(el), el]));
    const currSigs = new Map(curr.elements.map((el) => [elementSignature(el), el]));
    const added = [];
    const removed = [];
    for (const [sig, el] of currSigs.entries()) {
      if (!prevSigs.has(sig)) added.push(el);
    }
    for (const [sig, el] of prevSigs.entries()) {
      if (!currSigs.has(sig)) removed.push(el);
    }
    return {
      has_previous: true,
      changed: true,
      package_changed: prev.package_name !== curr.package_name || prev.activity !== curr.activity,
      added_count: added.length,
      removed_count: removed.length,
      added,
      removed,
    };
  }
}
