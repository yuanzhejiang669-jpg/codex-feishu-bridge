# Codex Feishu Bridge v0.10.45 — 桌面端可视化交互能力开关与三引擎 `/help` 对齐

发布日期：2026-12-10

## 新功能与改进

1. **Bot 详情抽屉新增「飞书交互能力开关」可视化面板**
   - 在 **Bot 中心 → 点击任意 Bot → 配置** 中，直接通过勾选开关控制该 Bot 的 4 项 `v0.10.44` 交互能力：
     - **定时任务（`/cron`）**（默认开启，0 额外进程、0 MB 额外内存，无需配置飞书后台）
     - **运行卡片交互按钮（停止 / 清空队列 / 删除确认）**（默认关闭，+1 个 `lark-cli` 进程）
     - **云文档评论 @机器人**（默认关闭，+1 个 `lark-cli` 进程）
     - **底部固定菜单（快捷操作栏）**（默认关闭，+1 个 `lark-cli` 进程）
   - 勾选或取消勾选时实时预估该 Bot 额外常驻的 `lark-cli` 进程数与内存开销，并内置一键跳转对应飞书应用后台的 **「打开事件与回调」**、**「打开机器人菜单」**、**「打开权限管理」** 快捷按钮。
   - 点击底部 **保存配置** 自动原子写入该 Bot 真实的 `state/features.json`（与桥接引擎共用同一配置源与优先级：`默认 < 全局 bridge-features.json < 单 Bot state/features.json < 环境变量`）：
     - 若 Bot 空闲在线：自动平滑重启使其立即生效；
     - 若 Bot 正在执行任务：不打断在途任务，自动加入空闲重载队列；
     - 若 Bot 离线：保存并在下次启动时生效。
2. **Bot 中心列表能力状态标签**
   - 已开启 **卡片按钮**、**文档评论** 或 **底部菜单** 的 Bot 会在 **Bot 中心** 列表直接展示简洁胶囊标签，一眼分辨哪些 Bot 挂载了额外常驻事件监听，未开启的默认 Bot 保持零干扰。
3. **三引擎 `/help` 帮助文案完全对齐**
   - 为 **Antigravity**（`src/antigravity/bridge-runner.mjs`）和 **Claude Code**（`src/claude/commands.mjs`）的 `/help` 补充 `/cron help` 定时任务命令说明，与 Codex 保持一致。

## 验证

- 根目录 `npm run check`：453/453 全部通过（新增 `test/v01045-help-parity.test.mjs`，校验三引擎 `/help` 覆盖 `/cron help` 且桌面端默认开关与引擎运行时严格一致）。
- 桌面端 `npm run check`：316/316 全部通过（3 项非 Windows 跳过；新增 `apps/desktop/test/v01045-bot-features-ui.test.cjs`，覆盖开关优先级、原子写入/失败回滚、空闲重启与忙碌入队、`known-paths` 放行与渲染层连线校验）。
