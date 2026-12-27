# AI Agent 与新机全流程部署指南（三引擎批量部署 SOP）

## 0.10.100 安装与源码核验

可从 0.10.96 或 0.10.99 直接升级至 [0.10.100](../apps/desktop/docs/release-0.10.100.md)。0.10.97 在引擎回归阶段停止，0.10.98 在独立桌面测试阶段停止，均没有正式安装包。核对目标 Release、校验值和本机安装回执，勿仅凭仓库标签判断可安装版本。

本地源码、解包构建、发布版本与正在运行的客户端分别验收。部署前先核对工作区的未提交改动、当前实例锁、`active-runs.json` 的 `runs`、状态文件可读性和正在运行的任务。`pendingCardRepairs` 只描述待修复的旧卡片。缺少进程证据时不能把实例当作空闲。只读体检不安装更新。

首次绑定或重新注册先在隔离位置核验新身份。失败时保留已有账号。确认运行版本与 CLI 后执行[传输回归](native-regression-guide.md)，独立核对原生审批和真实飞书回执。源码更新不会自动改变旧授权或给插问增加权限。

升级前独立记录已运行实例及 PID，含手动启动项。升级后将 Windows 验证结果与记录逐项比较。部署和审计分开授权，未执行安装时只记录源码与隔离包结果。验证格式见[回执核验](native-regression-guide.md#回执核验)。

已有反重力 Bot 和旧的待注册队列保持原有授权。若主人希望插问也完全执行，升级后在该 Bot「工具授权模式」选择「均完全执行」并保存。核对 `/mode` 显示包含本人私聊插问。切换前先完成在途任务。勿向其他 Bot 批量写入未经确认的授权。

升级到 0.10.96 前，先完成或取消旧的待确认计划，保留账号、会话和配置。升级会释放未持久化的插问分支，旧版临时确认卡无法迁移。等待活动任务完成，核对受管 Bot 名单和安装包哈希后再安装。使用独立目录核对 `npm run check:native`、`npm run smoke:native-inputs` 和 `npm run smoke:native-plans`。授权安装后，在空闲主人的私聊中按[原会话验收步骤](native-regression-guide.md)核对新卡、原生请求码、取消与工具状态。未安装时不能把这些检查记为通过。

**候选包核验。** 先阅读[输入与计划契约](native-input-contract.md)和[回归步骤](native-regression-guide.md)。对暂存引擎执行 `check:native` 与 `smoke:native-inputs`，分开记录原生可执行文件、路径及权限。核对安装包的内部版本、哈希、桌面归档与引擎文件后，仍须区分“本地包已验证”和“当前客户端已安装”。未经授权不碰运行目录，不中断在途任务。

> **致执行本任务的本地 AI Agent（如 WorkBuddy、Cursor、Codex、Claude Code、Antigravity 等）与首次部署用户：**
> 请严格按本文档顺序执行，**不要自行猜测部署路径**，也不要把 `docs/` 下的历史研发计划稿当作部署步骤。
> 本文用于获准的部署。仅审计本地源码时，在隔离目录按[原生对照步骤](native-regression-guide.md)验证。不得据此自动注册、登录、重启、升级正式实例、推送或发版。实际已安装版本可能早于源码，先核对版本。

---

## 0. 必须遵守的硬规则（DO / DO NOT）

- **✅ 必须使用 GitHub Releases 打包桌面客户端**：安装包已内置匹配的 Node.js、`lark-cli`、Bridge 引擎与 `mimo2codex` 协议代理，支持 Windows（x64 `.exe`）与 Ubuntu（x64 `.deb`）。
- **❌ 严禁 `git clone` 后运行旧脚本部署**：不要运行根目录的 `start-codex-feishu-bridge.ps1`、`npm run panel` 或 `bootstrap/install-personal-environment.ps1`。那些仅用于历史旧脚本维护，**无法统一管理 Claude Code 与 Antigravity，且严禁与桌面客户端混用**。
- **❌ 严禁手写配置文件替代向导**：不要用脚本手搓 `managed-bots/<name>/bot.json`、`.lark-cli/config.json` 或把 API Key 明文写入任何 JSON/TOML。凭据必须经过客户端加密存储（DPAPI / Keychain / Secret Service）与官方校验。
- **❌ 严禁尝试绕过飞书扫码或浏览器 OAuth**：遇到需要人类扫码、登录授权或飞书后台审核发布的步骤时，**必须暂停并明确提示用户操作**，等用户确认完成后再继续下一步。

---

## 1. 自动化与人工交接分工表

以最典型的大规模场景——**在单机上为 Codex、Claude Code、Antigravity 三个引擎各部署 10 个 Bot（共 30 个）**为例：

| 阶段 | 执行方 | 具体内容 |
| --- | --- | --- |
| **Step 1：体检并安装三引擎 CLI** | 🤖 Agent 自动执行 | 检查并安装 Codex CLI、Claude Code CLI（`>= 2.1.327`）、Antigravity CLI（`>= 1.5.0`） |
| **Step 2：下载并安装最新桌面客户端** | 🤖 Agent 自动执行 | 从 GitHub Releases 拉取最新安装包并完成安装与版本核验 |
| **Step 3：三引擎账号登录 / 渠道配置** | 🤝 人机协同 | 第三方 API 渠道需用户提供 Base URL 与 API Key；官方账号登录需用户在浏览器完成 OAuth |
| **Step 4：分 3 批创建 30 个 Bot 队列并扫码** | 🤝 人机协同 | 在客户端 **`+ 新建 Bot → 批量空间工厂 (1-16)`** 分批生成队列；每个 Bot 需用户在手机飞书扫一次二维码（或使用用户已备好的 30 组 `App ID / App Secret` 手动录入） |
| **Step 5：权限补齐、工具同步与启动** | 🤝 人机协同 | 飞书后台导入全量权限、只留 `im.message.receive_v1` 并发布版本；在客户端迁移 MCP/Skills 并启动全部 Bot |
| **Step 6：自动化验收** | 🤖 Agent 自动执行 | 运行只读校验脚本核对全部受管 Bot 在线数，并请用户在飞书发送 `/status` 闭环验证 |

---

## 2. Step 1 — 安装与校验三引擎 CLI

桌面客户端会自动探测本机已安装的三大引擎 CLI（无需单独安装 Node.js 或 `lark-cli`，桌面端已内置）。

### 最低版本与自动探测路径

| 引擎 | 命令 | 最低版本要求 | 客户端默认自动探测路径 | 自定义环境变量覆盖 |
| --- | --- | --- | --- | --- |
| **Codex CLI** | `codex` | 最新稳定版 | 全局 npm CLI 或 Windows Store `OpenAI.Codex` | — |
| **Claude Code CLI** | `claude` | **`2.1.327`** | Windows: `%USERPROFILE%\.local\bin\claude.exe`<br>macOS/Linux: `~/.local/bin/claude` | `CLAUDE_CLI_BIN` |
| **Antigravity CLI** | `agy` | **`1.5.0`**（支持 `agy acp`） | Windows: `%USERPROFILE%\AppData\Local\agy\bin\agy.exe`<br>macOS/Linux: `~/.local/bin/agy` 或 `/usr/local/bin/agy` | `ANTIGRAVITY_CLI_BIN` |

### 体检脚本（Windows PowerShell）

Agent 应先运行以下只读体检命令，确认缺哪个装哪个：

```powershell
Write-Output '--- 1. Codex CLI ---'
if (Get-Command codex -ErrorAction SilentlyContinue) { codex --version } else { Write-Output 'MISSING: codex (安装: npm i -g @openai/codex@latest)' }

Write-Output '--- 2. Claude Code CLI (>= 2.1.327) ---'
$claudeBin = if ($env:CLAUDE_CLI_BIN) { $env:CLAUDE_CLI_BIN } elseif (Test-Path "$env:USERPROFILE\.local\bin\claude.exe") { "$env:USERPROFILE\.local\bin\claude.exe" } else { (Get-Command claude -ErrorAction SilentlyContinue).Source }
if ($claudeBin) { & $claudeBin --version } else { Write-Output 'MISSING: claude (安装: irm https://claude.ai/install.ps1 | iex)' }

Write-Output '--- 3. Antigravity CLI (>= 1.5.0) ---'
$agyBin = if ($env:ANTIGRAVITY_CLI_BIN) { $env:ANTIGRAVITY_CLI_BIN } elseif (Test-Path "$env:USERPROFILE\AppData\Local\agy\bin\agy.exe") { "$env:USERPROFILE\AppData\Local\agy\bin\agy.exe" } else { (Get-Command agy -ErrorAction SilentlyContinue).Source }
if ($agyBin) { & $agyBin --version } else { Write-Output 'MISSING: agy (请从 https://antigravity.google 安装 Antigravity CLI)' }
```

### 缺失时的安装命令

- **Codex CLI**：
  ```powershell
  npm i -g @openai/codex@latest
  ```
- **Claude Code CLI**（已有旧版可执行 `claude update`）：
  - Windows PowerShell：`irm https://claude.ai/install.ps1 | iex`
  - Ubuntu / macOS：`curl -fsSL https://claude.ai/install.sh | bash`
- **Antigravity CLI（`agy`）**：
  - 按官方文档安装 `1.5.0+`：https://antigravity.google/docs/ide/extensions/acp/

---

## 3. Step 2 — 从 GitHub Releases 下载并安装最新桌面客户端

### Windows（x64）一键下载并静默安装

```powershell
$ErrorActionPreference = 'Stop'
$release = curl.exe -fsSL 'https://api.github.com/repos/yuanzhejiang669-jpg/codex-feishu-bridge/releases/latest' | ConvertFrom-Json
$asset = $release.assets | Where-Object { $_.name -match '^Codex-Feishu-Bridge-Setup-.*\.exe$' } | Select-Object -First 1
if (-not $asset) { throw "未在 $($release.tag_name) 中找到 Windows 安装包" }

$downloadPath = Join-Path $env:TEMP $asset.name
Write-Output "正在下载 $($asset.name) ($([Math]::Round($asset.size / 1MB, 1)) MB)..."
curl.exe -fL --retry 3 -o $downloadPath $asset.browser_download_url

Write-Output "正在静默安装 $($release.tag_name)..."
$proc = Start-Process -FilePath $downloadPath -ArgumentList '/S' -Wait -PassThru
if ($proc.ExitCode -ne 0) { throw "安装失败，退出码：$($proc.ExitCode)" }

$exe = "$env:LOCALAPPDATA\Programs\Codex Feishu Bridge\Codex Feishu Bridge.exe"
if (-not (Test-Path $exe)) { throw "未找到已安装程序：$exe" }
Write-Output "安装完成，版本：$((Get-Item $exe).VersionInfo.ProductVersion)"

# 启动桌面客户端
Start-Process -FilePath $exe
```

### Ubuntu（x64）一键下载并安装

```bash
set -euo pipefail
URL=$(curl -fsSL https://api.github.com/repos/yuanzhejiang669-jpg/codex-feishu-bridge/releases/latest \
  | grep -oE 'https://[^"]+Codex-Feishu-Bridge-[^"]+-linux-amd64\.deb' | head -n 1)
DEB="/tmp/$(basename "$URL")"
curl -fL --retry 3 -o "$DEB" "$URL"
sudo apt install -y "$DEB"
```

启动桌面客户端后，进入左侧 **`总览`** 页面，确认 Codex / Claude Code / Antigravity 三张引擎状态卡片均显示已检测到版本。

---

## 4. Step 3 — 在「渠道与账号」完成三引擎认证（人机交接点 1）

打开桌面端左侧 **`渠道与账号`**，依次切换三个引擎标签完成至少一种可用登录或渠道验证：

1. **Codex**：
   - 官方账号：点击添加 OpenAI 官方账号，由用户在浏览器完成登录；**或**
   - 第三方 Provider：填写 Base URL（Responses API 直连，或勾选/识别为 Chat Completions 经内置 `mimo2codex` 代理）、API Key、拉取真实模型列表并保存。
2. **Claude Code**：
   - 官方账号：点击浏览器登录或保存 OAuth Token；**或**
   - 第三方 Provider：填写兼容 **Anthropic Messages API** 与 `/v1/models` 的 Base URL、API Key、选择默认模型与思考强度并验证保存（OpenAI-only 接口不可直接作为原生 Claude 渠道）。
3. **Antigravity**：
   - 官方账号：点击打开官方登录窗口并完成登录（Windows 支持保存加密官方账号快照）；**或**
   - 第三方渠道：填写兼容 **原生 Gemini `GenerateContent` 流式接口** 的 Base URL 与 `GEMINI_API_KEY`，拉取原生模型列表并验证保存。

> **Agent 规则**：所有密钥由客户端写入操作系统安全凭据库，Agent 禁止将用户提供的 API Key 写入日志、聊天记录或任意明文文件。

---

## 5. Step 4 — 三引擎各部署 10 个 Bot（共 30 个，人机交接点 2）

### 重要提示：批量队列一次处理一个批次

桌面端右上角 **`+ 新建 Bot`** 中的 **`批量空间工厂 (1-16)`** 维护一个持久化的 **`当前队列`**。
**要部署三引擎各 10 个（共 30 个）Bot，请严格按“每引擎 1 批、每批 10 个、完成后再建下一批”的顺序执行：**

#### 第 1 批：10 个 Codex Bot

1. 点击右上角 **`+ 新建 Bot`** → 顶部引擎选 **`Codex`** → 切换到 **`批量空间工厂 (1-16)`**。
2. 参数建议：
   - 数量：**`10`**，起始序号：**`1`**
   - 空间/前缀示例：`codex-assistant`（自动展开为 `codex-assistant-1` ~ `codex-assistant-10`）
   - 选择已验证的全局 Provider、默认模型与思考强度（如 `high`）；可选择共享全局 `~/.codex` 或创建独立隔离 Codex Home。
3. 点击预检确认无路径冲突，生成队列。
4. 切换到 **`当前队列`** 标签，逐个点击扫码创建：**此时 Agent 暂停并提示用户用手机飞书扫描屏幕上的二维码（共 10 次）**。
   - 若某一项二维码超时或失败，直接对该项点重试，已完成项不受影响。

#### 第 2 批：10 个 Claude Code Bot

1. 待第 1 批队列全部完成后，再次打开 **`+ 新建 Bot`** → 引擎选 **`Claude Code`** → **`批量空间工厂 (1-16)`**。
2. 数量填 **`10`**，起始序号 **`1`**，选择已验证的 Claude 官方账号或第三方渠道。模型和强度按当前渠道核对。未指定权限时使用原生设置。不得代选 `bypassPermissions`。
3. 预检 → 生成队列 → 在 **`当前队列`** 请用户逐个完成飞书扫码（共 10 次）。

#### 第 3 批：10 个 Antigravity Bot

1. 待第 2 批队列全部完成后，再次打开 **`+ 新建 Bot`** → 引擎选 **`Antigravity`** → **`批量空间工厂 (1-16)`**。
2. 数量填 **`10`**，起始序号 **`1`**，选择官方登录或已验证的原生 Gemini API 渠道。保留用户选择。未指定权限时使用原生设置。不得代选 `always-proceed`。
3. 预检 → 生成队列 → 在 **`当前队列`** 请用户逐个完成飞书扫码（共 10 次）。

> **如果用户已在飞书开放平台提前建好 30 组 `App ID + App Secret`**：
> 在 **`+ 新建 Bot → 单个创建`** 中将「飞书应用凭据方式」切到 **`已有 App ID / App Secret 手动创建`** 录入即可，无需手机扫码。

---

## 6. Step 5 — 权限补齐、跨引擎工具同步与批量启动

1. **同步 MCP 与 Skills（可选但推荐）**：
   - 打开左侧 **`工具与技能`**，按需将 Codex 的 MCP 与 Skills 一键迁移到 Claude Code（`claude-tools`）与 Antigravity（`antigravity-tools`）共享工具库，先核对跳过项和各引擎的禁用设置。探针检查通过仅代表相应配置或本地依赖通过，实际调用另用无敏感样本复查。
2. **飞书应用权限与事件补齐（按需）**：
   - 在 **`Bot 中心`** 点击任意新建 Bot 的 **详情**，可一键复制内置全量权限 JSON（1,658 项）并跳转飞书开放平台权限/事件页：批量导入权限、事件订阅仅保留 `im.message.receive_v1`、发布应用版本，并按需执行每 Bot 的 `Lark CLI` 用户 OAuth 登录。
3. **启动并开启开机自启**：
   - 在 **`Bot 中心`** 启动全部 30 个受管 Bot，并按需开启各 Bot 的自动启动（`autoStart`）。
   - 打开 **`系统与诊断`** 核对：
     - **系统登录时后台启动**、**关闭主窗口时最小化到托盘**
     - **托盘隐藏 3 分钟后释放界面进程（省内存）** 默认关闭。常开控制台、重视快速恢复窗口时保留默认值。长期只在飞书操作且内存紧张时可开启，隐藏到托盘满 3 分钟后释放窗口，后台 Bot 继续运行。下次打开会重新加载界面。
     - **空闲无进展自动中止**　当前源码在未配置时默认为 0，保留已有设置。核对正在使用的安装版本。
     - **主用户飞书 Union ID**（留空即在首次私聊时自动跨 Bot 统一绑定 `on_*`）

> **内存参考**　30 个 Bot 同时在线的历史估计为 `3.5–4.5 GB`，实际占用随启动时长、窗口状态和任务负载变化。用[只读采样脚本](audit-and-upgrade-checklist.md#memory-sampling)分别记录常驻工作集、专用工作集、引擎和工具，再按[同负载基线](audit-and-upgrade-checklist.md#memory-baseline)比较。样本中的 20 Bot 指标只适用于对应规模。
>
> 关闭到托盘可以保留后台任务。托盘菜单中的“退出客户端”会停止受管 Bot，下次启动只自动恢复已开启 `autoStart` 的实例。需要持续在线时请保留客户端在后台运行。

---

## 7. Step 6 — 自动化验收脚本（Windows PowerShell）

全部启动后，Agent 运行以下只读脚本核验安装版本、三引擎在线数量与零异常：

```powershell
$exe = "$env:LOCALAPPDATA\Programs\Codex Feishu Bridge\Codex Feishu Bridge.exe"
$dataRoot = "$env:LOCALAPPDATA\CodexFeishuBridgeDesktop"
$managedRoot = Join-Path $dataRoot 'managed-bots'
$rtRoot = Join-Path $dataRoot 'runtime-localappdata\CodexFeishuBridge\instances'

Write-Output "Desktop Version: $((Get-Item $exe).VersionInfo.ProductVersion)"

$summary = Get-ChildItem $managedRoot -Directory | ForEach-Object {
  $cfg = Get-Content (Join-Path $_.FullName 'bot.json') -Raw | ConvertFrom-Json
  $pidFile = Join-Path $rtRoot "$($_.Name)\state\bridge.pid"
  $online = $false
  if (Test-Path $pidFile) {
    $p = (Get-Content $pidFile -Raw).Trim()
    if ($p -match '^\d+$' -and (Get-Process -Id ([int]$p) -ErrorAction SilentlyContinue)) { $online = $true }
  }
  [pscustomobject]@{
    Name = $_.Name
    Engine = if ($cfg.engine) { $cfg.engine } else { 'codex' }
    AutoStart = [bool]$cfg.autoStart
    Online = $online
  }
}

$summary | Group-Object Engine | ForEach-Object {
  $on = @($_.Group | Where-Object { $_.Online }).Count
  Write-Output ("Engine={0,-12} Total={1,-3} Online={2}" -f $_.Name, $_.Count, $on)
}
$offline = @($summary | Where-Object { -not $_.Online } | Select-Object -ExpandProperty Name)
if ($offline.Count -gt 0) { Write-Output "Offline Bots: $($offline -join ', ')" }
```

最后请用户在飞书分别向每个引擎的至少 1 个 Bot 发送 `/status`，收到实时状态回复即代表整套三引擎 Bridge 部署彻底闭环。
