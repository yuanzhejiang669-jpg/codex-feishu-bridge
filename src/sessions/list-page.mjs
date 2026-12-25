// Pagination belongs to the Feishu view. Commands use the stable, full-view
// ordinal (also for filtered Codex lists), never the index within one page.
export function sessionPage(rows, { rest = "", limit, mode = "" } = {}) {
  const requested = Number(String(rest).trim().match(/(?:^|\s)(\d+)$/u)?.[1] || 1);
  const size = Number.isSafeInteger(Number(limit)) && Number(limit) > 0 ? Number(limit) : 100;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.min(pages, Math.max(1, requested));
  const start = (page - 1) * size;
  const command = "/list" + (mode ? " " + mode : "");
  const hint = pages > 1 ? [
    "第 " + page + "/" + pages + " 页，共 " + rows.length + " 条",
    page > 1 ? "上一页 \x60" + command + " " + (page - 1) + "\x60" : "",
    page < pages ? "下一页 \x60" + command + " " + (page + 1) + "\x60" : "",
  ].filter(Boolean).join(" · ") : "";
  return { items: rows.slice(start, start + size), start, hint };
}
