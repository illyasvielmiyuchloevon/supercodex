# SuperCodex

SuperCodex 是基于 OpenTUI / TypeScript 的 Codex CLI 编排和交互前端。Goal、持续执行、规划、开发、测试、审核、修复和最终完成判断由 Codex 原生机制负责。SuperCodex 不再提供外部自动开发状态机，仅保留需求澄清工作流与会话编排、交互界面。

## 安装与启动

需要 Node.js 20+、Bun 及兼容的 Codex CLI。原生 Goal 接入以 0.177.4 协议为基线；旧版本缺少 Goal API 时明确报错。

```sh
npm install -g @eirui/supercodex
supercodex
```

源码开发：`npm ci`、`npm test`、`npm run build`。

## OpenTUI 命令

| 命令 | 行为 |
| --- | --- |
| 普通文本 | 在当前原生 thread 发送消息，执行中使用 steering。 |
| /new [prompt] | 新建独立会话。 |
| /goal <objective> | 创建原生 Goal，并持续监听原生续跑 turn。 |
| /start [run-id] | 恢复保存的原生 thread 和 Goal。 |
| /clarify <request> | 单独进行只读需求澄清，不执行开发。 |
| /rpc <method> [JSON object] | 在活动 app-server 连接调用原生方法。 |
| /interactions | 查看待处理原生交互请求。 |
| /answer <text-or-json> | 回答 Codex 提问或 MCP elicitation。 |
| /approve、/deny、/cancel | 响应相应审批请求。 |
| /interrupt、/pause、/resume current | 控制原生执行。 |
| /status、/runs、/resume | 查看、选择会话。 |

需求澄清仅询问会影响决策的必要问题，最多十问（当前澄清 run 内对原生提问计数），输出确认后的目标、约束、假设和验收条件，不自动生成 PRD/PLAN 或开启 Goal。普通后续消息可以开启正常执行。

Codex 原生问题显示问题 ID、选项及说明。单题可以输入文本或选项编号；多题使用 JSON，如 `/answer {"language":"Rust","scope":"CLI"}`，需要回答所有题目。当前前端不遮蔽秘密输入，敏感输入建议使用官方客户端。

## 原生 CLI 与实时 RPC

```sh
supercodex codex -- --help
supercodex codex -- resume
supercodex codex -- exec "Inspect this repository"
```

以上命令继承真实终端并原样转发 Codex CLI 参数，不翻译参数、不重写 Codex 配置。官方 TUI 专有命令、持续模式以及尚未提供专用控件的功能可以通过此入口调用。可用 SUPERCODEX_CODEX_BIN 指定原生可执行文件。

活动会话中的 RPC 示例：

```text
/rpc model/list {}
/rpc thread/goal/get {"threadId":"$thread"}
/rpc account/rateLimits/read
```

RPC 与当前 app-server 共用连接，结果或错误显示在对话区域。为避免 turn 生命周期冲突，创建、恢复及 Goal 修改等操作使用专用命令。产生额外长生命周期会话或要求客户端能力的 RPC 尚未全部具备独立 UI。原生 CLI 透传不等同于 managed TUI 已实现全部官方功能。

## 升级与运行状态

保留本地 `.supercodex/runtime` 会话、交互和控制信息，以及日志。旧项目中的 FINAL_GOAL、PRD、ARCHITECTURE、PLAN、AUTO_DEV_STATE 不会被读取用于调度，也不会被自动删除。取消外部验收、重规划、故障重放和自动账号轮换；原生失败、暂停、阻塞及预算状态按实际结果展示。

`supercodex init` 只初始化运行目录。`supercodex run --goal "objective"` 开始原生 Goal，`supercodex run --run-id ID` 恢复保存会话。需要交互时使用 managed TUI 或 attach。

## 验证

`npm test` 包含协议、跨 turn、会话恢复、多问题回答与 OpenTUI 测试；实际认证 Codex 集成还需使用目标版本实机验证。

[English README](README.md) · [使用指南](dosc/USAGE_GUIDE.zh-CN.md)
