# 使用指南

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
| /new [prompt] | 打开空白输入框；提供 prompt 才开始执行。 |
| /goal <objective> | 创建原生 Goal，并持续监听原生续跑 turn。 |
| /start [run-id]、/resume [run-id]、/sessions | 浏览并打开历史会话，不执行。 |
| /clarify <request> | 单独进行只读需求澄清，不执行开发。 |
| /rpc <method> [JSON object] | 在活动 app-server 连接调用原生方法。 |
| /interactions | 查看待处理原生交互请求。 |
| /answer <text-or-json> | 回答 Codex 提问或 MCP elicitation。 |
| /approve、/deny、/cancel | 响应相应审批请求。 |
| /interrupt、/pause、/resume current | 中断当前原生轮次、暂停或恢复原生目标；继续执行时另行发送消息。 |
| /status、/runs | 查看状态和历史列表。 |
| /settings | 打开交互式设置中心。 |

需求澄清仅询问会影响决策的必要问题，最多十问（当前澄清 run 内对原生提问计数），输出确认后的目标、约束、假设和验收条件，不自动生成 PRD/PLAN 或开启 Goal。普通后续消息可以开启正常执行。

Codex 原生问题显示问题 ID、选项及说明。单题可以输入文本或选项编号；多题逐项显示交互式选择器，也可以使用 JSON，如 `/answer {"language":"Rust","scope":"CLI"}`，需要回答所有题目。秘密输入需要官方客户端；managed 问答向导不会接受秘密答案。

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

## 持续模式、常驻连接与多账号路由

首页自动调用 `model/list` 获取模型和思考强度，不创建 thread、不发起 turn。只有发送消息或显式执行命令才启动会话，之后在 turn 之间保持连接。打开历史会话仅浏览；显式继续时使用新的本地控制队列绑定原生 thread，避免重放旧请求。切换会话先关闭空闲连接；执行中的 turn 需要先中断。

- `/model` 和 `/reasoning` 在首页也读取原生模型目录，查询失败时允许手动输入 ID。可点击底部设置项或使用 `/settings`，修改用于下一 turn，并以短暂提示确认；首页偏好按项目保存至 `.supercodex/workspace-preferences.json`。`/effort` 是思考强度别名。`/persistent on|off|status`（别名 `/continuous`）为后续 turn 开关原生持续思考，关闭恢复此前强度；是否支持取决于模型。
- 原生命令：`/compact`、`/review [instructions]`、`/rename`、`/skills`、`/mcp`、`/apps`、`/plugins`、`/usage [thread]`、`/limits`、`/config`、`/goal status`。
- `/agents` 显示实际收到的子代理状态；选择代理或使用 `/agent <thread-id>` 查看原生 thread。`/events [method-prefix]` 查看近期结构化协议事件。官方 TUI 专有功能与高级代理操作尚未全部具备专用控件。

通过 `supercodex auth add --name NAME` 保存明确授权的账号，`/auth NAME` 手动切换。`/route on|off|status` 控制自动路由（对已登记账号默认开启）。只有收到原生用量限制才执行故障切换；校验当前凭据身份，标记已受限账号，选择下一可用账号并恢复原生 thread。每次恢复链内每个账号最多尝试一次；依据服务端实际返回的重置时间解除本地受限标记，未知重置时间则需用户重新核对。不会修改服务端用量限制，也不会盲目重放原始指令。所有账号均受限则停止。账号切换复用同一个 CODEX_HOME，因此共享凭据目录的 managed 进程需要独占，多个并发进程应使用不同 CODEX_HOME，避免其他客户端同时改写凭据。

## 升级与运行状态

本地 `.supercodex/runtime` 仅保存原生线程标识 `thread_id`、目标状态、用户控制请求和交互信息，以及日志。历史记录中的 `session_id` 只在读取时转换，新记录不再保存重复标识。会话偏好直接保存，旧的设置和账号切换控制队列不再执行。旧项目中的 FINAL_GOAL、PRD、ARCHITECTURE、PLAN、AUTO_DEV_STATE 不会被读取用于调度，也不会被自动删除。取消外部验收、重规划和无条件故障重放；账号路由只负责原生连接恢复。原生失败、暂停、阻塞及预算状态按实际结果展示。

`supercodex init` 只初始化运行目录。`supercodex run --goal "objective"` 开始原生 Goal，`supercodex run --run-id ID` 恢复保存会话。需要交互时使用 managed TUI 或 attach。

## 验证

`npm test` 包含协议、跨 turn、会话恢复、多问题回答与 OpenTUI 测试；实际认证 Codex 集成还需使用目标版本实机验证。

[English README](README.md) · [使用指南](dosc/USAGE_GUIDE.zh-CN.md)
