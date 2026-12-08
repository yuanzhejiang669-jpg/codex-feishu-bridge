# Codex Feishu Bridge v0.10.42 — 飞书视频/语音支持与批量附件静默暂存

发布日期：2026-12-08

## 主要改进

1. **完整支持飞书视频（`media`）与语音（`audio`）下载与三引擎投递**
   - `src/feishu/attachments.mjs` 新增 `<video .../>` / `<audio .../>` XML 标签及原生飞书 JSON `media` / `audio` 载荷解析，使用官方 `--type file` 通道下载真实视频/语音文件。
   - 修复正则误抓视频 `cover_image_key` 封面缩略图作为独立图片附件的问题。
   - 修复 `<video .../>` / `<audio .../>` 标签未被 `userTextFromContent()` 剥离、导致纯视频消息被误当成非空用户文字而提前触发 AI 回复的问题。
   - 媒体（视频/语音）单文件大小上限默认放宽至 **`100 MB`**（环境变量 `CODEX_FEISHU_MAX_MEDIA_ATTACHMENT_BYTES`，对齐飞书下载接口上限；普通文件维持 `50 MB`）。
   - 三引擎投递增强：Antigravity 在 `resource_link` 中注入标准 `mimeType` 并附带本地媒体清单提示直接调用 `read_file` 读取；Claude 与 Codex 同步获得精确的视频/语音类型、时长与本地路径元数据。

2. **批量上传纯附件零排队刷屏 + 并发下载 + 合并单条回执**
   - 新增 `src/attachments/intake.mjs`，并在 `src/runtime/event-dispatcher.mjs` 中为纯附件消息（`image` / `file` / `media` / `audio`）开通独立快速接收通道，不再进入 AI 推理任务队列、彻底消除连续传多个视频/图片/文件时的“已加入等待队列：前面还有 N 个任务”刷屏。
   - 单会话内支持最多 4 路并发下载，并在批次全部落盘静默 `1.5 秒` 后合并发送 **1 条**精准汇总回执（如：`已收到 6 个视频，请继续发送文字消息来触发处理。`）。

3. **单调序号隔离（`enqueueSeq`）与下载屏障（Download Barrier）**
   - `src/attachments/pending.mjs` 新增在途下载跟踪与按序号取出机制：用户连发多个视频后立刻发送文字（哪怕视频仍在下载），自动取消冗余回执、等待全部前置附件落盘后一并进入单轮对话；同时保证排队中的早先文字消息绝不误吞后来上传的附件。
   - 下载进行中若用户在飞书撤回某个附件，自动标记取消并在落盘后立即清理本地文件。
