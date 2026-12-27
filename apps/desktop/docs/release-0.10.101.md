# 飞桥 FeiBridge 0.10.101 · 主任务运行时的临时插问

2026-12-27，Windows 与 Ubuntu。安装包和校验值见 [v0.10.101 发布页](https://github.com/yuanzhejiang669-jpg/codex-feishu-bridge/releases/tag/v0.10.101)。请在任务空闲后升级。无需重建 Bot、更换账号或重设权限。

## 主任务做 HTML 时，想单独问一张图

旧版从主对话派生临时分支，能看到“制作 HTML”的要求。发图问“这是啥？”时，引擎也可能接着做那份 HTML。新版保留原生历史，把选中的操作名 **【临时插问｜主会话仅供参考】** 放在问题原文前的独立文字块，和原图一次交付。输入卡及 `/help` 都可查看该操作名。

| 你的目的 | 怎么操作 | 哪个会话收到 |
| --- | --- | --- |
| 解释图 4 | 点「临时插问」并发图问“这是啥？” | 新分支参考当前可继承的历史，主任务继续 |
| 接着问右图 | 在这条回答上点「继续插问」 | 有效分支只接收本次新增问题和资料 |
| 核对主任务最新进展 | 新发 `/btw 做到哪一步了` | 从当时的主会话另问。旧分支不会自动刷新主任务进度 |
| 让主任务把图放进报告 | 点「补充要求」或发送 `/steer 把图 4 放进报告` | 正在运行的主任务 |
| 单独制作交互图 | 在插问中明确要求“单独生成 figure-02.html” | Codex 和已授权的 Antigravity 可按原权限调用工具。Claude 插问没有工具，制作文件用主会话 |

多条插问可并行。点对应卡片取消，只停止所选请求。已写入的文件不会自动撤销。主任务与插问可能共用同一目录，另做文件请指定不同名称。模型仍可能误判意图。

## 能力来源与升级范围

- [Codex 0.180.0](https://github.com/openai/codex/releases/tag/rust-v0.180.0) 的终端侧聊在创建分支后[另行设置上下文边界](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/app_server_session.rs#L1713-L1715)。飞桥用 app-server 临时分支，保持原沙箱与审批。0.179.0 和 0.180.0 使用 CLI 提供的图片路径，单段音频超过 [50 MiB](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/protocol/src/models.rs#L1946) 时保留原件地址。
- Claude Code 2.1.358 通过 stream-json 恢复并派生非持久分支，保留[终端插问](https://code.claude.com/docs/en/interactive-mode#side-questions-with-btw)的无工具边界。Antigravity 1.6.4 通过 ACP 派生受管会话。已有「均完全执行」授权继续生效，旧的仅主任务授权保持原范围。见[入口差异](../../../docs/native-capability-matrix.md)。
- 安装包内置 [Node 24.24.0](https://nodejs.org/en/blog/release/v24.24.0) 与 [Lark CLI 1.0.102](https://github.com/larksuite/cli/releases/tag/v1.0.102)。三种 Agent CLI 在本机独立安装。升级飞桥不会自动更换其他设备上的外部 CLI。

## 实测范围

在隔离工作区用真实 CLI 和模拟服务对照。旧版和新版使用相同引擎及合成材料。旧版首轮没有操作名，新版首轮出现一次，后续追问没有重发。每款引擎都在主请求未结束时同时收到五条独立插问。下一轮主请求没有收到这些问答。

在另一次工具对照中，第一次模拟回复只返回文字。追问明确要求另做文件时，模拟服务向 Codex 与 Antigravity 发出工具调用，两者均实际写入指定文件，无额外审批。Claude 插问没有工具。模拟服务只验证交付、并发与工具执行，不能测出真实模型误做主任务的概率。真实账号与飞书客户端效果另验。详见[复验步骤](../../../docs/native-regression-guide.md)。
