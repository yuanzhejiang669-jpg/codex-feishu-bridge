# Codex Feishu Bridge v0.10.59 更新说明

发布日期：2026-12-13

本版本聚焦 **桌面端底盘稳定性加固**、**多 Bot 舰队与移动端快捷操作体验升级**，以及 **内置固定化工具链（桌面 / 浏览器 / Android / Firecrawl / Tavily）可靠性与成本优化**。

## 一、桌面客户端底盘与生命周期加固

1. **更新准备回滚加固**：`prepareUpdateInstall` 改为先写恢复标记再置位 `updateInstallPending`，任何写盘失败或异常都会确保标志复位，避免后续恢复监护与退出清理被跳过。
2. **自动恢复巡检协调器闭环**：`createRecoverySupervisor` 将定时器巡检、首次巡检与手动 `tick()` 全部接入 `operationCoordinator` 排他入口；`stop()` 阻止新启动并异步等待排队或在途巡检完成，消除停机/更新与自动恢复之间的竞争。
3. **本机协议代理断链与限时排空**：`protocol-proxy.cjs` 在客户端提前断开时立即销毁上游代理请求，并在停机关闭网关时施加 3 秒排空期限与强制断连，避免活跃长连接拖住退出或更新。
4. **MCP 健康检查异步化**：`mcp-health.cjs` 移除同步 `spawnSync`，改用限并发的异步 `execFile`，避免探测阻塞 Electron 主进程。

## 二、飞书移动端快捷面板与桌面端多 Bot 提效

1. **飞书「⚡ 快捷操作」面板升级**（`src/feishu/cards/action-cards.mjs`、`src/feishu/card-actions.mjs`）：
   - 保持移动端 3 列等宽防截断布局（单按钮 ≤4 个汉字），补齐高频 **「停止」**（红色危险样式）与 **「渠道列表」**。
   - **「清空重置」** 改为危险样式并接入 **2 分钟有效期的会话绑定二次确认卡片**（`确认清空` / `取消`），防止手机端误触清空上下文（手打 `/reset` 行为不变）。
2. **Bot 中心舰队管理升级**（`apps/desktop/src/renderer/views/bots.js`、`state.js`）：
   - Bot 列表直接展示绿标 **「飞书直连」** 状态，状态筛选器新增 **「未开飞书直连」**。
   - 勾选批量栏新增 **「批量启动所选」**、**「批量停止所选」**（含活动任务警示确认）与 **「批量改模型」**（同引擎批量修改模型/思考强度，留空字段保持各 Bot 原值不变）。
3. **Bot 详情抽屉三引擎对齐**（`apps/desktop/src/renderer/components/bot-drawer.js`、`bot-config-editor.cjs`）：
   - **Antigravity 抽屉** 新增 **「刷新实时模型与强度」** 按钮与模型下拉列表。
   - **Codex 抽屉与后端配置校验** 补齐 **`ultra`** 推理强度档位，更新占位示例为 `gpt-6.3-astra`。
   - **「飞书直连加速」卡片** 与交互开关区新增一键 **「打开飞书凭证页」**（直达飞书后台 `baseinfo`）。
   - **「实时日志」页签** 新增本地关键词过滤框与 3 秒自动刷新开关（关闭抽屉或切换页签自动清理定时器）。

## 三、内置固定化工具链修复与优化（`tools/`）

1. **`codex-desktop-control-mcp`**：
   - 修复 Windows `_capture_window` 误传 `PrintWindow(..., 3)`（含 `PW_CLIENTONLY`）导致的整窗/客户区截图 Y 轴坐标系统性偏移问题，改为 `PrintWindow(..., 2)`（`PW_RENDERFULLCONTENT`）与 `GetWindowRect` 严丝合缝对齐。
   - 为 `execute_workflow` 与 `codex_desktop_control_workflow` 增加整体超时（默认 120s）与单步超时（默认 30s），超时立即中止并返回失败证据，避免模态弹窗或元素缺失导致工作流永久挂起。
2. **`codex-browser-control-mcp`**：
   - 扩展侧 `withTabDebuggerLock` / `handleCDP` 增加可传播的绝对截止时间，超时强制 `detach` 并释放每标签页队列，避免 `window.prompt` 等弹窗永久锁死后续 CDP 命令；`handleBatch` 统一接入每标签页锁防止并发冲突。
   - `browser_cdp_batch` 失败时标记 MCP `isError: true`（保留逐条 `results`），确保 `browser_workflow` 正确中止后续步骤；忽略未展开的 `${BROWSER_CONTROL_EXTENSION_TOKEN:-}` 环境变量占位串。
3. **`codex-android-control-mcp`**：
   - `SnapshotCache.get` 对显式 `snapshot_id` 强制精确匹配并校验 `device_id`，过期或跨设备返回明确重抓提示，杜绝回退旧坐标误点。
   - 自动重连保留完整脱敏错误诊断、对近期失败端点短期冷却并在报错中输出逐端点失败原因；多设备在线时要求明确设备标识（按 `ro.serialno` 校验同机 USB/无线）；清空输入优先全选删除并将 ADBKeyboard 原输入法恢复放入 `finally`。
4. **`firecrawl-router` & `tavily-router`**：
   - `firecrawl-router` 将 `credits_exhausted` 时的外部 `query_credit_usage` 移出跨进程文件锁，消除并发锁超时。
   - `tavily-router` 默认 `search_depth` 由 `advanced` 调整为 `basic`（日常搜索省一半 credits，深度搜索仍可显式指定 `advanced`），`pool_status(refresh=True)` 改用线程池并发刷新并安全处理空待刷列表。

## 验证

- 根目录 `npm run check`：**488 / 488** 全部通过（含 `v0.10.59` 快捷操作与二次重置确认回归测试、`tavily-router` 与 `firecrawl-router` Python 单元测试）。
- 桌面端 `npm --prefix apps/desktop run check`：**338 / 338** 通过（3 项非 Windows 跳过，含新增 6 项 `v01059-stability-and-ergonomics.test.cjs`）。
- 固定化工具链独立测试全通过：Desktop (`desktop_workflow_test.py` + `desktop_t0_test.py`)、Browser (`runtime-tests.mjs` + `protocol-smoke-test.mjs`)、Android (`android-control-test.mjs` 5/5 + `protocol-smoke-test.mjs`)、Firecrawl (17/17)、Tavily (10/10)、Router File Lock (1/1)。
- Windows 安装包 `dist:win` + `checksums` + `verify:release` + `--smoke-test` 全部通过。
