# Codex Feishu Bridge v0.10.64 更新说明（Codex 热会话池写锁冲突修复）

发布日期：2026-12-14

本版本彻底修复 Codex 30 分钟热会话保活期间执行 `/compact`、`/goal` 或同渠道切模型续接时触发 `thread <id> already has an active writer` 的互斥写锁冲突，同步解除飞书卡片「压缩」按钮在失败后被长窗口静默锁死的问题，并将热池强制复用门禁写入仓库永久性 L0–L5 检查规范。

## 修复与加固明细

1. **Codex 全部原生 thread 路径统一复用 `appServerPool`（根治 `already has an active writer`）**（`src/codex/runner.mjs`）：
   - 新增内部辅助 `acquireSessionAppServerLease()`，将原先绕过热池另起第二个 `codex.exe app-server` 的四处原生 thread 入口——`compactAppServerThread`（`/compact` 与卡片「压缩」按钮）、`withAppServerThread`（`/goal` 状态/读写）、`runGoalLoop`（`/goal` 运行循环）与 `prepareProviderBinding`（切渠道/模型续接原 thread）——全部改为复用 `appServerPool` 同一热进程；
   - 既彻底消除同 Bot 内两个 `codex.exe` 争抢同一 thread 写锁的问题，也让热会话期内的 `/compact` 直接复用已初始化热进程、免去冷启动耗时。
2. **`appServerPool` 退休旧配置空闲进程时等待彻底退出后再拉起新进程**（`src/codex/app-server-pool.mjs`）：
   - 为池条目增加 `stopping` 状态并在 `acquire()` / `dispatchWaiters()` 退休不匹配空闲客户端时 `await stopEntry()` 完成退出，防止切换渠道或凭据瞬间新旧两个 `codex.exe` 短暂重叠争抢写锁。
3. **修复飞书运行卡片「压缩」按钮失败后 10 分钟内无法重试**（`src/feishu/card-actions.mjs`）：
   - 将 `RUN_BUTTON_ACTIONS.compact` 纳入 `shortDebounce: true`（3 秒防连点），防误触的同时允许压缩异常或稍后在同张卡片直接重按，不再被 10 分钟长窗口静默吞掉。
4. **同步升级永久性 L0–L5 审计与升级规范**（`docs/audit-and-upgrade-checklist.md`）：
   - 在 L1.2 / L1.4 固化 Codex 单写者热池复用与 `compact` 短防抖红线；
   - 在 L4 第 1 步全仓静态体检脚本新增自动化 `poolGuardIssues` 拦截项（若任一 thread 路径再直接调用 `startAppServerClient(` 或移除 `compact` 短防抖即直接失败）；
   - 在 L5.1 真机端到端验收补入「热会话期内点击卡片压缩按钮 + 3 秒后重试」实测项。

## 回归测试与构建验证

- 新增回归测试 [`test/v01064-app-server-pool-writer-lock.test.mjs`](../../../test/v01064-app-server-pool-writer-lock.test.mjs)（4 项用例，验证单写者锁防撞车、热池零重连、不匹配空闲进程顺序退出、源码防绕过静态契约及卡片 `compact` 3 秒短防抖）。
- 根仓库 `npm run check`：**513 / 513** 全部通过；`npm run smoke:app-server-pool` 实机热池冒烟通过。
- 桌面端 `npm --prefix apps/desktop run check`：**346 / 346** 通过（3 项非 Windows 跳过）。
- L4 全仓静态门禁：`28/28` `.ps1`、`219/219` JS、`595` `async` 函数（`missingAwait = 0`）、`85/85/85` Invoke IPC + `4/4/4` Push IPC、`secretLeaks = []`、`suspiciousUntracked = []`、`speedGuardIssues = []`、`poolGuardIssues = []`。
- Windows 安装包构建：`npm --prefix apps/desktop run dist:win` + `checksums` + `verify:release` + `--smoke-test`（退出码 `0`）全绿，产出 `Codex-Feishu-Bridge-Setup-0.10.64.exe`（`141.4 MB` / `148,294,020` 字节，SHA-256 `62536b0cd56f2c7adc32e2f0a0ece65eb794eab1a5808160e75e14c142b0c011`）。
