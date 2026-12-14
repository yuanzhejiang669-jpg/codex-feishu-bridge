# Codex Feishu Bridge v0.10.61 更新说明

发布日期：2026-12-14

本版本聚焦三项实机日志验证出的高频体验与速度收口修复（零 CSS / 视觉布局改动）：

1. **修复 Antigravity 30 分钟热保活被后台观察误杀导致反复冷启动**（`src/antigravity/bridge-runner.mjs`）：
   - 补齐与 Claude 一致的 `demoteBackgroundToWarm()`：当 `backgroundSessions` 轮询检测到后台状态正常归回空闲（`idleStreak >= 2`）时，刷新并释放跨 Bot 租约后将健康 `agy.exe` 进程平滑转入 30 分钟 `parkWarmSession` 热保活（仅在 `antigravityIdleTtlMs === 0`、进程已退出或已有新任务抢占时才关闭）。
   - 消除连续对话中因 SQLite 状态短暂滞后触发的 5–7 秒重复冷启动与数百 MB 会话库重复读盘。
2. **修复 Codex `gpt-6.3-astra` 卡片按钮手机端 `persistent` 被截断为 `persist...`**（`src/commands/router.mjs`）：
   - `codexModelCardData` 在回退本地能力表时优先读取 `capability.selectableEfforts`（7 档：`low / medium / high / xhigh / max / ultra / persistent`），不再把只作映射别名的 `none / minimal` 渲染成冗余按钮；`persistent` 按钮自动独占第 3 行满宽显示，手机端完整不截断。
3. **优化第三方中转 `upstream_error` / `Upstream request failed` 错误分类**（`src/logging/errors.mjs`）：
   - 明确归类为「上游服务/中转异常（非 Bridge 客户端故障）」并提示直接重试或通过「渠道列表」切换渠道，不再误判为「未知错误」。

## 回归测试与构建验证

- 根仓库 `npm run check`：**504 / 504** 全部通过（含新增 4 项 `test/v01061-warm-handoff-and-polish.test.mjs` 用例）。
- 桌面端 `npm --prefix apps/desktop run check`：**340 / 340** 通过（3 项非 Windows 跳过）。
- Windows 安装包构建：`npm --prefix apps/desktop run dist:win` + `checksums` + `verify:release` + `--smoke-test`（退出码 `0`）全绿，产出 `Codex-Feishu-Bridge-Setup-0.10.61.exe`（`141.4 MB` / `148,290,976` 字节）。
