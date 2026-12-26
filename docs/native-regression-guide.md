# 原生能力回归与证据分层

适用于维护飞桥的开发者。最高原则见 [AGENTS.md](../AGENTS.md)。先固定版本和证据，再修改。本文与[逐层清单](audit-and-upgrade-checklist.md)配合使用。**运行中的版本与源码工作区分开验收。**

## 0.10.98 干净环境与进程级传输检查

H93 新增计划收尾用例。原生返回结束后，1.6.4 曾在约 0.93 秒后才写入空闲状态。旧轮询在同批观测中约 6 秒后解除占用。这是受控试验的样本值。桥接层按 E 类单写者边界保留原锁。仅在普通对话或计划明确返回 end_turn、无未完成工具、摘要仍显示运行中时，尝试每 160 毫秒复核一次，最多 10 次。该次数是桥的卡片等待策略，用户未设置，也不限制原生运行时长。它降低了默认两次慢轮询的等待开销。若上游能提供原子空闲回执，应优先使用回执。连续两次明确空闲且会话相同、没有新增活动才可提前回到常规处理。找不到摘要、中途有工具、审批或其他事件时继续原后台流程。用 v01093-native-plans.test.mjs 验证普通对话转计划、延后写入和反例。每次调整必须产生新确认标识，测试临时文件清理失败也须单列。再运行 smoke:native-plans，对比提交次数及原会话归属。

在 Windows 另选一个支持 8.3 名称的隔离临时目录，将测试子进程的 TEMP 与 TMP 同时设为它的系统短名。对照长名时保持物理目录不变。确认短名与长名确实不同。若卷未提供短名，单列该环境为未验证，无需修改卷设置。

- 运行下列专项测试，分别检查真实目录、已选附件、未选附件、目录链接、硬链接、文件变化及目录锁。并发用例每轮由两个独立进程创建共 40 条记录。短暂冲突应恢复，持续拒绝和零等待应退出，已持有锁的令牌不能改变。
- 保留完整引擎和桌面回归。对照测试需在两种目录可用性下运行打包后的桌面程序，确认系统“文档”目录缺失不会造成整个状态读取失败。

~~~powershell
node --test test/model-source.test.mjs test/v01083-antigravity-and-stability.test.mjs test/corrupt-json-and-async-lock.test.mjs test/claude-shared-sessions.test.mjs
~~~

根目录执行 `npm ci` 和 `npm run check` 前，在独立的 Python 3.11 环境安装 `python -m pip install "mcp==1.26.0"`。两组搜索路由测试需要这个 SDK。CI 同时使用 Node.js 24 与根锁文件。不要在有工作凭据的目录运行试验，切勿用真实令牌替代测试配置。

在本机设置 `CODEX_CLI_BIN`、`CLAUDE_CLI_BIN`、`ANTIGRAVITY_CLI_BIN` 为对应原生可执行文件的绝对路径，仅用于测试进程。请使用隔离目录。示例假定这三个变量已就绪。

```powershell
npm run check
npm run check:native
npm run smoke:native-inputs
npm run smoke:native-plans
npm run smoke:bridge-transport
```

[真实进程检查](../scripts/smoke-bridge-transport.mjs)创建临时配置、合成工作区、模拟飞书进程与本机 HTTP 服务，分别启动三个 CLI。每组包含三次输入、重复投递、断线与历史回放。可单跑 `npm run smoke:bridge-transport -- antigravity files`。只测一个引擎时只需设置对应路径。完成后清理该次临时目录。运行记录输出 JSON 行，退出码必须同时核对。

| 用例 | 验证 |
|---|---|
| `plain` | 保留空白、换行与非 ASCII 文本。每个消息仅一次主请求 |
| `files` | 三张图片、一张新图、纯文字。核对四个标识、四份原件、逐轮新增图片与同一会话内的累计图片 |
| `path` | 合成二进制文件、中文及空格路径。核对单次下载、原件字节、服务可观察位置与正文不含文件内容。Codex 另核对原话独立成块 |
| `failed` | 模拟卡片明确拒绝，对每轮只补发一次正文，不自动重做原生回合 |
| `unknown` | 模拟卡片回执丢失。取回前没有自动补发，取回后主请求数不变 |
| `diagnostic` | 仅 Antigravity。对照引用错误、上游 401、没有用量的引用，区分明确结果与未确认 |

`untilProvider` 是写入模拟收件箱至本机服务收到主请求的时间，`untilLark` 是到模拟发送端首次观察到对应正文的时间。记录的 `extra` 指没有按标记归入主请求的本地生成请求。以上均不能推算线上耗时、费用与服务缓存命中。文件类型分项、审批效果、引擎工具集与云端场景仍按下文分开验收。

## 0.10.96 反重力权限与审批

1. 运行 `node --test test/v01083-antigravity-and-stability.test.mjs test/native-consent.test.mjs test/v01088-side-sessions.test.mjs`。在桌面端准备随包引擎后，运行 `node --test test/antigravity-engine.test.cjs test/bot-config-editor.test.cjs`。
2. 使用隔离用户目录、空工作区、回环模型服务和合成凭据。只让工具写本次测试的标记文件。逐一检查旧配置、仅改名称、明确选择、回到默认模式、新旧批量队列和原生规划。不得在真实数据目录试验免审批权限。
3. 保持第一次模型响应尚未结束，通过 `/steer` 追加标记。分别让主任务、追加后的同一进程、新插问和同一分支追问写入不同文件。比对子进程启动参数、ACP 会话 ID、原生审批次数、输入原文和最终文件。`default` 的模式回报不能单独否定或证明进程开关。
4. 注入两条待审批请求及另一工具的完成事件。核对卡片数量和回执尾号，逐一允许、拒绝或取消。重放、冒用、过期及等待 fork 期间撤权都不得执行。独立记录真实飞书文字事件与卡片事件。

## 0.10.95 桌面端独立构建

在全新检出的目录中，先进入 `apps/desktop`，依次执行 `npm ci`、`npm run check`。仓库根目录不要预装依赖。预检会创建 `generated/engine` 并按其锁文件安装生产依赖。反重力渠道校验、模型列表、单会话复用必须使用该副本。核对 `staged-engine-parity.test.cjs` 中 TOML 版本和 ACP 导入测试。随后再单独准备根目录测试环境。不要移除现有工作区的依赖来模拟干净环境。

## 0.10.94 插问专项回归

先运行 `node --test test/v01088-side-sessions.test.mjs test/native-events.test.mjs test/v01083-antigravity-and-stability.test.mjs test/v01090-native-errors.test.mjs`。每次更换 CLI 或分支策略后，在隔离目录用合成材料额外检查下列行为。

1. 从首次插问发送三图，点最新卡片补一图，再只发 22 轮文字。分别计下载批次、进入 CLI 的图片块和 CLI 对本机服务的请求。前两项期望为两批、累计四张。再试纯文字续接、打开旧卡、撤回、过期、清除及账号变化。Claude 保留可用进程，独立新问仍可带最近 20 组插问。点第一张已经追问过的回答，核对本次文字块逐字匹配。历史块仅含第一问和当时的回答，图片只重新提交前三张。核对上一问已撤回时不重建该条文字。最后用文本块各自低于阈值而合计超过阈值的 ACP 输入验证提示和全文传递。
2. 准备 16 条标记主记录，分别模拟无原生 ID、渠道不匹配、父记录无法派生和全新会话。检查主记录标记不会出现于插问输入。缺失提示只出现在有历史可丢失的场景。显式回顾单独验证。
3. 保持主请求未结束，让五条插问使用不同标记，乱序返回。逐条检查分支、主请求、答案卡、工具事件及取消目标。反重力只协调同一父记录的复制，至少五个模型请求同时在途，创建失败不自动重试。进程正常退出不代表每条结果都已送达。
4. 正常的 `standard` 请求若原生默认回报缺少服务档位，不显示例行小字。检查确有差异、配置冲突、原生降级、审批、诊断开关、群聊脱敏和失败路径。主任务、追加、插问分别核对实际权限与工具结果。

## 一次本地检查

在已安装项目依赖的隔离工作目录运行。需要 Node 支持原生测试、标准流和所测压缩格式。此次使用 Node 24.22.3。若 CLI 不在 PATH，可显式指定 `CODEX_CLI_BIN`、`CLAUDE_CLI_BIN` 和 `ANTIGRAVITY_CLI_BIN` 的单个可执行文件路径。不要把账号、令牌或启动参数拼入路径。

```powershell
Get-Command codex, claude, agy, lark-cli -All
node --version
npm run check:native
npm run smoke:native-inputs
npm run check
npm --prefix apps/desktop run stage:engine
npm --prefix apps/desktop run check
git diff --check
```

逐项检查退出码。引擎或协议缺失要记录未验证。以上命令不发布或安装产品。跑构建、桌面测试和临时 Home 实验时，使用独立工作副本与测试数据目录，避免生成目录与在用客户端共享。不要清空个人 Home 或修改实际账号来制造测试条件。

| 检查 | 做什么 | 不足以证明 |
| --- | --- | --- |
| `check:native` | 在临时 Home 检查安装版本。导出 Codex schema，核对 start、steer、恢复、审批、通知和输入枚举。核对 Claude 帮助与控制流初始化以及 ACP 实际声明 | 不发送用户轮次。版本漂移应触发复查，不能据此宣布新能力可用或禁止用户继续使用 |
| `smoke:native-inputs` | 同工作目录两组受控 CLI 和本机模拟端点。分别手工组装与用生产输入构造器，主请求期间追加 PNG，桥新增 3、1，接收端见 3、4。另做三引擎计划首轮对照。核对正文、路径结构和 CLI 模式回报 | 同一协议客户端。没有验证线上答案、费用、全部工具、完整飞书路由或终端。原生改为增量上下文时先核对 A 组 |
| `npm run check` | 语法、工具静态检查、模型登记表和自动化测试。部分公式用例需本机 Chromium | 不是线上全链路 |
| 桌面检查 | 设置、启动参数、权限、数据目录、向导与恢复。按平台单列跳过 | 不能证明真实飞书客户端、已安装升级、登录或另一操作系统 |

两项本机 CLI 检查可以追加 `-- --list-temp` 输出本次临时文件地址，便于本地留证。结果可能含本机账号名和目录。对外分享之前移除地址。测试本身只使用临时目录、生成的无效凭据、隔离配置和本地模型端点。未验证版本需先复核启动行为与目标端点。

## 复现文件和会话问题

1. 记录 CLI 可执行路径、版本与哈希、协议、启动参数、目录、账号类别、渠道、模型、思考强度、服务等级、MCP 和权限。A 直接使用原生界面或协议，B 在相同条件下走桥的对应入口。记录相同点及任何不同。不要让两组并发写同一个原生会话。
2. 使用已知哈希、内容不可从文件名猜出的合成材料。最小混合组含 JPG、PNG、带图表公式的 PDF、扫描 PDF、多表 XLSX、MP3、MP4、C 源码、无扩展名二进制和 ZIP。扩展集见[能力矩阵](native-capability-matrix.md#attachment-evidence)。先测试普通，再测追加、插问和计划，另覆盖调整、追问答复、目标、排队和定时入口。不得使用真实论文、聊天或密钥做外部探针。
3. 比较入站资源标识、下载次数、持久化路径、提交次数、每个输入块、原件哈希、CLI 变换、文本提及、上游测试端文件字节和工具事件。二进制内容和指向原件的地址单独统计。允许 CLI 自身转码，禁止桥自动做内容识别、OCR、音频转写、文档抽取或格式转换。反重力 1.6.3、1.6.4 要分别统计资源 URI、链接和主请求可观察地址。核对已选原件的编辑地址，不能因补地址重复传送媒体，也不能把未核验文件列入补充清单。
4. 同源继续测 A/B/C、D、纯文字、重看 A。分别记录飞书下载、桥的新输入、CLI 自行重放和服务端缓存。再测回到早先的卡片、删掉已选文件、同名替换、撤回、取消、超过有效期及切换身份。关联不明时停止，不能把临时请求变成主任务。
5. 验证五条并行插问的分支 ID、原始输入、回调、取消目标和兄弟任务。用可区分的结果标记证明没有串话。共用工作区不代表文件系统隔离。计划与调整共用主会话。确认前重新校验清单，禁止重新构造材料或跨会话重试。
6. 负对照包括意外正文注入、预设行为指令、转为只读、沙箱升权、MCP 被重复加入、错误自动审批、重放过期票、错误工具终态、旧模型目录、空 ID、截断帧、重复结果和投递未知。用 `node --test test/native-*.test.mjs` 和 `node --test test/v01085-mode-matrix.test.mjs test/v01088-side-sessions.test.mjs` 分组定位。详见[新增 H91 回归项](audit-and-upgrade-checklist.md)。
7. [H92 专项对照](native-input-contract.md)验证无预制行为指令、严格模式下的多线程问题、计划回答与补图、跨模式拒绝、评论边界和界面回执隔离。运行 `node --test test/v01092-native-intent.test.mjs test/native-consent.test.mjs test/native-protocol-drift.test.mjs test/antigravity-acp.test.mjs test/v01083-antigravity-and-stability.test.mjs test/v01088-side-sessions.test.mjs`。Codex 额外检查 `collaborationMode` 与可空的内建指令字段，Claude 检查可选 plan，ACP 实际打开会话后再核对模式。工作目录运行桌面测试之前先在隔离副本执行 `npm --prefix apps/desktop run stage:engine`。
8. 执行 `node --test test/v01093-native-plans.test.mjs` 和 `npm run smoke:native-plans`。后者在隔离目录用安装的 CLI 测试直连和经桥两组，使用相同工作目录、模拟服务、模型、提示词和合成图片。分别运行热进程与逐轮重启。检查主会话 ID、输入原文、原件路径、主请求历史、工具名称和实际入口模式。工具目录同时读取顶层 tools 和 Codex 的 additional_tools。记录辅助请求与主请求的统计边界，不能由目录数量推断已实际调用。
9. 在获准使用的测试 Bot 上，先发普通消息，再发 `/plan`、三张图和要求，调整时只加一张，纯文字修改，再确认。核实最新按钮只生效一次。另测原生提问带媒体、请求审批、拒绝退出、并行插问、第二个端写入、投递失败及取消。记录真实账号测试、飞书接口回执和两种终端显示。不可用时标记未验证。

8. 记录每一层的延迟与请求次数。判断泄漏需要可比较的重复负载、静置、内存、句柄和退出后活动进程。不要用一次工作集快照作判断。将模拟长稳、真实客户端长稳、在线服务和设备显示分别列出。

## 限制审查和升级

| 代码 | 来源 | 应保留的证据 |
| --- | --- | --- |
| A | CLI 或其入口 | 同版帮助、源码、schema 或原生拒绝与边界样本 |
| B | 模型或服务 | 同账号同模型实际回执或服务文档，单列配额与临时故障 |
| C | 飞书平台 | 对应 API、错误码、字段和字节单位，验证分段不截断用户输入 |
| D | 用户明确设置 | 明确来源、覆盖优先级、取消覆盖后的行为 |
| E | 认证、授权、数据和通信安全 | 受保护对象、最小适用范围、正常与错误授权样例 |
| F | 系统与资源 | 可复现实测、平台条件及无损替代 |
| G | 桥自加且缺乏依据 | 优先删除，补正反例并查所有入口 |
| H | 来源待查 | 写明待查原因、验证手段和影响，不称为原生限制 |

每个变更须记录六项信息，依次为限制的来源、原生或平台依据、用户配置、不可避免性、无损替代及回归用例。检查新增输出展示规则是否污染原始输入。引擎差异放在各自适配器内，不使用公共白名单将三个引擎的能力压低到同一范围。

在修改 `scripts/check-native-protocols.mjs` 的版本指纹前，保存旧的差异报告，重做实际调用，更新证据并补不兼容的负对照。模型列表可以由原生协议刷新。新内容块、新权限类型和新会话语义需要单独适配。最终按[L5 计分](audit-and-upgrade-checklist.md)记录通过、失败、未验证和不适用。历史覆盖、命令解析、云端实测及手机验收具有不同的分母。

### 补测提示

- 用 `test/claude-commands.test.mjs` 复现同名渠道地址替换和慢探测回写。用 `apps/desktop/test/native-effort-options.test.cjs` 核实合成凭据不进入状态、真实运行对象仍可用。桌面缓存与原生会话历史的作用域分开验证。
- 模拟升级文件被占用时，分别记录锁实际释放时刻、写回结果、批次和启动次数。建议覆盖 0、330、1350、2300、3200、4300、5500 和 7500 毫秒。首轮即尝试写回，最多 12 次，等待从 20 毫秒起翻倍至单次 750 毫秒，名义等待总计 5010 毫秒，磁盘与系统调度另计。这是桥为本地文件共享冲突保留的重试预算，不限制 CLI 运行时长。持续占用时保留原名单，核对未恢复项、错误码和路径脱敏。不可为了通过检查终止其他进程或手工清空恢复记录。
- 在 `apps/desktop` 运行 `node --test test/v01071-atomic-state.test.cjs test/v01068-stability.test.cjs`。H68-05 必须覆盖临时文件刷盘后与首次改名被拒后换批两种情况，核对下一批的标识和名单、临时文件回收、单次启动。保存前再读属于冲突检测，不能代替单写者约束。
- 旧 CLI 仅在隔离目录启动。对比默认模型与明确指定时的原生确认，再核对实际请求，不得按新版本默认模型名过滤旧版网络回执。

## 回执核验

`scripts/check-audit-receipt.mjs` 是只读工具。运行前单独保存本次计划，运行时记录真实起止时间、版本和目录，运行后保留原始报告和单独回执。不要从结果倒推期望值。以下命令只读取三个文件。第二行演示负向回归。

```powershell
node scripts/check-audit-receipt.mjs plan.json receipt.json report.tap
node --test test/audit-receipt.test.mjs test/native-account-scope.test.mjs
```

| 输入 | 独立记录的字段 |
| --- | --- |
| 计划 JSON | `kind` 取 `tap` 或 `windows-upgrade`，`runId` 为本次唯一编号，`build` 为构建标识，`cwd` 为绝对执行目录，`notBefore` 为本次启动前的 ISO 时间 |
| 回执 JSON | 同一组 `kind`、`runId`、`build`、`cwd`，另有 `startedAt` 和 `finishedAt` 两个 ISO 时间、`status`、数字型 `exitCode`、原始报告字节的小写 `sha256`。终态须为 `completed` |
| 测试报告 | 一次 Node 测试的 UTF-8 TAP 原件。核对发现数、通过、失败、跳过、待办、取消与顶层计划。全跳过不通过。部分跳过的用例仍须单列说明 |
| Windows 报告 | 计划另存 `version` 和 `instances` 数组。每个元素有 `name`、原 `processId`，包含手动启动实例。第三个参数改用 `verify-installed-upgrade.ps1` 最终成功输出的 JSON 文件。核对安装与注册表版本、桌面启动方式、进程变化、名单及连续 60 秒稳定。空名单按首次安装另验 |

示例只展示格式。编号与构建摘要应当换成本次开始前真实记录的值。

```json
{"kind":"tap","runId":"example-only","build":"source-digest","cwd":"C:\\test\\bridge","notBefore":"2026-12-24T03:00:00Z"}
```

脚本校验记录的一致性，无法证明采集者可信。它不启动客户端，不检查实际登录状态，也不授予安装或发布权限。桌面登录、云端生成、飞书端到端和手机端显示分别保留独立证据。桌面相关定向回归可在已安装依赖的隔离目录运行。

```powershell
Set-Location -LiteralPath apps/desktop
node --test test/drawer-isolation.test.cjs test/native-effort-options.test.cjs test/provider-manager.test.cjs test/update-policy.test.cjs
```
