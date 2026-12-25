# 飞书交互升级实施计划：定时任务、运行卡片按钮、文档评论 @ 机器人、机器人菜单

> 历史设计记录。当前输入、计划和文档评论执行[原文交付契约](native-input-contract.md)。以下历史提示词、限制和旧回帖示例不得作为当前实现要求。

状态：待实施  
目标版本：Desktop `0.10.44`  
基线：`main@1fc18a7`（v0.10.43）  
日期：2026-12-10  
配套补丁：`docs/interaction-upgrades-v0.10.44.patch`

> **给执行 Agent：本文的全部代码都已写好并验证过，你不需要设计或编写任何代码。**
> 你只需要做这几件事：把代码放进仓库 → 改版本号和发布说明 → 跑验证 → 写执行记录。
> 只有用户明确说“发布”之后，才提交和发布。
> 遇到本文没写到的情况，停下来问用户，不要自己发挥。

预验证结果（在基线 `1fc18a7` 上实测）：

- 根项目 `npm run check`：451 个测试全部通过。实施前是 423 个，新增 28 个。
- Codex、Claude、Antigravity 三个引擎的启动冒烟测试都通过，退出干净。
- 主文件 `codex-feishu-bridge.mjs` 只增加 8 行。按测试口径从 1466 变为 1474，上限是 1500。
- 桌面端引擎暂存（`stage:engine`）会自动带上全部新文件，`staged-engine-parity` 4/4 通过。
- 桌面端 `npm run check`：316 个测试中 310 通过、3 跳过、3 失败。这 3 个失败在未修改的基线上同样出现，原因是 Bot 运行环境，与本改动无关，详见步骤 D4。
- 补丁对 `1fc18a7` 执行 `git apply --check` 通过。
- 按本文“手工路径”逐步回放，即逐字复制新文件、按锚点查找替换，得到的 19 个文件与验证版本逐字节一致。

## 目录

0. 硬规则
1. 做完之后有什么不同（使用实例）
2. 工作原理（读懂即可，不要改）
3. 文件清单与校验值
4. 步骤 A：准备（只读检查）
5. 步骤 B：放入代码（B1 补丁快速路径 / B2 手工路径 / B3 核对）
6. 步骤 C：版本号与发布说明
7. 步骤 D：本地验证
8. 步骤 E：提交与发布（只有用户说“发布”才做）
9. 步骤 F：开启功能（飞书后台 + 开关文件）
10. 步骤 G：真机验收
11. 回滚
12. 明确不做的事
- 附录 A：事件样例
- 附录 B：常见问题对照表
- 附录 C：执行记录模板

## 0. 硬规则（违反任何一条就停下来问用户）

1. 开工前先读仓库根目录的 `AGENTS.md`。
2. 只创建或修改本文点名的文件：
   - §3 表里的 19 个代码文件；
   - 步骤 C 的 4 个文件；
   - 执行记录 `docs/interaction-upgrades-execution.md`。
3. 不要碰其他文件。尤其不要手工改 `apps/desktop/generated/`、`apps/desktop/out/` 和任何 `node_modules/`。
   - 例外：D4 的检查命令会自动重新生成 `apps/desktop/generated/`、重装 `apps/desktop/proxy-runtime/node_modules/`，这是允许的。
4. 不新增任何 npm 依赖，不运行 `npm install <包名>`。
5. 新文件内容必须**逐字复制**，包括注释、空行和中文标点。
   - 不要重新格式化，不要“顺手优化”，不要改名。
   - 不要运行 prettier、eslint --fix 之类的自动格式化。
6. 修改已有文件只用“查找 → 替换”。
   - “查找”文本必须在文件里**恰好出现 1 次**。
   - 出现 0 次或多于 1 次时，立即停止，不要猜位置。把情况写进执行记录并告诉用户。
7. `codex-feishu-bridge.mjs` 改完后只能比原来多 8 行，并且不能超过 1500 行（有测试强制检查）。
8. 不要提交（commit）、推送（push）、打标签或发版，除非用户明确说“发布”。
9. 不要重启或停止正在执行任务的 Bot。判断方法：看该 Bot 的 `state/active-runs.json` 里 `runs` 是否为空。
10. 仓库里有一个未跟踪文件 `tools/codex-browser-control-mcp/extension/codex_browser_bridge/bridge-token.js`，它是密钥文件。
    - **永远不要 `git add` 它。**
    - 提交时只用本文给出的明确文件列表，禁止 `git add -A`、`git add .`、`git commit -a`。
11. 补丁文件 `docs/interaction-upgrades-v0.10.44.patch` 只是实施辅助，不要提交。
12. 跑测试一律使用步骤 D 给出的命令。这些命令会在子进程里清理 Bot 泄漏的环境变量。
13. 每完成一步，就在执行记录里打勾、填结果。模板见附录 C。

## 1. 做完之后有什么不同（使用实例）

| 功能 | 默认 | 用户怎么用 | 机器人做什么 |
|---|---|---|---|
| 定时任务 `/cron` | **开** | 在单聊或群里发 `/cron add 每天 09:00 <提示词>` | 到点后先在这个聊天发“⏰ 定时任务 #N 开始执行”，然后就像主人亲自发了这句话一样执行。 |
| 运行卡片按钮 | 关 | 运行卡片底部：运行中有「停止」，结束后有「继续」「新会话」 | 点击分别等于主人在该聊天发送 `/stop`、`继续`、`/new`。 |
| 文档评论 @ 机器人 | 关 | 在飞书文档里选中文字，评论“@机器人 帮我改简洁” | 在与主人的私聊里执行，结束后把结论自动回复到那条文档评论下。 |
| 机器人菜单（可选） | 关 | 私聊输入框上方的菜单：停止 / 新会话 / 状态 / 定时任务 | 在私聊里执行 `/stop`、`/new`、`/status`、`/cron list`。 |

所有新入口只接受**机器人主人**。主人是指配置里指定的人，或第一个私聊机器人完成绑定的人。陌生人发 `/cron`、点按钮、在评论里 @ 机器人、点菜单，一律不会触发任务：

- 发 `/cron` 时，机器人会回复“只有机器人主人可以使用 /cron。”；
- 其余三种情况只写日志，不回复。

### 例 1：定时任务

```text
你：/cron add 工作日 09:00 汇总昨天仓库的新 issue，按紧急程度排序
机器人：已创建定时任务 #1：工作日 09:00
       下次执行：2026-12-11 09:00 周五
       内容：汇总昨天仓库的新 issue，按紧急程度排序

（第二天 09:00，同一个聊天里自动出现）
机器人：⏰ 定时任务 #1（工作日 09:00）开始执行：汇总昨天仓库的新 issue，按紧急程度排序
机器人：[运行卡片] ……（和你亲手发送这句话时完全一样）
```

支持的时间写法：

- `每天 09:00`
- `工作日 09:00`
- `每周一 09:00`
- `每30分钟`、`每2小时`（最短 10 分钟，最长 7 天）
- 一次性：`明天 08:30`、`2026-12-31 20:00`

管理命令：`/cron list`、`/cron del 1`、`/cron pause 1`、`/cron resume 1`、`/cron run 1`（立即执行一次）、`/cron help`。

### 例 2：运行卡片按钮

```text
你：把 docs 目录下所有 Markdown 的错别字修一遍
机器人：[运行卡片 · 运行中 ……]            [停止]
（你发现方向错了，点「停止」）
机器人：⏹ 停止当前任务（来自卡片按钮）
机器人：（与你发送 /stop 时相同的停止回执）
（之后的运行卡片结束时，底部是）         [继续] [新会话]
```

### 例 3：文档评论 @ 机器人

```text
（飞书文档里选中“第三季度营收同比增长 12%，主要来自海外市场。”）
你在评论里写：@Claude助手 帮我核对并改写得更简洁
机器人（私聊你）：📝 文档评论任务：帮我核对并改写得更简洁
机器人（私聊你）：[运行卡片] ……
（运行结束后，文档里这条评论下自动出现）
机器人（评论回复）：改写：Q3 营收同比 +12%，主要由海外市场驱动。
```

### 例 4：机器人菜单

```text
（在和机器人的私聊里，点输入框上方的菜单「状态」）
机器人：ℹ️ 菜单：查看状态
机器人：（与发送 /status 时相同的状态信息）
```

## 2. 工作原理（读懂即可，不要改）

```text
飞书 ──(每个事件 key 一个 lark-cli event consume 子进程)──> src/runtime/lifecycle.mjs
  ├─ im.message.receive_v1 等原有事件 ───────────────> eventDispatcher.enqueue（原有消息队列）
  └─ card.action.trigger / drive.notice.comment_add_v1 / application.bot.menu_v6
        └─> routeSideEvent ─> src/runtime/interaction-features.mjs（主人校验）
               └─> 发一条真实“锚点消息” ─> 构造合成事件 ─> eventDispatcher.enqueue
定时器（每 20 秒） ─> src/runtime/cron-jobs.mjs ─> 同上（锚点消息 + 合成事件）
任意一次运行答复完成 ─> onRunAnswered ─> src/feishu/doc-comments.mjs 把结果回帖到文档评论
```

1. **合成事件。** 按钮、定时任务、评论、菜单都不直接调用运行逻辑。
   - Bridge 先以机器人身份在目标聊天里发一条真实的“锚点消息”，例如“⏰ 定时任务 #1 开始执行…”。
   - 然后构造一个和用户消息格式相同的事件，放进原有消息队列。事件字段：`synthetic: true`，`message_id` 为锚点消息的 id，`sender_id` 为主人 open_id，`content` 形如 `{"text":"/stop"}`。
   - 之后排队、斜杠命令、运行卡片、引用回复全部走原有代码路径。
   - 必须发真实锚点消息，是因为运行卡片要“回复”某条真实消息，去重和撤回逻辑也都按 `message_id` 工作。
2. **功能开关。** 共 4 个：`cronJobs` 默认开；`cardButtons`、`docComments`、`botMenu` 默认关。
   - 优先级从低到高：默认值 < 全局文件 `bridge-features.json` < 单 Bot 文件 `state/features.json` < 环境变量 `CODEX_FEISHU_FEATURE_*`。
   - 后三个开关打开时，Bridge 会额外启动对应的 `lark-cli event consume <事件 key>` 子进程。
3. **事件分流。** `lifecycle.mjs` 收到这 3 种功能事件时，**绝不**放进消息队列，而是交给 `routeSideEvent`。
   - 原因：卡片事件也带 `message_id`，进了队列会被当成用户消息。
   - 其他事件照旧入队。
4. **主人校验只读。** 只读取已配置的主人或 `owner.json`，从不“绑定”新主人。Bot 还没有主人时，所有新入口一律拒绝，日志会提示先私聊机器人一次。
5. **定时任务。**
   - 存在每个 Bot 的 `state/cron-jobs.json`，每个 Bot 最多 20 个。
   - 每 20 秒检查一次，每次最多触发 3 个。
   - 错过 6 小时以内的补跑一次；超过 6 小时的跳过，`/cron list` 显示“missed”。
6. **文档评论回帖由 Bridge 完成，不由 Agent 完成。**
   - 划词评论：回复这条评论。
   - 全文评论：飞书不允许回复，改为新建一条全文评论“回复「…」：…”。
   - 已解决的评论：不回帖，在私聊里提示。
   - 回帖最多 800 字，超出部分提示“完整回复见与机器人的私聊”。
7. **停止评论订阅要温和。** `drive.notice.comment_add_v1` 的 consumer 会在服务端注册订阅。退出时先关闭 stdin，最多等 4 秒再结束进程，避免残留订阅。
8. **防重复。**
   - 同一张卡片的同一个按钮，10 分钟内只生效一次。
   - 同一条评论回复，1 小时内只处理一次。
   - 锚点消息带幂等 uuid。

## 3. 文件清单与校验值

| # | 文件 | 类型 | 用途 | 行数（编辑器显示） | git 校验值（`git hash-object`） |
|---|---|---|---|---|---|
| 1 | `src/runtime/features.mjs` | 新建 | 功能开关：默认值 / 全局文件 / 单 Bot 文件 / 环境变量，并决定额外订阅哪些事件 | 93 | `e52264771ebea8fa58f6449d09d3f5b0bfbc07c4` |
| 2 | `src/runtime/owner-guard.mjs` | 新建 | 只读的主人校验（从不绑定新主人） | 55 | `4fe0257c7a1f932cb18891147781ab71a7230e52` |
| 3 | `src/runtime/synthetic-events.mjs` | 新建 | 发送锚点消息、构造合成事件 | 53 | `9caccc812563c5dea2fc0f6d455c891b9a7869d0` |
| 4 | `src/runtime/cron-jobs.mjs` | 新建 | 定时任务：时间解析、存储（state/cron-jobs.json）、调度器 | 295 | `86780771be77713fcc02b24f7493c25bcc3078a8` |
| 5 | `src/commands/cron-command.mjs` | 新建 | `/cron` 全部子命令与回复文案 | 118 | `2c873a0a143779209613c350a60c451977d250c1` |
| 6 | `src/feishu/cards/run-card-buttons.mjs` | 新建 | 运行卡片底部按钮（停止 / 继续 / 新会话） | 36 | `30168377a65048abcc61f56162507512b741fc32` |
| 7 | `src/feishu/card-actions.mjs` | 新建 | 处理卡片按钮点击 | 96 | `b23b479fe288968bd42ee590240641ef270e514b` |
| 8 | `src/feishu/doc-comments.mjs` | 新建 | 处理文档评论 @、生成提示词、把结果回帖 | 215 | `9b4cfd52dbf58ecfbbd435605b7ba0250b74b2a9` |
| 9 | `src/feishu/bot-menu.mjs` | 新建 | 处理机器人菜单点击 | 33 | `22c7af37401a83322b821756c9a8610dfc2f69b6` |
| 10 | `src/runtime/interaction-features.mjs` | 新建 | 总控制器：把以上模块接到 Bridge 上 | 124 | `5efd7e2d3b218b9dd7f0679700f963de3339fdd8` |
| 11 | `test/v01044-interaction-foundation.test.mjs` | 新建 | 测试：开关、主人校验、合成事件、事件分流、优雅退出、接线（6 个） | 242 | `28df43404ae701ba5f33a5dd6a10be593c3320f4` |
| 12 | `test/v01044-cron-jobs.test.mjs` | 新建 | 测试：定时任务（10 个） | 265 | `69e4a48dfe7ea52b499a8c5c2ea7a86d9019c94c` |
| 13 | `test/v01044-card-buttons.test.mjs` | 新建 | 测试：卡片按钮与菜单（6 个） | 178 | `3c70a3c00cb6286a2dfab3243446f82469bbc37f` |
| 14 | `test/v01044-doc-comments.test.mjs` | 新建 | 测试：文档评论（6 个） | 211 | `7f080e8dd48a5474cb6a184eeeddeec05b5d845f` |
| 15 | `codex-feishu-bridge.mjs` | 修改 | 8 处接线（+8 行） | 1473 | `f53668de58a6f60f870433ad72e25cbd650b9560` |
| 16 | `src/runtime/lifecycle.mjs` | 修改 | 3 处：功能事件分流、文档评论订阅优雅退出 | 277 | `f63512c6d957a6d6308046e967a9f6e17b77ed08` |
| 17 | `src/commands/router.mjs` | 修改 | 2 处：`/cron` 分发、帮助文本 | 2831 | `3dfd0167d4862520d914388f1fc02673e026f334` |
| 18 | `src/commands/parser.mjs` | 修改 | 3 处：三个引擎都识别 `/cron` | 34 | `4d5d8e6455c283411a293866d062a98c6f9ce364` |
| 19 | `src/feishu/cards/run-card.mjs` | 修改 | 2 处：渲染按钮 | 1612 | `f857ae2ce06953b1173c098e76ecf3d09bf46e69` |

关于行数有两种口径，两个数都对，不要被它们的差别弄糊涂：

- 上表是编辑器显示的行数，主文件为 1473 行。
- A4 / B3.4 的命令按测试的口径计数，比编辑器多 1（多算了文件末尾的换行），主文件为 1474。

步骤 C 还会改动或新建这 4 个文件（不在校验表里）：

- `apps/desktop/package.json`
- `apps/desktop/package-lock.json`
- `README.md`
- `apps/desktop/docs/release-0.10.44.md`（新建）

执行记录 `docs/interaction-upgrades-execution.md` 由你新建。

**校验命令。** 在仓库根目录运行，PowerShell 和 Git Bash 都可以原样粘贴：

````text
node -e "const x=require('child_process').execFileSync;const m={'src/runtime/features.mjs':'e52264771ebea8fa58f6449d09d3f5b0bfbc07c4','src/runtime/owner-guard.mjs':'4fe0257c7a1f932cb18891147781ab71a7230e52','src/runtime/synthetic-events.mjs':'9caccc812563c5dea2fc0f6d455c891b9a7869d0','src/runtime/cron-jobs.mjs':'86780771be77713fcc02b24f7493c25bcc3078a8','src/commands/cron-command.mjs':'2c873a0a143779209613c350a60c451977d250c1','src/feishu/cards/run-card-buttons.mjs':'30168377a65048abcc61f56162507512b741fc32','src/feishu/card-actions.mjs':'b23b479fe288968bd42ee590240641ef270e514b','src/feishu/doc-comments.mjs':'9b4cfd52dbf58ecfbbd435605b7ba0250b74b2a9','src/feishu/bot-menu.mjs':'22c7af37401a83322b821756c9a8610dfc2f69b6','src/runtime/interaction-features.mjs':'5efd7e2d3b218b9dd7f0679700f963de3339fdd8','test/v01044-interaction-foundation.test.mjs':'28df43404ae701ba5f33a5dd6a10be593c3320f4','test/v01044-cron-jobs.test.mjs':'69e4a48dfe7ea52b499a8c5c2ea7a86d9019c94c','test/v01044-card-buttons.test.mjs':'3c70a3c00cb6286a2dfab3243446f82469bbc37f','test/v01044-doc-comments.test.mjs':'7f080e8dd48a5474cb6a184eeeddeec05b5d845f','codex-feishu-bridge.mjs':'f53668de58a6f60f870433ad72e25cbd650b9560','src/runtime/lifecycle.mjs':'f63512c6d957a6d6308046e967a9f6e17b77ed08','src/commands/router.mjs':'3dfd0167d4862520d914388f1fc02673e026f334','src/commands/parser.mjs':'4d5d8e6455c283411a293866d062a98c6f9ce364','src/feishu/cards/run-card.mjs':'f857ae2ce06953b1173c098e76ecf3d09bf46e69'};let bad=0;for(const f of Object.keys(m)){let h='MISSING';try{h=x('git',['hash-object',f],{stdio:['ignore','pipe','ignore']}).toString().trim()}catch(e){}const ok=h===m[f];if(ok===false)bad++;console.log((ok?'OK       ':'MISMATCH ')+f)}console.log(bad?'FAILED: '+bad+' file(s) differ':'ALL 19 OK')"
````

- 期望最后一行是 `ALL 19 OK`。
- `git hash-object` 会按 `.gitattributes` 统一换行符，所以 CRLF/LF 不影响结果。
- 5 个“修改”文件的校验值只在基线正好是 `1fc18a7` 时成立。基线更新过的话，这 5 个显示 `MISMATCH` 属于正常，以测试结果为准。
- 14 个“新建”文件必须全部 `OK`。

## 4. 步骤 A：准备（只读检查）

所有命令都在仓库根目录 `C:\Users\a\Documents\Codex\tools\codex-feishu-bridge` 下运行。

**A1. 查看工作区状态。** 运行 `git status --short`。期望只看到这几行：

```text
?? docs/interaction-upgrades-plan.md
?? docs/interaction-upgrades-v0.10.44.patch
?? tools/codex-browser-control-mcp/extension/codex_browser_bridge/bridge-token.js
```

- 如果计划文档和补丁已经被提交过，前两行不会出现，这也正常。
- 只要出现任何以 ` M`、`M `、`A `、`D ` 开头的行（别人未提交的改动），就停止并问用户。

**A2. 查看基线。** 运行 `git log -1 --format=%h`，期望输出 `1fc18a7`。不是的话，记录下来并继续。此时 B1 可能失败，需要改走 B2。

**A3. 查看分支。** 运行 `git rev-parse --abbrev-ref HEAD`，期望输出 `main`。不是 `main` 就停止并问用户。

**A4. 记录主文件行数（测试口径）。**

```text
node -p "require('fs').readFileSync('codex-feishu-bridge.mjs','utf8').split(/\r?\n/).length"
```

基线 `1fc18a7` 应输出 `1466`。

**A5. 确认新文件还不存在。** 运行 `git ls-files --others --exclude-standard src test`，期望**没有任何输出**。有输出说明有人做过一半，停止并问用户。

**A6. 新建执行记录。** 复制附录 C 的模板，新建 `docs/interaction-upgrades-execution.md`，把 A1–A5 的结果填进去。

## 5. 步骤 B：放入代码

两条路径二选一：**先试 B1，B1 失败才走 B2**。做完任何一条都要做 B3。

### B1. 补丁快速路径（优先）

```text
git apply --check docs/interaction-upgrades-v0.10.44.patch
```

- **没有任何输出**：可以应用。运行下面的命令，然后跳到 B3。

  ```text
  git apply docs/interaction-upgrades-v0.10.44.patch
  ```

- **输出里有 `error:`**：说明基线变了。不要加 `--reject`、`--3way`、`--unsafe-paths` 等参数强行应用，直接改走 B2。

### B2. 手工路径（B1 失败时才用）

规则：

- **新建文件。**
  - 文件内容是代码块里的全部内容，不包括开头和结尾的 ```` 两行。
  - 文件末尾保留一个换行。
  - 编码 UTF-8（不带 BOM），换行符 LF。
- **修改文件。**
  - 每处修改给出“查找”和“替换为”两个代码块。
  - 先确认“查找”内容在文件中恰好出现 1 次，再把它整体替换成“替换为”的内容。
  - 缩进（空格个数）必须完全一致。
- **标记注释。** 代码块上方的 `<!-- file: 路径 -->` 或 `<!-- edit: 路径 #序号 -->` 是给机器看的标记，说明这个代码块属于哪个文件。**不要**把标记写进文件。
- **出错就停。** 任何一处“查找”找不到或找到多处，立刻停止，按硬规则第 6 条处理。

#### B2.1 新建 `src/runtime/features.mjs`

功能开关：决定 4 个功能是否开启，以及要额外订阅哪些飞书事件。

<!-- file: src/runtime/features.mjs -->

````js
import fs from "node:fs";
import path from "node:path";

// v0.10.44 interaction upgrades: every new entry point is behind one of these flags.
// cronJobs needs no Feishu console setup and stays inert until the owner runs `/cron add`,
// so it defaults to on; the other three need console configuration and default to off.
export const FEATURE_DEFAULTS = Object.freeze({
  cronJobs: true,
  cardButtons: false,
  docComments: false,
  botMenu: false,
});

const FEATURE_ENV_NAMES = Object.freeze({
  cronJobs: "CODEX_FEISHU_FEATURE_CRON_JOBS",
  cardButtons: "CODEX_FEISHU_FEATURE_CARD_BUTTONS",
  docComments: "CODEX_FEISHU_FEATURE_DOC_COMMENTS",
  botMenu: "CODEX_FEISHU_FEATURE_BOT_MENU",
});

// Extra lark-cli consumers started only when the matching feature is on.
export const FEATURE_EVENT_KEYS = Object.freeze({
  cardButtons: "card.action.trigger",
  docComments: "drive.notice.comment_add_v1",
  botMenu: "application.bot.menu_v6",
});

// lark-cli registers a server-side subscription (PreConsume hook) for these keys.
// They must be stopped by closing stdin and waiting; a hard kill leaks the subscription.
export const GRACEFUL_STOP_EVENT_KEYS = Object.freeze(["drive.notice.comment_add_v1"]);

export function isFeatureEventKey(eventKey) {
  return Object.values(FEATURE_EVENT_KEYS).includes(String(eventKey || ""));
}

export function needsGracefulStop(eventKey) {
  return GRACEFUL_STOP_EVENT_KEYS.includes(String(eventKey || ""));
}

function readFeatureFile(file) {
  if (!file) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8").trim());
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseFlag(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (["1", "true", "on", "yes"].includes(text)) return true;
  if (["0", "false", "off", "no"].includes(text)) return false;
  return undefined;
}

export function featureFilePaths({ dataRoot = "", stateDir = "" } = {}) {
  return {
    globalFile: dataRoot ? path.join(dataRoot, "bridge-features.json") : "",
    instanceFile: stateDir ? path.join(stateDir, "features.json") : "",
  };
}

// Precedence (later wins): defaults < global file < per-bot file < environment variables.
export function resolveFeatures({ env = process.env, globalFile = "", instanceFile = "" } = {}) {
  const result = { ...FEATURE_DEFAULTS };
  for (const layer of [readFeatureFile(globalFile), readFeatureFile(instanceFile)]) {
    for (const key of Object.keys(FEATURE_DEFAULTS)) {
      if (typeof layer[key] === "boolean") result[key] = layer[key];
    }
  }
  for (const [key, envName] of Object.entries(FEATURE_ENV_NAMES)) {
    const flag = parseFlag(env?.[envName]);
    if (flag !== undefined) result[key] = flag;
  }
  return Object.freeze(result);
}

export function withFeatureEventKeys(baseKeys, features) {
  const keys = Array.isArray(baseKeys) ? [...baseKeys] : [];
  for (const [feature, eventKey] of Object.entries(FEATURE_EVENT_KEYS)) {
    if (features?.[feature] && !keys.includes(eventKey)) keys.push(eventKey);
  }
  return keys;
}

// Called once, right after CONFIG is built: sets CONFIG.features and appends feature event keys.
export function applyFeatureConfig(config, { dataRoot = "", env = process.env } = {}) {
  const features = resolveFeatures({ env, ...featureFilePaths({ dataRoot, stateDir: config.stateDir }) });
  config.features = features;
  config.eventKeys = withFeatureEventKeys(config.eventKeys, features);
  return features;
}
````

#### B2.2 新建 `src/runtime/owner-guard.mjs`

只读的主人校验，判断顺序与现有的 `readOrBindPrimaryOwnerIdentity` 相同，但从不绑定新主人。

<!-- file: src/runtime/owner-guard.mjs -->

````js
import {
  OWNER_OPEN_ID_PATTERN,
  OWNER_UNION_ID_PATTERN,
  readPrimaryOwnerRecord,
} from "../sessions/access-control.mjs";

// Read-only mirror of readOrBindPrimaryOwnerIdentity() precedence.
// It NEVER writes owner.json: card clicks, doc comments, menus and cron jobs must not bind an owner.
export function readOwnerIdentity({ configuredOwnerOpenId = "", configuredOwnerUnionId = "", ownerFile = "" } = {}) {
  const configured = String(configuredOwnerOpenId || "").trim();
  const configuredUnion = String(configuredOwnerUnionId || "").trim();
  if (OWNER_UNION_ID_PATTERN.test(configured)) return { openId: "", unionId: configured };
  if (configured) {
    return {
      openId: configured,
      unionId: OWNER_UNION_ID_PATTERN.test(configuredUnion) ? configuredUnion : "",
    };
  }
  if (OWNER_UNION_ID_PATTERN.test(configuredUnion)) return { openId: "", unionId: configuredUnion };
  const record = readPrimaryOwnerRecord(ownerFile);
  return { openId: record.primaryOwnerOpenId || "", unionId: record.primaryOwnerUnionId || "" };
}

// Same comparison order as isOwnerDmContext(): union_id first, then open_id.
export function matchesOwner(owner, sender) {
  const ownerOpenId = String(owner?.openId || "");
  const ownerUnionId = String(owner?.unionId || "");
  const senderOpenId = String(sender?.openId || "");
  const senderUnionId = String(sender?.unionId || "");
  if (!ownerOpenId && !ownerUnionId) return false;
  if (ownerUnionId && senderUnionId) return senderUnionId === ownerUnionId;
  if (ownerOpenId && senderOpenId) return senderOpenId === ownerOpenId;
  return false;
}

export function createOwnerGuard({ CONFIG = {}, activeOwnerFile = () => "", resolveUserUnionId = null, log = () => {} } = {}) {
  return async function isOwner({ openId = "", unionId = "" } = {}) {
    const owner = readOwnerIdentity({
      configuredOwnerOpenId: CONFIG.ownerOpenId,
      configuredOwnerUnionId: CONFIG.ownerUnionId,
      ownerFile: typeof activeOwnerFile === "function" ? activeOwnerFile() : "",
    });
    if (!owner.openId && !owner.unionId) {
      log("WARN", "interaction rejected: bot has no bound owner yet (send the bot one direct message first)", { openId });
      return false;
    }
    const senderOpenId = String(openId || "").trim();
    let senderUnionId = OWNER_UNION_ID_PATTERN.test(String(unionId || "")) ? String(unionId) : "";
    if (!senderUnionId && owner.unionId && OWNER_OPEN_ID_PATTERN.test(senderOpenId) && typeof resolveUserUnionId === "function") {
      const resolved = String(await Promise.resolve(resolveUserUnionId(senderOpenId)).catch(() => "") || "");
      senderUnionId = OWNER_UNION_ID_PATTERN.test(resolved) ? resolved : "";
    }
    return matchesOwner(owner, { openId: senderOpenId, unionId: senderUnionId });
  };
}
````

#### B2.3 新建 `src/runtime/synthetic-events.mjs`

发送锚点消息，并构造合成事件。

<!-- file: src/runtime/synthetic-events.mjs -->

````js
import { idempotencyKey } from "../feishu/cards/primitives.mjs";
import { findDeepKey } from "../utils/json.mjs";

export const SYNTHETIC_SOURCES = Object.freeze(["card", "cron", "doc_comment", "menu"]);

// Every synthetic run needs a REAL Feishu message as its anchor: handleEvent, ManagedCard,
// dedupe locks, active-runs.json and replies are all keyed by message_id.
// receiveIdType "chat_id" posts into an existing chat; "open_id" posts into the bot's DM with that user.
export async function sendAnchorMessage(larkJsonWithData, { receiveIdType, receiveId, text, dedupeKey = "" } = {}) {
  if (!["chat_id", "open_id"].includes(receiveIdType)) throw new Error(`unsupported receive_id_type: ${receiveIdType}`);
  const target = String(receiveId || "").trim();
  if (!target) throw new Error("anchor receiveId is empty");
  const body = String(text || "").trim().slice(0, 500) || "…";
  const result = await larkJsonWithData(
    ["api", "POST", "/open-apis/im/v1/messages", "--as", "bot", "--params", JSON.stringify({ receive_id_type: receiveIdType })],
    {
      receive_id: target,
      msg_type: "text",
      content: JSON.stringify({ text: body }),
      uuid: idempotencyKey(String(dedupeKey || `${receiveIdType}:${target}:${Date.now()}`), "synthetic-anchor"),
    },
  );
  const messageId = String(findDeepKey(result, "message_id") || "").trim();
  const chatId = String(findDeepKey(result, "chat_id") || "").trim();
  if (!messageId.startsWith("om_")) throw new Error(`anchor message_id missing: ${JSON.stringify(result).slice(0, 300)}`);
  if (!chatId.startsWith("oc_")) throw new Error(`anchor chat_id missing: ${JSON.stringify(result).slice(0, 300)}`);
  return { messageId, chatId };
}

// The returned object looks like a plain-text im.message.receive_v1 event from the owner.
// `synthetic: true` makes handleEvent skip enrichEvent (which would overwrite content with the anchor text).
export function buildSyntheticEvent({ source, anchor, chatType, senderOpenId, senderUnionId = "", text } = {}) {
  if (!SYNTHETIC_SOURCES.includes(source)) throw new Error(`unknown synthetic source: ${source}`);
  if (!anchor?.messageId || !anchor?.chatId) throw new Error("synthetic event needs a real anchor message");
  if (!["p2p", "group"].includes(chatType)) throw new Error(`synthetic chat_type must be p2p or group, got: ${chatType}`);
  const sender = String(senderOpenId || "").trim();
  if (!sender) throw new Error("synthetic event needs the owner's open_id as sender");
  const content = String(text || "").trim();
  if (!content) throw new Error("synthetic event text is empty");
  return {
    synthetic: true,
    synthetic_source: source,
    event_id: `synthetic_${source}_${anchor.messageId}`,
    message_id: anchor.messageId,
    chat_id: anchor.chatId,
    chat_type: chatType,
    sender_id: sender,
    sender_union_id: String(senderUnionId || "").trim(),
    message_type: "text",
    content: JSON.stringify({ text: content }),
    create_time: String(Date.now()),
  };
}
````

#### B2.4 新建 `src/runtime/cron-jobs.mjs`

定时任务的时间解析、存储和调度器。

<!-- file: src/runtime/cron-jobs.mjs -->

````js
import { readJsonFile, writeJsonFileAtomicSync } from "../utils/json.mjs";

export const CRON_LIMITS = Object.freeze({
  maxJobs: 20,
  minIntervalMinutes: 10,
  maxIntervalMinutes: 7 * 24 * 60,
  maxPromptChars: 2000,
  catchUpMs: 6 * 60 * 60 * 1000,
  tickMs: 20_000,
  maxFiresPerTick: 3,
});

const SCHEDULE_KINDS = Object.freeze(["daily", "weekdays", "weekly", "interval", "once"]);
const WEEKDAY_BY_CHAR = Object.freeze({
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0,
  1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 0,
});
const WEEKDAY_LABEL = Object.freeze(["日", "一", "二", "三", "四", "五", "六"]);
const TIME = String.raw`(\d{1,2})[:：](\d{2})`;

function pad2(value) {
  return String(value).padStart(2, "0");
}

function parseTime(hourText, minuteText) {
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export function formatLocalTime(ms) {
  if (!ms) return "—";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())} 周${WEEKDAY_LABEL[d.getDay()]}`;
}

export function describeSchedule(schedule) {
  const hm = `${pad2(schedule?.hour)}:${pad2(schedule?.minute)}`;
  switch (schedule?.kind) {
    case "daily": return `每天 ${hm}`;
    case "weekdays": return `工作日 ${hm}`;
    case "weekly": return `每周${WEEKDAY_LABEL[schedule.weekday]} ${hm}`;
    case "interval": return schedule.minutes % 60 === 0 ? `每 ${schedule.minutes / 60} 小时` : `每 ${schedule.minutes} 分钟`;
    case "once": return `一次性 ${formatLocalTime(schedule.at)}`;
    default: return "未知计划";
  }
}

function finish(schedule, rawPrompt) {
  const prompt = String(rawPrompt || "").trim();
  if (!prompt) return { error: "缺少要执行的提示词" };
  if (prompt.length > CRON_LIMITS.maxPromptChars) return { error: `提示词过长（最多 ${CRON_LIMITS.maxPromptChars} 字）` };
  return { schedule, scheduleText: describeSchedule(schedule), prompt };
}

// Input is everything after "/cron add". Returns { schedule, scheduleText, prompt } or { error }.
export function parseCronAdd(input, nowMs = Date.now()) {
  const text = String(input || "").trim();
  if (!text) return { error: "缺少时间和提示词" };
  let m = text.match(new RegExp(String.raw`^(?:每天|每日)\s*${TIME}\s+([\s\S]+)$`));
  if (m) {
    const time = parseTime(m[1], m[2]);
    return time ? finish({ kind: "daily", ...time }, m[3]) : { error: "时间无效，请用 00:00–23:59" };
  }
  m = text.match(new RegExp(String.raw`^(?:工作日|每个工作日|每工作日)\s*${TIME}\s+([\s\S]+)$`));
  if (m) {
    const time = parseTime(m[1], m[2]);
    return time ? finish({ kind: "weekdays", ...time }, m[3]) : { error: "时间无效，请用 00:00–23:59" };
  }
  m = text.match(new RegExp(String.raw`^(?:每周|每星期|每礼拜)([一二三四五六日天1-7])\s*${TIME}\s+([\s\S]+)$`));
  if (m) {
    const time = parseTime(m[2], m[3]);
    return time ? finish({ kind: "weekly", weekday: WEEKDAY_BY_CHAR[m[1]], ...time }, m[4]) : { error: "时间无效，请用 00:00–23:59" };
  }
  m = text.match(/^每\s*(\d{1,4})?\s*(分钟|小时)\s+([\s\S]+)$/);
  if (m) {
    const count = m[1] ? Number(m[1]) : 1;
    const minutes = m[2] === "小时" ? count * 60 : count;
    if (minutes < CRON_LIMITS.minIntervalMinutes) return { error: `间隔太短，最短 ${CRON_LIMITS.minIntervalMinutes} 分钟` };
    if (minutes > CRON_LIMITS.maxIntervalMinutes) return { error: "间隔太长，最长 7 天" };
    return finish({ kind: "interval", minutes }, m[3]);
  }
  m = text.match(new RegExp(String.raw`^(今天|明天|后天)\s*${TIME}\s+([\s\S]+)$`));
  if (m) {
    const time = parseTime(m[2], m[3]);
    if (!time) return { error: "时间无效，请用 00:00–23:59" };
    const base = new Date(nowMs);
    const dayOffset = { 今天: 0, 明天: 1, 后天: 2 }[m[1]];
    const at = new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, time.hour, time.minute, 0, 0).getTime();
    if (at <= nowMs) return { error: "这个时间已经过去了" };
    return finish({ kind: "once", at }, m[4]);
  }
  m = text.match(new RegExp(String.raw`^(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+${TIME}\s+([\s\S]+)$`));
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const time = parseTime(m[4], m[5]);
    if (!time) return { error: "时间无效，请用 00:00–23:59" };
    const date = new Date(year, month - 1, day, time.hour, time.minute, 0, 0);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return { error: "日期无效" };
    if (date.getTime() <= nowMs) return { error: "这个时间已经过去了" };
    return finish({ kind: "once", at: date.getTime() }, m[6]);
  }
  return { error: "无法识别时间格式" };
}

// Next fire time strictly after afterMs, or null when the schedule will never fire again.
export function nextRunAfter(schedule, afterMs) {
  switch (schedule?.kind) {
    case "once":
      return Number(schedule.at) > afterMs ? Number(schedule.at) : null;
    case "interval":
      return afterMs + Number(schedule.minutes) * 60_000;
    case "daily":
    case "weekdays":
    case "weekly": {
      const after = new Date(afterMs);
      for (let offset = 0; offset <= 8; offset += 1) {
        const candidate = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset, schedule.hour, schedule.minute, 0, 0);
        if (candidate.getTime() <= afterMs) continue;
        const weekday = candidate.getDay();
        if (schedule.kind === "weekdays" && (weekday === 0 || weekday === 6)) continue;
        if (schedule.kind === "weekly" && weekday !== schedule.weekday) continue;
        return candidate.getTime();
      }
      return null;
    }
    default:
      return null;
  }
}

function isValidJob(job) {
  return Boolean(
    job
      && Number.isInteger(job.id) && job.id > 0
      && typeof job.chatId === "string" && job.chatId
      && ["p2p", "group"].includes(job.chatType)
      && typeof job.prompt === "string" && job.prompt
      && job.schedule && SCHEDULE_KINDS.includes(job.schedule.kind),
  );
}

// File-backed job store. Every mutation is synchronous (read -> change -> atomic write),
// so the scheduler tick and /cron commands can never interleave inside one update.
export function createCronJobs({ file, now = () => Date.now() } = {}) {
  if (!file) throw new Error("cron store file is required");

  function read() {
    const data = readJsonFile(file);
    const jobs = Array.isArray(data?.jobs) ? data.jobs.filter(isValidJob) : [];
    const maxId = jobs.reduce((max, job) => Math.max(max, job.id), 0);
    const nextId = Math.max(Number(data?.nextId) || 1, maxId + 1);
    return { version: 1, nextId, jobs };
  }

  function write(data) {
    writeJsonFileAtomicSync(file, data);
  }

  function list(chatId = "") {
    const { jobs } = read();
    return chatId ? jobs.filter((job) => job.chatId === chatId) : jobs;
  }

  function get(chatId, id) {
    return list(chatId).find((job) => job.id === Number(id)) || null;
  }

  function add({ chatId, chatType, creatorOpenId, creatorUnionId = "", schedule, prompt }) {
    const data = read();
    if (data.jobs.length >= CRON_LIMITS.maxJobs) {
      throw new Error(`定时任务已达上限（${CRON_LIMITS.maxJobs} 个），请先用 /cron del <编号> 删除不用的任务`);
    }
    const createdAt = now();
    const nextRunAt = nextRunAfter(schedule, createdAt);
    if (!nextRunAt) throw new Error("这个时间已经过去了");
    const job = {
      id: data.nextId,
      chatId,
      chatType,
      creatorOpenId,
      creatorUnionId,
      schedule,
      scheduleText: describeSchedule(schedule),
      prompt,
      enabled: true,
      createdAt,
      nextRunAt,
      lastRunAt: 0,
      lastStatus: "",
      runCount: 0,
    };
    data.jobs.push(job);
    data.nextId += 1;
    write(data);
    return job;
  }

  function remove(chatId, id) {
    const data = read();
    const before = data.jobs.length;
    data.jobs = data.jobs.filter((job) => !(job.chatId === chatId && job.id === Number(id)));
    if (data.jobs.length === before) return false;
    write(data);
    return true;
  }

  function setEnabled(chatId, id, enabled) {
    const data = read();
    const job = data.jobs.find((item) => item.chatId === chatId && item.id === Number(id));
    if (!job) return null;
    job.enabled = Boolean(enabled);
    if (job.enabled) {
      const next = nextRunAfter(job.schedule, now());
      job.nextRunAt = next || 0;
      if (!next) job.enabled = false;
    }
    write(data);
    return job;
  }

  function markResult(id, status) {
    const data = read();
    const job = data.jobs.find((item) => item.id === Number(id));
    if (!job) return;
    job.lastStatus = String(status || "").slice(0, 300);
    write(data);
  }

  // Claims due jobs and persists their NEXT run time before returning them,
  // so a crash right after this call can never fire the same occurrence twice.
  function takeDue() {
    const data = read();
    const t = now();
    const due = [];
    let changed = false;
    for (const job of data.jobs) {
      if (!job.enabled || !Number(job.nextRunAt) || job.nextRunAt > t) continue;
      if (due.length >= CRON_LIMITS.maxFiresPerTick) break;
      const scheduledAt = job.nextRunAt;
      const missed = t - scheduledAt > CRON_LIMITS.catchUpMs;
      const next = nextRunAfter(job.schedule, t);
      job.nextRunAt = next || 0;
      if (job.schedule.kind === "once" || !next) job.enabled = false;
      changed = true;
      if (missed) {
        job.lastStatus = `missed ${formatLocalTime(scheduledAt)}`;
        continue;
      }
      job.lastRunAt = t;
      job.runCount = Number(job.runCount || 0) + 1;
      job.lastStatus = "firing";
      due.push({ ...job, scheduledAt });
    }
    if (changed) write(data);
    return due;
  }

  return { file, list, get, add, remove, setEnabled, markResult, takeDue };
}

export function startCronScheduler({ cronJobs, fire, tickMs = CRON_LIMITS.tickMs, isShuttingDown = () => false, log = () => {} } = {}) {
  let running = false;

  async function tick() {
    if (running || isShuttingDown()) return 0;
    running = true;
    let fired = 0;
    try {
      for (const job of cronJobs.takeDue()) {
        try {
          await fire(job);
          cronJobs.markResult(job.id, "fired");
          fired += 1;
        } catch (error) {
          const message = String(error?.message || error).slice(0, 200);
          cronJobs.markResult(job.id, `failed: ${message}`);
          log("WARN", "cron job fire failed", { jobId: job.id, chatId: job.chatId, error: message });
        }
      }
    } catch (error) {
      log("ERROR", "cron scheduler tick failed", { error: String(error?.stack || error) });
    } finally {
      running = false;
    }
    return fired;
  }

  const timer = setInterval(() => { void tick(); }, Math.max(1000, Number(tickMs) || CRON_LIMITS.tickMs));
  timer.unref?.();
  return { tick, stop: () => clearInterval(timer) };
}
````

#### B2.5 新建 `src/commands/cron-command.mjs`

`/cron` 的全部子命令和回复文案。

<!-- file: src/commands/cron-command.mjs -->

````js
import { CRON_LIMITS, formatLocalTime, parseCronAdd } from "../runtime/cron-jobs.mjs";

export const CRON_HELP = [
  "**定时任务 /cron**",
  "",
  "`/cron add 每天 09:00 <提示词>` — 每天定时执行",
  "`/cron add 工作日 09:00 <提示词>` — 周一到周五执行",
  "`/cron add 每周一 09:00 <提示词>` — 每周固定一天（一 二 三 四 五 六 日）",
  `\`/cron add 每30分钟 <提示词>\` / \`/cron add 每2小时 <提示词>\` — 固定间隔（最短 ${CRON_LIMITS.minIntervalMinutes} 分钟）`,
  "`/cron add 明天 08:30 <提示词>` / `/cron add 2026-12-31 20:00 <提示词>` — 只执行一次",
  "`/cron list` — 查看本聊天的定时任务",
  "`/cron del <编号>` — 删除；`/cron pause <编号>` / `/cron resume <编号>` — 暂停 / 恢复",
  "`/cron run <编号>` — 立即执行一次（不影响原计划）",
  "",
  `时间按运行 Bridge 的电脑本地时区计算；每个 Bot 最多 ${CRON_LIMITS.maxJobs} 个任务；只有机器人主人可以使用。`,
  "电脑关机或 Bot 停止期间错过的任务：6 小时内补跑一次，超过 6 小时跳过本次。",
].join("\n");

function clip(text, max) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function formatJobLine(job) {
  const state = job.enabled ? `下次 ${formatLocalTime(job.nextRunAt)}` : (job.schedule?.kind === "once" && job.runCount ? "已执行完毕" : "已暂停");
  const last = job.lastStatus ? ` · 上次：${clip(job.lastStatus, 40)}` : "";
  return `**#${job.id}** ${job.scheduleText} · ${state}${last}\n> ${clip(job.prompt, 80)}`;
}

// Handles every `/cron ...` command. Only the bot owner may use it (read-only owner check).
export async function handleCronCommand({ event, command, cronJobs, isOwner, fireNow, sendText, sendMarkdown, now = () => Date.now() }) {
  const chatId = String(event?.chat_id || "");
  const messageId = String(event?.message_id || chatId);
  const reply = (text, suffix) => sendText(chatId, text, `cron-${suffix}`, messageId);

  const owner = await isOwner({ openId: event?.sender_id, unionId: event?.sender_union_id });
  if (!owner) {
    await reply("只有机器人主人可以使用 /cron。", "denied");
    return;
  }

  const rest = String(command?.rest || "").trim();
  const sub = (rest.split(/\s+/)[0] || "list").toLowerCase();
  const arg = rest ? rest.slice(rest.split(/\s+/)[0].length).trim() : "";

  switch (sub) {
    case "help":
    case "帮助":
      await sendMarkdown(chatId, CRON_HELP, "cron-help", messageId);
      return;
    case "list":
    case "ls": {
      const jobs = cronJobs.list(chatId);
      await sendMarkdown(
        chatId,
        jobs.length ? ["**本聊天的定时任务**", "", ...jobs.map(formatJobLine)].join("\n\n") : "本聊天还没有定时任务。发送 `/cron help` 查看用法。",
        "cron-list",
        messageId,
      );
      return;
    }
    case "add": {
      const parsed = parseCronAdd(arg, now());
      if (parsed.error) {
        await reply(`没有创建：${parsed.error}。\n示例：/cron add 每天 09:00 总结昨天的 AI 新闻\n发送 /cron help 查看全部格式。`, "add-invalid");
        return;
      }
      const chatType = String(event?.chat_type || "");
      if (!["p2p", "group"].includes(chatType)) {
        await reply("没有创建：无法识别当前聊天类型，请在单聊或群聊里重新发送。", "add-chat-type");
        return;
      }
      const job = cronJobs.add({
        chatId,
        chatType,
        creatorOpenId: String(event?.sender_id || ""),
        creatorUnionId: String(event?.sender_union_id || ""),
        schedule: parsed.schedule,
        prompt: parsed.prompt,
      });
      await reply(`已创建定时任务 #${job.id}：${job.scheduleText}\n下次执行：${formatLocalTime(job.nextRunAt)}\n内容：${clip(job.prompt, 120)}`, "add-ok");
      return;
    }
    case "del":
    case "delete":
    case "rm": {
      const ok = cronJobs.remove(chatId, Number(arg));
      await reply(ok ? `已删除定时任务 #${Number(arg)}。` : `本聊天没有编号为 ${arg || "（空）"} 的定时任务。`, "del");
      return;
    }
    case "pause":
    case "resume": {
      const job = cronJobs.setEnabled(chatId, Number(arg), sub === "resume");
      if (!job) {
        await reply(`本聊天没有编号为 ${arg || "（空）"} 的定时任务。`, `${sub}-missing`);
        return;
      }
      await reply(
        sub === "pause"
          ? `已暂停定时任务 #${job.id}。`
          : (job.enabled ? `已恢复定时任务 #${job.id}，下次执行：${formatLocalTime(job.nextRunAt)}` : `定时任务 #${job.id} 的时间已过，无法恢复。`),
        sub,
      );
      return;
    }
    case "run": {
      const job = cronJobs.get(chatId, Number(arg));
      if (!job) {
        await reply(`本聊天没有编号为 ${arg || "（空）"} 的定时任务。`, "run-missing");
        return;
      }
      await fireNow({ ...job, scheduledAt: now() });
      return;
    }
    default:
      await sendMarkdown(chatId, CRON_HELP, "cron-help", messageId);
  }
}
````

#### B2.6 新建 `src/feishu/cards/run-card-buttons.mjs`

运行卡片底部的按钮。注意：这个文件在 `src/feishu/cards/` 目录里。

<!-- file: src/feishu/cards/run-card-buttons.mjs -->

````js
// Card JSON 2.0 buttons appended to the bottom of every run card when features.cardButtons is on.
// A click arrives as a `card.action.trigger` event whose action_value is the `value` object below.
export const RUN_BUTTON_MARKER = "codex_bridge_run";

function buttonColumn(label, type, value) {
  return {
    tag: "column",
    width: "auto",
    elements: [
      {
        tag: "button",
        text: { tag: "plain_text", content: label },
        type,
        size: "small",
        behaviors: [{ type: "callback", value }],
      },
    ],
  };
}

export function runCardButtonElements(state, config) {
  if (!config?.features?.cardButtons) return [];
  const event = state?.event || {};
  const runMessageId = String(event.message_id || "");
  const chatId = String(event.chat_id || "");
  const chatType = String(event.chat_type || "");
  if (!runMessageId || !chatId || !["p2p", "group"].includes(chatType)) return [];
  const base = { bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: runMessageId, chat_id: chatId, chat_type: chatType };
  const columns = state.terminal === "running"
    ? [buttonColumn("停止", "danger", { ...base, action: "stop" })]
    : [
      buttonColumn("继续", "primary_filled", { ...base, action: "continue" }),
      buttonColumn("新会话", "default", { ...base, action: "new" }),
    ];
  return [{ tag: "column_set", flex_mode: "none", horizontal_spacing: "8px", columns }];
}
````

#### B2.7 新建 `src/feishu/card-actions.mjs`

处理卡片按钮点击。注意：这个文件在 `src/feishu/` 目录里，不在 `cards/` 里。

<!-- file: src/feishu/card-actions.mjs -->

````js
import { RUN_BUTTON_MARKER } from "./cards/run-card-buttons.mjs";

// Each button behaves exactly as if the owner had typed `text` into the chat.
export const RUN_BUTTON_ACTIONS = Object.freeze({
  stop: Object.freeze({ text: "/stop", anchor: "⏹ 停止当前任务（来自卡片按钮）" }),
  continue: Object.freeze({ text: "继续", anchor: "▶️ 继续（来自卡片按钮）" }),
  new: Object.freeze({ text: "/new", anchor: "🆕 新会话（来自卡片按钮）" }),
});

// Returns null for anything that is not one of our run-card buttons.
export function parseRunButtonAction(event) {
  if (String(event?.action_tag || "") !== "button") return null;
  let value = event?.action_value;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || value.bridge !== RUN_BUTTON_MARKER) return null;
  const action = String(value.action || "");
  if (!Object.prototype.hasOwnProperty.call(RUN_BUTTON_ACTIONS, action)) return null;
  const runMessageId = String(value.run_message_id || "");
  const chatId = String(value.chat_id || "");
  const chatType = String(value.chat_type || "");
  if (!runMessageId || !chatId || !["p2p", "group"].includes(chatType)) return null;
  if (event?.chat_id && String(event.chat_id) !== chatId) return null;
  return {
    action,
    runMessageId,
    chatId,
    chatType,
    cardMessageId: String(event?.message_id || ""),
    operatorOpenId: String(event?.operator_id || ""),
    eventId: String(event?.event_id || ""),
  };
}

export function createCardActionHandler({
  isOwner,
  isRunActive,
  sendAnchor,
  enqueueSynthetic,
  notify,
  log = () => {},
  now = () => Date.now(),
  dedupeWindowMs = 10 * 60_000,
} = {}) {
  const recent = new Map();

  function seenRecently(key) {
    const t = now();
    for (const [k, at] of recent) {
      if (t - at > dedupeWindowMs) recent.delete(k);
    }
    if (recent.has(key)) return true;
    recent.set(key, t);
    return false;
  }

  return async function handleCardAction(event) {
    const parsed = parseRunButtonAction(event);
    if (!parsed) {
      log("INFO", "card action ignored: not a bridge run button", { eventId: event?.event_id, actionTag: event?.action_tag });
      return;
    }
    if (!(await isOwner({ openId: parsed.operatorOpenId }))) {
      log("WARN", "card action rejected: operator is not the bot owner", { eventId: parsed.eventId, operator: parsed.operatorOpenId });
      return;
    }
    if (seenRecently(`${parsed.runMessageId}:${parsed.action}`)) {
      log("INFO", "card action deduped", { eventId: parsed.eventId, action: parsed.action, runMessageId: parsed.runMessageId });
      return;
    }
    if (parsed.action === "stop" && !isRunActive(parsed.runMessageId)) {
      await notify(parsed.chatId, "这个任务已经结束，无需停止。", parsed.cardMessageId || parsed.runMessageId);
      return;
    }
    const spec = RUN_BUTTON_ACTIONS[parsed.action];
    const anchor = await sendAnchor({
      receiveIdType: "chat_id",
      receiveId: parsed.chatId,
      text: spec.anchor,
      dedupeKey: `card:${parsed.eventId || `${parsed.runMessageId}:${parsed.action}:${now()}`}`,
    });
    enqueueSynthetic({
      source: "card",
      anchor,
      chatType: parsed.chatType,
      senderOpenId: parsed.operatorOpenId,
      text: spec.text,
    });
    log("INFO", "card action dispatched", { eventId: parsed.eventId, action: parsed.action, anchorMessageId: anchor.messageId });
  };
}
````

#### B2.8 新建 `src/feishu/doc-comments.mjs`

处理文档评论 @、生成提示词、把结果回帖。

<!-- file: src/feishu/doc-comments.mjs -->

````js
import { findDeepKey } from "../utils/json.mjs";

export const DOC_COMMENT_REPLY_MAX_CHARS = 800;
const PENDING_TTL_MS = 6 * 60 * 60 * 1000;
const DEDUPE_TTL_MS = 60 * 60 * 1000;

function clip(text, max) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

// Only a human owner who explicitly @-mentions the bot may trigger a run.
export function shouldHandleDocComment(event) {
  if (!(event?.is_mentioned === true || event?.is_mentioned === "true")) return { ok: false, reason: "bot not mentioned" };
  const authorType = String(event?.from_user_type || "").toLowerCase();
  if (authorType && authorType !== "user") return { ok: false, reason: `author type is ${authorType}` };
  if (!event?.file_token || !event?.file_type || !event?.comment_id) return { ok: false, reason: "missing file_token/file_type/comment_id" };
  if (!event?.from_open_id) return { ok: false, reason: "missing from_open_id" };
  return { ok: true, reason: "" };
}

export function extractReplyText(reply, { botOpenId = "" } = {}) {
  const elements = Array.isArray(reply?.content?.elements) ? reply.content.elements : [];
  return elements.map((element) => {
    if (element?.type === "text_run") return String(element.text_run?.text || "");
    if (element?.type === "docs_link") return String(element.docs_link?.url || "");
    if (element?.type === "person") {
      const userId = String(element.person?.user_id || "");
      return userId && userId !== botOpenId ? `@${userId}` : "";
    }
    return "";
  }).join("").replace(/\s+/g, " ").trim();
}

export function pickComment(result, commentId) {
  const items = findDeepKey(result, "items");
  const list = Array.isArray(items) ? items : [];
  return list.find((item) => String(item?.comment_id || "") === String(commentId)) || null;
}

export function buildDocCommentPrompt({ fileType, fileToken, quote = "", isWhole = false, thread = [], request = "" } = {}) {
  const lines = [
    "【飞书文档评论任务】文档评论区有人 @ 了你，请处理下面的请求。",
    "",
    `文档类型：${fileType}`,
    `文档 token：${fileToken}`,
    `评论位置：${isWhole ? "全文评论（针对整篇文档）" : "划词评论（针对下面这段原文）"}`,
  ];
  if (!isWhole && quote) lines.push("", "被评论的原文：", `「${clip(quote, 2000)}」`);
  if (thread.length) {
    lines.push("", "这条评论里更早的回复（从旧到新）：");
    for (const item of thread) lines.push(`- ${item.author || "某人"}：${clip(item.text, 300)}`);
  }
  lines.push(
    "",
    "本次请求：",
    request || (isWhole
      ? "（评论里只 @ 了你，没有写具体要求。请通读整篇文档，给出最有用的简短回应。）"
      : "（评论里只 @ 了你，没有写具体要求。请根据被评论的原文给出最有用的简短回应。）"),
    "",
    "要求：",
    `1. 先写最重要的结论；你的最终回答会被自动截取前 ${DOC_COMMENT_REPLY_MAX_CHARS} 字贴回这条文档评论。`,
    "2. 不要自己调用评论接口回帖，Bridge 会自动回帖。",
    "3. 如果请求是修改文档正文，可以用你可用的飞书文档工具直接修改，并在回答里说明改了哪里。",
  );
  return lines.join("\n");
}

function plainText(markdown) {
  return String(markdown || "")
    .replace(/```[A-Za-z0-9_+-]*\n?/g, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Feishu comment text must not contain raw < or >; clip first, then escape.
export function commentReplyText(answer, { prefix = "", maxChars = DOC_COMMENT_REPLY_MAX_CHARS } = {}) {
  const body = `${prefix}${plainText(answer) || "（没有生成文字回复）"}`;
  const clipped = body.length > maxChars ? `${body.slice(0, maxChars)}…（完整回复见与机器人的私聊）` : body;
  return clipped.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function createDocCommentHandler({
  larkJsonWithData,
  isOwner,
  sendAnchor,
  enqueueSynthetic,
  notify,
  log = () => {},
  now = () => Date.now(),
} = {}) {
  const pending = new Map();
  const recent = new Map();

  function prune() {
    const t = now();
    for (const [key, value] of pending) if (t - value.createdAt > PENDING_TTL_MS) pending.delete(key);
    for (const [key, at] of recent) if (t - at > DEDUPE_TTL_MS) recent.delete(key);
  }

  async function fetchComment(fileToken, fileType, commentId) {
    const result = await larkJsonWithData(
      ["drive", "file.comments", "batch_query", "--as", "bot", "--file-token", fileToken, "--file-type", fileType, "--user-id-type", "open_id"],
      { comment_ids: [commentId] },
    );
    return pickComment(result, commentId);
  }

  async function handle(event) {
    const check = shouldHandleDocComment(event);
    if (!check.ok) {
      log("INFO", "doc comment ignored", { eventId: event?.event_id, reason: check.reason });
      return;
    }
    prune();
    const dedupeKey = `${event.file_token}:${event.comment_id}:${event.reply_id || ""}`;
    if (recent.has(dedupeKey)) {
      log("INFO", "doc comment deduped", { eventId: event.event_id, dedupeKey });
      return;
    }
    recent.set(dedupeKey, now());

    const openId = String(event.from_open_id);
    const unionId = String(event.from_union_id || "");
    if (!(await isOwner({ openId, unionId }))) {
      log("WARN", "doc comment rejected: author is not the bot owner", { eventId: event.event_id, openId });
      return;
    }

    const fileToken = String(event.file_token);
    const fileType = String(event.file_type);
    const commentId = String(event.comment_id);
    let comment = null;
    try {
      comment = await fetchComment(fileToken, fileType, commentId);
    } catch (error) {
      log("WARN", "doc comment fetch failed", { eventId: event.event_id, error: String(error?.message || error).slice(0, 500) });
    }
    if (!comment) {
      await sendAnchor({
        receiveIdType: "open_id",
        receiveId: openId,
        text: "⚠️ 收到文档评论 @，但读不到评论内容。请确认机器人已被添加为该文档的协作者（可阅读即可）。",
        dedupeKey: `doc-fail:${event.event_id || dedupeKey}`,
      }).catch(() => {});
      return;
    }

    const botOpenId = String(event.to_open_id || "");
    const replies = Array.isArray(comment.reply_list?.replies) ? comment.reply_list.replies : [];
    const trigger = replies.find((reply) => String(reply?.reply_id || "") === String(event.reply_id || "")) || replies[replies.length - 1] || null;
    const request = extractReplyText(trigger, { botOpenId });
    const thread = replies
      .filter((reply) => reply !== trigger)
      .slice(-8)
      .map((reply) => ({ author: String(reply?.user_id || ""), text: extractReplyText(reply, { botOpenId }) }))
      .filter((item) => item.text);
    const isWhole = Boolean(comment.is_whole);
    const prompt = buildDocCommentPrompt({ fileType, fileToken, quote: comment.quote, isWhole, thread, request });

    const anchor = await sendAnchor({
      receiveIdType: "open_id",
      receiveId: openId,
      text: `📝 文档评论任务：${clip(request || "（只 @ 了机器人）", 60)}`,
      dedupeKey: `doc:${event.event_id || dedupeKey}`,
    });
    pending.set(anchor.messageId, {
      fileToken,
      fileType,
      commentId,
      isWhole,
      isSolved: Boolean(comment.is_solved),
      requestPreview: clip(request, 30),
      chatId: anchor.chatId,
      createdAt: now(),
    });
    enqueueSynthetic({ source: "doc_comment", anchor, chatType: "p2p", senderOpenId: openId, senderUnionId: unionId, text: prompt });
    log("INFO", "doc comment dispatched", { eventId: event.event_id, anchorMessageId: anchor.messageId, isWhole });
  }

  // Called by the Bridge after ANY run is answered; only acts on runs started by handle().
  async function onRunAnswered({ messageId, text } = {}) {
    const key = String(messageId || "");
    const target = pending.get(key);
    if (!target) return false;
    pending.delete(key);
    try {
      if (target.isSolved) throw new Error("该评论已被解决，飞书不允许回复");
      if (target.isWhole) {
        // Feishu cannot reply to whole-document comments, so post a new whole-document comment instead.
        const body = commentReplyText(text, { prefix: target.requestPreview ? `回复「${target.requestPreview}」：\n` : "" });
        await larkJsonWithData(
          ["drive", "file.comments", "create_v2", "--as", "bot", "--params", JSON.stringify({ file_token: target.fileToken })],
          { file_type: target.fileType, reply_elements: [{ type: "text", text: body }] },
        );
      } else {
        await larkJsonWithData(
          ["drive", "file.comment.replys", "create", "--as", "bot", "--file-token", target.fileToken, "--file-type", target.fileType, "--comment-id", target.commentId],
          { content: { elements: [{ type: "text_run", text_run: { text: commentReplyText(text) } }] } },
        );
      }
      log("INFO", "doc comment answered", { messageId: key, commentId: target.commentId, isWhole: target.isWhole });
      return true;
    } catch (error) {
      const reason = String(error?.message || error).slice(0, 200);
      log("WARN", "doc comment reply failed", { messageId: key, commentId: target.commentId, error: reason });
      await notify(target.chatId, `⚠️ 结果没能回帖到文档评论（${reason}）。完整结果见上方卡片。`, key);
      return false;
    }
  }

  return { handle, onRunAnswered, pendingCount: () => pending.size };
}
````

#### B2.9 新建 `src/feishu/bot-menu.mjs`

处理机器人菜单点击。

<!-- file: src/feishu/bot-menu.mjs -->

````js
// Bot menu items (configured in the Feishu console as "推送事件") are mapped by their event_key.
// Each item behaves exactly as if the owner had typed `text` into the DM with the bot.
export const BOT_MENU_ACTIONS = Object.freeze({
  bridge_stop: Object.freeze({ text: "/stop", anchor: "⏹ 菜单：停止当前任务" }),
  bridge_new: Object.freeze({ text: "/new", anchor: "🆕 菜单：新会话" }),
  bridge_status: Object.freeze({ text: "/status", anchor: "ℹ️ 菜单：查看状态" }),
  bridge_cron_list: Object.freeze({ text: "/cron list", anchor: "⏰ 菜单：定时任务列表" }),
});

export function createBotMenuHandler({ isOwner, sendAnchor, enqueueSynthetic, log = () => {} } = {}) {
  return async function handleBotMenu(event) {
    const eventKey = String(event?.event_key || "");
    const spec = Object.prototype.hasOwnProperty.call(BOT_MENU_ACTIONS, eventKey) ? BOT_MENU_ACTIONS[eventKey] : null;
    if (!spec) {
      log("INFO", "bot menu ignored: unknown event_key", { eventId: event?.event_id, eventKey });
      return;
    }
    const openId = String(event?.operator_open_id || event?.operator_id || "");
    const unionId = String(event?.operator_union_id || "");
    if (!openId || !(await isOwner({ openId, unionId }))) {
      log("WARN", "bot menu rejected: operator is not the bot owner", { eventId: event?.event_id, openId });
      return;
    }
    const anchor = await sendAnchor({
      receiveIdType: "open_id",
      receiveId: openId,
      text: spec.anchor,
      dedupeKey: `menu:${event?.event_id || `${eventKey}:${Date.now()}`}`,
    });
    enqueueSynthetic({ source: "menu", anchor, chatType: "p2p", senderOpenId: openId, senderUnionId: unionId, text: spec.text });
    log("INFO", "bot menu dispatched", { eventId: event?.event_id, eventKey, anchorMessageId: anchor.messageId });
  };
}
````

#### B2.10 新建 `src/runtime/interaction-features.mjs`

总控制器。它导入上面 9 个文件中的 8 个，所以必须最后创建。

<!-- file: src/runtime/interaction-features.mjs -->

````js
import path from "node:path";
import { handleCronCommand as runCronCommand } from "../commands/cron-command.mjs";
import { createBotMenuHandler } from "../feishu/bot-menu.mjs";
import { createCardActionHandler } from "../feishu/card-actions.mjs";
import { createDocCommentHandler } from "../feishu/doc-comments.mjs";
import { createCronJobs, startCronScheduler } from "./cron-jobs.mjs";
import { FEATURE_EVENT_KEYS } from "./features.mjs";
import { createOwnerGuard } from "./owner-guard.mjs";
import { buildSyntheticEvent, sendAnchorMessage } from "./synthetic-events.mjs";

export { applyFeatureConfig } from "./features.mjs";

function clip(text, max) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

// One controller for all v0.10.44 interaction features. `runtime` is the main bridgeRuntime object;
// everything is read lazily from it so the controller can be created after the command router.
export function createInteractionFeatures(runtime) {
  const { CONFIG, log } = runtime;
  const features = CONFIG.features || {};

  const isOwner = createOwnerGuard({
    CONFIG,
    activeOwnerFile: runtime.activeOwnerFile,
    resolveUserUnionId: (openId) => runtime.larkClient?.resolveUserUnionId?.(openId) || "",
    log,
  });
  const sendAnchor = (options) => sendAnchorMessage(runtime.larkJsonWithData, options);
  const enqueueSynthetic = (options) => {
    const event = buildSyntheticEvent(options);
    log("INFO", "synthetic event enqueued", { source: event.synthetic_source, messageId: event.message_id, chatId: event.chat_id });
    runtime.eventDispatcher.enqueue(event);
    return event;
  };
  const notify = (chatId, text, replyToMessageId) => Promise.resolve(runtime.sendText(chatId, text, "interaction-notice", replyToMessageId))
    .catch((error) => log("WARN", "interaction notice failed", { chatId, error: String(error?.message || error).slice(0, 300) }));

  const cronJobs = createCronJobs({ file: path.join(CONFIG.stateDir, "cron-jobs.json") });
  let scheduler = null;

  async function fireCronJob(job) {
    if (!(await isOwner({ openId: job.creatorOpenId, unionId: job.creatorUnionId }))) {
      cronJobs.setEnabled(job.chatId, job.id, false);
      throw new Error("创建者已不是机器人主人，任务已暂停");
    }
    const anchor = await sendAnchor({
      receiveIdType: "chat_id",
      receiveId: job.chatId,
      text: `⏰ 定时任务 #${job.id}（${job.scheduleText}）开始执行：${clip(job.prompt, 60)}`,
      dedupeKey: `cron:${job.id}:${job.scheduledAt}`,
    });
    enqueueSynthetic({
      source: "cron",
      anchor,
      chatType: job.chatType,
      senderOpenId: job.creatorOpenId,
      senderUnionId: job.creatorUnionId,
      text: job.prompt,
    });
  }

  const handleCardAction = createCardActionHandler({
    isOwner,
    isRunActive: (runMessageId) => Boolean(runtime.activeRuns?.runs?.[runMessageId]),
    sendAnchor,
    enqueueSynthetic,
    notify,
    log,
  });
  const docComments = createDocCommentHandler({
    larkJsonWithData: (...args) => runtime.larkJsonWithData(...args),
    isOwner,
    sendAnchor,
    enqueueSynthetic,
    notify,
    log,
  });
  const handleBotMenu = createBotMenuHandler({ isOwner, sendAnchor, enqueueSynthetic, log });

  // Called by lifecycle for feature event keys only. Always returns true: these events must NEVER reach the message queue.
  function routeSideEvent(eventKey, event) {
    let task = null;
    if (eventKey === FEATURE_EVENT_KEYS.cardButtons && features.cardButtons) task = handleCardAction(event);
    else if (eventKey === FEATURE_EVENT_KEYS.docComments && features.docComments) task = docComments.handle(event);
    else if (eventKey === FEATURE_EVENT_KEYS.botMenu && features.botMenu) task = handleBotMenu(event);
    if (!task) {
      log("WARN", "side event dropped: feature disabled or unknown event key", { eventKey });
      return true;
    }
    Promise.resolve(task).catch((error) => log("ERROR", "side event handling failed", { eventKey, error: String(error?.stack || error) }));
    return true;
  }

  async function handleCronCommand(event, command) {
    if (!features.cronJobs) {
      await runtime.sendText(event.chat_id, "定时任务功能未开启（features.json 中 cronJobs 为 false）。", "cron-disabled", event.message_id);
      return;
    }
    await runCronCommand({ event, command, cronJobs, isOwner, fireNow: fireCronJob, sendText: runtime.sendText, sendMarkdown: runtime.sendMarkdown });
  }

  // Called (synchronously) by handleEvent after every successful answer.
  function onRunAnswered(info) {
    if (!features.docComments) return;
    void docComments.onRunAnswered(info).catch((error) => log("WARN", "doc comment answer hook failed", { error: String(error?.message || error) }));
  }

  function start() {
    log("INFO", "interaction features", { ...features, eventKeys: CONFIG.eventKeys });
    if (features.cronJobs && !scheduler) {
      scheduler = startCronScheduler({ cronJobs, fire: fireCronJob, isShuttingDown: () => Boolean(runtime.isShuttingDown?.()), log });
    }
  }

  function dispose() {
    scheduler?.stop();
    scheduler = null;
  }

  runtime.shutdownCallbacks?.add(dispose);
  return { features, isOwner, cronJobs, routeSideEvent, handleCronCommand, onRunAnswered, start, dispose };
}
````

#### B2.11 修改 `codex-feishu-bridge.mjs`（共 8 处）

**第 1 处：导入控制器。**

<!-- edit: codex-feishu-bridge.mjs #1 -->

查找（必须恰好出现 1 次）：

````js
import { createBridgeLifecycle } from "./src/runtime/lifecycle.mjs";
````

替换为：

````js
import { createBridgeLifecycle } from "./src/runtime/lifecycle.mjs";
import { applyFeatureConfig, createInteractionFeatures } from "./src/runtime/interaction-features.mjs";
````

**第 2 处：`CONFIG` 定义结束后立即应用功能开关。** 这一步会追加要订阅的事件 key。

<!-- edit: codex-feishu-bridge.mjs #2 -->

查找（必须恰好出现 1 次）：

````js
  desktopCodexHome: DESKTOP_CODEX_HOME_PATH,
};
````

替换为：

````js
  desktopCodexHome: DESKTOP_CODEX_HOME_PATH,
};
applyFeatureConfig(CONFIG, { dataRoot: DEFAULT_DATA_ROOT });
````

**第 3 处：合成事件跳过消息补全（`mget`）。** 合成事件自带完整字段，不需要补全。

<!-- edit: codex-feishu-bridge.mjs #3 -->

查找（必须恰好出现 1 次）：

````js
  const canSkipEnrich = !dispatchControl.wasQueued
````

替换为：

````js
  const canSkipEnrich = rawEvent?.synthetic === true || !dispatchControl.wasQueued
````

**第 4 处：新增两个转发函数。** 必须是函数声明（会被提升），供下一处的 `bridgeRuntime` 使用。

<!-- edit: codex-feishu-bridge.mjs #4 -->

查找（必须恰好出现 1 次）：

````js
function isOutOfBandCommand(command, event = null) {
````

替换为：

````js
function routeSideEvent(eventKey, event) { return bridgeRuntime.interactionFeatures?.routeSideEvent(eventKey, event) ?? false; }
function handleCronCommand(event, command) { return bridgeRuntime.interactionFeatures?.handleCronCommand(event, command); }

function isOutOfBandCommand(command, event = null) {
````

**第 5 处：把 3 个名字加进 `bridgeRuntime` 字面量的最后一行。**

- 必须用简写形式（只写名字，不写 `名字: 值`），否则接线测试识别不到。
- `activeOwnerFile` 是文件里已有的函数，不需要新建。

<!-- edit: codex-feishu-bridge.mjs #5 -->

查找（必须恰好出现 1 次）：

````js
  isOutOfBandCommand, handleOutOfBandCommand, handleEvent, cleanupClearedDownloads,
};
````

替换为：

````js
  isOutOfBandCommand, handleOutOfBandCommand, handleEvent, cleanupClearedDownloads, activeOwnerFile, routeSideEvent, handleCronCommand,
};
````

**第 6 处：创建控制器。** 必须放在 lifecycle 创建之后。

<!-- edit: codex-feishu-bridge.mjs #6 -->

查找（必须恰好出现 1 次）：

````js
const { startConsumer, shutdown } = lifecycle;
````

替换为：

````js
const { startConsumer, shutdown } = lifecycle;
bridgeRuntime.interactionFeatures = createInteractionFeatures(bridgeRuntime);
````

**第 7 处：每次运行答复完成后，通知文档评论模块回帖。**

<!-- edit: codex-feishu-bridge.mjs #7 -->

查找（必须恰好出现 1 次）：

````js
    stats.answered += 1;
````

替换为：

````js
    stats.answered += 1;
    bridgeRuntime.interactionFeatures?.onRunAnswered({ messageId, chatId, text: result.text });
````

**第 8 处：启动消息消费后，启动定时任务调度器。** 位置在文件末尾。

<!-- edit: codex-feishu-bridge.mjs #8 -->

查找（必须恰好出现 1 次）：

````js
      log("WARN", "owner union_id startup hydration failed", { error: String(error?.stack || error) });
    });
    startConsumer();
````

替换为：

````js
      log("WARN", "owner union_id startup hydration failed", { error: String(error?.stack || error) });
    });
    startConsumer();
    bridgeRuntime.interactionFeatures?.start();
````

#### B2.12 修改 `src/runtime/lifecycle.mjs`（共 3 处）

**第 1 处：导入开关工具，并新增“等待子进程退出”的辅助函数。**

<!-- edit: src/runtime/lifecycle.mjs #1 -->

查找（必须恰好出现 1 次）：

````js
import { waitForActiveChildrenShutdown } from "./process-runner.mjs";
````

替换为：

````js
import { waitForActiveChildrenShutdown } from "./process-runner.mjs";
import { isFeatureEventKey, needsGracefulStop } from "./features.mjs";

// Resolves true when the child closes, false after timeoutMs.
function waitForChildClose(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    timer.unref?.();
    child.once("close", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}
````

**第 2 处：退出时，评论订阅的 consumer 先温和关闭，最多等 4 秒。** 注意 `() =>` 变成了 `async () =>`。

<!-- edit: src/runtime/lifecycle.mjs #2 -->

查找（必须恰好出现 1 次）：

````js
    shutdownCallbacks.add(() => {
      try {
        child.stdin.end();
      } catch {}
````

替换为：

````js
    shutdownCallbacks.add(async () => {
      try {
        child.stdin.end();
      } catch {}
      if (needsGracefulStop(eventKey)) await waitForChildClose(child, 4000);
````

**第 3 处：功能事件不进消息队列。**

<!-- edit: src/runtime/lifecycle.mjs #3 -->

查找（必须恰好出现 1 次）：

````js
        eventDispatcher.enqueue(event);
````

替换为：

````js
        if (isFeatureEventKey(eventKey)) {
          if (typeof deps.routeSideEvent === "function") deps.routeSideEvent(eventKey, event);
          else log("WARN", "feature event dropped: no side-event router", { eventKey });
          return;
        }
        eventDispatcher.enqueue(event);
````

#### B2.13 修改 `src/commands/router.mjs`（共 2 处）

**第 1 处：`/cron` 在三个引擎的专用处理之前统一分发。**

<!-- edit: src/commands/router.mjs #1 -->

查找（必须恰好出现 1 次）：

````js
      const accessCtx = recordChatScope(chatId, event);
      if (CONFIG.engine === 'antigravity' && await antigravityBridge.handleCommand(event, command)) return;
````

替换为：

````js
      const accessCtx = recordChatScope(chatId, event);
      if (command.name === "/cron") {
        await deps.handleCronCommand(event, command);
        return;
      }
      if (CONFIG.engine === 'antigravity' && await antigravityBridge.handleCommand(event, command)) return;
````

**第 2 处：帮助文本加一行。**

<!-- edit: src/commands/router.mjs #2 -->

查找（必须恰好出现 1 次）：

````js
      "`/clearqueue [all]` / `/clearqueueall` — 清空当前聊天或全部等待队列",
````

替换为：

````js
      "`/clearqueue [all]` / `/clearqueueall` — 清空当前聊天或全部等待队列",
      "`/cron help` — 定时任务：例如 `/cron add 每天 09:00 <提示词>`、`/cron list`、`/cron del <编号>`",
````

#### B2.14 修改 `src/commands/parser.mjs`（共 3 处，三个引擎各一处）

<!-- edit: src/commands/parser.mjs #1 -->

查找（必须恰好出现 1 次）：

````js
  '/delete', '/del', '/rm', '/confirm', '/switch', '/rename', '/reset',
````

替换为：

````js
  '/delete', '/del', '/rm', '/confirm', '/switch', '/rename', '/reset', '/cron',
````

<!-- edit: src/commands/parser.mjs #2 -->

查找（必须恰好出现 1 次）：

````js
  '/clearqueue', '/clearqueueall', '/approve', '/deny', '/goal', '/fast', '/compact', '/delete', '/del', '/rm', '/confirm', '/steer']);
````

替换为：

````js
  '/clearqueue', '/clearqueueall', '/approve', '/deny', '/goal', '/fast', '/compact', '/delete', '/del', '/rm', '/confirm', '/steer', '/cron']);
````

<!-- edit: src/commands/parser.mjs #3 -->

查找（必须恰好出现 1 次）：

````js
  '/steer', '/fast']);
````

替换为：

````js
  '/steer', '/fast', '/cron']);
````

#### B2.15 修改 `src/feishu/cards/run-card.mjs`（共 2 处）

<!-- edit: src/feishu/cards/run-card.mjs #1 -->

查找（必须恰好出现 1 次）：

````js
} from "./primitives.mjs";
````

替换为：

````js
} from "./primitives.mjs";
import { runCardButtonElements } from "./run-card-buttons.mjs";
````

<!-- edit: src/feishu/cards/run-card.mjs #2 -->

查找（必须恰好出现 1 次）：

````js
    state.cardOverflowText = "";
    return fitCardToByteBudget({
````

替换为：

````js
    elements.push(...runCardButtonElements(state, CONFIG));
    state.cardOverflowText = "";
    return fitCardToByteBudget({
````

#### B2.16 新建 `test/v01044-interaction-foundation.test.mjs`

注意：这个测试故意使用非主事件 key `im.message.reaction.created_v1`，**不要**改成 `im.message.receive_v1`。主事件的子进程一退出，测试进程就会被直接结束，而且不输出任何结果。

<!-- file: test/v01044-interaction-foundation.test.mjs -->

````js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parseCommand } from "../src/commands/parser.mjs";
import {
  FEATURE_DEFAULTS,
  applyFeatureConfig,
  isFeatureEventKey,
  needsGracefulStop,
  resolveFeatures,
  withFeatureEventKeys,
} from "../src/runtime/features.mjs";
import { createBridgeLifecycle } from "../src/runtime/lifecycle.mjs";
import { createOwnerGuard, matchesOwner, readOwnerIdentity } from "../src/runtime/owner-guard.mjs";
import { buildSyntheticEvent, sendAnchorMessage } from "../src/runtime/synthetic-events.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

async function waitFor(predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
}

test("v0.10.44 features: defaults, file layers and env overrides", (t) => {
  const dir = tempDir(t, "cfb-features-");
  assert.deepEqual({ ...resolveFeatures({ env: {} }) }, { ...FEATURE_DEFAULTS });
  assert.equal(FEATURE_DEFAULTS.cronJobs, true);
  assert.equal(FEATURE_DEFAULTS.cardButtons, false);

  const globalFile = path.join(dir, "bridge-features.json");
  const instanceFile = path.join(dir, "features.json");
  fs.writeFileSync(globalFile, JSON.stringify({ cardButtons: true, docComments: true, unknown: true }));
  fs.writeFileSync(instanceFile, `${String.fromCharCode(0xfeff)}${JSON.stringify({ docComments: false, botMenu: "yes" })}`);
  const fromFiles = resolveFeatures({ env: {}, globalFile, instanceFile });
  assert.equal(fromFiles.cardButtons, true);
  assert.equal(fromFiles.docComments, false, "per-bot file overrides the global file");
  assert.equal(fromFiles.botMenu, false, "non-boolean values are ignored");
  assert.equal(Object.isFrozen(fromFiles), true);

  const fromEnv = resolveFeatures({ env: { CODEX_FEISHU_FEATURE_CARD_BUTTONS: "off", CODEX_FEISHU_FEATURE_CRON_JOBS: "0" }, globalFile, instanceFile });
  assert.equal(fromEnv.cardButtons, false, "env overrides files");
  assert.equal(fromEnv.cronJobs, false);

  fs.writeFileSync(instanceFile, "{not json");
  assert.equal(resolveFeatures({ env: {}, instanceFile }).cronJobs, true, "broken files fall back to defaults");
});

test("v0.10.44 features: event keys are appended once and only for enabled features", (t) => {
  assert.deepEqual(withFeatureEventKeys(["im.message.receive_v1"], FEATURE_DEFAULTS), ["im.message.receive_v1"]);
  assert.deepEqual(
    withFeatureEventKeys(["im.message.receive_v1", "card.action.trigger"], { cardButtons: true, docComments: true, botMenu: false }),
    ["im.message.receive_v1", "card.action.trigger", "drive.notice.comment_add_v1"],
  );
  const dir = tempDir(t, "cfb-features-config-");
  fs.writeFileSync(path.join(dir, "features.json"), JSON.stringify({ botMenu: true }));
  const config = { stateDir: dir, eventKeys: ["im.message.receive_v1"] };
  const features = applyFeatureConfig(config, { dataRoot: "", env: {} });
  assert.equal(config.features, features);
  assert.deepEqual(config.eventKeys, ["im.message.receive_v1", "application.bot.menu_v6"]);
  assert.equal(isFeatureEventKey("card.action.trigger"), true);
  assert.equal(isFeatureEventKey("im.message.receive_v1"), false);
  assert.equal(isFeatureEventKey("im.message.recalled_v1"), false, "recall events must keep flowing to the dispatcher");
  assert.equal(needsGracefulStop("drive.notice.comment_add_v1"), true);
  assert.equal(needsGracefulStop("card.action.trigger"), false);
});

test("v0.10.44 owner guard is read-only and mirrors the bound-owner precedence", async (t) => {
  const dir = tempDir(t, "cfb-owner-");
  const ownerFile = path.join(dir, "owner.json");

  const noOwner = createOwnerGuard({ CONFIG: {}, activeOwnerFile: () => ownerFile });
  assert.equal(await noOwner({ openId: "ou_owner" }), false);
  assert.equal(fs.existsSync(ownerFile), false, "the guard must never bind an owner");

  fs.writeFileSync(ownerFile, JSON.stringify({ primaryOwnerOpenId: "ou_owner", boundAt: "x" }));
  const byOpenId = createOwnerGuard({ CONFIG: {}, activeOwnerFile: () => ownerFile });
  assert.equal(await byOpenId({ openId: "ou_owner" }), true);
  assert.equal(await byOpenId({ openId: "ou_other" }), false);
  assert.equal(await byOpenId({}), false);

  fs.writeFileSync(ownerFile, JSON.stringify({ primaryOwnerOpenId: "ou_otherapp", primaryOwnerUnionId: "on_owner" }));
  const resolved = [];
  const byUnion = createOwnerGuard({
    CONFIG: {},
    activeOwnerFile: () => ownerFile,
    resolveUserUnionId: async (openId) => { resolved.push(openId); return openId === "ou_thisapp" ? "on_owner" : "on_someone"; },
  });
  assert.equal(await byUnion({ openId: "ou_thisapp" }), true, "union_id is resolved when the event only has open_id");
  assert.equal(await byUnion({ openId: "ou_stranger" }), false);
  assert.equal(await byUnion({ openId: "ou_x", unionId: "on_owner" }), true);
  assert.deepEqual(resolved, ["ou_thisapp", "ou_stranger"]);

  assert.deepEqual(readOwnerIdentity({ configuredOwnerOpenId: "on_cfg", ownerFile }), { openId: "", unionId: "on_cfg" });
  assert.deepEqual(readOwnerIdentity({ configuredOwnerOpenId: "ou_cfg", configuredOwnerUnionId: "on_cfg", ownerFile }), { openId: "ou_cfg", unionId: "on_cfg" });
  assert.equal(matchesOwner({ openId: "", unionId: "" }, { openId: "ou_a" }), false);
});

test("v0.10.44 synthetic events carry a real anchor and skip enrichment", async () => {
  const event = buildSyntheticEvent({
    source: "cron",
    anchor: { messageId: "om_anchor", chatId: "oc_chat" },
    chatType: "p2p",
    senderOpenId: "ou_owner",
    senderUnionId: "on_owner",
    text: "  总结今天的新闻  ",
  });
  assert.equal(event.synthetic, true);
  assert.equal(event.event_id, "synthetic_cron_om_anchor");
  assert.equal(event.message_id, "om_anchor");
  assert.equal(event.chat_id, "oc_chat");
  assert.equal(event.chat_type, "p2p");
  assert.equal(event.sender_id, "ou_owner");
  assert.equal(event.message_type, "text");
  assert.deepEqual(JSON.parse(event.content), { text: "总结今天的新闻" });
  assert.equal(parseCommand(buildSyntheticEvent({ source: "card", anchor: { messageId: "om_b", chatId: "oc_chat" }, chatType: "group", senderOpenId: "ou_owner", text: "/stop" }).content, {
    extractText: (content) => JSON.parse(content).text,
    engine: "claude",
  }).name, "/stop");

  assert.throws(() => buildSyntheticEvent({ source: "x", anchor: { messageId: "om", chatId: "oc" }, chatType: "p2p", senderOpenId: "ou", text: "a" }), /unknown synthetic source/);
  assert.throws(() => buildSyntheticEvent({ source: "card", anchor: {}, chatType: "p2p", senderOpenId: "ou", text: "a" }), /real anchor/);
  assert.throws(() => buildSyntheticEvent({ source: "card", anchor: { messageId: "om", chatId: "oc" }, chatType: "topic", senderOpenId: "ou", text: "a" }), /chat_type/);
  assert.throws(() => buildSyntheticEvent({ source: "card", anchor: { messageId: "om", chatId: "oc" }, chatType: "p2p", senderOpenId: "", text: "a" }), /open_id/);
  assert.throws(() => buildSyntheticEvent({ source: "card", anchor: { messageId: "om", chatId: "oc" }, chatType: "p2p", senderOpenId: "ou", text: " " }), /empty/);

  const calls = [];
  const anchor = await sendAnchorMessage(async (args, data) => {
    calls.push({ args, data });
    return { code: 0, data: { message_id: "om_new", chat_id: "oc_dm", msg_type: "text" } };
  }, { receiveIdType: "open_id", receiveId: "ou_owner", text: "📝 文档评论任务", dedupeKey: "doc:evt1" });
  assert.deepEqual(anchor, { messageId: "om_new", chatId: "oc_dm" });
  assert.deepEqual(calls[0].args, ["api", "POST", "/open-apis/im/v1/messages", "--as", "bot", "--params", JSON.stringify({ receive_id_type: "open_id" })]);
  assert.equal(calls[0].data.receive_id, "ou_owner");
  assert.equal(calls[0].data.msg_type, "text");
  assert.equal(JSON.parse(calls[0].data.content).text, "📝 文档评论任务");
  assert.match(calls[0].data.uuid, /^[0-9a-f]{32}$/);

  await assert.rejects(sendAnchorMessage(async () => ({ data: { chat_id: "oc_x" } }), { receiveIdType: "chat_id", receiveId: "oc_x", text: "a" }), /message_id missing/);
  await assert.rejects(sendAnchorMessage(async () => ({}), { receiveIdType: "user_id", receiveId: "u", text: "a" }), /unsupported/);
});

function writeFakeLark(dir) {
  const script = path.join(dir, "fake-lark-events.mjs");
  fs.writeFileSync(script, `
import fs from "node:fs";
import path from "node:path";
const key = process.argv[4];
const samples = {
  "im.message.reaction.created_v1": { type: "im.message.reaction.created_v1", event_id: "evt_msg", message_id: "om_user", chat_id: "oc_chat", chat_type: "p2p", sender_id: "ou_owner", message_type: "text", content: "hi" },
  "card.action.trigger": { type: "card.action.trigger", event_id: "evt_card", message_id: "om_card", chat_id: "oc_chat", operator_id: "ou_owner", action_tag: "button", action_value: "{}" },
  "drive.notice.comment_add_v1": { type: "drive.notice.comment_add_v1", event_id: "evt_doc", file_token: "doc1", file_type: "docx", comment_id: "c1", is_mentioned: true },
};
process.stderr.write("[event] ready event_key=" + key + "\\n");
process.stdout.write(JSON.stringify(samples[key]) + "\\n");
process.stdin.on("end", () => {
  setTimeout(() => {
    fs.writeFileSync(path.join(${JSON.stringify(dir)}, key + ".graceful"), "ok");
    process.exit(0);
  }, 300);
});
process.stdin.resume();
setInterval(() => {}, 1000);
`, "utf8");
  return script;
}

test("v0.10.44 lifecycle routes feature events away from the message queue and stops PreConsume keys gracefully", { timeout: 30_000 }, async (t) => {
  const dir = tempDir(t, "cfb-lifecycle-");
  const script = writeFakeLark(dir);
  const enqueued = [];
  const routed = [];
  const deps = {
    CONFIG: {
      larkCli: { command: process.execPath, argsPrefix: [script] },
      workspace: dir,
      larkProfileHome: "",
      // Not im.message.receive_v1: closing the primary consumer would call process.exit() inside the test.
      eventKeys: ["im.message.reaction.created_v1", "card.action.trigger", "drive.notice.comment_add_v1"],
    },
    log: () => {},
    rememberEvent: () => false,
    eventReplayGuard: { inspect: () => ({ stale: false }) },
    eventDispatcher: { enqueue: (event) => enqueued.push(event) },
    activeChildren: new Map(),
    shutdownCallbacks: new Set(),
    terminateProcessTree: () => {},
    releaseSingleInstanceLock: () => {},
    routeSideEvent: (eventKey, event) => { routed.push({ eventKey, eventId: event.event_id }); return true; },
  };
  const lifecycle = createBridgeLifecycle(deps);
  for (const key of deps.CONFIG.eventKeys) lifecycle.startEventConsumer(key);
  t.after(() => {
    for (const { child } of deps.activeChildren.values()) {
      try { child.kill(); } catch {}
    }
  });

  assert.equal(await waitFor(() => enqueued.length === 1 && routed.length === 2), true, `enqueued=${enqueued.length} routed=${routed.length}`);
  assert.equal(enqueued[0].event_id, "evt_msg");
  assert.deepEqual(routed.map((item) => item.eventKey).sort(), ["card.action.trigger", "drive.notice.comment_add_v1"]);

  for (const callback of deps.shutdownCallbacks) await callback();
  assert.equal(await waitFor(() => fs.existsSync(path.join(dir, "drive.notice.comment_add_v1.graceful")), 3000), true, "PreConsume key must exit via stdin EOF before any kill");
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(fs.existsSync(path.join(dir, "card.action.trigger.graceful")), false, "other keys keep the old immediate kill");
});

test("v0.10.44 wiring: main, router, parser and run card contain the exact hooks", () => {
  const main = fs.readFileSync(path.join(ROOT, "codex-feishu-bridge.mjs"), "utf8");
  assert.ok(main.split(/\r?\n/).length <= 1500, "main file must stay <= 1500 lines");
  assert.match(main, /import \{ applyFeatureConfig, createInteractionFeatures \} from "\.\/src\/runtime\/interaction-features\.mjs";/);
  assert.match(main, /\};\napplyFeatureConfig\(CONFIG, \{ dataRoot: DEFAULT_DATA_ROOT \}\);\n/);
  assert.match(main, /const canSkipEnrich = rawEvent\?\.synthetic === true \|\| !dispatchControl\.wasQueued/);
  assert.match(main, /cleanupClearedDownloads, activeOwnerFile, routeSideEvent, handleCronCommand,\n\};/);
  assert.match(main, /bridgeRuntime\.interactionFeatures = createInteractionFeatures\(bridgeRuntime\);/);
  assert.match(main, /stats\.answered \+= 1;\n\s+bridgeRuntime\.interactionFeatures\?\.onRunAnswered\(\{ messageId, chatId, text: result\.text \}\);/);
  assert.match(main, /startConsumer\(\);\n\s+bridgeRuntime\.interactionFeatures\?\.start\(\);/);

  const router = fs.readFileSync(path.join(ROOT, "src/commands/router.mjs"), "utf8");
  assert.match(router, /const accessCtx = recordChatScope\(chatId, event\);\n\s+if \(command\.name === "\/cron"\) \{\n\s+await deps\.handleCronCommand\(event, command\);\n\s+return;\n\s+\}\n\s+if \(CONFIG\.engine === 'antigravity'/);

  const runCard = fs.readFileSync(path.join(ROOT, "src/feishu/cards/run-card.mjs"), "utf8");
  assert.match(runCard, /elements\.push\(\.\.\.runCardButtonElements\(state, CONFIG\)\);\n\s+state\.cardOverflowText = "";/);

  for (const engine of ["codex", "claude", "antigravity"]) {
    assert.deepEqual(parseCommand("/cron add 每天 09:00 早报", { engine }), { name: "/cron", rest: "add 每天 09:00 早报", text: "/cron add 每天 09:00 早报" });
  }
});
````

#### B2.17 新建 `test/v01044-cron-jobs.test.mjs`

<!-- file: test/v01044-cron-jobs.test.mjs -->

````js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CRON_HELP, handleCronCommand } from "../src/commands/cron-command.mjs";
import {
  CRON_LIMITS,
  createCronJobs,
  nextRunAfter,
  parseCronAdd,
  startCronScheduler,
} from "../src/runtime/cron-jobs.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";

const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

function nextWeekday(fromMs, weekday) {
  const d = new Date(fromMs);
  for (let i = 0; i < 8; i += 1) {
    const c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    if (c.getDay() === weekday) return c;
  }
  throw new Error("unreachable");
}

test("v0.10.44 cron: parseCronAdd accepts the documented formats", () => {
  const now = at(2026, 12, 10, 10, 0);
  assert.deepEqual(parseCronAdd("每天 09:00 总结 AI 新闻", now), {
    schedule: { kind: "daily", hour: 9, minute: 0 },
    scheduleText: "每天 09:00",
    prompt: "总结 AI 新闻",
  });
  assert.deepEqual(parseCronAdd("每日9：05 早报", now).schedule, { kind: "daily", hour: 9, minute: 5 });
  assert.deepEqual(parseCronAdd("工作日 18:30 写日报", now).schedule, { kind: "weekdays", hour: 18, minute: 30 });
  assert.deepEqual(parseCronAdd("每周一 09:00 周报", now).schedule, { kind: "weekly", weekday: 1, hour: 9, minute: 0 });
  assert.equal(parseCronAdd("每周日 10:00 复盘", now).schedule.weekday, 0);
  assert.equal(parseCronAdd("每周7 10:00 复盘", now).schedule.weekday, 0);
  assert.equal(parseCronAdd("每周一 09:00 周报", now).scheduleText, "每周一 09:00");
  assert.deepEqual(parseCronAdd("每30分钟 检查部署", now).schedule, { kind: "interval", minutes: 30 });
  assert.deepEqual(parseCronAdd("每小时 看邮件", now).schedule, { kind: "interval", minutes: 60 });
  assert.equal(parseCronAdd("每2小时 看邮件", now).scheduleText, "每 2 小时");
  assert.deepEqual(parseCronAdd("明天 08:30 提醒我开会", now).schedule, { kind: "once", at: at(2026, 12, 11, 8, 30) });
  assert.deepEqual(parseCronAdd("2026-12-31 20:00 跨年总结", now).schedule, { kind: "once", at: at(2026, 12, 31, 20, 0) });
  assert.equal(parseCronAdd("2026/12/31 20:00 跨年总结", now).schedule.kind, "once");
  assert.equal(parseCronAdd("每天 09:00   多行\n提示词", now).prompt, "多行\n提示词");
});

test("v0.10.44 cron: parseCronAdd rejects invalid input with a Chinese reason", () => {
  const now = at(2026, 12, 10, 10, 0);
  assert.match(parseCronAdd("每5分钟 太频繁", now).error, /最短 10 分钟/);
  assert.match(parseCronAdd("今天 08:00 已经过了", now).error, /已经过去/);
  assert.match(parseCronAdd("2026-02-30 10:00 不存在的日期", now).error, /日期无效/);
  assert.match(parseCronAdd("每天 25:00 错误时间", now).error, /时间无效/);
  assert.match(parseCronAdd("每天 09:00", now).error, /无法识别/);
  assert.match(parseCronAdd("随便写写", now).error, /无法识别/);
  assert.match(parseCronAdd("", now).error, /缺少/);
  assert.match(parseCronAdd(`每天 09:00 ${"长".repeat(CRON_LIMITS.maxPromptChars + 1)}`, now).error, /过长/);
});

test("v0.10.44 cron: nextRunAfter follows local calendar rules", () => {
  const morning = at(2026, 12, 10, 8, 0);
  assert.equal(nextRunAfter({ kind: "daily", hour: 9, minute: 0 }, morning), at(2026, 12, 10, 9, 0));
  assert.equal(nextRunAfter({ kind: "daily", hour: 9, minute: 0 }, at(2026, 12, 10, 9, 0)), at(2026, 12, 11, 9, 0), "strictly after");
  const friday = nextWeekday(morning, 5);
  const fridayNoon = new Date(friday.getFullYear(), friday.getMonth(), friday.getDate(), 12, 0).getTime();
  const monday = nextWeekday(fridayNoon, 1);
  assert.equal(nextRunAfter({ kind: "weekdays", hour: 9, minute: 0 }, fridayNoon), new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 9, 0).getTime());
  assert.equal(new Date(nextRunAfter({ kind: "weekly", weekday: 3, hour: 7, minute: 15 }, morning)).getDay(), 3);
  assert.equal(nextRunAfter({ kind: "interval", minutes: 30 }, morning), morning + 30 * 60_000);
  assert.equal(nextRunAfter({ kind: "once", at: morning }, morning), null);
  assert.equal(nextRunAfter({ kind: "bogus" }, morning), null);
});

test("v0.10.44 cron: store add/list/remove/pause/resume and limits", (t) => {
  const dir = tempDir(t, "cfb-cron-store-");
  let now = at(2026, 12, 10, 8, 0);
  const jobs = createCronJobs({ file: path.join(dir, "cron-jobs.json"), now: () => now });
  const base = { chatId: "oc_a", chatType: "p2p", creatorOpenId: "ou_owner", creatorUnionId: "on_owner" };
  const job = jobs.add({ ...base, schedule: { kind: "daily", hour: 9, minute: 0 }, prompt: "早报" });
  assert.equal(job.id, 1);
  assert.equal(job.nextRunAt, at(2026, 12, 10, 9, 0));
  assert.equal(job.scheduleText, "每天 09:00");
  assert.equal(jobs.list("oc_a").length, 1);
  assert.equal(jobs.list("oc_b").length, 0);
  assert.equal(jobs.get("oc_a", 1).prompt, "早报");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "cron-jobs.json"), "utf8")).nextId, 2);

  assert.equal(jobs.remove("oc_b", 1), false, "cannot delete another chat's job");
  assert.equal(jobs.setEnabled("oc_a", 1, false).enabled, false);
  now = at(2026, 12, 10, 10, 0);
  const resumed = jobs.setEnabled("oc_a", 1, true);
  assert.equal(resumed.enabled, true);
  assert.equal(resumed.nextRunAt, at(2026, 12, 11, 9, 0), "resume recomputes from now");
  assert.equal(jobs.remove("oc_a", 1), true);
  assert.equal(jobs.list().length, 0);

  for (let i = 0; i < CRON_LIMITS.maxJobs; i += 1) jobs.add({ ...base, schedule: { kind: "interval", minutes: 60 }, prompt: `p${i}` });
  assert.throws(() => jobs.add({ ...base, schedule: { kind: "interval", minutes: 60 }, prompt: "too many" }), /上限/);
  assert.equal(jobs.list()[0].id, 2, "ids are never reused");
});

test("v0.10.44 cron: takeDue claims due jobs once, skips stale ones and finishes one-shot jobs", (t) => {
  const dir = tempDir(t, "cfb-cron-due-");
  let now = at(2026, 12, 10, 8, 0);
  const jobs = createCronJobs({ file: path.join(dir, "cron-jobs.json"), now: () => now });
  const base = { chatId: "oc_a", chatType: "p2p", creatorOpenId: "ou_owner" };
  jobs.add({ ...base, schedule: { kind: "daily", hour: 9, minute: 0 }, prompt: "daily" });
  jobs.add({ ...base, schedule: { kind: "once", at: at(2026, 12, 10, 9, 30) }, prompt: "once" });

  now = at(2026, 12, 10, 9, 0, 0) + 5_000;
  const first = jobs.takeDue();
  assert.deepEqual(first.map((job) => job.prompt), ["daily"]);
  assert.equal(first[0].scheduledAt, at(2026, 12, 10, 9, 0));
  assert.equal(jobs.takeDue().length, 0, "the same occurrence is never returned twice");
  assert.equal(jobs.get("oc_a", 1).nextRunAt, at(2026, 12, 11, 9, 0));
  assert.equal(jobs.get("oc_a", 1).runCount, 1);

  now = at(2026, 12, 10, 9, 31);
  assert.deepEqual(jobs.takeDue().map((job) => job.prompt), ["once"]);
  assert.equal(jobs.get("oc_a", 2).enabled, false);
  assert.equal(jobs.get("oc_a", 2).nextRunAt, 0);

  now = at(2026, 12, 11, 9, 0) + 7 * 60 * 60 * 1000;
  assert.equal(jobs.takeDue().length, 0, "an occurrence older than 6 hours is skipped");
  assert.match(jobs.get("oc_a", 1).lastStatus, /^missed /);
  assert.equal(jobs.get("oc_a", 1).nextRunAt, at(2026, 12, 12, 9, 0));
});

test("v0.10.44 cron: at most maxFiresPerTick jobs fire per tick", (t) => {
  const dir = tempDir(t, "cfb-cron-burst-");
  let now = at(2026, 12, 10, 8, 0);
  const jobs = createCronJobs({ file: path.join(dir, "cron-jobs.json"), now: () => now });
  for (let i = 0; i < 5; i += 1) jobs.add({ chatId: "oc_a", chatType: "p2p", creatorOpenId: "ou", schedule: { kind: "daily", hour: 9, minute: 0 }, prompt: `p${i}` });
  now = at(2026, 12, 10, 9, 1);
  assert.equal(jobs.takeDue().length, CRON_LIMITS.maxFiresPerTick);
  assert.equal(jobs.takeDue().length, 5 - CRON_LIMITS.maxFiresPerTick);
});

test("v0.10.44 cron: scheduler tick fires due jobs and records failures", async () => {
  const claimed = [{ id: 1, chatId: "oc_a", prompt: "ok" }, { id: 2, chatId: "oc_a", prompt: "boom" }];
  const results = [];
  const scheduler = startCronScheduler({
    cronJobs: { takeDue: () => claimed.splice(0), markResult: (id, status) => results.push([id, status]) },
    fire: async (job) => { if (job.prompt === "boom") throw new Error("anchor failed"); },
    tickMs: 60_000,
  });
  try {
    assert.equal(await scheduler.tick(), 1);
    assert.deepEqual(results, [[1, "fired"], [2, "failed: anchor failed"]]);
    assert.equal(await scheduler.tick(), 0);
  } finally {
    scheduler.stop();
  }
});

function cronHarness(t, { owner = true } = {}) {
  const dir = tempDir(t, "cfb-cron-cmd-");
  const texts = [];
  const markdowns = [];
  const fired = [];
  const cronJobs = createCronJobs({ file: path.join(dir, "cron-jobs.json") });
  const run = (rest, extra = {}) => handleCronCommand({
    event: { chat_id: "oc_a", chat_type: "p2p", message_id: "om_cmd", sender_id: "ou_owner", sender_union_id: "on_owner", ...extra },
    command: { name: "/cron", rest, text: `/cron ${rest}` },
    cronJobs,
    isOwner: async () => owner,
    fireNow: async (job) => { fired.push(job); },
    sendText: async (_chatId, text) => { texts.push(text); },
    sendMarkdown: async (_chatId, markdown) => { markdowns.push(markdown); },
  });
  return { cronJobs, texts, markdowns, fired, run };
}

test("v0.10.44 /cron command: owner-only, add/list/pause/resume/run/del", async (t) => {
  const denied = cronHarness(t, { owner: false });
  await denied.run("list");
  assert.match(denied.texts.at(-1), /只有机器人主人/);

  const h = cronHarness(t);
  await h.run("");
  assert.match(h.markdowns.at(-1), /还没有定时任务/);
  await h.run("add 每天 09:00 总结昨天的 AI 新闻");
  assert.match(h.texts.at(-1), /已创建定时任务 #1：每天 09:00/);
  assert.equal(h.cronJobs.get("oc_a", 1).creatorUnionId, "on_owner");
  await h.run("add 每天 9点 不支持的写法");
  assert.match(h.texts.at(-1), /没有创建：无法识别时间格式/);
  await h.run("list");
  assert.match(h.markdowns.at(-1), /\*\*#1\*\* 每天 09:00/);
  await h.run("pause 1");
  assert.match(h.texts.at(-1), /已暂停定时任务 #1/);
  await h.run("resume 1");
  assert.match(h.texts.at(-1), /已恢复定时任务 #1/);
  await h.run("run 1");
  assert.equal(h.fired.length, 1);
  assert.equal(h.fired[0].prompt, "总结昨天的 AI 新闻");
  assert.ok(h.fired[0].scheduledAt > 0);
  await h.run("del 9");
  assert.match(h.texts.at(-1), /没有编号为 9/);
  await h.run("del 1");
  assert.match(h.texts.at(-1), /已删除定时任务 #1/);
  await h.run("help");
  assert.equal(h.markdowns.at(-1), CRON_HELP);
  await h.run("whatever");
  assert.equal(h.markdowns.at(-1), CRON_HELP);
});

function fakeRuntime(t, { features = { cronJobs: true, cardButtons: true, docComments: true, botMenu: true }, ownerOpenId = "ou_owner" } = {}) {
  const dir = tempDir(t, "cfb-runtime-");
  const lark = [];
  const enqueued = [];
  const texts = [];
  const runtime = {
    CONFIG: { features, stateDir: dir, eventKeys: ["im.message.receive_v1"], ownerOpenId, ownerUnionId: "" },
    log: () => {},
    activeOwnerFile: () => path.join(dir, "owner.json"),
    larkClient: { resolveUserUnionId: async () => "" },
    larkJsonWithData: async (args, data) => {
      lark.push({ args, data });
      if (args.includes("/open-apis/im/v1/messages")) {
        return { code: 0, data: { message_id: `om_anchor_${lark.length}`, chat_id: data.receive_id.startsWith("oc_") ? data.receive_id : "oc_dm" } };
      }
      return { code: 0, data: {} };
    },
    sendText: async (chatId, text) => { texts.push({ chatId, text }); },
    sendMarkdown: async (chatId, text) => { texts.push({ chatId, text }); },
    eventDispatcher: { enqueue: (event) => enqueued.push(event) },
    activeRuns: { runs: {} },
    shutdownCallbacks: new Set(),
    isShuttingDown: () => false,
  };
  const controller = createInteractionFeatures(runtime);
  t.after(() => controller.dispose());
  return { runtime, controller, lark, enqueued, texts };
}

test("v0.10.44 controller: /cron run sends an anchor and enqueues a synthetic owner message", async (t) => {
  const { controller, lark, enqueued, texts } = fakeRuntime(t);
  const event = { chat_id: "oc_a", chat_type: "group", message_id: "om_cmd", sender_id: "ou_owner" };
  await controller.handleCronCommand(event, { name: "/cron", rest: "add 每2小时 检查 CI", text: "" });
  assert.match(texts.at(-1).text, /已创建定时任务 #1/);
  await controller.handleCronCommand(event, { name: "/cron", rest: "run 1", text: "" });
  assert.equal(lark.length, 1);
  assert.equal(lark[0].data.receive_id, "oc_a");
  assert.match(JSON.parse(lark[0].data.content).text, /^⏰ 定时任务 #1（每 2 小时）开始执行：检查 CI/);
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].synthetic_source, "cron");
  assert.equal(enqueued[0].chat_type, "group");
  assert.equal(enqueued[0].sender_id, "ou_owner");
  assert.equal(enqueued[0].message_id, "om_anchor_1");
  assert.deepEqual(JSON.parse(enqueued[0].content), { text: "检查 CI" });
});

test("v0.10.44 controller: disabled cron feature answers instead of silently ignoring", async (t) => {
  const { controller, texts } = fakeRuntime(t, { features: { cronJobs: false } });
  await controller.handleCronCommand({ chat_id: "oc_a", message_id: "om" }, { name: "/cron", rest: "list" });
  assert.match(texts.at(-1).text, /定时任务功能未开启/);
});
````

#### B2.18 新建 `test/v01044-card-buttons.test.mjs`

<!-- file: test/v01044-card-buttons.test.mjs -->

````js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { BOT_MENU_ACTIONS } from "../src/feishu/bot-menu.mjs";
import { RUN_BUTTON_ACTIONS, createCardActionHandler, parseRunButtonAction } from "../src/feishu/card-actions.mjs";
import { RUN_BUTTON_MARKER, runCardButtonElements } from "../src/feishu/cards/run-card-buttons.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";

const ON = { features: { cardButtons: true } };
const runState = (terminal, event = { message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p" }) => ({ terminal, event });

function buttonsOf(elements) {
  return elements.flatMap((set) => set.columns.flatMap((column) => column.elements));
}

test("v0.10.44 run card buttons: off by default, stop while running, continue/new when finished", () => {
  assert.deepEqual(runCardButtonElements(runState("running"), {}), []);
  assert.deepEqual(runCardButtonElements(runState("running"), { features: { cardButtons: false } }), []);
  assert.deepEqual(runCardButtonElements(runState("running", { message_id: "om_run", chat_id: "oc_chat" }), ON), [], "unknown chat type renders nothing");

  const running = runCardButtonElements(runState("running"), ON);
  assert.equal(running.length, 1);
  assert.equal(running[0].tag, "column_set");
  const [stop] = buttonsOf(running);
  assert.equal(stop.tag, "button");
  assert.equal(stop.text.content, "停止");
  assert.equal(stop.type, "danger");
  assert.deepEqual(stop.behaviors, [{
    type: "callback",
    value: { bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p", action: "stop" },
  }]);

  for (const terminal of ["done", "error", "interrupted"]) {
    const labels = buttonsOf(runCardButtonElements(runState(terminal), ON)).map((button) => `${button.text.content}:${button.behaviors[0].value.action}`);
    assert.deepEqual(labels, ["继续:continue", "新会话:new"]);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(runCardButtonElements(runState("done"), ON))) < 1200, "buttons stay small inside the 28 KB card budget");
});

test("v0.10.44 card actions: only our buttons are parsed", () => {
  const value = { bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p", action: "stop" };
  const event = { event_id: "evt1", action_tag: "button", action_value: JSON.stringify(value), chat_id: "oc_chat", message_id: "om_card", operator_id: "ou_owner" };
  assert.deepEqual(parseRunButtonAction(event), {
    action: "stop", runMessageId: "om_run", chatId: "oc_chat", chatType: "p2p", cardMessageId: "om_card", operatorOpenId: "ou_owner", eventId: "evt1",
  });
  assert.equal(parseRunButtonAction({ ...event, action_value: value }).action, "stop", "object values are accepted too");
  assert.equal(parseRunButtonAction({ ...event, action_tag: "select_static" }), null);
  assert.equal(parseRunButtonAction({ ...event, action_value: "{broken" }), null);
  assert.equal(parseRunButtonAction({ ...event, action_value: JSON.stringify({ ...value, bridge: "other" }) }), null);
  assert.equal(parseRunButtonAction({ ...event, action_value: JSON.stringify({ ...value, action: "rm -rf" }) }), null);
  assert.equal(parseRunButtonAction({ ...event, chat_id: "oc_other" }), null, "a value copied into another chat is rejected");
  assert.deepEqual(Object.keys(RUN_BUTTON_ACTIONS).sort(), ["continue", "new", "stop"]);
});

function handlerHarness({ owner = true, active = true } = {}) {
  const anchors = [];
  const synthetic = [];
  const notices = [];
  let clock = 1_000_000;
  const handle = createCardActionHandler({
    isOwner: async () => owner,
    isRunActive: () => active,
    sendAnchor: async (options) => { anchors.push(options); return { messageId: `om_anchor_${anchors.length}`, chatId: options.receiveId }; },
    enqueueSynthetic: (options) => synthetic.push(options),
    notify: async (chatId, text, replyTo) => notices.push({ chatId, text, replyTo }),
    now: () => clock,
  });
  const click = (action, extra = {}) => handle({
    event_id: `evt_${action}_${anchors.length}_${notices.length}_${synthetic.length}`,
    action_tag: "button",
    action_value: JSON.stringify({ bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_run", chat_id: "oc_chat", chat_type: "group", action }),
    chat_id: "oc_chat",
    message_id: "om_card",
    operator_id: "ou_owner",
    ...extra,
  });
  return { anchors, synthetic, notices, click, advance: (ms) => { clock += ms; } };
}

test("v0.10.44 card actions: buttons behave like the owner typing the command", async () => {
  const h = handlerHarness();
  await h.click("stop");
  assert.equal(h.anchors[0].receiveIdType, "chat_id");
  assert.equal(h.anchors[0].receiveId, "oc_chat");
  assert.match(h.anchors[0].text, /停止/);
  assert.deepEqual(h.synthetic[0], { source: "card", anchor: { messageId: "om_anchor_1", chatId: "oc_chat" }, chatType: "group", senderOpenId: "ou_owner", text: "/stop" });

  await h.click("continue");
  await h.click("new");
  assert.deepEqual(h.synthetic.map((item) => item.text), ["/stop", "继续", "/new"]);

  await h.click("continue");
  assert.equal(h.synthetic.length, 3, "a second click within 10 minutes is ignored");
  h.advance(11 * 60_000);
  await h.click("continue");
  assert.equal(h.synthetic.length, 4);
});

test("v0.10.44 card actions: non-owner clicks and stale stop buttons never start work", async () => {
  const stranger = handlerHarness({ owner: false });
  await stranger.click("stop");
  assert.equal(stranger.anchors.length + stranger.synthetic.length + stranger.notices.length, 0);

  const stale = handlerHarness({ active: false });
  await stale.click("stop");
  assert.equal(stale.synthetic.length, 0, "stop on a finished run must not stop the next run");
  assert.deepEqual(stale.notices, [{ chatId: "oc_chat", text: "这个任务已经结束，无需停止。", replyTo: "om_card" }]);
  await stale.click("continue");
  assert.equal(stale.synthetic.length, 1, "continue does not require an active run");
});

function fakeRuntime(t, features) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-card-runtime-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lark = [];
  const enqueued = [];
  const texts = [];
  const runtime = {
    CONFIG: { features, stateDir: dir, eventKeys: [], ownerOpenId: "ou_owner" },
    log: () => {},
    activeOwnerFile: () => path.join(dir, "owner.json"),
    larkClient: { resolveUserUnionId: async () => "" },
    larkJsonWithData: async (args, data) => {
      lark.push({ args, data });
      return { code: 0, data: { message_id: `om_anchor_${lark.length}`, chat_id: data.receive_id.startsWith("oc_") ? data.receive_id : "oc_dm" } };
    },
    sendText: async (chatId, text, suffix, replyTo) => { texts.push({ chatId, text, replyTo }); },
    sendMarkdown: async () => {},
    eventDispatcher: { enqueue: (event) => enqueued.push(event) },
    activeRuns: { runs: { om_run: { messageId: "om_run" } } },
    shutdownCallbacks: new Set(),
  };
  const controller = createInteractionFeatures(runtime);
  t.after(() => controller.dispose());
  return { controller, lark, enqueued, texts, runtime };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("v0.10.44 controller: card.action.trigger is routed end-to-end and never queued as a message", async (t) => {
  const { controller, lark, enqueued } = fakeRuntime(t, { cardButtons: true });
  const value = { bridge: RUN_BUTTON_MARKER, v: 1, run_message_id: "om_run", chat_id: "oc_chat", chat_type: "p2p", action: "stop" };
  assert.equal(controller.routeSideEvent("card.action.trigger", {
    event_id: "evt_card", action_tag: "button", action_value: JSON.stringify(value), chat_id: "oc_chat", message_id: "om_card", operator_id: "ou_owner",
  }), true);
  await settle();
  assert.equal(lark.length, 1);
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].synthetic, true);
  assert.equal(enqueued[0].event_id, "synthetic_card_om_anchor_1");
  assert.deepEqual(JSON.parse(enqueued[0].content), { text: "/stop" });

  const off = fakeRuntime(t, { cardButtons: false });
  assert.equal(off.controller.routeSideEvent("card.action.trigger", { event_id: "x" }), true, "disabled features still swallow the event");
  await settle();
  assert.equal(off.lark.length + off.enqueued.length, 0);
});

test("v0.10.44 controller: bot menu clicks run the mapped command in the owner's DM", async (t) => {
  const { controller, lark, enqueued } = fakeRuntime(t, { botMenu: true });
  controller.routeSideEvent("application.bot.menu_v6", { event_id: "evt_menu", event_key: "bridge_status", operator_open_id: "ou_owner", operator_union_id: "" });
  await settle();
  assert.equal(lark[0].data.receive_id, "ou_owner");
  assert.deepEqual(JSON.parse(lark[0].args[6]), { receive_id_type: "open_id" });
  assert.equal(enqueued[0].synthetic_source, "menu");
  assert.equal(enqueued[0].chat_type, "p2p");
  assert.equal(enqueued[0].chat_id, "oc_dm");
  assert.deepEqual(JSON.parse(enqueued[0].content), { text: "/status" });

  controller.routeSideEvent("application.bot.menu_v6", { event_id: "evt_menu2", event_key: "unknown_key", operator_open_id: "ou_owner" });
  controller.routeSideEvent("application.bot.menu_v6", { event_id: "evt_menu3", event_key: "bridge_stop", operator_open_id: "ou_stranger" });
  await settle();
  assert.equal(enqueued.length, 1);
  assert.deepEqual(Object.keys(BOT_MENU_ACTIONS).sort(), ["bridge_cron_list", "bridge_new", "bridge_status", "bridge_stop"]);
});
````

#### B2.19 新建 `test/v01044-doc-comments.test.mjs`

<!-- file: test/v01044-doc-comments.test.mjs -->

````js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DOC_COMMENT_REPLY_MAX_CHARS,
  buildDocCommentPrompt,
  commentReplyText,
  createDocCommentHandler,
  extractReplyText,
  pickComment,
  shouldHandleDocComment,
} from "../src/feishu/doc-comments.mjs";
import { createInteractionFeatures } from "../src/runtime/interaction-features.mjs";

const EVENT = Object.freeze({
  type: "drive.notice.comment_add_v1",
  event_id: "evt_doc_1",
  file_token: "doxTOKEN",
  file_type: "docx",
  comment_id: "c_1",
  reply_id: "r_2",
  notice_type: "add_reply",
  is_mentioned: true,
  from_open_id: "ou_owner",
  from_union_id: "on_owner",
  from_user_type: "user",
  to_open_id: "ou_bot",
});

const text = (value) => ({ type: "text_run", text_run: { text: value } });
const person = (userId) => ({ type: "person", person: { user_id: userId } });

function batchQueryResult({ isWhole = false, isSolved = false } = {}) {
  return {
    code: 0,
    data: {
      items: [{
        comment_id: "c_1",
        is_whole: isWhole,
        is_solved: isSolved,
        quote: isWhole ? "" : "第三季度营收同比增长 12%，主要来自海外市场。",
        reply_list: {
          replies: [
            { reply_id: "r_1", user_id: "ou_colleague", content: { elements: [text("这段数据对吗？")] } },
            { reply_id: "r_2", user_id: "ou_owner", content: { elements: [person("ou_bot"), text(" 帮我核对并改写得更简洁 "), person("ou_colleague")] } },
          ],
        },
      }],
    },
  };
}

test("v0.10.44 doc comments: only an explicit human @mention is handled", () => {
  assert.deepEqual(shouldHandleDocComment(EVENT), { ok: true, reason: "" });
  assert.equal(shouldHandleDocComment({ ...EVENT, is_mentioned: "true" }).ok, true);
  assert.equal(shouldHandleDocComment({ ...EVENT, is_mentioned: false }).ok, false);
  assert.equal(shouldHandleDocComment({ ...EVENT, from_user_type: "bot" }).ok, false, "bot replies can never loop back");
  assert.equal(shouldHandleDocComment({ ...EVENT, comment_id: "" }).ok, false);
  assert.equal(shouldHandleDocComment({ ...EVENT, from_open_id: "" }).ok, false);
});

test("v0.10.44 doc comments: text extraction, comment lookup, prompt and reply formatting", () => {
  const reply = batchQueryResult().data.items[0].reply_list.replies[1];
  assert.equal(extractReplyText(reply, { botOpenId: "ou_bot" }), "帮我核对并改写得更简洁 @ou_colleague");
  assert.equal(extractReplyText({ content: { elements: [{ type: "docs_link", docs_link: { url: "https://x.feishu.cn/docx/a" } }] } }), "https://x.feishu.cn/docx/a");
  assert.equal(extractReplyText(null), "");
  assert.equal(pickComment(batchQueryResult(), "c_1").quote.startsWith("第三季度"), true);
  assert.equal(pickComment(batchQueryResult(), "c_404"), null);

  const local = buildDocCommentPrompt({ fileType: "docx", fileToken: "doxTOKEN", quote: "原文片段", isWhole: false, thread: [{ author: "ou_a", text: "早先的回复" }], request: "改简洁" });
  assert.match(local, /文档 token：doxTOKEN/);
  assert.match(local, /划词评论/);
  assert.match(local, /「原文片段」/);
  assert.match(local, /- ou_a：早先的回复/);
  assert.match(local, /本次请求：\n改简洁/);
  assert.match(local, /不要自己调用评论接口回帖/);
  const whole = buildDocCommentPrompt({ fileType: "docx", fileToken: "t", quote: "ignored", isWhole: true, request: "" });
  assert.match(whole, /全文评论/);
  assert.doesNotMatch(whole, /被评论的原文/);
  assert.match(whole, /只 @ 了你，没有写具体要求。请通读整篇文档/);

  assert.equal(commentReplyText("**结论**：a < b > c"), "结论：a &lt; b &gt; c");
  assert.equal(commentReplyText(""), "（没有生成文字回复）");
  const long = commentReplyText("字".repeat(DOC_COMMENT_REPLY_MAX_CHARS + 50));
  assert.ok(long.endsWith("…（完整回复见与机器人的私聊）"));
  assert.equal(long.length, DOC_COMMENT_REPLY_MAX_CHARS + "…（完整回复见与机器人的私聊）".length);
  assert.equal(commentReplyText("答案", { prefix: "回复「问题」：\n" }), "回复「问题」：\n答案");
});

function harness({ owner = true, comment = batchQueryResult(), failReply = false } = {}) {
  const lark = [];
  const anchors = [];
  const synthetic = [];
  const notices = [];
  const handler = createDocCommentHandler({
    larkJsonWithData: async (args, data) => {
      lark.push({ args, data });
      if (args[1] === "file.comments" && args[2] === "batch_query") return comment;
      if (failReply) throw new Error("lark-cli failed (1): permission denied");
      return { code: 0, data: {} };
    },
    isOwner: async () => owner,
    sendAnchor: async (options) => { anchors.push(options); return { messageId: `om_anchor_${anchors.length}`, chatId: "oc_dm" }; },
    enqueueSynthetic: (options) => synthetic.push(options),
    notify: async (chatId, message, replyTo) => notices.push({ chatId, message, replyTo }),
  });
  return { handler, lark, anchors, synthetic, notices };
}

test("v0.10.44 doc comments: owner mention starts one run in the owner's DM", async () => {
  const h = harness();
  await h.handler.handle(EVENT);
  assert.deepEqual(h.lark[0].args, ["drive", "file.comments", "batch_query", "--as", "bot", "--file-token", "doxTOKEN", "--file-type", "docx", "--user-id-type", "open_id"]);
  assert.deepEqual(h.lark[0].data, { comment_ids: ["c_1"] });
  assert.equal(h.anchors[0].receiveIdType, "open_id");
  assert.equal(h.anchors[0].receiveId, "ou_owner");
  assert.match(h.anchors[0].text, /^📝 文档评论任务：帮我核对并改写得更简洁/);
  assert.equal(h.synthetic.length, 1);
  assert.equal(h.synthetic[0].source, "doc_comment");
  assert.equal(h.synthetic[0].chatType, "p2p");
  assert.equal(h.synthetic[0].senderOpenId, "ou_owner");
  assert.match(h.synthetic[0].text, /「第三季度营收同比增长 12%，主要来自海外市场。」/);
  assert.match(h.synthetic[0].text, /- ou_colleague：这段数据对吗？/);
  assert.match(h.synthetic[0].text, /本次请求：\n帮我核对并改写得更简洁 @ou_colleague/);
  assert.equal(h.handler.pendingCount(), 1);

  await h.handler.handle({ ...EVENT, event_id: "evt_doc_dup" });
  assert.equal(h.synthetic.length, 1, "the same comment reply is handled once");
});

test("v0.10.44 doc comments: strangers and unreadable comments never start a run", async () => {
  const stranger = harness({ owner: false });
  await stranger.handler.handle(EVENT);
  assert.equal(stranger.lark.length + stranger.anchors.length + stranger.synthetic.length, 0);

  const unreadable = harness({ comment: { code: 0, data: { items: [] } } });
  await unreadable.handler.handle(EVENT);
  assert.equal(unreadable.synthetic.length, 0);
  assert.match(unreadable.anchors[0].text, /读不到评论内容/);
});

test("v0.10.44 doc comments: the answer is posted back exactly once", async () => {
  const local = harness();
  await local.handler.handle(EVENT);
  assert.equal(await local.handler.onRunAnswered({ messageId: "om_other", text: "x" }), false, "other runs are ignored");
  assert.equal(await local.handler.onRunAnswered({ messageId: "om_anchor_1", text: "改写：Q3 营收 +12%（海外驱动）。" }), true);
  const reply = local.lark.at(-1);
  assert.deepEqual(reply.args, ["drive", "file.comment.replys", "create", "--as", "bot", "--file-token", "doxTOKEN", "--file-type", "docx", "--comment-id", "c_1"]);
  assert.deepEqual(reply.data, { content: { elements: [{ type: "text_run", text_run: { text: "改写：Q3 营收 +12%（海外驱动）。" } }] } });
  assert.equal(await local.handler.onRunAnswered({ messageId: "om_anchor_1", text: "again" }), false);

  const whole = harness({ comment: batchQueryResult({ isWhole: true }) });
  await whole.handler.handle(EVENT);
  await whole.handler.onRunAnswered({ messageId: "om_anchor_1", text: "全文总结" });
  const created = whole.lark.at(-1);
  assert.deepEqual(created.args, ["drive", "file.comments", "create_v2", "--as", "bot", "--params", JSON.stringify({ file_token: "doxTOKEN" })]);
  assert.equal(created.data.file_type, "docx");
  assert.equal(created.data.reply_elements[0].type, "text");
  assert.match(created.data.reply_elements[0].text, /^回复「帮我核对并改写得更简洁 @ou_colleague」：\n全文总结$/);

  const solved = harness({ comment: batchQueryResult({ isSolved: true }) });
  await solved.handler.handle(EVENT);
  assert.equal(await solved.handler.onRunAnswered({ messageId: "om_anchor_1", text: "x" }), false);
  assert.equal(solved.lark.length, 1, "no reply API call for a solved comment");
  assert.match(solved.notices[0].message, /已被解决/);

  const failing = harness({ failReply: true });
  await failing.handler.handle(EVENT);
  assert.equal(await failing.handler.onRunAnswered({ messageId: "om_anchor_1", text: "x" }), false);
  assert.deepEqual(failing.notices[0].chatId, "oc_dm");
  assert.match(failing.notices[0].message, /没能回帖到文档评论（lark-cli failed \(1\): permission denied）/);
});

test("v0.10.44 controller: doc comment event -> synthetic run -> onRunAnswered posts the reply", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-doc-runtime-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lark = [];
  const enqueued = [];
  const runtime = {
    CONFIG: { features: { docComments: true }, stateDir: dir, eventKeys: [], ownerOpenId: "", ownerUnionId: "on_owner" },
    log: () => {},
    activeOwnerFile: () => path.join(dir, "owner.json"),
    larkClient: { resolveUserUnionId: async () => "on_owner" },
    larkJsonWithData: async (args, data) => {
      lark.push({ args, data });
      if (args.includes("/open-apis/im/v1/messages")) return { code: 0, data: { message_id: "om_anchor_doc", chat_id: "oc_dm" } };
      if (args[2] === "batch_query") return batchQueryResult();
      return { code: 0, data: {} };
    },
    sendText: async () => {},
    sendMarkdown: async () => {},
    eventDispatcher: { enqueue: (event) => enqueued.push(event) },
    activeRuns: { runs: {} },
    shutdownCallbacks: new Set(),
  };
  const controller = createInteractionFeatures(runtime);
  t.after(() => controller.dispose());

  controller.routeSideEvent("drive.notice.comment_add_v1", EVENT);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].message_id, "om_anchor_doc");
  assert.equal(enqueued[0].sender_union_id, "on_owner");

  controller.onRunAnswered({ messageId: "om_anchor_doc", chatId: "oc_dm", text: "已核对：数据正确。" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(lark.at(-1).args.slice(0, 3), ["drive", "file.comment.replys", "create"]);
});
````

### B3. 核对（B1 或 B2 做完后都必须做）

**B3.1 查看变更文件。** 运行 `git status --short`。期望下面这些行（顺序可以不同），不能多也不能少：

```text
 M codex-feishu-bridge.mjs
 M src/commands/parser.mjs
 M src/commands/router.mjs
 M src/feishu/cards/run-card.mjs
 M src/runtime/lifecycle.mjs
?? docs/interaction-upgrades-execution.md
?? docs/interaction-upgrades-plan.md
?? docs/interaction-upgrades-v0.10.44.patch
?? src/commands/cron-command.mjs
?? src/feishu/bot-menu.mjs
?? src/feishu/card-actions.mjs
?? src/feishu/cards/run-card-buttons.mjs
?? src/feishu/doc-comments.mjs
?? src/runtime/cron-jobs.mjs
?? src/runtime/features.mjs
?? src/runtime/interaction-features.mjs
?? src/runtime/owner-guard.mjs
?? src/runtime/synthetic-events.mjs
?? test/v01044-card-buttons.test.mjs
?? test/v01044-cron-jobs.test.mjs
?? test/v01044-doc-comments.test.mjs
?? test/v01044-interaction-foundation.test.mjs
?? tools/codex-browser-control-mcp/extension/codex_browser_bridge/bridge-token.js
```

**B3.2 查看改动统计。** 运行 `git diff --stat`。基线是 `1fc18a7` 时，期望输出：

```text
 codex-feishu-bridge.mjs       | 12 ++++++++++--
 src/commands/parser.mjs       |  6 +++---
 src/commands/router.mjs       |  5 +++++
 src/feishu/cards/run-card.mjs |  2 ++
 src/runtime/lifecycle.mjs     | 22 +++++++++++++++++++++-
 5 files changed, 41 insertions(+), 6 deletions(-)
```

**B3.3 校验值。** 运行 §3 的校验命令，期望最后一行是 `ALL 19 OK`。

**B3.4 主文件行数。** 重新运行 A4 的命令，结果必须正好比 A4 多 8。基线 `1fc18a7` 时是 `1474`。

**出现 `MISMATCH` 时这样处理：**

- 新建文件不一致：删掉这个文件，重新整块复制一次。常见原因是少复制了最后几行、多了空行，或被自动格式化过。
- 修改文件不一致（基线是 `1fc18a7` 时）：用 `git diff <文件>` 对照 B2 的对应步骤，找出漏改或改错的地方。

## 6. 步骤 C：版本号与发布说明

**C1. 修改 `apps/desktop/package.json`。**

<!-- edit: apps/desktop/package.json #1 -->

查找（必须恰好出现 1 次）：

````json
  "name": "codex-feishu-bridge-desktop",
  "version": "0.10.43",
  "private": true,
````

替换为：

````json
  "name": "codex-feishu-bridge-desktop",
  "version": "0.10.44",
  "private": true,
````

**C2. 修改 `apps/desktop/package-lock.json`，共两处。** 只改这两处，不要运行 `npm install`。

<!-- edit: apps/desktop/package-lock.json #1 -->

查找（必须恰好出现 1 次）：

````json
  "name": "codex-feishu-bridge-desktop",
  "version": "0.10.43",
  "lockfileVersion": 3,
````

替换为：

````json
  "name": "codex-feishu-bridge-desktop",
  "version": "0.10.44",
  "lockfileVersion": 3,
````

<!-- edit: apps/desktop/package-lock.json #2 -->

查找（必须恰好出现 1 次）：

````json
      "name": "codex-feishu-bridge-desktop",
      "version": "0.10.43",
      "license": "MIT",
````

替换为：

````json
      "name": "codex-feishu-bridge-desktop",
      "version": "0.10.44",
      "license": "MIT",
````

**C3. 新建发布说明 `apps/desktop/docs/release-0.10.44.md`。**

- 创建后，把第 3 行的 `YYYY-MM-DD` 换成实际发布当天的日期，例如 `2026-12-12`。
- 只改这一处。

<!-- file: apps/desktop/docs/release-0.10.44.md -->

````markdown
# Codex Feishu Bridge v0.10.44 — 定时任务、运行卡片按钮、文档评论 @ 机器人与机器人菜单

发布日期：YYYY-MM-DD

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
````

**C4. 修改 `README.md`，在发布说明列表最上面加一行。**

<!-- edit: README.md #1 -->

查找（必须恰好出现 1 次）：

````markdown
- [v0.10.43 修复 Antigravity 热会话 30 秒误杀说明](apps/desktop/docs/release-0.10.43.md)
````

替换为：

````markdown
- [v0.10.44 定时任务、运行卡片按钮、文档评论 @ 机器人与机器人菜单说明](apps/desktop/docs/release-0.10.44.md)
- [v0.10.43 修复 Antigravity 热会话 30 秒误杀说明](apps/desktop/docs/release-0.10.43.md)
````

## 7. 步骤 D：本地验证

**D1. 关于环境变量。** Bot 进程里有一些环境变量会泄漏给测试，导致 2～3 个与本改动无关的测试失败。变量前缀是 `PLAYWRIGHT_MCP_`、`CODEX_FEISHU_`、`ANTIGRAVITY_`，另有 `CLAUDE_CONFIG_DIR`。

- 下面的命令都用 `node -e` 只在**子进程**里删掉这些变量，不会影响你自己的终端会话。
- PowerShell 和 Git Bash 都可以原样粘贴。
- 不在 Bot 里运行时也可以照用。

**D2. 定向测试。** 在仓库根目录运行：

```text
node -e "const e={...process.env};for(const k of Object.keys(e)){if(/^(PLAYWRIGHT_MCP_|CODEX_FEISHU_|ANTIGRAVITY_)/i.test(k)||k.toUpperCase()==='CLAUDE_CONFIG_DIR')delete e[k]}const r=require('child_process').spawnSync('node --test test/v01044-interaction-foundation.test.mjs test/v01044-cron-jobs.test.mjs test/v01044-card-buttons.test.mjs test/v01044-doc-comments.test.mjs test/bridge-modular-wiring.test.mjs',{stdio:'inherit',shell:true,env:e});process.exit(r.status===null?1:r.status)"
```

期望结尾：`tests 35`、`pass 35`、`fail 0`。显示格式可能是 `ℹ fail 0`，也可能是 `# fail 0`。

**D3. 根项目全量检查。** 在仓库根目录运行，大约需要几分钟：

```text
node -e "const e={...process.env};for(const k of Object.keys(e)){if(/^(PLAYWRIGHT_MCP_|CODEX_FEISHU_|ANTIGRAVITY_)/i.test(k)||k.toUpperCase()==='CLAUDE_CONFIG_DIR')delete e[k]}const r=require('child_process').spawnSync('npm run check',{stdio:'inherit',shell:true,env:e});process.exit(r.status===null?1:r.status)"
```

期望 `fail 0`。基线是 `1fc18a7` 时，`tests 451`、`pass 451`。

**D4. 桌面端检查。** 先进入 `apps/desktop` 目录，再运行：

```text
node -e "const e={...process.env};for(const k of Object.keys(e)){if(/^(PLAYWRIGHT_MCP_|CODEX_FEISHU_|ANTIGRAVITY_)/i.test(k)||k.toUpperCase()==='CLAUDE_CONFIG_DIR')delete e[k]}const r=require('child_process').spawnSync('npm run check',{stdio:'inherit',shell:true,env:e});process.exit(r.status===null?1:r.status)"
```

- 这条命令会先自动执行 `precheck`：
  - `npm ci` 安装 `proxy-runtime`（需要联网）；
  - `stage:engine` 重新生成 `apps/desktop/generated/`。该目录已被 git 忽略，重新生成是正常的。
- 整个过程需要几分钟，不要中断。
- 不要直接运行 `node scripts/stage-engine.cjs`。Bot 环境里的 `node` 可能是客户端自带、没有 npm 的版本，会报 `npm CLI entry is unavailable`。
- 期望结果：
  - 在 Bot 里运行：`tests 316`、`pass 310`、`skipped 3`、`fail 3`。
  - 在普通终端运行：可能是 `fail 0`。
- **允许失败的只有下面这 3 个。** 它们都在 `test/v01033-claude-accounts-and-live-probe.test.cjs` 里，在未修改的基线上同样失败（已核实），原因是 Bot 运行环境：
  - `v0.10.33: startClaudeAccountLogin settles credentials from CLAUDE_CONFIG_DIR and updates live catalog`
  - `v0.10.34: cancelClaudeAccountLogin, cancelAccountLogin, and inspectAntigravityClients handle cancellation and empty process lists cleanly`
  - `v0.10.35: Claude browser bridge captures localhost callback URL, invokes openExternal, validates origins, and cleans up bridge files`
- 只要出现这 3 个以外的失败，就停止并报告。
- `staged-engine-parity` 的 4 个测试必须全部通过。

**D5. 记录结果。** 把 D2–D4 的 tests、pass、fail、skipped 数字写进执行记录，并把执行记录的状态改为“已实施，待发布”。然后向用户汇报，等待用户决定是否发布。

## 8. 步骤 E：提交与发布（只有用户明确说“发布”才做）

**E1. 确认工作区状态。** 运行 `git status --short`。结果应等于 B3.1 的列表，再加上这 4 行：

```text
 M README.md
 M apps/desktop/package-lock.json
 M apps/desktop/package.json
?? apps/desktop/docs/release-0.10.44.md
```

**E2. 用明确的文件列表暂存。** 一共 25 个文件，命令只有一行：

```text
git add codex-feishu-bridge.mjs src/commands/parser.mjs src/commands/router.mjs src/feishu/cards/run-card.mjs src/runtime/lifecycle.mjs src/commands/cron-command.mjs src/feishu/bot-menu.mjs src/feishu/card-actions.mjs src/feishu/cards/run-card-buttons.mjs src/feishu/doc-comments.mjs src/runtime/cron-jobs.mjs src/runtime/features.mjs src/runtime/interaction-features.mjs src/runtime/owner-guard.mjs src/runtime/synthetic-events.mjs test/v01044-card-buttons.test.mjs test/v01044-cron-jobs.test.mjs test/v01044-doc-comments.test.mjs test/v01044-interaction-foundation.test.mjs apps/desktop/package.json apps/desktop/package-lock.json apps/desktop/docs/release-0.10.44.md README.md docs/interaction-upgrades-plan.md docs/interaction-upgrades-execution.md
```

**E3. 检查暂存内容。** 运行 `git diff --cached --name-only`。

- 必须正好列出上面 25 个文件。
- 绝不能出现 `bridge-token.js` 或 `.patch` 文件。出现了就运行 `git restore --staged <那个文件>`。

**E4. 提交。**

```text
git commit -m "v0.10.44: add /cron scheduled tasks, run-card buttons, doc-comment @bot and bot menu (feature-flagged)"
```

**E5. 按 `AGENTS.md` 的 “Release And Device Synchronization” 完成全部 6 项。**

1. `git push origin main`。
2. 发布 GitHub Release：
   - 运行 `git tag v0.10.44`，再运行 `git push origin v0.10.44`。
   - 推送标签会触发 `.github/workflows/release-desktop.yml`。它会校验标签与 `apps/desktop/package.json` 版本一致、跑桌面端测试、构建 Windows 和 Ubuntu 安装包，然后发布正式 Release。
   - 用 `gh run list --workflow release-desktop.yml --limit 1` 和 `gh release view v0.10.44` 确认成功，资产齐全。
3. 旧 Windows 设备（仓库 `C:\Users\12644\Documents\Codex\tools\codex-feishu-bridge`）：
   - 只做快进更新（`git pull --ff-only`），保留它本地无关的未提交改动。
   - 跑 `npm run check`。
   - 只重启空闲的脚本管理 Bot。
   - 访问方式沿用以往发布记录，参考 `docs/card-update-hardening-execution.md`。
4. 当前设备：只重启空闲、且受影响的脚本管理 Bot。
5. 通过已验证的 Release 升级已安装的桌面客户端，保留客户端和 Bot 数据。升级后核对客户端版本，以及受管 Bot 能否恢复。
6. 核对以下 5 处是否都指向同一个提交或版本：当前源码、`origin/main`、旧设备源码、GitHub Release、已安装客户端。

重启或安装更新之前，必须先查看每个 Bot 的 `state/active-runs.json`，看它的 `runs` 是否为空。

- 有活动任务的 Bot 一律跳过。
- 承载当前对话的 Bot 正在运行时，不要杀它，安排在本轮结束、空闲后重启一次。
- 每一项的结果都写进执行记录。

## 9. 步骤 F：开启功能（发布并升级后，由用户决定开哪些）

### F0. 开关文件

**位置。**

- 桌面客户端管理的 Bot：
  - 全局（对所有 Bot 生效）：`C:\Users\a\AppData\Local\CodexFeishuBridgeDesktop\runtime-localappdata\CodexFeishuBridge\bridge-features.json`
  - 单个 Bot：`C:\Users\a\AppData\Local\CodexFeishuBridgeDesktop\runtime-localappdata\CodexFeishuBridge\instances\<Bot 名>\state\features.json`。例如 `instances\claude-3\state\features.json`，也就是 `active-runs.json` 所在的目录。
- 脚本管理的 Bot：
  - 全局文件：`%LOCALAPPDATA%\CodexFeishuBridge\bridge-features.json`
  - 单 Bot 文件：在该 Bot 的 state 目录里，与它的 `active-runs.json` 同目录。

**格式。** UTF-8 JSON，只认 `true` / `false`，其他键和值都忽略。JSON 写错时整个文件被忽略，等于没写。例如：

```json
{ "cardButtons": true, "docComments": true }
```

**生效。** 改完要重启该 Bot 才生效，而且只能在它空闲时重启（看 `active-runs.json`）。

- 桌面客户端管理的 Bot：在桌面客户端里选中该 Bot，执行重启。
- 脚本管理的 Bot：按以往发布记录里的方式重启。
- 不要用任务管理器或 `taskkill` 直接结束 Bridge 进程。

重启后，在日志 `instances\<Bot 名>\logs\codex-feishu-bridge.log` 里搜 `interaction features`，可以看到当前各开关的值和订阅的事件 key。

**飞书后台。** 卡片按钮、文档评论、菜单需要在飞书开发者后台配置。**每个 Bot 是一个独立的飞书应用，要分别配置。** 建议先挑一个 Bot 试点，例如 `claude-3`。这些后台操作由用户本人在浏览器里完成；Agent 只负责写开关文件和重启空闲 Bot。

**禁止。** 不要把这些事件 key 写进 `permission-policy.json` 或其他任何桌面端配置。开关只通过 features.json 或环境变量控制。

### F1. 定时任务（默认已开，无需后台配置）

- 不需要做任何事。
- 想关闭时，写 `{"cronJobs": false}` 并重启 Bot。已有任务会保留在 `state/cron-jobs.json` 里，但不再触发。

### F2. 运行卡片按钮

1. 打开 https://open.feishu.cn/app ，进入该 Bot 对应的应用。
2. 进入「开发配置 → 事件与回调 → 回调配置」，把订阅方式设为「使用长连接接收回调」，保存。
3. 点「添加回调」，搜索 `card.action.trigger`（卡片回传交互），添加。
4. 可选：在「权限管理」开通 `im:message:readonly`。lark-cli 用它读取原卡片内容；不开也能用，只是事件里的 `card_content` 为空。
5. 进入「版本管理与发布」，创建版本并发布。企业自建应用可能需要管理员审核通过。
6. 在该 Bot 的 `features.json` 里写 `"cardButtons": true`，然后在 Bot 空闲时重启它。
7. 按 G2 验收。

### F3. 文档评论 @ 机器人

1. 进入「权限管理」，开通以下权限：
   - **必需**：`docs:document.comment:read`（读取评论，订阅事件也需要它）、`docs:document.comment:create`（回复评论）。
   - 建议：按飞书官方指南《Agent replies to doc comments》（https://open.feishu.cn/document/mcp_open_tools/feishu-cli/use-cases/agent-replies-to-doc-comments ）用「批量导入」一次开通 10 个权限：`drive:drive.metadata:readonly`、`docs:document.comment:create`、`docs:document.comment:delete`、`docs:document.comment:read`、`docs:document.comment:update`、`docs:document.comment:write_only`、`docx:document:create`、`docx:document:readonly`、`docx:document:write_only`、`docx:document.block:convert`。
   - 知识库（wiki）里的文档可能还需要 `wiki:wiki:readonly`。
2. 进入「事件与回调 → 事件配置」：
   - 确认订阅方式是「使用长连接接收事件」。
   - 点「添加事件」，搜索 `drive.notice.comment_add_v1`（有新文档评论或回复通知 / 添加评论、回复通知事件），添加。
   - 同时确认「回调配置」也是长连接。
3. 创建版本并发布。
4. 每一篇要用的文档，都要让机器人有权限。两种方法任选其一：
   - 在文档右上角点「分享」，搜索机器人名字并添加。可阅读即可；希望机器人直接改正文时给“可编辑”。
   - 在评论里 @ 机器人后，把鼠标悬停在这个 @ 上。如果显示“未授权”，点击授权。
5. 在该 Bot 的 `features.json` 里写 `"docComments": true`，然后在 Bot 空闲时重启它。
6. 按 G3 验收。

### F4. 机器人菜单（可选）

1. 进入「应用能力 → 机器人 → 机器人自定义菜单」，启用菜单（悬浮菜单即可）。
2. 添加 4 个菜单项。响应动作都选「推送事件」，事件 ID（event_key）必须与下表**完全一致**：

   | 菜单名称（可自定） | 事件 ID（event_key） | 效果 |
   |---|---|---|
   | 停止 | `bridge_stop` | `/stop` |
   | 新会话 | `bridge_new` | `/new` |
   | 状态 | `bridge_status` | `/status` |
   | 定时任务 | `bridge_cron_list` | `/cron list` |

3. 进入「事件与回调 → 事件配置」，添加事件 `application.bot.menu_v6`（机器人自定义菜单事件）。这个事件不需要额外权限。
4. 创建版本并发布。
5. 在该 Bot 的 `features.json` 里写 `"botMenu": true`，然后在 Bot 空闲时重启它。
6. 注意：菜单只出现在与机器人的单聊里，点击结果也出现在单聊里。
7. 按 G4 验收。

## 10. 步骤 G：真机验收

日志位置：`C:\Users\a\AppData\Local\CodexFeishuBridgeDesktop\runtime-localappdata\CodexFeishuBridge\instances\<Bot 名>\logs\codex-feishu-bridge.log`

**G0. 启动日志。** 重启后，日志里应能看到：

- `interaction features` 一行，包含各开关的值和 `eventKeys`；
- 每个订阅的事件 key 各有一行 `event consumer ready`。

**G1. 定时任务（主人在私聊里操作）。**

1. 发 `/cron help`，应返回帮助。
2. 发 `/cron add 每10分钟 现在几点？只回答时间`，应回复“已创建定时任务 #1：每 10 分钟…”。
3. 发 `/cron list`，应列出 #1。
4. 发 `/cron run 1`，应立刻出现“⏰ 定时任务 #1（每 10 分钟）开始执行：…”，并开始运行。日志里有 `synthetic event enqueued`，`source` 为 `cron`。
5. 等 10～11 分钟，应自动触发一次。
6. 依次发 `/cron pause 1`、`/cron resume 1`、`/cron del 1`，回复分别是“已暂停”“已恢复…”“已删除”。
7. 请另一个人（非主人）在群里 @ 机器人发 `/cron add 每天 09:00 测试`。
   - 正常情况下机器人回复“只有机器人主人可以使用 /cron。”。
   - 如果 Bot 原有的访问控制直接不处理这条消息，也算通过。
   - 关键是不能创建出任务：主人再发 `/cron list` 时看不到这条任务。

**G2. 卡片按钮。**

1. 发一个要运行 30 秒以上的任务，运行卡片底部应出现「停止」。
2. 点「停止」，聊天里应出现“⏹ 停止当前任务（来自卡片按钮）”，任务停止。
3. 下一次任务结束后，卡片底部应有「继续」「新会话」。点「继续」，应出现“▶️ 继续（来自卡片按钮）”，并接着上一轮执行。
4. 10 分钟内再点同一张卡片的同一个按钮，不应重复执行。日志里有 `card action deduped`。
5. 请非主人点按钮，不应有任何反应。日志里有 `card action rejected: operator is not the bot owner`。

**G3. 文档评论。**

1. 新建一篇飞书文档，写一段文字，并按 F3 第 4 步给机器人授权。
2. 选中一句话，评论 `@机器人 把这句话改得更简洁`。
3. 私聊里应出现“📝 文档评论任务：把这句话改得更简洁”和运行卡片。日志里有 `doc comment dispatched`。
4. 运行结束后，这条评论下应出现机器人的回复。日志里有 `doc comment answered`。
5. 再用「全文评论」@ 机器人，结果应作为一条新的全文评论出现，开头是“回复「…」：”。
6. 拿一篇没给机器人授权的文档评论 @ 它，私聊里应收到“⚠️ 收到文档评论 @，但读不到评论内容…”。

**G4. 机器人菜单。**

1. 在私聊里点「状态」，应出现“ℹ️ 菜单：查看状态”，接着是状态信息。
2. 点「定时任务」，应返回 `/cron list` 的结果。

每项结果都记入执行记录。

## 11. 回滚

**只关某个功能。** 把对应开关设为 `false`（或删掉这个键），然后在 Bot 空闲时重启它。代码不用动。

- 定时任务关闭后，已有任务仍保存在 `state/cron-jobs.json`，但不会触发。
- 重新打开后按原计划继续；错过超过 6 小时的那次会跳过。

**提交前撤销全部代码改动（需用户同意）。**

- 若用 B1 应用、且之后没再改这些文件：运行 `git apply -R docs/interaction-upgrades-v0.10.44.patch`。
- 否则：对 5 个修改文件运行 `git checkout -- <文件>`，再删除 14 个新建文件。

**已经发布之后。** 是否 `git revert` 并发布 `0.10.45`，由用户决定。不要强推，不要改写历史。

## 12. 明确不做的事

1. **网页终端（Web Terminal）不做。** 它会在电脑上多开一个能执行命令的网页入口，风险大、收益小。飞书里已经能完成全部操作。
2. **审批 / 确认按钮不做。** 本机 Bot 以完全权限运行，是用户有意的设置。不要加“批准 / 拒绝”按钮，也不要修改权限策略。
3. **不把新事件 key 写进 `permission-policy.json` 或任何桌面端配置。**
4. **不让 Agent 自己调用评论接口回帖。** 提示词里已经要求，回帖只由 Bridge 完成，避免重复回复。
5. **不改变已有命令、队列和卡片的行为。** 3 个默认关闭的功能都关着时，与 0.10.43 相比只多了这些：
   - `/cron` 命令和帮助里的一行说明；
   - 一个每 20 秒检查一次 `state/cron-jobs.json` 的定时器（没有任务时什么也不做）。

## 附录 A：事件样例（lark-cli 输出，每行一个 JSON）

**卡片按钮点击 `card.action.trigger`。** 注意 `action_value` 是一个 JSON 字符串。

```json
{"type":"card.action.trigger","event_id":"evt_card_1","timestamp":"1765330000000","operator_id":"ou_owner","message_id":"om_card","chat_id":"oc_chat","host":"im_message","token":"c-xxx","action_tag":"button","action_value":"{\"bridge\":\"codex_bridge_run\",\"v\":1,\"run_message_id\":\"om_run\",\"chat_id\":\"oc_chat\",\"chat_type\":\"p2p\",\"action\":\"stop\"}"}
```

**文档评论通知 `drive.notice.comment_add_v1`。**

```json
{"event_id":"evt_doc_1","app_id":"cli_xxx","file_token":"doxTOKEN","file_type":"docx","comment_id":"c_1","reply_id":"r_2","notice_type":"add_reply","is_mentioned":true,"from_open_id":"ou_owner","from_union_id":"on_owner","from_user_id":"","from_user_type":"user","to_open_id":"ou_bot","to_union_id":"on_bot","visibility":"","timestamp":"1765330000000"}
```

**机器人菜单点击 `application.bot.menu_v6`。** 这个事件没有 `chat_id`，所以结果发到主人私聊。

```json
{"event_id":"evt_menu_1","event_key":"bridge_status","operator_id":"ou_owner","operator_open_id":"ou_owner","operator_union_id":"on_owner","operator_name":"主人","timestamp":"1765330000000"}
```

**Bridge 构造并放进队列的合成事件。**

```json
{"synthetic":true,"synthetic_source":"card","event_id":"synthetic_card_om_anchor","message_id":"om_anchor","chat_id":"oc_chat","chat_type":"p2p","sender_id":"ou_owner","sender_union_id":"","message_type":"text","content":"{\"text\":\"/stop\"}","create_time":"1765330000000"}
```

## 附录 B：常见问题对照表

### 实施阶段

| 现象 | 原因 | 处理 |
|---|---|---|
| `git apply --check` 输出 `error: patch failed` 或 `does not apply` | main 有新提交改了相同位置 | 改走 B2。B2 某处查找不到时，停止并报告 |
| B2 的“查找”出现 0 次 | 基线变了，或缩进、中文标点复制错了 | 核对空格个数和标点；仍找不到就停止并报告，不要猜 |
| B2 的“查找”出现 2 次以上 | 只复制了查找代码块的一部分 | 重新完整复制查找代码块 |
| 新建文件校验值 `MISMATCH` | 少字符、多空行、被格式化，或末尾缺换行 | 删掉该文件，重新整块复制 |
| 修改文件校验值 `MISMATCH`，基线是 `1fc18a7` | 某处替换不完整 | 用 `git diff <文件>` 对照 B2 |
| 修改文件校验值 `MISMATCH`，基线不是 `1fc18a7` | 正常现象 | 以 D2–D4 测试结果为准 |
| 测试报 `T-018 ... Expected <= 1500 lines` | 主文件多出了行 | 主文件只应多 8 行，检查是否重复粘贴 |
| 接线测试提示某个 `deps.xxx` 没有提供 | B2.11 第 5 处没做，或写成了 `名字: 值` | 按第 5 处原样修改 |
| 接线测试提示模块之间不允许互相 import | 新文件内容被改过 | 重新整块复制 |
| 测试进程没有任何结果就退出 | 测试里的事件 key 被改成了 `im.message.receive_v1` | 恢复测试文件原文 |
| `claude-shared-sessions` 或 `cloakbrowser-isolation` 测试失败 | 没用 D 步骤的命令，Bot 环境变量泄漏了 | 用 D2 / D3 的命令重跑 |
| 桌面端 `v01033-claude-accounts-and-live-probe` 的 3 个测试失败 | Bot 运行环境导致，基线同样失败 | 记录即可，见 D4 |
| 报 `npm CLI entry is unavailable` | 直接用 Bot 自带的 node 运行了 stage-engine | 改用 D4 的命令（`npm run check`） |

### 运行阶段

| 现象 | 原因 | 处理 |
|---|---|---|
| 日志 `side event dropped: feature disabled or unknown event key` | 收到了功能事件，但对应开关没开（例如别处手动加了该事件 key） | 打开对应开关，或去掉手动加的 key |
| 日志 `interaction rejected: bot has no bound owner yet` | 这个 Bot 还没有主人 | 主人先私聊机器人一次 |
| 日志 `optional event consumer exited; continuing with primary consumer`，事件是 `drive.notice.comment_add_v1` | 缺评论权限、没订阅事件，或版本没发布 | 按 F3 逐项检查，并看紧挨着的 `event consumer stderr` 日志 |
| 点按钮完全没反应，日志里也没有 `card action` | 回调没配置、不是长连接、版本没发布，或 `cardButtons` 没开 | 按 F2 逐项检查，并看 G0 的启动日志 |
| 日志 `card action rejected: operator is not the bot owner` | 点按钮的人不是主人 | 正常现象 |
| 私聊收到“读不到评论内容” | 机器人不是文档协作者，或缺 `docs:document.comment:read` | 按 F3 第 4 步授权，并检查权限 |
| 私聊收到“结果没能回帖到文档评论（…）” | 缺 `docs:document.comment:create`，或文档禁止评论 | 开通权限后重新发布版本 |
| 私聊收到“该评论已被解决，飞书不允许回复” | 这条评论已被标记为解决 | 重新打开这条评论，或新建一条评论 |
| `/cron` 回复“定时任务功能未开启” | `cronJobs` 被设为 `false` | 改为 `true`，并在 Bot 空闲时重启 |
| `/cron` 回复“只有机器人主人可以使用 /cron。” | 发送者不是主人 | 正常现象 |
| `/cron list` 显示“上次：missed …” | 那个时间点 Bot 停止超过 6 小时 | 正常现象，下次按计划执行 |
| 任务被自动暂停，上次状态是“failed: 创建者已不是机器人主人…” | 机器人换了主人 | 由新主人重新创建任务 |

## 附录 C：执行记录模板

新建 `docs/interaction-upgrades-execution.md`，内容如下，边做边填：

<!-- file: docs/interaction-upgrades-execution.md -->

````markdown
# 飞书交互升级执行记录（v0.10.44）

状态：进行中  
计划：`docs/interaction-upgrades-plan.md`  
执行者：（填写 Agent / Bot 名称）  
开始时间：（YYYY-MM-DD HH:MM）

## 步骤 A：准备

- [ ] A1 `git status --short` 输出：
- [ ] A2 基线提交：
- [ ] A3 当前分支：
- [ ] A4 主文件行数（测试口径）：
- [ ] A5 新文件不存在（无输出）：

## 步骤 B：放入代码

- [ ] 使用路径（B1 补丁 / B2 手工）：
- [ ] B3.1 `git status --short` 与计划一致：
- [ ] B3.2 `git diff --stat` 输出：
- [ ] B3.3 校验结果（是否 ALL 19 OK）：
- [ ] B3.4 主文件行数：

## 步骤 C：版本号与发布说明

- [ ] C1 `apps/desktop/package.json` → 0.10.44
- [ ] C2 `apps/desktop/package-lock.json` 两处 → 0.10.44
- [ ] C3 `apps/desktop/docs/release-0.10.44.md`（日期已填写）
- [ ] C4 `README.md` 新增链接

## 步骤 D：本地验证

- [ ] D2 定向测试：tests __ / pass __ / fail __
- [ ] D3 根项目全量：tests __ / pass __ / fail __
- [ ] D4 桌面端：tests __ / pass __ / fail __ / skipped __；失败的测试名：

## 偏差与问题

- （没有就写“无”）

## 步骤 E：发布（用户明确说“发布”后才填写）

- [ ] E3 暂存文件正好 25 个，且不含 bridge-token.js 和 .patch
- [ ] E4 提交哈希：
- [ ] E5-1 已推送 origin/main
- [ ] E5-2 GitHub Release v0.10.44 已发布，资产已核对
- [ ] E5-3 旧设备已快进到：            ；npm run check：            ；已重启的空闲 Bot：
- [ ] E5-4 当前设备已重启的空闲 Bot：            ；被跳过的活动 Bot：
- [ ] E5-5 已安装客户端版本：
- [ ] E5-6 当前源码 / origin/main / 旧设备 / Release / 客户端 是否一致：

## 步骤 F / G：功能开启与真机验收

| Bot | cronJobs | cardButtons | docComments | botMenu | 飞书后台已配置并发布 | 已在空闲时重启 | 验收结果 |
|---|---|---|---|---|---|---|---|
|  |  |  |  |  |  |  |  |
````
