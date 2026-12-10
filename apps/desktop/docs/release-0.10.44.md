# Codex Feishu Bridge v0.10.44 — 定时任务、运行卡片按钮、文档评论 @ 机器人与机器人菜单

发布日期：2026-12-10

## 新功能

1. **定时任务 `/cron`（默认开启，无需飞书后台配置）**
   - 支持 `/cron add 每天 09:00 <提示词>`、`工作日 09:00`、`每周一 09:00`、`每30分钟` / `每2小时`（最短 10 分钟），以及一次性的 `明天 08:30` 或 `2026-12-31 20:00`。
   - 管理命令：`/cron list`、`/cron del <编号>`、`/cron pause|resume <编号>`、`/cron run <编号>`、`/cron help`。
   - 到点后机器人先在原聊天发“⏰ 定时任务 #N（…）开始执行：…”，再像主人亲自发送提示词一样执行，结果使用原有运行卡片。
   - 任务保存在每个 Bot 的 `state/cron-jobs.json`，每个 Bot 最多 20 个；Bot 停止期间错过的任务 6 小时内补跑一次，超过则跳过。
2. **运行卡片按钮（默认关闭）**：运行中显示「停止」，结束后显示「继续」「新会话」，分别等同主人发送 `/stop`、`继续`、`/new`。需要在飞书后台开启长连接回调 `card.action.trigger`。
3. **文档评论 @ 机器人（默认关闭）**：在飞书文档评论里 @ 机器人，机器人在与主人的私聊中执行请求，并把结论（前 800 字）自动回复到该评论；全文评论改为新建一条全文评论。需要订阅 `drive.notice.comment_add_v1`，并开通 `docs:document.comment:read`、`docs:document.comment:create`。
4. **机器人自定义菜单（默认关闭，可选）**：菜单事件 `bridge_stop`、`bridge_new`、`bridge_status`、`bridge_cron_list` 分别执行 `/stop`、`/new`、`/status`、`/cron list`。需要订阅 `application.bot.menu_v6`。

## 开关

- 全局开关文件：`<数据根目录>\bridge-features.json`；单个 Bot：`<该 Bot 的 state 目录>\features.json`；环境变量 `CODEX_FEISHU_FEATURE_CRON_JOBS`、`CODEX_FEISHU_FEATURE_CARD_BUTTONS`、`CODEX_FEISHU_FEATURE_DOC_COMMENTS`、`CODEX_FEISHU_FEATURE_BOT_MENU` 优先级最高。
- 示例：`{"cardButtons": true, "docComments": true}`。修改后重启该 Bot 生效。

## 安全

- 所有新入口只接受机器人主人；主人校验只读，从不绑定新主人；Bot 尚未绑定主人时一律拒绝。
- 卡片、评论、菜单事件不会进入消息队列，避免被误当成用户消息；按钮会校验来源聊天，不能跨聊天复用。

## 测试

- 新增 `test/v01044-interaction-foundation.test.mjs`、`test/v01044-cron-jobs.test.mjs`、`test/v01044-card-buttons.test.mjs`、`test/v01044-doc-comments.test.mjs`，共 28 个测试。
