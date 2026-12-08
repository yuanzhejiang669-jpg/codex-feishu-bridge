# Codex Feishu Bridge v0.10.43 — 修复 Antigravity 热会话 30 秒误杀

发布日期：2026-12-08

## 主要修复

1. **彻底修复 Antigravity 10 分钟热会话被 SQLite WAL 后台刷盘误杀的问题**
   - **根因**：新版 Antigravity 采用 SQLite WAL 模式存储会话（`conversations/<id>.db` + `.db-wal`），每轮对话结束后约 **`30 秒`** 会自动在后台执行 WAL checkpoint 将数据刷回 `.db`，更新 `.db` 文件时间戳但并未新增任何消息。此前 `nativeConversationStamp` 直接监听 `.db` 修改时间，导致用户在 30 秒 ~ 10 分钟内追问时，几乎次次触发 `retiring stale Antigravity warm session {"mismatches":["nativeStamp"]}`，将正常热运行的 `agy.exe` 进程误杀重起，既浪费每次 `4 ~ 6 秒` 冷启动时间，又会连带终止正在后台运行的子 Agent、本地预览服务及 `cloakbrowser` 页面现场。
   - **修复方案**：
     - 在 `src/antigravity/native-sessions.mjs` 中新增 `getAntigravityConversationStamp()`，并在 `getAntigravityConversationState()` 中补充返回 `stepCount`。
     - `src/antigravity/bridge-runner.mjs` 的 `nativeConversationStamp()` 改为优先追踪 `brain/<id>/.system_generated/logs/transcript.jsonl`（大小 + 修改时间），其次兼容旧版非 WAL 的 `conversations/<id>.pb`，最后回退到 `conversation_summaries.db`（`step_count` + `last_modified_time`），**不再因 `.db` 后台 WAL checkpoint 误杀热进程**。
     - 当外部 Antigravity 客户端或原生 CLI 真正写入新对话步数时，`transcript.jsonl` 会立即变化，仍可第一时间识别并退役旧热进程以同步最新上下文（比原先等待 `.db` 刷盘更及时）。

2. **回归测试覆盖**
   - 新增 `test/v01043-antigravity-warm-stamp.test.mjs`，完整验证 SQLite WAL checkpoint 免疫、外部 IDE/CLI 写入即时失效、旧版 `.pb` 与 `conversation_summaries.db` 回退及路径穿越防护。
