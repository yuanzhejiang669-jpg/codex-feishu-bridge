"use strict";


// Parser messages and codeblocks can contain the entire credential line.
// Do not copy the parser exception, cause, or the original TOML to a sink.
function safeParse(parseToml, text, ...options) {
  try {
    return parseToml(String(text).replace(/^\uFEFF/, ""), ...options);
  } catch (error) {
    const at = Number.isSafeInteger(error?.line) && Number.isSafeInteger(error?.column)
      ? `（第 ${error.line} 行，第 ${error.column} 列）` : "";
    throw Object.assign(new Error(`无法解析配置，请检查 TOML 格式${at}`), { code: "CONFIG_TOML_INVALID" });
  }
}
// The desktop-only build supplies its own dependency, as does the engine.
function safeToml(toml) {
  return { ...toml, parse: (text, ...opts) => safeParse(toml.parse, text, ...opts) };
}
module.exports = { safeToml };
