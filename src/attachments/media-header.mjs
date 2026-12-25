// Only inspect container metadata. Never decode tracks, run an uploaded file
// or fetch anything referenced inside it. Unknown containers remain links.
const format = (ext, mimeType, kind) => ({ ext, mimeType, kind });
const picture = (ext, mime) => format(ext, mime, "image");
const audio = (ext, mime) => format(ext, mime, "audio");
const video = (ext, mime) => format(ext, mime, "video");

function vint(b, i, id) {
  if (!b[i]) return null;
  const width = Math.clz32(b[i]) - 23;
  if (width > (id ? 4 : 8) || i + width > b.length) return null;
  let value = id ? b[i] : b[i] & (255 >> width);
  for (let k = 1; k < width; k++) value = value * 256 + b[i + k];
  return { value, next: i + width };
}

// WebM and Matroska share the same signature. Only the Tracks element
// distinguishes an audio recording from a video with an audio track.
function ebml(b) {
  let doc = "", sound = false, visual = false, complete = false;
  function scan(start, end, parent) {
    for (let i = start; i < end;) {
      const id = vint(b, i, true);
      const size = id && vint(b, id.next, false);
      if (!size || size.next > end) return false;
      const p = size.next, next = p + size.value;
      if (id.value === 0x18538067 && !parent) return scan(p, Math.min(next, end), "segment");
      if (next > end || !Number.isSafeInteger(next)) return false;
      if (id.value === 0x1a45dfa3 && !parent) {
        if (!scan(p, next, "header")) return false;
      } else if (id.value === 0x4282 && parent === "header") doc = b.toString("latin1", p, next);
      else if (id.value === 0x1654ae6b && parent === "segment") {
        complete = scan(p, next, "tracks");
        return complete;
      } else if (id.value === 0xae && parent === "tracks") {
        if (!scan(p, next, "track")) return false;
      } else if (id.value === 0x83 && parent === "track" && size.value === 1) {
        visual ||= b[p] === 1;
        sound ||= b[p] === 2;
      }
      i = next;
    }
    return true;
  }
  scan(0, b.length, "");
  if (!complete) return null;
  if (doc === "matroska" && visual) return video(".mkv", "video/x-matroska");
  if (doc !== "webm") return null;
  if (visual) return video(".webm", "video/webm");
  return sound ? audio(".webm", "audio/webm") : null;
}

function tiff(b) {
  const le = b[0] === 0x49;
  const u16 = i => le ? b.readUInt16LE(i) : b.readUInt16BE(i);
  const u32 = i => le ? b.readUInt32LE(i) : b.readUInt32BE(i);
  const start = u32(4);
  if (start < 8 || start + 2 > b.length) return null;
  const end = start + 2 + u16(start) * 12;
  if (end > b.length) return null;
  for (let p = start + 2; p < end; p += 12) {
    // ACP rejects some TIFF color models even before the provider is called.
    if (u16(p) === 262 && u16(p + 2) === 3 && u32(p + 4) === 1 && u16(p + 8) === 2) {
      return picture(".tiff", "image/tiff");
    }
  }
  return null;
}

export function extraMediaHeader(b) {
  if (b.length < 4) return null;
  const head = b.toString("latin1", 0, 4);
  if (b.length >= 22 && b.readUInt32LE(0) === 0x00010000 && b.readUInt16LE(4) > 0 &&
      b.readUInt32LE(14) > 0 && b.readUInt32LE(18) >= 6 + 16 * b.readUInt16LE(4)) {
    return picture(".ico", "image/x-icon");
  }
  if (/^P[36]\s+\d+\s+\d+\s+\d+\s/.test(b.toString("latin1", 0, 64))) {
    return picture(".ppm", "image/x-portable-pixmap");
  }
  if (b.length >= 12 && b.toString("latin1", 4, 8) === "ftyp") {
    const brand = b.toString("latin1", 8, 12);
    if (brand === "avif" || brand === "avis") return picture(".avif", "image/avif");
    if (["heic", "heix", "hevc", "hevx"].includes(brand)) return picture(".heic", "image/heic");
    if (brand === "mif1" || brand === "msf1") return picture(".heif", "image/heif");
    if (["M4A ", "M4B "].includes(brand)) return audio(".m4a", "audio/mp4");
    if (brand === "qt  ") return video(".mov", "video/quicktime");
    if (brand.startsWith("3gp")) return video(".3gp", "video/3gpp");
    if (/^(?:iso[m2-9]|mp4[12]|M4V |avc1|dash|MSNV)$/.test(brand)) return video(".mp4", "video/mp4");
    return null;
  }
  if (b.readUInt32BE(0) === 0x1a45dfa3) return ebml(b);
  if (head.startsWith("BM") && b.length >= 26 && b.readUInt32LE(10) >= 26 &&
      [12, 40, 52, 56, 64, 108, 124].includes(b.readUInt32LE(14))) return picture(".bmp", "image/bmp");
  if (b.length >= 8 && ["II*\0", "MM\0*"].includes(head)) return tiff(b);
  if ((b[0] === 60 || b[0] === 0xef || b[0] <= 32) &&
      /^\uFEFF?\s*(?:<\?xml\b[^>]*>\s*)?<svg[\s>]/i.test(b.toString("utf8", 0, 1024))) {
    return picture(".svg", "image/svg+xml");
  }
  if (head === "RIFF" && b.toString("latin1", 8, 12) === "AVI ") return video(".avi", "video/x-msvideo");
  if (head === "FLV\x01" && (b[4] & 1)) return video(".flv", "video/x-flv");
  if (b.readUInt32BE(0) === 0x000001ba) return video(".mpeg", "video/mpeg");
  if (b.length >= 16 && b.toString("hex", 0, 16) === "3026b2758e66cf11a6d900aa0062ce6c" &&
      b.includes(Buffer.from("c0ef19bc4d5bcf11a8fd00805f5c442b", "hex"))) return video(".wmv", "video/wmv");
  if (b.length >= 7 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0 &&
      (b[2] & 0x3c) !== 0x3c && (((b[3] & 3) << 11) | (b[4] << 3) | (b[5] >> 5)) >= 7) {
    return audio(".aac", "audio/aac");
  }
  return null;
}
