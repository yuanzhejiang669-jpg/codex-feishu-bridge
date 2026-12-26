# Codex Android Control MCP (MIT)

## 当前源码的动作与兼容入口

使用 `node src/server.mjs`。旧的 `server.py` 仅作为兼容启动器，委托给同一 Node.js 服务。设备标识、前台目标、控件引用和动作参数在执行前统一复核。ADB 字符串按远端参数边界传递，包括空格及字面量 `%s`。输入法和设备实际支持的字符仍需真机验证。读取失败保留未知状态。

用 `node scripts/android-control-test.mjs` 在模拟环境检查动作与守卫。正式设备的配对、输入和敏感动作需要单独核验。

独立、零外部 npm 依赖的 Android 11+ 手机控制 MCP 服务（MIT 协议，纯 Node.js >=22），提供与 `codex-desktop-control-mcp` / `codex-browser-control-mcp` 一致的 T0 交互范式：

- **紧凑无障碍树 + Set-of-Marks (`[e1..eN]`) + 增量 Diff**：`android_snapshot` 剪枝去重控件树、向上归并子文案、自动脱敏密码框（`••••`），并支持可选 SoM 编号标注截图。
- **硬安全护栏（默认 `strict` 开启）**：自动拦截支付宝、微信支付、各大银行/券商、系统安装器/权限弹窗、密码/验证码框以及支付/转账/卸载/删号等高危按钮，需用户明确二次授权后方可继续。
- **无线 ADB 6 位码配对、持久 `5555` 端口与断线自动重连**：支持 Android 11+ 原生「无线调试」，并支持经 USB 线一键执行 `android_connect(action="enable_tcpip")` 激活持久 `5555` 端口并自动记住 Tailscale / Wi-Fi IP，手机重启前掉线自动无感重连。
- **零常驻待机内存**：按需由 Codex / Claude Code / Antigravity MCP 客户端拉起，手机免装任何侧载 APK。

## 手机端准备（支持全部 Android 11+，特别优化红米/小米 HyperOS）

1. **电脑端安装 Google Platform-Tools (`adb`)**：
   - Windows：`winget install Google.PlatformTools`（或解压至 `%USERPROFILE%\.codex\tools\platform-tools\`，也可通过 `ANDROID_ADB_PATH` 指定）。
   - macOS：`brew install android-platform-tools`
   - Linux：`sudo apt install android-tools-adb`
2. **手机端开启无线调试（以红米 K70 Ultra / HyperOS 为例）**：
   - `设置 -> 我的设备 -> 全部参数与信息`，连续点击「OS 版本」开启开发者选项。
   - `设置 -> 更多设置 -> 开发者选项`：
     - 开启 **无线调试**
     - **务必同时开启「USB 调试（安全设置）」**（否则 HyperOS 会拦截模拟点击，报错 `INJECT_EVENTS`）
   - 其他品牌提示：OPPO / 一加 / 真我开启「禁止权限监控」；vivo / iQOO 开启「USB 模拟点击」。
3. **（可选）稳定中文输入**：如需直接输入长中文文本，建议在手机安装开源 `ADBKeyboard`（`com.android.adbkeyboard`）并启用输入法；否则自动尝试系统剪贴板粘贴或使用英文/拼音输入。

## 16 个核心 MCP 工具

- 设备与连接：`android_status`、`android_devices`、`android_pair`、`android_connect`、`android_device_info`
- T0 感知与定位：`android_snapshot`、`android_screenshot`、`android_wait_for`
- 精准操作与编排：`android_act`、`android_tap`、`android_swipe`、`android_type`、`android_key`、`android_open_app`、`android_list_apps`、`android_workflow`

## 验证命令

```bash
npm run verify
```
