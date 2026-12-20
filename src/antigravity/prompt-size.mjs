// Measured on agy ACP 1.6.1 with a local Gemini API. The model request
// retained 192000 UTF-8 bytes including the opening 15-byte user wrapper.
// This is a warning threshold, never a limit on what Bridge submits.
export function mayClipAntigravityInput(text) {
  return Buffer.byteLength(text, "utf8") > 192000 - 15;
}

export const antigravityInputNotice = "飞桥已向反重力 CLI 发送完整内容。实测部分版本可能截去约 192,000 字节之后的内容，无法确认模型读到了末尾。长文可作为 UTF-8 文件附上，请引擎分段读取并核对末尾。";
