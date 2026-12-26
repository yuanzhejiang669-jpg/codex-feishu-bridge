// Measured on agy ACP 1.6.1, 1.6.3 and 1.6.4 with a local Gemini API. The model request
// retained 192000 UTF-8 bytes including the opening 15-byte user wrapper.
// This is a warning threshold, never a limit on what Bridge submits.
export function mayClipAntigravityInput(text) {
  // Measure the concatenation observed on ACP without allocating another
  // copy or counting encoded image data as user text.
  const size = Array.isArray(text)
    ? text.reduce((n, item) => n + (item.type === "text" ? Buffer.byteLength(item.text, "utf8") : 0), 0)
    : Buffer.byteLength(text, "utf8");
  return size > 192000 - 15;
}

export const antigravityInputNotice = "飞桥已向反重力 CLI 发送完整内容。实测 1.6.3 和 1.6.4 普通请求在 191,985 个 UTF-8 字节后可能丢失内容，其他入口的边界可能更早，无法确认模型读到了末尾。长文可作为 UTF-8 文件附上，请引擎分段读取并核对末尾。";
