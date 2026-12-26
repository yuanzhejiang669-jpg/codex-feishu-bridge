# Codex Desktop Control MCP

## Action outcomes in 0.10.98

Check the current window and element identity before acting on a previous snapshot. A failed observation leaves visibility unknown. An out-of-range selection fails explicitly. After a timeout, inspect the returned cancellation status before sending another action. A blocked native call can leave a side effect unconfirmed.

`python scripts/desktop_action_test.py` uses simulated controls. Live mouse, keyboard, application and cross-platform checks require a separate device exercise.

这是一个 Windows、macOS 与 Linux 桌面控制 MCP server，面向 Codex 的真实桌面自动化。它优先提供可诊断、可降级的操作路径，而不是只依赖单一截图或坐标方法。

## 能力

- **T0 融合感知与 Set-of-Marks 引用操控**：
  - `codex_desktop_control_snapshot`：单次调用融合 **Windows UIA 剪枝交互树 + RapidOCR + OmniParser YOLO (`icon_detect/model.pt`)**，输出统一去重编号 `[e1..eN]`、高对比度防重叠 Set-of-Marks 标注图以及跨轮次增量 Diff（`diff_only=true`）。
  - `codex_desktop_control_act`：按 `ref`（如 `e12`）执行 `invoke` / `set_value` / `toggle` / `select` / `expand` / `collapse` / `scroll` / `click` / `double_click` / `right_click` / `hover`；默认优先走不抢鼠标、不污染剪贴板的原生 UIA Control Patterns，不支持时自动无缝回退现代 `SendInput` 物理输入。
  - `codex_desktop_control_wait_for_uia`：毫秒级等待原生 UIA 控件出现、消失或变为可点击状态。
  - `codex_desktop_control_window_action`：统一应用启动（`launch`）与窗口生命周期控制（`activate` / `minimize` / `maximize` / `restore` / `move_resize` / `close`）。
- 窗口状态和自检：`codex_desktop_control_status`、`codex_desktop_control_self_check`
- 截图、OCR、找文字：`codex_desktop_control_screenshot`、`codex_desktop_control_ocr`、`codex_desktop_control_find_text`、`codex_desktop_control_wait_for_text`
- UI 检测：`codex_desktop_control_detect_ui_elements`
- 坐标动作：`codex_desktop_control_click`、`codex_desktop_control_double_click`、`codex_desktop_control_hotkey`（Windows 全面采用现代 `SendInput` 虚拟桌面绝对坐标，支持可选 `restore_cursor`）
- 完整输入：`codex_desktop_control_mouse_button`、`codex_desktop_control_move_mouse`、`codex_desktop_control_scroll`、`codex_desktop_control_drag`、`codex_desktop_control_press_key`、`codex_desktop_control_type_text`
- 粘贴文本：`codex_desktop_control_paste_text`，默认会尝试恢复原剪贴板文本格式
- UI Automation 语义层：`codex_desktop_control_uia_status`、`codex_desktop_control_uia_tree`、`codex_desktop_control_uia_find`、`codex_desktop_control_uia_click`（支持 `invoke=true` 优先后台触发）
- 连续执行与观察：`codex_desktop_control_workflow`（支持 `$0.result.xxx` 链式传参与失败现场自动留证）、`codex_desktop_control_observe`

macOS 核心后端使用系统 `screencapture`、System Events、Accessibility、CoreGraphics、AppleScript 和 `pbcopy` / `pbpaste`，覆盖窗口、截图、完整鼠标输入、快捷键、直接文本输入、粘贴和语义控件操作。

Linux 后端面向 Ubuntu GNOME/Wayland，使用 `gnome-screenshot`、`wl-clipboard` 和带本地 socket 的 `ydotoold` 提供截图、剪贴板与完整坐标输入；`wmctrl` 仅补充 XWayland 窗口枚举。原生 Wayland 不开放跨应用语义控件树，因此 Linux 会明确返回 UIA 不可用，并回退到 OCR、视觉检测和坐标操作。安装命令：

```bash
python3 -m venv .venv-linux
.venv-linux/bin/pip install -r requirements-linux.txt
sudo scripts/install_linux_runtime.sh <ydotool-1.0.4> <ydotoold-1.0.4> "$USER"
```

如需可选 YOLO UI 模型支持，再安装 `requirements-linux-vision.txt`；基础 Desktop Control 不依赖该大体积组件。

`codex_desktop_control_workflow` 最多连续执行 50 步，默认在首个失败处停止，也可用 `continue_on_error=true` 继续。它不增加确认、白名单或应用限制。`observe_changes=true` 会返回整个工作流执行前后的像素变化比例和变化区域。

`codex_desktop_control_observe` 会保存当前快照；将其返回的路径作为下一次调用的 `before_image_path`，即可得到两次界面的差异指标。

## macOS 权限

首次使用时，在“系统设置 > 隐私与安全性”中允许启动 MCP 的 Python 运行时：

- “辅助功能”：窗口枚举/激活、点击、键盘操作所需。
- “屏幕与系统音频录制”：桌面和窗口截图所需。

服务不会绕过系统授权。`codex_desktop_control_status` 和 `codex_desktop_control_self_check` 会指出缺失权限。

macOS 核心依赖：

```bash
python -m pip install -r requirements-macos.txt
```

## 降级策略

`self_check` 会区分基础服务是否可用和当前交互桌面是否可捕获：

- `ok`: MCP server、依赖、视觉 fallback、剪贴板等基础能力是否正常
- `desktop_available`: 当前会话能否枚举窗口并截图
- `uia.available`: 是否可用 UI Automation 语义控件路径

当桌面截图不可用时，服务不会被误判为坏掉，而是明确提示窗口、截图、坐标动作可能失败。当 UIA 不可用时，Agent 应回退到 OCR、视觉 fallback 和坐标动作。

## UIA 依赖

核心依赖见 `requirements.txt`。UIA 语义层使用：

```text
uiautomation
comtypes
```

未安装或当前会话权限不足时，`codex_desktop_control_uia_status` 会稳定返回 `available: false`，不会影响已有 OCR、视觉和坐标能力。不同 Windows session/沙箱权限下 UIA 可见的控件树可能不同，先用 `codex_desktop_control_uia_tree` 诊断当前可见 root 和子控件。

## 验证

```powershell
python scripts\verify_all.py
python scripts\desktop_protocol_smoke_test.py
python scripts\desktop_smoke_test.py
python scripts\desktop_notepad_e2e_test.py
```

`desktop_smoke_test.py` 使用系统临时目录创建合成 UI 图片，不依赖用户 home 目录可写。

`desktop_notepad_e2e_test.py` 会启动 Notepad，覆盖窗口激活、粘贴、OCR 验证和截图，并在结束时清理测试进程和临时目录。

## 依赖和模型

`requirements.txt` 使用当前已验证环境的 pinned 版本；`requirements.lock.txt` 保留同一组直接依赖锁定。

UI 检测模型默认路径为：

```text
%CODEX_DESKTOP_CONTROL_OUTPUT_DIR%\weights\icon_detect\model.pt
```

安装或更新模型：

```powershell
python scripts\install_ui_model.py --source <url-or-local-model.pt> --sha256 <optional-sha256>
```

也可以用环境变量 `CODEX_DESKTOP_CONTROL_UI_MODEL_SOURCE` 和 `CODEX_DESKTOP_CONTROL_UI_MODEL_SHA256`。`codex_desktop_control_status` 与 `self_check` 会返回模型路径、hash、安装脚本和修复命令。

公开工具失败时会返回稳定 `code`，例如 `VALIDATION_ERROR`、`WINDOW_NOT_FOUND`、`COORD_OUT_OF_BOUNDS`、`UIA_UNAVAILABLE`、`OCR_UNAVAILABLE`、`UI_MODEL_MISSING`、`CLIPBOARD_UNAVAILABLE` 和 `TIMEOUT`。
