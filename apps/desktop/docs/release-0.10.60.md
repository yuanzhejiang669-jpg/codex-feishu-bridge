# Codex Feishu Bridge v0.10.60 更新说明

发布日期：2026-12-14

本版本完成三轮跨模型代码审查（覆盖飞书直连、Card 2.0 渲染、运行态生命周期、快捷交互、Codex 模型与推理档位、跨 Bot 共享会话）所确认的全部 **6 项 P1 + 19 项 P2** 缺陷修复。

## 一、飞书 Card 2.0 排版、截断与多引擎文案

1. **修复列表项下缩进引用 `  > ` 被飞书吞掉（P1）**（`src/feishu/cards/primitives.mjs`）：将非代码块内的缩进引用提升至顶层 `> ` 并补齐空行与有序列表序号锁定，手机端与桌面端飞书均可完整显示。
2. **修复截断拆分 Emoji 产生孤立代理项（P1）**（`primitives.mjs`、`action-cards.mjs`）：`truncateWithOverflowByBytes`、`splitText`、`clipOptionText` 统一按 UTF-16 安全边界切分，杜绝截断边界乱码。
3. **修复代码块续行缩进、窄表格、波浪线围栏、`file:///` 路径与预算校验（P2）**：
   - 围栏内截断/分片保留 Python/YAML/JSON 前导缩进；`truncateWithOverflowByBytes` 改为循环收缩复验预算与围栏闭合。
   - GFM 窄分隔符表格 `|-|:-:|` 正确识别（同步对齐 `formula-renderer.mjs`）；`~~~` 围栏信息含反引号时不再误转为非法反引号围栏；支持含括号/空格/尖括号的 `file:///` 路径；防范 1–2 个 `-`/`=` 触发 Setext 标题及提升块后 4 空格子列表误判为代码块。
   - `run-card.mjs` 复验 JSON 转义膨胀后的严格 28KB 预算，多引擎页脚状态按当前引擎展示（不再在 Claude / Antigravity 串台显示「Codex」），并移除不可达死代码。
   - `action-cards.mjs` 的 `buildSessionListCard` 在超长正文下自动裁剪正文保留切换下拉框，不再返回 `null`。

## 二、飞书直连、卡片并发与子进程自愈

1. **修复飞书直连下载 `.json` 文件附件失败（P1）**（`src/feishu/direct-api.mjs`）：下载带 `Content-Disposition` 或合法 `.json` 附件时直接原子落盘，不再误把 `.json` 文件内容当 API JSON 响应跳过写盘；真实 HTTP 200 非零 `code` 错误仍正常识别。
2. **修复直连单次瞬时网络抖动不做重试（P2）**（`src/feishu/direct-api.mjs`）：为幂等请求（`GET`、`PUT`、`DELETE`、`FormData`、带 `uuid` 的 `POST`）补齐瞬时网络异常退避重试，非幂等 `POST` 保持防重复发送语义。
3. **修复 `card.action.trigger` 等可选事件子进程退出后永不自动拉起（P1）**（`src/runtime/lifecycle.mjs`）：可选消费子进程异常退出时按指数退避（2s–60s）自动重拉并清理旧关闭回调，避免 Bot 在线但所有卡片按钮永久失灵。
4. **修复 `ManagedCard` 并发刷卡竞态与回复超时双发（P2）**（`src/feishu/cards/managed-card.mjs`）：`flushPending` 改为 `while (this.inFlight)` 严格串行；`+messages-reply` 超时/网络未知时不换幂等键回退 `+messages-send`。
5. **修复多附件并发下载异常丢失兄弟附件（P2）**（`src/feishu/attachments.mjs`）：改用 `Promise.allSettled` + 单项异常捕获，保留其余已下载附件并记录失败项。

## 三、快捷操作面板与主人鉴权

1. **修复 ⚡ 快捷操作面板「停止」按钮永远误判已结束（P1）**（`action-cards.mjs`、`card-actions.mjs`、`interaction-features.mjs`）：快捷面板「停止」标记 `scope: "chat"` 按聊天维度识别活动任务并采用短防抖，同时保留旧运行卡片「停止」按钮不误停新任务的安全隔离。
2. **修复「清空重置」二次点击 `uuid` 冲突与卡片鉴权漏传 `unionId`（P2）**：`reset_request` 接入短防抖并按 `eventId` 生成唯一 `dedupeKey`；`card-actions.mjs` 向 `isOwner` 完整透传 `unionId`。

## 四、Codex 模型/推理档位与跨 Bot 共享会话

1. **修复桌面端修改 Codex 默认模型 / 批量改模型不生效（P1）**（`apps/desktop/src/main/services/supervisor.cjs`）：`directBridgeEnvironment` 补传 `CODEX_FEISHU_MODEL`，并在飞书 `/model save` / `/provider save` 时同步更新运行态 `CONFIG.codexModel` / `CONFIG.codexReasoning` 防止被旧启动参数反弹。
2. **补齐 Codex `ultra` / `persistent` 推理档位全链路支持（P1）**（`config/model-reasoning-capabilities.json`、`src/config/model-reasoning.cjs`、`codex-feishu-bridge.mjs`、`apps/desktop/src/main/services/reasoning-effort.cjs`、`bot-config-editor.cjs`、`bot-drawer.js`）：新增 `extendedEfforts` 与 `openai-gpt-6.3-astra` 规则，桌面端配置、飞书切换与实时 `model/list` 探针全面打通，且不影响旧模型 7 档能力表。
3. **修复 Codex `/goal` 卡片丢失交互按钮、`/model` 沙箱显示与强杀兜底守卫（P2）**（`src/commands/router.mjs`）：`/goal` 透传 `chat_type`，`/model` 状态改读 `CONFIG.codexSandbox`，强杀定时器补充任务存活校验。
4. **修复运行期新增 Bot 后旧 Bot 切换原生会话报 Home 未受信任（P2）**（`src/claude/shared-sessions.mjs`）：`bindNativeSession` 与目录写入统一复用动态刷新 `allowedHomes` 校验。
5. **修复全数字 8 位十六进制会话 ID 执行 `/delete <id>` 误报序号越界**（`src/claude/session-deletion.mjs`、`src/antigravity/bridge-runner.mjs`）：单 token 精确命中已知会话 ID 时优先按 ID 删除，不再触发 `> 10,000` 序号范围拦截（同时保留批量区间防 DoS 限制）。

## 五、回归测试与构建验证

- 根仓库 `npm run check`：**500 / 500** 全部通过（含新增 12 项 `test/v01060-audit-fixes.test.mjs` 回归用例）。
- 桌面端 `npm --prefix apps/desktop run check`：**340 / 340** 通过（3 项非 Windows 跳过，含新增 2 项 `apps/desktop/test/v01060-audit-fixes.test.cjs` 及 `staged-engine` 一致性校验）。
- Windows 安装包构建：`npm --prefix apps/desktop run dist:win` + `checksums` + `verify:release` + `--smoke-test`（退出码 `0`）全绿，产出 `Codex-Feishu-Bridge-Setup-0.10.60.exe`（`141.4 MB` / `148,290,687` 字节）。
