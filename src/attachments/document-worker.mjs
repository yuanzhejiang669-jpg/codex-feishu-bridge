import { parentPort, workerData } from "node:worker_threads";

// Read the text layer in page order. Do not render images, load embedded
// attachments, submit paths to a service or perform OCR.
async function pdfText(data) {
  const { getDocumentProxy, extractText } = await import("unpdf");
  const pdf = await getDocumentProxy(data, { isEvalSupported: false, maxImageSize: 0,
    useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  try {
    const pages = [];
    let empty = 0;
    for (let page = 1; page <= pdf.numPages; page++) {
      const { text } = await extractText(pdf, { pages: [page], mergePages: true });
      if (!text.trim()) empty++;
      pages.push(text);
    }
    return pages.length > empty ? { text: pages.join("\n\n"), empty } : null;
  } finally { await pdf.loadingTask.destroy(); }
}

async function officeText(data, extension) {
  const { unzipSync } = await import("fflate");
  const { SaxesParser } = await import("saxes");
  const accept = {
    ".docx": /^word\/(?:document|header\d+|footer\d+|footnotes|endnotes)\.xml$/,
    ".pptx": /^ppt\/(?:slides\/slide|notesSlides\/notesSlide)\d+\.xml$/,
    ".xlsx": /^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/,
  }[extension];
  let entries = 0, total = 0;
  const files = unzipSync(data, { filter(entry) {
    if (++entries > 8192) throw new Error("archive entries");
    if (!accept.test(entry.name)) return false;
    // Bound decompression, not the user's prompt. Never produce a cut-off
    // excerpt when a file cannot be decoded within the resource budget.
    total += entry.originalSize;
    if (total > 64 * 1024 * 1024) throw new Error("archive size");
    return true;
  } });
  const strings = [], sections = [];
  const names = Object.keys(files).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  for (const name of names) {
    const shared = name === "xl/sharedStrings.xml";
    const parser = new SaxesParser();
    const out = [];
    let field = "", value = "", cell = "", type = "", formula = "";
    parser.on("doctype", () => { throw new Error("external source"); });
    parser.on("opentag", node => {
      const tag = node.name.split(":").at(-1);
      if (tag === "si") value = "";
      if (tag === "c") {
        cell = node.attributes.r || "";
        type = node.attributes.t || "";
        value = formula = "";
      }
      if (["t", "v", "f"].includes(tag)) field = tag;
      if (tag === "tab") out.push("\t");
      if (tag === "br" || tag === "cr") out.push("\n");
    });
    const append = text => {
      if (!field) return;
      if (extension !== ".xlsx") out.push(text);
      else if (field === "f") formula += text;
      else value += text;
    };
    parser.on("text", append);
    parser.on("cdata", append);
    parser.on("closetag", node => {
      const tag = node.name.split(":").at(-1);
      if (tag === field) field = "";
      if (tag === "si") strings.push(value);
      if (tag === "c") {
        const display = type === "s" ? strings[Number(value)] : value;
        if (display === undefined) throw new Error("missing shared string");
        out.push(cell + " " + (formula ? "=" + formula + " " : "") + display + "\t");
      }
      if (tag === "p" || tag === "row") out.push("\n");
    });
    parser.write(new TextDecoder("utf-8", { fatal: true }).decode(files[name])).close();
    if (!shared && out.join("").trim()) sections.push(name + "\n" + out.join(""));
  }
  return sections.length ? { text: sections.join("\n\n") } : null;
}

if (parentPort && workerData?.data) {
  const { data, extension } = workerData;
  try { parentPort.postMessage(await (extension === ".pdf" ? pdfText(data) : officeText(data, extension))); }
  catch { parentPort.postMessage(null); }
}
