# Codex Feishu Bridge v0.10.62 更新说明

发布日期：2026-12-14

本版本修复飞书无后缀图片附件无法原生直传三引擎视觉通道的问题（零 CSS / 视觉布局改动）：

1. **下载无后缀图片、语音、视频与 PDF 自动按文件头魔数补齐真实扩展名**（`src/feishu/attachments.mjs`）：
   - 飞书直连下载的图片资源名形如 `01-img_v3_...g`、语音消息形如 `01-file_v3_...`（均无扩展名）；下载落盘后自动读取前 12–16 字节文件头魔数，按真实内容自动重命名补齐扩展名并写入准确 `mimeType`：
     - 图片：`.jpg` / `.png` / `.webp` / `.gif`（以文件消息发送的无后缀图片也自动识别晋升）
     - 无后缀音视频与 PDF：`.ogg` / `.mp3` / `.wav` / `.m4a` / `.flac` / `.amr` / `.mp4` / `.mov` / `.3gp` / `.webm` / `.pdf`
   - 已有扩展名的普通文件原样保留，不受影响。
2. **三引擎视觉通道增加魔数兜底识别与 MIME 纠偏**（`src/attachments/vision-guard.mjs`）：
   - 新增 `detectImageFormatFromBuffer` / `detectImageFormatFromFile` / `resolveVisionImageMimeType`，在 `partitionVisionAttachments` 中优先按真实魔数识别 MIME（兼容无后缀历史文件，同时防止伪扩展名导致 Claude / Antigravity 视觉接口报 MIME 不匹配）。
   - 修复后，**Codex（`localImage`）**、**Claude（base64 `image`）**、**Antigravity（ACP `image`）**均在首轮原生直收图片，不再被迫额外耗一轮调用 `view_image` / `read_file`。

## 回归测试与构建验证

- 根仓库 `npm run check`：**509 / 509** 全部通过（含新增 5 项 `test/v01062-extensionless-vision-images.test.mjs` 用例）。
- 桌面端 `npm --prefix apps/desktop run check`：**340 / 340** 通过（3 项非 Windows 跳过）。
- Windows 安装包构建：`npm --prefix apps/desktop run dist:win` + `checksums` + `verify:release` + `--smoke-test`（退出码 `0`）全绿，产出 `Codex-Feishu-Bridge-Setup-0.10.62.exe`（`141.4 MB` / `148,292,475` 字节）。
