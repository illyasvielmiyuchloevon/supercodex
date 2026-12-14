# SuperCodex

SuperCodex 是基于 OpenTUI / TypeScript 的 Codex CLI 编排和交互前端。Goal、持续执行、规划、开发、测试、审核、修复和最终完成判断由 Codex 原生机制负责。SuperCodex 不再提供外部自动开发状态机，仅保留需求澄清工作流与会话编排、交互界面。

## 界面语言与命令布局

所有命令、模型、思考深度、设置、历史会话与原生审批选择器都在输入框上方独立排版，不覆盖输入框或底部设置栏。输入内容增高或终端缩小时，选择列表自动压缩并滚动，保留当前草稿。

支持 English、简体中文、日本語。默认跟随系统语言（无法匹配时使用英文）。输入 `/language`（或 `/lang`）打开语言选择器，也可以直接执行 `/language zh-CN`、`/language ja`、`/language en`、`/language auto`。切换立即生效，项目偏好保存在 `.supercodex/tui-language.json`。未保存交互偏好时可通过 `SUPERCODEX_TUI_LANGUAGE` 或 TUI 配置的 `language` 字段指定语言。

输入 `/` 或 `/help` 查看命令。宽窗口的名称和说明分别左对齐；窄窗口使用上下两行；选中项显示完整参数语法（极窄窗口可能换行或截断）。原生 Codex 消息、命令名、模型 ID、路径、服务器错误与用户内容保持原文；这是界面本地化，不是模型消息翻译。

## 安装与启动

需要 Node.js 20+、Bun 及兼容的 Codex CLI。原生 Goal 接入以 0.177.4 协议为基线；旧版本缺少 Goal API 时明确报错。

```sh
npm install -g @eirui/supercodex
supercodex
```

源码开发：`npm ci`、`npm test`、`npm run build`。

## TUI

默认界面只显示会话、输入框、模型/账号/权限状态及 F1 Help。Studio 主题支持深浅色与现有自定义颜色。右栏仅显示实际收到的 Codex 原生 Goal、Plan、子代理；没有原生数据或窗口过窄时默认隐藏。F2 可手动切换。

| 快捷键 | 功能 |
|---|---|
| F1 | 快捷键帮助 |
| F2 | 右栏 |
| F3 | 原始记录 / 结构化消息 |
| F4 | 展开 / 折叠工具 |
| F5 | 会话管理 |
| F6 | 原生子代理 |
| F7 | Activity 检查器 |
| F8 | 切换到下一个标签页 |

输入 `/` 打开命令；Enter 发送、Shift/Alt/Ctrl+Enter 或 Ctrl+J 换行，Esc 停止当前 turn 或关闭弹层。审批及原生问题优先。工具输出和 Diff 可展开，支持 Inline / Side-by-Side、隐藏未修改上下文及有限预览。Markdown 支持行内格式、代码着色、行号和换行表格。通过 F3 或 `/events` 查看详细事件。

## 会话管理

打开多个会话时显示标签栏。点击标签或按 F8 切换，F5 可搜索已打开及历史会话，也可新建空白标签页。切换不停止正在执行的原生线程；各标签保留草稿、消息、模型设置和独立待处理交互。使用 `/close` 关闭当前标签及其连接，`/exit` 关闭本工作台的全部连接。普通 Codex 登录支持多个独立 App Server 连接同时工作；已保存多账号的共享凭据路由沿用现有单连接锁，其他会话可以浏览和编辑草稿，开始另一线程前会释放空闲连接，不中断正在运行的任务。

顶部“新建”和“会话”按钮与 /new、F5 使用同一交互路径。历史目录优先调用 Codex 的 `thread/list`，按当前工程查询并分页读取；打开会话通过 `thread/read` 读取保存的消息，不调用 `thread/resume`。在会话中使用 `/rename <名称>` 会直接调用 `thread/name/set`，成功后更新标题。旧服务器或读取失败时仍可浏览本地历史文件。发送新消息才继续原生线程。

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

需求澄清仅询问会影响决策的必要问题，最多十问（当前澄清 run 内对原生提问计数），输出确认后的目标、约束、假设和验收条件，不自动开始执行或开启原生 Goal。普通后续消息可以开启正常执行。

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

首页加载本地偏好，并自动通过独立 App Server 连接调用 `model/list`。查询不创建 thread、不发起 turn。只有发送消息或显式执行命令才启动会话，之后在 turn 之间保持连接。OpenTUI 和行模式终端均仅浏览历史会话；显式继续时使用新的本地控制队列绑定同一原生 thread，不重放历史待处理消息或旧审批请求。浏览、创建或切换标签页不会停止正在运行的 turn。只有共享已保存账号的凭据目录时，启动另一连接才可能需要释放空闲连接或等当前 turn 结束。

- `/model` 和 `/reasoning` 直接展示 `model/list` 返回的模型及所选模型支持的思考强度。切换模型时保留兼容强度，否则使用新模型的默认强度。查询失败时保留上次成功目录并提供重试。可点击底部设置项或使用 `/settings`，修改用于下一 turn，并以短暂提示确认；首页偏好按项目保存至 `.supercodex/workspace-preferences.json`。`/effort` 是思考强度别名。`/persistent on|off|status`（别名 `/continuous`）为后续 turn 开关原生持续思考，关闭后恢复此前强度；未保存此前强度时继承 Codex 原生默认值，不指定固定思考强度。是否支持取决于模型。
- 原生命令：`/compact`、`/review [instructions]`、`/rename`、`/skills`、`/mcp`、`/apps`、`/plugins`、`/usage [thread]`、`/limits`、`/config`、`/goal status`。
- `/agents` 显示实际收到的子代理状态；选择代理或使用 `/agent <thread-id>` 查看原生 thread。`/events [method-prefix]` 查看近期结构化协议事件。官方 TUI 专有功能与高级代理操作尚未全部具备专用控件。

通过 `supercodex auth add --name NAME` 保存明确授权的账号，`/auth NAME` 手动切换。`/route on|off|status` 控制自动路由（对已登记账号默认开启）。只有收到原生用量限制才执行故障切换；校验当前凭据身份，标记已受限账号，选择下一可用账号并恢复原生 thread。每次恢复链内每个账号最多尝试一次；依据服务端实际返回的重置时间解除本地受限标记，未知重置时间则需用户重新核对。不会修改服务端用量限制，也不会盲目重放原始指令。所有账号均受限则停止。账号切换复用同一个 CODEX_HOME，因此共享凭据目录的 managed 进程需要独占，多个并发进程应使用不同 CODEX_HOME，避免其他客户端同时改写凭据。

## 升级与运行状态

本地 `.supercodex/runtime` 仅保存原生线程标识 `thread_id`、目标状态、用户控制请求和交互信息，以及日志。历史记录中的 `session_id` 在存储边界转换，新记录只保存 `thread_id`。会话元数据与实时运行诊断只保留前端使用的字段。Goal、Plan、子代理状态绑定原生 thread；无归属标识的旧投影不再使用，等待 Codex 提供当前状态。无作用域标识的旧模型列表缓存也不再使用。会话偏好直接保存，旧的设置和账号切换控制队列不再执行。旧项目中的 FINAL_GOAL、PRD、ARCHITECTURE、PLAN、AUTO_DEV_STATE 不会被读取用于调度，也不会被自动删除。取消外部验收、重规划和无条件故障重放；账号路由只负责原生连接恢复。原生失败、暂停、阻塞及预算状态按实际结果展示。

`supercodex init` 初始化本地运行目录，并将 `.supercodex/` 加入 `.gitignore`。`supercodex status` 与 `supercodex doctor` 仅检查，不写入工程文件。`supercodex run --goal "objective"` 开始原生 Goal，`supercodex run --run-id ID` 恢复保存会话。 Goal 请求与 OpenTUI 共用原生命令入口；本地记录只用于识别线程，不判断目标是否完成。需要交互时使用 managed TUI 或 attach。旧 CLI 命令 `supercodex interrupt --message "text"` 用于排队发送用户消息；停止当前轮次请使用 TUI 的 `/interrupt`。

升级注意：SuperCodex 不生成或注入 AGENTS.md。仓库根目录的 AGENTS.md 是本仓库贡献者说明，不是旧版工作流模板。旧工程内如果还存在之前版本写入的 AGENTS.md，请检查是否包含里程碑、外部监督或交付循环规则；Codex CLI 自身可能仍会读取它。请仅清理已确认废弃的规则，保留项目自身约定。升级不会自动删除项目文档或会话历史；旧调度字段在读写运行记录时被排除。

## 验证

`npm test` 包含协议、跨 turn、会话恢复、多问题回答与 OpenTUI 测试，并验证编译后的实际前端组件。测试场景和冒烟测试入口位于 `tests/`，不随 npm 包发布；实际认证 Codex 集成还需使用目标版本实机验证。

[English README](README.md)
