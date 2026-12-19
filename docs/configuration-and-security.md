# 配置与安全边界

## 等待卡的可见内容（v0.10.78）

本次变更沿用主人私聊与卡片开关。进度只显示引擎名称、预定义阶段、用时和静默时长。按钮仍使用原有操作标识，阶段事件不携带原始提问、推理文本、工具参数、搜索词、路径、账号或文件内容。进度提示不触发额外的模型调用，不授予新权限。慢命令的等待卡没有取消按钮。插问的取消按钮只作用于对应的独立请求，不能撤销此前已经发生的操作。

## 附件清单和原生审查（v0.10.77）

附件清单只在主用户私聊出现。它会在飞书中显示处理过的文件名。回调只传输入令牌、随机项目编号或页码，不传本地路径、资源密钥、表单正文或文件内容。移除需核对发送者、聊天、清单消息、会话、渠道和任务。移除只解除本次引用，不删除磁盘文件，也无法撤回已经提交的内容。清单更新失败不影响最终材料校验。

Codex 原生审查沿用当前渠道，在独立的临时目录内以只读线程处理已过滤的变更片段。禁用命令、图片查看、联网和 MCP，拒绝额外授权。审查不自动读取整个仓库，不放开主任务的权限边界。原生审查和文字审查都可能消耗当前渠道额度。

## 一次输入的范围（v0.10.76）

输入卡只在主用户私聊接受同一发送者的下一条文字或本卡表单。主输入有效期 10 分钟，规划追问受本次规划总时限约束。重启后临时状态失效。补充要求只送往原任务。持续目标须查看并确认预览。按钮不提升引擎权限。

计划、调整、插问、追问和补充要求可以先接收图片或文件。纯附件不占用文字提交次数。确认计划前会核对附件，文件撤回、被替换、不可读或超过原有有效期时请重新提交。下载文件沿用原有存放策略。取消输入、清除插问记忆都不会删除聊天和本地文件。常见 UTF-8 文本资料会附带最多 48,000 字的合计摘录，其他文件是否能读取取决于引擎。仅提供路径时 Claude 插问不会主动读取。

队列操作使用短期随机标识。消息预览只出现在本聊天的私聊卡片上。单条移除不触及在途任务，批量确认两分钟有效。会话名在本机从早期文字提取，跳过常见敏感格式，不能确保识别全部隐私。敏感项目可在创建时直接指定中性标题。请勿在飞书消息中填写凭据。

## 插问、计划与工具权限

Codex 和反重力插问默认按只读问题处理。主人私聊在已有配置允许时可以调用工具，明确要求操作可能修改同一工作区或外部状态。Codex 只有在主人身份和原有完全访问设置均已核对时才复用工具配置。反重力沿用当前模式，CLI 插问不弹出额外授权。Claude 插问禁用工具与 MCP。三者均不把插问写回主对话。计划仍按独立只读请求处理，确认执行才交回主任务。不要把“独立对话”当作文件隔离。

优先复用当前渠道、账号与会话对应的原生记录。部分客户端记录或尚未落盘的历史只能使用飞桥近期文字（最多 12 条，合计 12,000 字）。插问上下文较多时会增加输入量。Codex 和 Claude 的临时追问最多引用 20 组问答文字，缓存 30 分钟，进程内最多 64 条回答入口。点击「继续插问」会复用该条原附件。`/btw clear` 清本会话的飞桥插问记忆。审查和解释最多提交 24,000 字可展示的差异。上游服务有各自的数据保留策略。

交互卡片的输入通过表单或聊天框传递。确认与选项使用短期随机标识，选择方案不授予工具权限。重启、过期或会话发生变化后需重新预览。分支共用文件，删除仍按原流程核对，分支不会继承原会话的删除范围。差异只供主人私聊查看，可能包含源代码。过滤规则只能识别常见敏感文件及凭据形式。不要将含保密信息的文件或代码交给无权处理它们的渠道。

公开源码、桌面客户端本机数据与真实运行凭据必须严格分离。日常使用应全部在桌面客户端内完成配置，不要把真实密钥、Profile 或本机配置复制回 Git 仓库。

## 三类数据边界

### 1. 可以提交到公开仓库

- Bridge 引擎与桌面客户端源码、测试脚本与打包配置
- PowerShell 启停、watchdog 与 doctor 兼容脚本
- `.env.example` 与 `bridge.instances.json` 示例模板
- 不含任何真实用户路径、邮箱、域名、App ID、密钥或二维码的公开文档与示例截图

### 2. 仅保留在本机（严禁提交）

- 桌面客户端数据目录（`<dataRoot>` 下的 `managed-bots/`、`desktop-settings.json`、`workspace-factory.json`、`*-shared-sessions/`、`claude-tools/`、`antigravity-tools/`、`claude-providers.json` 等）
- 旧脚本模式的 `bridge.instances.local.json`
- `.lark-cli/`、`.codex/`、真实 `config.toml`、`claude-homes/`、`antigravity-home/`
- 会话数据库、rollout / JSONL 对话记录、附件下载目录、运行日志与真实工作区文件

### 3. 必须作为秘密严格保护

- 第三方 API Key、OAuth Token、Refresh Token、飞书 App Secret、Cookie
- 飞书扫码授权二维码与临时授权网页
- 浏览器扩展控制桥 Token（例如 `bridge-token.js`）与 MCP 鉴权环境变量

## 三引擎安全凭据存储

桌面客户端通过 Electron `safeStorage` 对所有第三方渠道密钥与受管账号快照进行加密存储，并按引擎分目录管理：

- Codex 渠道凭据：`provider-credentials/`
- Claude Code 渠道凭据：`claude-provider-credentials/`
- Antigravity 渠道凭据与官方账号快照：`antigravity-provider-credentials/`
- 飞书直连加速密钥（按 Bot 可选）：`managed-bots/<bot>/lark-secret.bin`（绝不读取 `lark-cli` 私有 keychain，保存前先经飞书官方接口在线校验）

各平台加密后端：

- **Windows**：Windows DPAPI
- **macOS**：macOS Keychain
- **Linux（Ubuntu）**：Secret Service（若系统未启用密钥环，客户端明确拒绝降级到 Electron 不安全的 `basic_text` 明文后端）

安全规则：

- 配置文件（JSON / TOML）只保存凭据引用（如 `envKey`），不写入明文 API Key 或 `App Secret`。
- 飞书直连密钥（`FEISHU_APP_SECRET`）仅在启动受管 Bot 时由桌面端解密后通过内存环境变量一次性传入；Bridge 进程在启动初始化 `createLarkClient` 后**立即执行 `delete process.env.FEISHU_APP_SECRET`**，确保 Codex / Claude / Antigravity 子进程、`lark-cli` 与工具终端均无法读取该密钥。
- 新增或更换渠道密钥前，客户端先执行真实的模型目录拉取与最小连通性测试；验证失败不会覆盖原有可用凭据。
- 日志、诊断卡片与 UI 均不回显完整密钥；MCP 编辑器保存时会自动拦截内联明文 `sk-...`、`Bearer ...` 或 `secret`/`token` 字段，强制要求使用环境变量引用（`${ENV_VAR}`）。
- `codex_android_control` MCP 默认启用 `strict` 护栏，自动拦截支付/转账界面、密码/验证码输入框、应用安装器与高危系统确认按钮，需在飞书获用户显式确认后才允许放行。

## 主用户身份边界与运行保护

- **跨 Bot 主用户飞书归属**：在 **系统与诊断** 中配置 `on_` 开头的飞书 Union ID（或留空由首次私聊自动绑定），用于统一界定跨 Bot 私聊共享会话的合法归属者，防止非主用户误访问或误操作跨 Bot 会话。
- **三引擎统一空闲超时与 30 分钟热会话保活**：在 **系统与诊断** 中设置 **空闲无进展自动中止**（默认 `60` 分钟，可选 `60` / `120` / `240` 分钟或 `0` 关闭），用于单轮任务连续无进展时兜底中止；与之独立的**热会话保活时长**在三引擎中统一默认为 **30 分钟**（单 Bot 默认上限 1 个热会话），用于半小时内免冷启动续聊，超期自动回收。
- **浏览器自动化隔离**：桌面端启动受管 Bot 时，自动为每个 Bot 注入独立的 `PLAYWRIGHT_MCP_USER_DATA_DIR`，确保多 Bot 并发使用 `cloakbrowser` 时互不冲突且不污染用户主浏览器配置；需复用用户已登录态的站点操作则统一经由 `codex_browser_control`（本机 `:18795` 扩展桥）。

## 会话清理边界

删除只按显式绑定和已记录的原生 ID 确定范围。确认前复核调用者、历史关联、指定存储根目录和在途任务。共享库保留删除标记，避免其他 Bot 用旧缓存恢复已删除会话。不会按标题相似度、时间或目录批量猜测关联。

主用户可在私聊中用 `/delete residue` 单独核对旧版留下的已删除缓存，确认码不得用于其他聊天。Codex 清理范围限于受管目录的指定索引和关联表。日志、备份、外部云端记录及工作区不在清理范围内。

`CODEX_FEISHU_AUTO_ARCHIVE_HANDOFF` 默认开启，设为 `0` 可关闭。仅在目标渠道首轮成功后尝试原生归档。置顶、手动命名、另有绑定或状态不明的线程保留。`CODEX_FEISHU_SYNC_SIDEBAR` 仍独立控制侧栏同步。

确认普通删除可移除预览中已关联的压缩原件和归档。`/delete residue` 遇到这些原件则会跳过。独立桌面目录仅处理经过主机和线程双重核对的本机记录。若发现桌面正在重建索引、数据库结构异常或目标状态变化，请稍后重新预览。

`/delete empty-cache` 限主用户私聊。Codex 仅检查当前 Bot 当前私聊内从未使用且未选中的空记录。有身份冲突、重复编号、文件链接、在途任务或待处理输入时不执行清理。保留自定义标题、渠道历史与会话设置。Claude 检查默认受管 Home 中无绑定、无原件的空目录，反重力检查从未使用的受管 CLI 摘要。三者均需单独确认，确认码与聊天、用户、清理类型和预览快照绑定。

## 旧脚本实例配置（兼容模式）

公开仓库的 `bridge.instances.json` 只作为格式示例。维护历史脚本部署时，真实配置应写入已被 `.gitignore` 忽略的：

```text
bridge.instances.local.json
```

同一 Bot 严禁同时由旧 Windows 计划任务 watchdog 与桌面客户端接管。旧脚本配置中同样只允许保存 `env_key` 引用：

```toml
[model_providers.example]
name = "example"
base_url = "https://api.example.com/v1"
wire_api = "responses"
env_key = "EXAMPLE_API_KEY"
```

## 公开文档截图隐私规则

发布到 `docs/assets/` 的截图必须满足**零个人敏感信息**：

- **优先方式（推荐）**：使用客户端内置的隔离无头截图环境变量（`CFB_DESKTOP_CAPTURE_PATH`、`CFB_DESKTOP_CAPTURE_VIEW`、`CFB_DESKTOP_CAPTURE_DATA_ROOT`、`CFB_DESKTOP_CAPTURE_HOME`），在完全独立的虚拟目录中填充示例数据并清除宿主环境变量（如 `USERPROFILE`、`CODEX_FEISHU_*`、`*_API_KEY`）后生成截图，再逐张人工视觉核验。
- **补充方式**：若需基于已有截图脱敏，必须使用不可逆实色覆盖（严禁仅做高斯模糊），至少遮挡用户名、真实路径、真实邮箱、真实 Bot/空间名、私有域名、PID、Provider ID 与二维码；可配合校验脚本：

```powershell
node .\scripts\redact-documentation-screenshots.mjs <截图目录> .\docs\assets\desktop
```

## 发布前自检清单

在提交或推送到公开仓库前执行：

```powershell
npm run check
npm --prefix apps/desktop run check
git status --short
git diff --cached --stat
```

扫描暂存或工作区中是否误入敏感模式（示例占位符需人工复核确认）：

```powershell
Get-ChildItem -Recurse -File |
  Where-Object { $_.FullName -notmatch '\\.git\\|node_modules\\|\\.codex-feishu-runtime\\|\\.codex-feishu-attachments\\' } |
  Select-String -Pattern 'sk-[A-Za-z0-9_-]{8,}|fc-[A-Za-z0-9_-]{8,}|app_secret|C:\\Users\\<your-real-user>'
```

任何真实密钥、邮箱、私有中转域名、二维码、Profile Secret 或本机真实路径一律不得进入 Git 提交历史。
