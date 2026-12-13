# Codex Feishu Bridge v0.10.50 – v0.10.58 更新说明

发布日期：2026-12-13

本说明汇总从 `v0.10.50` 到 `v0.10.58` 的核心能力升级、全链路提速、交互卡片统一与稳定性修复。

## v0.10.58 — 待重载队列闭环、密钥环境隔离与终态卡片降噪

1. **桌面端待重载队列全链路闭环（Codex / Claude / Antigravity 统一）**
   - `bot:saveLarkSecret` 与 `bot:clearLarkSecret` 在目标 Bot 忙碌入队后，始终唤醒后台 10 秒空闲重载定时器。
   - 手动启动、停止、安全/强制重启、删除 Bot 及立即重启成功后，自动清除三类待重载队列（`claude-pending-restarts.json`、`antigravity-pending-restarts.json`、`codex-pending-reloads.json`）中的旧记录，避免总览页残留过期提醒。
   - `claude-reconfiguration.cjs` 补齐 `stoppedByUpdate` 恢复标记（与 Codex 队列一致），避免“停完后启动偶发失败”时重试静默丢弃离线 Bot；`saveLarkSecret`/`clearLarkSecret` 重启失败同样持久化恢复意图并入队重试。
   - 总览页待处理提醒按真实状态分为「重载失败待重试」「忙碌等待空闲重载」「等待后台应用新配置」，并自动忽略已删除孤儿 Bot；后台自动重载变更完成后主动调用 `loadState()` 实时刷新界面。
2. **`FEISHU_APP_SECRET` 子进程环境隔离加固**
   - `codex-feishu-bridge.mjs` 启动读取 `FEISHU_APP_SECRET` 传入直连客户端内存闭包后，立即执行 `delete process.env.FEISHU_APP_SECRET`，防止子 Agent 进程（Codex / Claude / Antigravity）、`lark-cli` 或工具终端继承密钥。
   - `createLarkClient()` 仅在显式传入 `appId` 与 `appSecret` 时启用直连模式，避免单元测试受宿主环境变量干扰。
3. **飞书回复终态卡片降噪**
   - 任务完成后的普通回复卡片不再在底部自动展开多张红色报错卡片，去掉汇总栏「`· N 个需查看`」与红框，统一保持单条蓝色折叠条（`**N 个步骤已完成**`），点击展开仍保留最近 20 条调用明细，完整报错与过程保存在本机日志。

## v0.10.56 – v0.10.57 — 全链路低延迟优化与合规飞书直连加速

1. **Phase 1（零配置全员提速）**
   - 卡片控制/查询按钮直派免灰字锚点，并补齐 `synthetic_${source}_` 事件去重前缀（`v0.10.57` 修复点击自去重问题）。
   - 主消息与纯附件入口 `canSkipMessageEnrich` 跳过冗余 `mget`；`ManagedCard` 首包 Leading-Edge 立即发出（消除 400ms 首包等待）；`lark-cli` 优先直接调用打包可执行文件并关闭更新/技能提示。
   - 三引擎模型目录与探测全面加速：Claude 5 分钟缓存与并行探测、Antigravity 10 分钟缓存与被动回填、Codex 单次批量 SQLite 预检与只读 `/model` 跳过重型同步。
   - **三引擎热会话保活统一延至 30 分钟**（单 Bot 默认上限 1 个热会话，半小时内续聊免冷启动）。
   - 桌面端运行时探测加 30 秒缓存、冷启动自启并发提升至 8、手动批量重启 6 并发、仅改元数据不重启在线 Bot。
2. **Phase 2（可选飞书 HTTPS Keep-Alive 直连加速，响应提速 15–50×）**
   - 新增 `src/feishu/direct-api.mjs` 与 `apps/desktop/src/main/services/lark-secret-store.cjs`：按 Bot 在线校验 `App Secret` 后通过系统安全存储（DPAPI / Keychain / Secret Service）加密保存为 `managed-bots/<name>/lark-secret.bin`（不落盘明文、不读取 `lark-cli` 私有 keychain）。
   - 启用后卡片按钮弹出降至 ~0.15 秒、首卡弹出降至 ~0.2–0.3 秒、流式刷新单次降至 ~80ms；无密钥或非 Bot 场景自动回退 `lark-cli`。新注册 Bot 自动启用，老 Bot 可在「Bot 中心 → 详情 → 配置与授权 → 飞书直连加速」一键开启。

## v0.10.54 – v0.10.55 — 三引擎统一 `/model` 与 `/provider` 交互控制卡片

- Codex、Claude Code、Antigravity 的 `/model`、`/model list`、`/model refresh`、`/provider`、`/provider list` 统一升级为 Card 2.0 交互卡片。
- 采用 5 行精简状态摘要 + `collapsible_panel` 折叠完整模型目录 + 手机端防截断 `2+2` / `3+2` 思考强度快捷按钮行 + 模型/渠道下拉表单 + 底部一键「存为全局」「恢复默认」「刷新列表」。
- 三引擎拉齐无参 `/model save`、无参 `/provider save`、`/provider [save] <id> [effort]` 与跨模型思考强度自动兼容降档。

## v0.10.52 – v0.10.53 — Codex 跨渠道交接与延迟建线程修复

- `/provider` 跨渠道切换启用延迟建线程（`deferNewThread`），彻底消除预建 0-turn 幽灵线程导致的 `missing_rollout` 丢会话与回弹问题。
- 跨渠道保留待交接会话与上下文交接，支持目录外模型（如 `gpt-6.3-astra`）原生轻量探测保留，兜底跳过工具型模型。

## v0.10.50 – v0.10.51 — MIT Android 手机控制 MCP 与桌面控制 T0 升级

- 新增 MIT 自研 `tools/codex-android-control-mcp/`（16 个 T0 工具、严格支付/密码/安装器安全护栏、无障碍树 + SoM 标注、无线 ADB 配对、端点记忆与断线自动重连、一键 USB 转持久 `5555` / Tailscale）。
- 桌面端「工具与技能」新增 **Android 手机控制** 视图，支持三引擎一键注册、6 位配对码与重连管理。
- `codex-desktop-control-mcp` 升级深度 UIA + RapidOCR + SoM 融合感知与静默 Control Patterns 执行。

## 验证（v0.10.58）

- 根目录 `npm run check`：**487 / 487** 全部通过。
- 桌面端 `npm --prefix apps/desktop run check`：**332 / 332** 通过（3 项非 Windows 跳过，含新增 7 项 `v01058-pending-reload-lifecycle.test.cjs`）。
- Windows 安装包 `dist:win` + `checksums` + `verify:release` + `--smoke-test` 全部通过（退出码 `0`）。
