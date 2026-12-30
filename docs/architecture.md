# 架构说明

## 0.10.104 交付状态与边界

| 阶段 | 负责模块 | 不变量 |
|---|---|---|
| Bot 执行权限 | `codex-permissions.cjs`、`execution-integrity.cjs`、`execution-status.cjs` | 每个 Bot 独立选择。升级与恢复比较保存值摘要，主进程回报只用于展示。继承、实际权限与强制审批分开核验 |
| 收消息与路由 | `src/feishu/message-content.mjs`、`src/attachments/intake.mjs` | 消息来源决定解包。附件锁与会话标记共同限定消费，下载完成后再次核对撤回与当前会话 |
| 原生提交前 | `codex-feishu-bridge.mjs`、`src/sessions/inventory.mjs` | 先写待确认历史，再进入引擎。早到的停止请求按消息标识绑定。预检失败时仅恢复同一范围内未撤回的文件 |
| 原生接收后 | `src/runtime/native-progress.mjs` 与三个引擎 | 审批与单写者继续严格校验。统计、诊断与历史落盘失败可以告警，不能代替原生完成或触发重投 |
| 回复与卡片 | `src/feishu/cards/terminal-delivery.mjs`、`managed-card.mjs` | 创建、更新、最终确认、余文分别计数。只在确认正文后尝试异步换图，分段改变时保留原文 |
| 进程恢复 | `src/runtime/card-recovery.mjs`、`src/runtime/active-runs.mjs` | 拿到实例锁后区分运行项与 `pendingCardRepairs`。只更新旧卡状态，每张卡独立遵守退避和重试时间 |
| 桌面管理 | `component-state.cjs`、`supervisor.cjs` | 组件状态相互隔离。空展示值不能作为保存依据。进程退出和就绪竞争，任务状态未知时不自动停机 |

上述改动基于 0.10.96，详见[工作树记录](native-reliability-update.md)。

## 消息、原生执行和交付边界

桌面主进程先在独立对象中组装引擎、运行状态和模型源，按刷新顺序发布完整快照。已刷新渠道不能被迟到的旧查询覆盖。抽屉读操作限当前 Bot、页签和选择，切换目标或关闭就让旧结果失效。交付状态、升级恢复和界面通知各自保留依据，刷新动作不提交用户任务。

最高原则是完整继承实际 CLI 入口，保持用户配置和原生授权。协议差异由适配器负责，任何展示变化不得改变提交。下表对应 0.10.104。后文有版本号的章节保留相应版本的背景，行为以[当前矩阵](native-capability-matrix.md)为准。

| 职责 | 代码位置 | 可检查的边界 |
| --- | --- | --- |
| 事件接入和去重 | `src/feishu/events.mjs`、`src/runtime/lifecycle.mjs`、`seen-events.mjs` | 普通入站按消息 ID，按钮和撤回按各自事件。重新拉起失联监听，不停止已受理的任务 |
| 归属和调度 | `sessions/access-control.mjs`、`runtime/event-dispatcher.mjs`、`commands/task-interactions.mjs` | 所有者、工作目录、原生 ID、账号和运行令牌。独立会话可以并发，同一写入目标串行 |
| 原件 | `attachments/native-upload.mjs`、`download-path.mjs`、`delivery.mjs` | 校验落盘地址和大小、授权标记及文件指纹。每个引擎原生构造器独立决定交付形式 |
| 会话生命周期 | `codex/side-threads.mjs`、`claude/bridge-runner.mjs`、`antigravity/bridge-runner.mjs` | 绑定原生线程、非持久流或受管会话。连续提问只转让一次本分支的写入权。取消按请求撤销 |
| 模型与配置 | `config/native-options.cjs`、`config/engine-defaults.cjs`、`runtime/native-identity.mjs`、`runtime/native-selection.mjs` | 选择、设置、回报和实际生效分开。分字段记录来源时间，模型与思考强度各带渠道。身份变化不沿用热会话或目录 |
| 原生消息和审批 | `runtime/native-jsonl.mjs`、`native-prompts.mjs`、`codex/native-requests.mjs`、各 CLI 客户端 | 只在完整字节帧到达后解码。审批票只用于匹配及失效，按引擎协议产生原生响应 |
| 原会话规划 | `runtime/native-plan.mjs`、`runtime/event-dispatcher.mjs`、`codex/plan-mode.mjs`、各引擎主运行器 | 复用主写入位置和原生会话。原生事件驱动问题答复。一次性确认不得混入通用重试 |
| 状态与工具展示 | `runtime/native-outcome.mjs`、`run-activity.mjs`、`feishu/cards/run-card.mjs`、`side-steps.mjs` | 工具 ID 与轮次分离。单个工具结束不代表整个任务结束。原生重试继续等待 |
| 交付与恢复 | `feishu/write-outcome.mjs`、`logging/errors.mjs`、`commands/task-interactions.mjs` | 本地未发、尝试未确认、已受理、原生终态和飞书投递分别记账。写入结果不明不再重新提交 |

## 原生回执、恢复和工具审批

ACP 先打开目标会话，再用 `src/antigravity/model-selection.mjs` 读取原生选项，优先使用模型和强度的独立设置。只有原生列表明确给出组合 ID 时才按组合 ID 设置。空目录伴随模型选择失败时，仅在支持恢复且会话未停止时重新打开该 ID 一次。不能重做 `session/new` 或 `session/fork`。恢复失败不重放输入。模型目录和复用进程核对账号与渠道。

反重力通过 `configuration.cjs` 记录本次选择的范围。主会话和追加共用原进程。`bridge-runner.mjs` 在本人私聊插问启动前及送入本轮输入前，分别核对身份、会话与授权。仅明确授权的插问进程使用与主会话一致的原生完全执行参数。原生规划请求继续使用 plan，另行核对主人私聊专属的规划授权。未授权时规划不带完全执行开关。预览不继承该授权。权限范围参与会话指纹，原生分支的续接还要核对实际请求模式。工具可共享文件，不在主会话写入插问内容。

普通和独立请求的审批都通过一次性请求码返回原主人私聊。等待期间不按无进展超时。失效、撤销和请求结束时撤销对应票据。计划沿用引擎的审批渠道。原生请求只在对应问题或审批仍有效时转发。批准退出规划可能改变该轮的执行权限。Codex 使用原生 `willRetry` 和 `turn/completed` 判定等待或结束。结果卡失败时保留受理事实。成功回执不足以证明服务端应用了请求档位。

<a name="native-integration"></a>

## 能力来源与接入边界

**原生能力优先。** 飞桥把用户选定的会话、文字和附件交给本机引擎，再把引擎返回的事件转换成飞书卡片。三个引擎都通过本机命令行程序（CLI）启动。App Server、流式 JSON 和 ACP 描述的是飞桥与这些程序通信的方式。

[原生能力与命令矩阵](native-capability-matrix.md)逐项标明原生接口、飞桥适配、控制命令、原文传递与不支持的入口。验证新增能力时，先对照同版本原生接口，再观察构造的请求、真实 CLI 输出及回环上游收到的内容。只有界面或命令名称一致，不足以证明功能等价。

| 本机程序 | 接入方式 | 任务运行时点击「补充要求」 |
| --- | --- | --- |
| Codex CLI | [App Server](https://developers.openai.com/codex/app-server/) 通过标准输入输出接收请求 | [向指定线程的当前轮次发送 `turn/steer`](../src/commands/router.mjs) |
| Claude Code CLI | [流式 JSON](https://code.claude.com/docs/en/cli-reference) 双向传递消息和事件 | [向正在运行的同一进程追加输入](../src/claude/cli-client.mjs)，沿用当前会话 |
| Antigravity CLI | [Agent Client Protocol（ACP）](https://antigravity.google/docs/cli/acp/) 管理会话和请求 | [向活动会话再次发送 `session/prompt`](../src/antigravity/acp-client.mjs)，跟踪后续响应 |

### 判断按钮实际做了什么

- **原生接口**　Codex 的「补充要求」和 `/steer` 最终调用同一个原生接口。飞桥在提交前核对在途任务和所选附件，任务结束后不能把补充内容交给下一轮。
- **飞桥适配**　[Claude 临时插问](claude-command-parity.md#claude-side-questions)沿用原生 `/btw` 的无工具规则。当前流式接口没有终端浮层，飞桥单独发送请求，有可用历史时从原会话派生临时分支。分支不写入持久会话。有效的原生进程可直接接收追问。临时卡片保存分支引用，在失效、清除或关闭时释放。
- **飞桥本地操作**　[移除暂存附件](../src/commands/pending-files.mjs)只改变本次要提交的文件清单，保留源文件和飞书原消息，不调用模型。
- **当前入口不支持**　Claude 插问无法按新路径打开文件。可随问题提供相关文字或图片，或回到主会话请求读取。主会话的完全访问权限不会给插问增加工具。

`/help` 说明当前 Bot 在飞书里提供的操作。核对某项能力时按[维护原则](audit-and-upgrade-checklist.md#core-principles)对照同一引擎、同一种操作，并单独核实[权限与数据范围](configuration-and-security.md#side-permissions)。排查显示延迟时区分引擎事件、飞书接口回执和[终端实际可见时间](audit-and-upgrade-checklist.md#latency-checks)。

## 分页历史、终态和私聊内容（v0.10.84）

Codex 的分页分支可通过首条 `session_meta.payload.forked_from_id` 或 `history_base.thread_id` 依赖其他线程。`src/codex/fork-lineage.mjs` 在删除流程按需读取普通与 Zstandard 压缩原件的首行，限制读取与解压大小。每次预览分开建立引用集合，确认与持锁删除分别重查。原生分支和删除使用同一把 Home 锁。飞桥只保护来源，不把来源 ID 写成分支的删除目标。

`thread/goal/get` 的状态可能领先于客户端已接收但尚未处理的回合通知。目标循环处理已排队的通知，等待匹配回合结束。卡片发送器会把最后一次实际写入的成功状态交给等待中的调用者。连接在收尾前关闭时报告状态未确认。

私聊原文由主人身份、会话、回调和文件归属约束。日志输出和报错独立处理已注入的密钥值。文件级例外见[配置与安全边界](configuration-and-security.md)。

`src/commands/parser.mjs` 只剥离命令和一个语法分隔符。保留正文的首尾空白、缩进和字面 @。排队消息仍复查撤回和编辑状态，未编辑的完整消息沿用原始结构。表单、重试和定时任务在内存中传递正文，定时任务另按原策略保存。重试和定时任务中的斜杠正文不会重新解析为飞桥命令。

Codex app-server 通过 JSON-RPC 接收原文，exec 回退通过标准输入接收。Claude Code 通过 stream-json 接收，Antigravity 通过 ACP 接收。规划沿用主会话，插问优先派生原生分支。无法继承时不自动补主对话。另开插问分支可带入此前的插问问答，并显示来源和数量。进度与回执只用于展示。验收按解码后的实际字段逐字比较。CLI 收到、上游模型收到和飞书投递完成分别记录，依据见[输入长度与送达状态](configuration-and-security.md#输入长度与送达状态)。

### 目标首轮与文件传递

1. `side-materials.mjs` 在普通队列之前记录本次上传。只读查询保留候选。侧路卡、普通清单和确认卡不会重复使用同一份临时选择。多文件按原始顺序展开。下载中先占位，移除整批时复核清单版本。提交和执行前重查撤回、会话、权限和文件属性。
2. Codex 0.179.0 的 [ThreadGoalSetParams](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L971-L994) 没有图文输入字段。[启用目标](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/app-server/src/request_processors/thread_goal_processor.rs#L133-L251)可能立即开始一轮。带文件时，`goal-input.mjs` 先用完整目标请求暂停状态，再用 `turn/start` 或现有活动回合的 `turn/steer` 传原文、图片和路径。取得回合标识后才启用目标。启动失败时可能已经保存暂停目标，激活失败时首轮也可能已执行。回执会区分这两种情况。
3. Claude Code 2.1.355 的多块输入需要将 `/goal` 文本置于资料和图片之后才能识别为命令。反重力 ACP 的目标命令保持在开头。反重力独立请求可在跨工作区时加入本次上传目录，按工具事件中的目标和选中文件的真实路径、属性核对。额外授权不覆盖同目录的其他文件。
4. 普通、追加、插问和计划共用各引擎的附件构造器。主人插问在可续接时只传本轮原话。无法复用时明确标注历史摘录或重开分支。计划使用原生模式，预览权限和用户正文分开。图片未直传的说明进入飞书回执，原件或地址进入原生请求。两种入口均不由桥解析正文。
5. `cron-materials.mjs` 只绑定主人私聊的受管下载。定时配置保存相对路径、来源消息、文件属性和作用范围。触发时重新获取原消息核对发送者与聊天，再为当前任务创建一次性内存标识。不依赖普通聊天暂存区。

## 点击早于回执（v0.10.82）

有些卡片在客户端可见时，发送方还没有拿到消息编号。`attachment-receipt.mjs` 记录本次发送完成信号。只在编号尚待核对时短暂等待。普通清单在当前聊天的附件锁内维持移除和取用顺序。表单对正在核对的移除请求逐一确认，任一项未通过时阻止同时提交。回执已到的正常点击沿用原路径。

`task-interactions.mjs` 区分模型仍在处理与结果正在投递。只在投递结果时短暂等待，然后重新核对会话、输入卡及请求状态。模型忙、任务取消、确认执行和停止操作不进入此等待。等待上限 1.8 秒。处理旧事件时仍校验原消息和事件标识，重复投递不重复执行。

## 原卡片直连更新（v0.10.81）

`attachments/intake.mjs` 用 `WeakMap` 把同一消息里的部分失败记录关联到暂存成功的文件。先发文件再打开表单时，`side-materials.mjs` 合并这些记录与尚未发送的回执，按同一个失败对象去重。清单尚未展开时标明合并的消息条数，展开后只接受仍有效的文件标识，不依赖行号。

`task-interactions.mjs` 使用飞桥发送卡片时获得的消息编号。`lark-cli.mjs` 对 Bot 的 `PATCH /open-apis/im/v1/messages/om_…` 请求复用 `direct-api.mjs` 的认证缓存。`content` 保留已序列化的卡片字符串。没有直接通道时保留 CLI。预演和额外 CLI 参数不进入这个分支。上层仍负责进度合并、完成优先、替代卡与旧卡失效。

## 输入卡快速重试（v0.10.80）

`card-actions.mjs` 先验证操作者并拦截重复事件。短时间内点击相同按钮时，`canRepeatTaskAction` 只放行带新事件编号的有效重试、已结束输入的重新打开和附件翻页。未提交的表单只有在可恢复的校验失败后才标记为可重试。重试时核对原卡、发送人、聊天、输入令牌和处理状态，再走原提交校验。已经接收的操作和执行确认仍保持单次生效。

## 富文本和附件识别（v0.10.85）

[事件处理器](https://github.com/larksuite/cli/blob/v1.0.101/events/im/message_receive.go) 会把富文本交给 [lark-cli 的转换器](https://github.com/larksuite/cli/blob/v1.0.101/shortcuts/im/convert_lib/text.go)。`event consume` 和 CLI 的 `+messages-mget` 可能提供展平的正文，而直连查询从 `data.items[].body.content` 取得原始结构。测试时用[同一批消息的脱敏样本](../test/fixtures/feishu-post-v01085.json)对照两条路径。

1. `src/feishu/message-content.mjs` 从一份正文同时产生用户文字和有序资源。选择一个语言版本和一组有效段落，优先 `content_v2`，再接上外层 `files[]`。同一消息内按资源键去重，区分同名文件。视频封面跟随视频，不增加图片计数。
2. 展平的富文本和 `md` 节点支持同一行连续的 Markdown 图片、方括号标记与文件、音视频标签。围栏、行内代码、普通文字节点、外部链接不作为资源。空正文后只有文件区时，CLI 可能补一行 `[Rich text message]`。只在对应展平形态中识别该提示。
3. 普通接收、单次输入卡、命令、回查和下载排序使用同一套规则。仅在判断有无要求时检查空白，真实提交使用原文。表单混发先把本条资料绑定到当前选择。失败时保留可修改的清单，成功时不二次下载。私聊普通任务遇到缺件会停止本次提交并提示核对。
4. 转发卡片按可见结构解析。普通入口有正文时按独立资料处理，纯图按附件暂存。输入卡打开时，卡片正文和嵌图归同一次选择，正文不能代替用户答复或触发命令。

### 转发回答（0.10.100）

1. [消息详情](../src/feishu/lark-cli.mjs)通过 `user_card_content` 请求展示结构。[附件接收](../src/feishu/attachments.mjs)核对当前消息和身份。[卡片解析](../src/feishu/card-content.mjs)兼容含完整正文的 `json_card`，不遍历 `json_attachment`，也不根据转发来源查询其他消息。
2. [回答组件](../src/feishu/card-body.mjs)用 `cfb_reply_数字` 标出飞桥生成的回答。标记只用于选择可见组件。旧卡缺少标记时用组合结构识别工具摘要和状态，保留无法确认用途的折叠正文。独立图和组合图按出现顺序编号，同一消息内重复的键只取一份原件。
3. [输入路由](../src/commands/chat-input.mjs)先为当前输入卡占位，再异步回查。[资料清单](../src/commands/side-materials.mjs)分别管理正文、图片及失败项，复核撤回、过期与会话归属。正文不伪装成本地文件，不写入按钮值。
4. [输入适配](../src/attachments/native-upload.mjs)在本轮实际选中的原件中查找对应位置。Codex app-server、Claude stream-json 与 Antigravity ACP 分别承载用户原文、引用资料和原件。上游可以重新组织输入块。继续已验证的原生分支时只传新增资料，原生历史不会随本地移除而消失。
5. [图文分页](../src/feishu/cards/reply-pages.mjs)按序列化字节拆分超出预算的图文回答。续页不重复按钮，每段使用独立发送标识。异步公式升级如果会改变已经交付的续发内容，就保留第一版文字。单条消息的回执不能证明整组送达。

## 暂存、选用与提交（v0.10.79）

1. `attachments/intake.mjs` 将仅有资源的富文本与普通附件送入下载通道。正文、标题与斜杠指令保留。相同资源出现在 `content` 和 `content_v2` 中时只下载一次。主人私聊成功回执的默认合并等待为 120 毫秒，显式设置 `CODEX_FEISHU_ATTACHMENT_ACK_DEBOUNCE_MS` 时沿用指定值。真实下载和飞书网络时间另计。下载持续超过 2.5 秒时，同一聊天共享一个等待提示。
2. `attachments/pending.mjs` 在接收时记录当前会话，按文件对象区分同名附件。`commands/pending-files.mjs` 在主人私聊展示普通暂存区，四份一页。查看和移除都不调用模型。单份移除定位到具体文件，整批移除还核对清单版本和下载状态。接收、取用、移除、撤回或过期后刷新或关闭清单。
3. `commands/task-interactions.mjs` 在打开输入和提交前核对会话、输入归属和规划状态。`commands/side-materials.mjs` 只认领本次连续上传，查看状态或打开列表保留候选。按消息等待下载，同一消息内每份文件单独校验。失败、过期或撤回时保留原输入卡的有效期。提交正文只在校验成功后生效。收齐资料后仍须检查原会话和运行任务。
4. `runtime/steer-generation.mjs` 区分来自表单的明确选择和直接发送的 `/steer`。表单即使未选附件也不会取走其他暂存项。直接发送的命令沿用按顺序取件的行为。三个引擎在最后一次等待后复核任务身份。原生接口已接收或已写入后，记录或飞书回执故障不能把附件重新放回暂存区。

## 插问会话和步骤（0.10.101 更新）

主任务和临时插问并行，主会话当前可继承的原生历史留在分支中。用户点选的[插问操作名](../src/runtime/side-question.mjs)由适配器放到新派生分支的首轮，问题原文另占一块。Codex 检查新建的临时线程，Claude 核对恢复源与新进程，Antigravity 核对新会话及原授权。已有分支续问、无父记录的新会话和主任务追加不带此块。终端专用策略不在桥中复刻。参见[分支与工具对照](native-capability-matrix.md)。

主人私聊的每条插问对应一个短期回答入口。最新回答可把原生会话交给下一轮一次。核验账号、聊天、发送者、会话、工作区、配置和文件后，向原生会话发送本次文字与新增资料。飞桥不把原生历史再拼进同一轮的提示词。原生上下文压缩、缓存与计费仍由客户端和上游处理。

计划占用主会话写入位置。`reserveTurn` 在材料校验后登记主任务，其他普通输入按原队列等待，问题答复、取消和临时插问仍可到达。`runPlanTurn` 走普通引擎入口并传内部模式选项。规划、调整和确认没有历史重放分支，确认只送可见动作。用户答复如带新附件，先回原生问题，再单发新增件并独立记录受理状态。移除只改变当前清单。

[原文交付契约](native-input-contract.md)定义每种允许的内容来源。`task-context.mjs` 只组装原文、来源、用户选中的操作与材料。`task-interactions.mjs` 维护草案、追问、所有权与一次性确认票据。`confirmedPlanText` 同时提供全文核对和主会话提交内容。卡片提示、限制、渠道回执不能混回草案。正文确认使用字面输入，仍经过会话和材料复核。

Codex 原生问题按临时线程单独绑定与撤销。Claude 以原问题文本作答复键。反重力 ACP 可在 `ask_question` 等待时发送 `end_turn`。`acp-client.mjs` 只保留等待中的问题 ID，终态、断开或换会话时释放。`bridge-runner.mjs` 在原生会话内递交文字答复。普通会话保持等待状态，独立请求使用自己的问题卡。只有模型正文包含疑问句或 JSON 时不自动发起追问。

- **Codex**　同配置的侧路请求共享独立 App Server。每条插问有独立的临时线程、通知队列和取消目标。首次按现有规则从主线程派生或临时新建。后续对同一线程调用 `turn/start`。不占用主线程写入权。过期时取消订阅，最后一个引用释放时退出进程。
- **Claude Code**　文字与附件插问都可保留现有无工具、无 MCP、非持久化的 stream-json 进程。有效句柄只由最新回答持有。继续时验证来源、工作目录、用户、账号、权限与选中附件，只传增量。最近 20 组的窗口只用于新问与旧卡重建，不关闭正在使用的流。
- **Antigravity**　仅在客户端支持恢复且能验证原生记录时保留临时会话引用。每轮释放进程和账号租约。对同一进程内、同一配置目录及同一父会话的 `session/fork` 调用按顺序执行，避免并发检查点冲突。锁只保护原生复制请求，回答、工具、其他父会话的复制仍可并行。取消等待不发起复制，失败不重放。不同 Bot 进程和外部工具没有共享此队列。
- **独立分支**　插问不会因为缺少父 ID 自动复制本地主聊天记录。从已经用过的旧回答另问或移除历史附件时，附带该回答可用的问答和保留件，结果标明范围。`sideHistoryText` 只序列化问答字段，三个适配器把它单独放入文字块。本次用户正文、附件和显示提示始终分开处理。CLI 继续当前分支时可能看不到主任务后来新增的内容。源记录改变、开始提交或状态不明时不自动重试。
- **卡片**　只接收当前任务的原生工具事件。按调用编号合并开始与终态，沿用普通卡片的步骤组件、折叠与显示设置。参数、工具输出和内部推理不进入步骤面板。先停止并收束进度写入，再显示最终结果。

## 主人上传与原生二进制输入（v0.10.87）

下载后仅对身份已核验的主人私聊，核验托管目录、原消息目录、真实路径、文件类型、硬链接数和属性。进程内标记不写入按钮或定时任务。重启后定时任务先重新核验原消息、发送者、会话、账号、相对路径和文件属性，才恢复原件传输资格。标记不授予工具执行权。

飞桥读取文件头以判断类型、轨道或原生引用资格，并核验原件身份。Codex app-server 把原话与文件地址分成不同文本块，只有需要传输信息才追加第二块。Codex 在有候选音频时查询本次 CLI 的 `model/list` 与 `inputModalities`。Claude 使用 PDF 文档块，把可用的文件提及放在图像之后，并保证原生斜杠命令在最后。Antigravity 按初始化声明选择 image、audio、resource 或 resource_link。普通输入、独立请求和追加都核对当前能力。编码前重新检查文件描述符，无法构造完整消息时明确失败，不自动重试。实测 1.6.3、1.6.4、1.6.6 主请求只保留链接地址，故为核验过的主人直传件另附一次 JSON 地址，不增加行为指令。

## 并行插问与输入归属（v0.10.86）

每个规划和独立请求以随机请求编号登记。进度更新、取消、答复、分支关闭及 `active-runs.json` 的记录均随请求走。插问、进度回顾、审查和差异解释可与规划并行。规划与普通主任务不能同时写入。同一聊天只维护一份当前计划和一个默认接收文字及附件的输入位置。已有插问在运行时，可继续打开新卡。计划卡尚有资料时，明确发送 `/btw 问题` 可另行插问，已选资料留在原卡。

Codex 从已保存的父线程 `thread/fork` 出临时线程。Claude 通过 `--fork-session` 和 `--no-session-persistence` 派生请求。Antigravity 对可受管的历史使用 `session/fork`。这些请求各有返回通道，同一配置的 Codex 分支可以共用独立进程。父任务仍保持单写者。原生记录不可用时，按各引擎既有回退规则明确标注历史来源。工具可能共用文件系统，多个请求修改同一文件时仍需协调。

`/steer` 向现有任务追加输入，保持原有串行投递、目标检查与清队列代次。插问由独立通道调度，桌面普通任务的并发设置不参与插问准入。每条独立请求按真实引擎进展更新空闲时间，进度卡定时重绘和静默提醒不会续期。等待用户选择时使用输入有效期。

## 独立请求的进度（v0.10.78）

`task-interactions.mjs` 共用等待卡、步骤展示和问题卡。独立请求只订阅各自线程。计划走主运行器，对时序、授权、失败及终态执行同一套检查。提交前使用配置的空闲时限，提交后由引擎运行器管理超时。只投递公开事件的工具名与状态，不把原始输出、内部推理或密钥拼进卡片。

同一等待消息的进度更新串行执行。常规进度间隔至少 1.5 秒，短暂阶段合并 350 毫秒。没有新阶段时，第一分钟每 10 秒刷新，之后每 30 秒刷新。进度连续写入失败两次就停止刷新，结果依然尝试发送。

v0.10.85 在最终答复到达时停止刷新。若已发出进度 PATCH，最多等待 1.5 秒再决定是否另发。首张卡尚无回执时沿用从创建开始的 1.5 秒预算。写入完成后优先覆写原卡。若另行投递成功，待旧发送和进度写入结束后，仅对本次初始 POST 返回的等待卡消息编号尝试撤回。撤回失败时关闭旧卡按钮并保留状态提示。未确认送达时不以清理代替答复。

私聊中的慢命令由 `watchCommand` 提供延后提示，不持有命令结果，不修改命令参数或重复执行。`sessionStamp` 对齐新会话中未设置的可选字符串与存储层的空字符串，实际线程、模型、工作区或账号变化仍使原操作失效。

## 输入附件与代码审查（v0.10.77）

`side-materials.mjs` 在下载前预留位置。每份已接收资料分配独立随机标识，按发送顺序展示。`attachment-receipt.mjs` 单独发送清单，合并正在传输时的后续变化，同一清单串行更新。下载较慢时先显示接收状态。只有经飞桥本身发送并返回的消息 ID 才能用于更新。提交不等待清单的网络回执，实际材料仍须完成下载和校验。原表单在提交前保持不变。

Codex 审查使用新的只读临时线程，向 `review/start` 提交 `custom` 目标。创建线程时匹配当前模型、渠道和推理档位。只接受对应线程、对应轮次已完成的 `exitedReviewMode` 及成功终态，忽略重复的普通消息。接口明确拒绝该方法时才走一次 `turn/start` 并标记文字审查。其他错误不重放。详见 [Codex 协议](https://developers.openai.com/codex/app-server/) 和[同版本接口处理](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/app-server/src/request_processors/turn_processor.rs#L474-L502)。

## 临时插问与原会话规划

1. `src/commands/chat-input.mjs` 在普通队列之前认领一次输入。`side-materials.mjs` 只处理同一主用户私聊的本次附件。先上传后发命令时只认领本次连续上传的消息，按消息 ID 取走对应文件和回执。先开卡再上传时先占位，再异步下载。普通消息入口不扫描磁盘，不启动额外模型请求。
2. `task-interactions.mjs` 先投递等待卡，同时准备请求。文件下载完成、发给引擎前、计划确认时和主任务出队时分别检查适用的身份、会话及文件状态。确认卡只带短期标识。`planInputId` 只在内存合成事件中传递，重复消费失败。
3. 仅临时插问走以下分支。Codex 通过独立客户端向 `thread/fork` 请求 `ephemeral: true` 和 `excludeTurns: true`，禁止用第二个写进程恢复父线程。Claude 使用非持久分支和 stream-json。反重力只对可信受管目录调用 ACP `session/fork`，临时子会话经校验且空闲才清理。各引擎的授权、降级和交互差异见[当前能力矩阵](native-capability-matrix.md)。
4. 答案终态与退出清理并行。只在通过终态校验后投递，保留在途记录到清理完成。`sideResultWaitMs` 记录引擎完整答案就绪到开始更新卡片，`sideResultPutMs` 记录开始更新到飞书接口成功回执，`sideResultAckMs` 为两段之和。区分原卡更新和新卡回退。指标不含手机绘制时间，不写入问答内容。

## 聊天框输入、任务队列与正文更新（v0.10.75）

`src/commands/chat-input.mjs` 在消息去重和撤回检查后、普通任务排队前，认领同一主用户私聊的一次文字回复。卡片表单与聊天框共用同一标识，提交时再核对身份、会话、渠道、任务或计划。独立请求计入在途计数，补充要求复用已有 `/steer` 路径。持续目标先生成确认卡，只有确认后才投递到原引擎。未命中输入时沿用普通对话路径。

`src/commands/queue-controls.mjs` 按聊天和入队序号定位消息，单条移除只查未出队的条目。批量操作在确认和实际清除前两次核对队列与任务。第一轮启动时可接受同一任务首次获得原生会话编号，必须同时核对任务对象、消息、会话、账号和工作区。队列变动合并通知当前卡片。`src/sessions/local-title.mjs` 只从新会话早期文字提取短标题，随原历史写入，不调用模型。反重力可随后返回自己的自动标题，手工命名优先。

`src/feishu/cards/managed-card.mjs` 对首段非空正文单独放行一次。先前的进度更新在途时仍保持顺序，后续文字继续合并节流。`firstBodyWaitMs` 记录首次观察到正文至开始提交可用正文的等待，`firstBodyPutMs` 记录该次提交至接口成功返回，`firstBodyAckMs` 记录两者之和。`buttonFormAckMs` 记录收到按钮至输入卡发送完成。以上均不含手机的最终绘制耗时。

## 单任务交互与临时请求（v0.10.74）

普通消息继续经过原队列和热进程池。`src/commands/parser.mjs` 按命令决定是否可立即处理。`src/commands/task-interactions.mjs` 在主人私聊中管理临时请求、表单、方案和差异快照。`src/feishu/cards/task-controls.mjs` 负责构造飞书卡片。交互回调复用原有主人校验。计划确认和持续目标回到原执行链，排队取出时再次检查会话与设置。插问、回顾、审查各自使用当前渠道的独立请求。规划占用主线程。确认事件的身份由进程内一次性凭据提供，不能由飞书消息字段构造。确认不能转为目标追加或普通重试。两次同名请求仍按事件区分。

代码差异来源由 `src/commands/changes.mjs` 标记。Codex 取本轮聚合差异，Claude 取成功的结构化编辑结果，反重力取 ACP 成功编辑的前后文本。只在显式 `/diff git` 时读取 Git 仓库，避免普通消息触发目录扫描。快照最多 8 份，各 384 KiB，30 分钟内可查看。大变更和过滤项明确标注。逐项、逐页在原卡更新，失败时回退到新卡或文本。

飞桥 FeiBridge（原 Codex Feishu Bridge）由 **桌面管理层（Electron 统一三引擎控制台）** 与 **Bridge 消息执行层（Node.js 多引擎运行内核）** 组成。桌面客户端负责安装运行时、管理三引擎受管 Bot、账号与渠道凭据、跨引擎 MCP / Skills、进程生命周期与应用内更新；Bridge 引擎负责将飞书消息事件分发给对应的本机 CLI 引擎，并将实时进度与结果回写飞书。

桌面快捷方式显示「飞桥」，窗口与托盘使用「飞桥 FeiBridge」。Windows 通过原 appId、可执行文件名和卸载注册项识别安装。Ubuntu 保留原 DEB 包名、安装目录和启动命令。图标由 `apps/desktop/resources/icon.svg` 统一生成。

## 整体进程架构

```text
Codex Feishu Bridge Desktop (Electron)
  ├── 5 大主视图（总览 / Bot 中心 / 渠道与账号 / 工具与技能 / 系统与诊断）
  ├── 统一创建向导（单 Bot 创建 / 1-16 批量空间工厂队列）
  ├── 多引擎凭据与账号服务（DPAPI / Keychain / Secret Service）
  ├── 跨引擎 MCP 健康矩阵与探针 / Windows Store node_repl 自愈
  └── Supervisor（启停 / 活动任务保护 / 空闲滚动重载 / 限频恢复 / 更新保护）

飞书客户端
  -> 飞书开放平台 Bot
  -> lark-cli 长连接事件监听 + 可选 HTTPS Keep-Alive 直连发卡/回写（lark-secret.bin）
  -> codex-feishu-bridge.mjs（单 Bot 独立进程；启动后立即清除子进程环境中的 FEISHU_APP_SECRET）
  -> 本机 CLI 进程（仅列关键参数，三种引擎均支持 30 分钟空闲保活）
       ├── Codex CLI        -> codex app-server --listen stdio://
       ├── Claude Code CLI  -> claude -p --input-format stream-json --output-format stream-json --verbose
       └── Antigravity CLI  -> agy acp --process-per-session
  -> 本机工作空间 / 引擎会话库 / 共享工具库 / 内置 feishu_bridge MCP
  -> Bridge 实时回写飞书进度卡片、交互控制卡片、公式与授权文件附件
```

桌面客户端安装包内置 Node.js、`lark-cli` 与版本匹配的 Bridge 引擎。普通安装用户无需手动运行仓库脚本；仓库中的 PowerShell、watchdog 和旧网页控制面板仍作为高级兼容层保留，但同一个 Bot 不能同时由两套管理器接管。

## 数据与隔离边界

### 单 Bot 独立边界

每个受管 Bot 拥有独立的：

- 飞书应用身份与 `lark-cli` profile
- 独立工作空间目录（`workspace`）
- 独立 Bridge 运行目录（PID、单实例锁、运行日志、活动任务标记与恢复状态）
- 独立浏览器反检测隔离目录（自动注入每 Bot 专属 `PLAYWRIGHT_MCP_USER_DATA_DIR`）
- 独立的自动启动与默认权限策略配置

### 按引擎的目录与共享策略

| 执行引擎 | 配置 / Home 边界 | 共享工具库 | 跨 Bot 共享会话 |
| --- | --- | --- | --- |
| **Codex** | 继承全局 `~/.codex` 或绑定受管隔离 `codex-homes/<space>` | 按 Codex Home 独立管理，支持差异预览与迁移 | 同 Codex Home 共享 `state_5.sqlite` / rollout / 共享目录 |
| **Claude Code** | 每 Bot 独立 `<dataRoot>/claude-homes/<bot>`（隔离原生配置与会话文件） | 共享 `<dataRoot>/claude-tools`（`.mcp.json` 与 `.claude/skills`），项目配置由 CLI 发现，共享禁用项不显式添加 | 共享 `<dataRoot>/claude-shared-sessions`，原 Home 原工作区续接 |
| **Antigravity** | 共享 `<dataRoot>/antigravity-home`（第三方 Gemini API 渠道隔离独立应用数据目录） | 共享 `<dataRoot>/antigravity-tools`（`.mcp.json` 与 `.agents/skills`） | 共享 `<dataRoot>/antigravity-shared-sessions`，跨进程租约防并发 |

### 主用户身份边界与安全凭据存储

- **当前会话与共享目录**　每个 Bot 按聊天保存 `currentSessionId`。共享目录决定可见范围，排序只用于展示。未绑定的聊天首次对话新建会话。启动时身份未核实的跨 Bot 绑定保留到授权事件到达，旧版单会话记录继续按原 ID 接续。
- **跨 Bot 主用户归属**：支持通过首次私聊自动绑定或在 **系统与诊断** 中显式指定飞书 Union ID（`on_*`），统一界定三引擎受管 Bot 的主用户私聊共享权限。
- **操作系统安全凭据存储**：第三方渠道 API Key、官方账号加密快照按引擎分目录加密存储（`provider-credentials`、`claude-provider-credentials`、`antigravity-provider-credentials`），可选的飞书直连加速凭据按 Bot 加密存为 `managed-bots/<name>/lark-secret.bin`。Windows 使用 DPAPI、macOS 使用 Keychain、Linux 使用 Secret Service（拒绝不安全的 `basic_text` 明文回退）。密钥仅在子进程启动时按需注入内存，其中 `FEISHU_APP_SECRET` 在 Bridge 进程初始化直连客户端后立即从 `process.env` 删除，不落盘明文也不泄露给子 Agent 进程。

## 桌面管理层核心模块

- `apps/desktop/src/main/index.cjs`：Electron 主进程、安全存储初始化、IPC 路由、无头截图模式、托盘生命周期（含统一退出保护、冷启动并发自启恢复、可选托盘释放界面与按需后台轮询调度）。
- `apps/desktop/src/main/services/supervisor.cjs`：三引擎受管 Bot 统一无黑窗直接启停（Windows 不再经由 PowerShell 包装脚本产生多余 `conhost.exe`）、活动任务感知、空闲滚动重启、每 Bot `cloakbrowser` 隔离目录注入、三引擎统一 `idleTimeoutMinutes` 下发与限频崩溃恢复。
- `apps/desktop/src/main/services/lifecycle-helpers.cjs`：冷启动受控并发自启恢复（并发度 8）、托盘退出活动任务规划与优雅并发停机（并发度 6，不篡改 `autoStart`）。
- `apps/desktop/src/main/services/lark-secret-store.cjs`：飞书 `App Secret` 在线校验、OS 安全存储原子加密落盘（`lark-secret.bin`）与清除，不接触 `lark-cli` 私有 keychain。
- `apps/desktop/src/main/services/android-phone.cjs`：ADB 运行状态检测、Android 11+ 无线配对、端点记忆重连与三引擎 `codex_android_control` MCP 一键注册。
- `apps/desktop/src/main/services/safe-cache-cleaner.cjs`：严格白名单范围的安全缓存扫描与清理（仅覆盖更新器缓存与临时运行缓存，严禁触碰 Bot 配置、凭据、会话、工作区与浏览器目录）。
- `apps/desktop/src/main/services/desktop-settings.cjs`：客户端偏好（开机启动、关闭到托盘、托盘隐藏 3 分钟后释放界面进程、主用户归属 ID、`idleTimeoutMinutes`）持久化与校验。
- `apps/desktop/src/main/services/workspace-factory.cjs`：统一三引擎 `1-16` 批量空间工厂队列、预览、扫码注册与安全回滚。
- `apps/desktop/src/main/services/provider-manager.cjs` / `openai-accounts.cjs` / `protocol-proxy.cjs`：Codex 渠道目录、OpenAI 官方多账号池及本机回环 Chat Completions -> Responses 转换代理（`mimo2codex`）。
- `apps/desktop/src/main/services/claude-providers.cjs` / `claude-accounts.cjs` / `claude-reconfiguration.cjs` / `codex-reconfiguration.cjs`：三引擎渠道与账号管理、带 `stoppedByUpdate` 崩溃恢复保护的待重载队列，以及人工启停/重启/删除后的自动队列清理。
- `apps/desktop/src/main/services/antigravity.cjs`：Antigravity 运行时检测、官方登录快照、原生 Gemini API 渠道验证与隔离配置管理。
- `apps/desktop/src/main/services/mcp-health.cjs` / `capability-migration.cjs` / `claude-capabilities.cjs`：跨引擎 MCP 健康矩阵、无副作用探针与跨引擎 MCP / Skills 选择性迁移。
- `apps/desktop/src/main/services/windows-store-codex.cjs`：Windows Store `OpenAI.Codex` 缺包/权限导致的 `node_repl` 启动异常自动诊断与自愈。
- `apps/desktop/src/main/services/updater.cjs` / `linux-release-updater.cjs` / `update-recovery.cjs`：Windows 与 Ubuntu GitHub Releases 检查、校验、在途任务保护安装及升级后受管 Bot 恢复。
- `apps/desktop/src/renderer/`：5 大主视图（`overview.js`、`bots.js`、`providers.js`、`capabilities.js`、`system.js`）及统一创建向导、详情抽屉组件。

## Bridge 执行层核心模块

- `codex-feishu-bridge.mjs`：单 Bot 执行入口与高层编排，依据 `CODEX_FEISHU_ENGINE` 路由到对应引擎适配器；三引擎默认热会话保活时长统一为 30 分钟，启动初始化直连客户端后立即清除 `process.env.FEISHU_APP_SECRET`。
- `src/feishu/direct-api.mjs` & `src/feishu/lark-cli.mjs`：合规飞书 HTTPS Keep-Alive 直连客户端（per-app single-flight `tenant_access_token` 缓存、401 刷新、429 退避、日志脱敏），显式提供凭据时走直连，无密钥或非 Bot 场景自动无感回退 `lark-cli`。
- `src/feishu/cards/`（`run-card.mjs`、`managed-card.mjs`、`action-cards.mjs`、`control-card-format.mjs`）：首包 Leading-Edge 流式进度卡片、三引擎统一 `/model` & `/provider` Card 2.0 交互表单，以及终态单条蓝色折叠条（保留最近 20 条步骤明细，不自动展开红色报错框）。
- `src/codex/app-server-client.mjs` & `app-server-protocol.mjs`：Codex `app-server` stdio 通信、线程/轮次/流式 `/steer` 构造与空闲热复用。
- `src/claude/cli-client.mjs` & `src/claude/runtime.mjs`：Claude Code 原生 CLI 会话管理、流式输入 `/steer`、3 分钟上游静默非强杀提示、超时原因精准上报（不再被 `keepAlive` 中断掩盖为 `USER_STOP`）及跨 Bot 共享会话目录。
- `src/antigravity/acp-client.mjs` & `src/antigravity/runtime.mjs`：Antigravity 原生 `agy acp` 协议桥接、官方账号锁与跨 Bot 共享会话租约。
- `src/runtime/event-dispatcher.mjs`：飞书事件排队、并发门控、重启后旧消息宽限窗口过滤与续调度。
- `src/runtime/run-watchdog.mjs` & `src/runtime/run-activity.mjs`：三引擎统一空闲无进展看门狗（默认 60 分钟，单轮总时长不限）、活动进度解析及卡片静默提示渲染。
- `src/runtime/single-instance-lock.mjs`：单实例文件锁与陈旧僵尸锁安全接管。
- `register-codex-feishu-bot.mjs`：飞书开放平台扫码创建应用、自动配置权限预设与写入本地 Profile。

## 会话管理与两步删除模型

切换 Codex 渠道或账号后，首次发送按新渠道创建原生线程。成功收到有效回复后，`archiveAfterHandoff` 持侧栏锁核对上一条线程与新线程，只对归属明确、可恢复且未被另用的旧线程调用 `thread/archive`。原件仍由原生归档管理。标题修复只针对带承接前缀的字段，保留首条消息。自动归档和全量索引同步分别控制。

`src/codex/desktop-catalog.mjs` 处理独立的 `sqlite/codex.db`。只匹配 `host_id=local` 且主机类型为本机的精确线程号。删除计划包含当前和历史的 `.jsonl`、`.jsonl.zst`、桌面目录行及本机状态行的快照。确认时重新核对，桌面目录使用事务和版本号更新，完成后复查。桌面应用内存中的旧列表可能要到下一次刷新才会更新。

独立的 `.codex-global-state.sqlite` 只核对全局的项目归属提示、目录映射、置顶列表和本机未读标记。按目标 ID 计算快照并保留同一数组中其他 ID。账号权限、云端未读记录和其他偏好保留。

- **Codex 会话列表**：`/list` 合并当前 Bot 绑定、`state_5.sqlite`、`sessions/**/rollout-*.jsonl` 及其 `.zst` 压缩版本、`session_index.jsonl`、`.codex-global-state.json` 及同一 Codex Home 下其他实例绑定，并标注来源。压缩文件只读文件名和属性。
- **Claude / Antigravity 共享会话**：通过跨进程锁与单会话租约管理共享目录；跨 Bot `/switch` 会保留原始工作区与原生会话 ID，同时拒绝两台 Bot 并发操作同一会话。
- **两步安全删除**：
  1. `/delete <序号|范围>` 仅生成并锁定当前列表对应的目标会话快照预览。
  2. `/confirm delete <序号>` 在有效期内二次核验活跃状态、会话归属与路径边界后执行清理。按原生 ID 一并核对跨渠道历史。Claude 和 Antigravity 将删除标记与受管 Bot 的本地会话缓存置于同一共享目录锁保护下。Antigravity 自有侧栏对话仅解绑，其余受管记录按预览清理。

Codex 的 `/delete empty-cache` 只检查本 Bot 当前私聊。对照内存与磁盘，排除当前会话、使用过的会话、命名或设置过的会话及有待处理输入或渠道历史的记录。确认时重新核对，原子写入本地会话文件后才更新内存。不会访问原生线程删除流程。

Claude 与反重力的 `/delete empty-cache` 单独检查受管 Claude 环境空目录和反重力 CLI 零步空摘要。共享库锁内重新核对所有受管 Bot 的缓存、租约、在途记录和原件。Claude 只移除仍为空的目录，反重力在事务里逐条校验摘要。个人 Home、自定义路径、工作区和二进制缓存不参与。

原生文件删除与数据库操作不能保证跨文件回滚。部分失败时请按回执重新核对。`/delete residue` 在主用户私聊中独立预览已标记删除的旧缓存，使用一次性确认码。任何删除操作均不会删除工作区源代码、渠道密钥、运行日志或飞书聊天记录。
