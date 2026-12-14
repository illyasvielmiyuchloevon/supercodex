# SuperCodex

SuperCodex 是基于 OpenTUI / TypeScript 的 Codex CLI 编排和交互前端。Goal、持续执行、规划、开发、测试、审核、修复和最终完成判断由 Codex 原生机制负责。SuperCodex 不再提供外部自动开发状态机，仅保留需求澄清工作流与会话编排、交互界面。

## 界面语言与命令布局

所有命令、模型、思考深度、设置、历史会话与原生审批选择器都在输入框上方独立排版，不覆盖输入框或底部设置栏。输入内容增高或终端缩小时，选择列表自动压缩并滚动，保留当前草稿。

支持 English、简体中文、日本語。默认跟随系统语言（无法匹配时使用英文）。输入 `/language`（或 `/lang`）打开语言选择器，也可以直接执行 `/language zh-CN`、`/language ja`、`/language en`、`/language auto`。切换立即生效，项目偏好保存在 `.supercodex/tui-language.json`。未保存交互偏好时可通过 `SUPERCODEX_TUI_LANGUAGE` 或 TUI 配置的 `language` 字段指定语言。

输入 `/` 或 `/help` 查看命令。宽窗口的名称和说明分别左对齐；窄窗口使用上下两行；选中项显示完整参数语法（极窄窗口可能换行或截断）。原生 Codex 消息、命令名、模型 ID、路径、服务器错误与用户内容保持原文；这是界面本地化，不是模型消息翻译。

## 安装与启动

需要 Node.js 20+、Bun 及兼容的 Codex CLI。原生 Goal 接入以 0.177.4 协议为基线；缺少 Goal API 时明确报错。默认不限制原生续跑的等待时间；显式设置的 `--timeout-seconds` 和 `--idle-timeout-seconds` 仍生效。

```sh
npm install -g @eirui/supercodex
supercodex
```

## TUI

工作台包含会话、输入框、模型/账号/权限状态及 F1 Help。右栏仅显示实际收到的 Codex 原生 Goal、Plan、子代理；没有原生数据或窗口过窄时隐藏。F2 可手动切换。

TUI 配置按项目 `.supercodex/tui.json`、`.supercodex/runtime/tui.json`、命名 run 的 `tui.json`、`SUPERCODEX_TUI_CONFIG` 指定文件的顺序合并，再应用环境变量覆盖。项目已保存的语言偏好优先；非对象配置文件会被忽略。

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

打开多个会话时显示标签栏。点击标签或按 F8 切换，F5 可搜索已打开及历史会话，也可新建空白标签页。切换不停止正在执行的原生线程；各标签保留独立的输入框草稿、消息和会话设置。审批与多题回答草稿仅属于仍然存活的连接；连接结束时清空该标签的交互缓存，浏览历史或直接 attach 已结束的 run 不恢复过期请求。使用 `/close` 关闭当前标签及其连接，`/exit` 关闭本工作台的全部连接。普通 Codex 登录支持多个独立 App Server 连接同时工作；已保存多账号的共享凭据路由沿用现有单连接锁，其他会话可以浏览和编辑草稿，开始另一线程前会释放空闲连接，不中断正在运行的任务。

会话目录优先使用分页 `thread/list`，打开历史使用 `thread/read` 或本地历史回退。浏览不恢复执行；继续会话时，已显示的历史快照与实时事件日志分开处理。`/rename <名称>` 更新原生线程标题；发送消息时才通过新的本地控制通道继续同一线程。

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

RPC 复用当前连接，结果或错误只展示一次；元数据与审批响应按原始请求 ID 对应。为避免 turn 生命周期冲突，创建、恢复及 Goal 修改等操作使用专用命令。产生额外长生命周期会话或要求客户端能力的 RPC 尚未全部具备独立 UI。原生 CLI 透传不等同于 managed TUI 已实现全部官方功能。

## 持续模式、常驻连接与多账号路由

首页通过 `model/list` 查询模型，不创建线程。OpenTUI 在轮次间保持连接；关闭所属会话前先回收连接任务。

- `/model` 和 `/reasoning` 直接展示 `model/list` 返回的模型及所选模型支持的思考强度。切换模型时保留兼容强度，否则使用新模型的默认强度。查询失败时保留上次成功目录并提供重试。可点击底部设置项或使用 `/settings`，修改用于下一 turn，并以短暂提示确认；首页偏好按项目保存至 `.supercodex/workspace-preferences.json`。新建草稿从工作区与来源标签继承缺失字段，不覆盖目标会话的显式设置；补丁省略字段或传入 undefined 不改变已有值，null 清除覆盖以使用 Codex 原生默认值，false 仍是显式值。规范化后未变化的会话设置不重写文件或更新时间戳。`/effort` 是思考强度别名。`/persistent on|off|status`（别名 `/continuous`）为后续 turn 开关原生持续思考，关闭后恢复此前强度；未保存此前强度时继承 Codex 原生默认值，不指定固定思考强度。是否支持取决于模型。
- 原生命令：`/compact`、`/review [instructions]`、`/rename`、`/skills`、`/mcp`、`/apps`、`/plugins`、`/usage [thread]`、`/limits`、`/config`、`/goal status`。
- `/agents` 显示实际收到的子代理状态；选择代理或使用 `/agent <thread-id>` 查看原生 thread。`/events [method-prefix]` 查看近期结构化协议事件。官方 TUI 专有功能与高级代理操作尚未全部具备专用控件。

通过 `supercodex auth add --name NAME` 保存明确授权的账号，`/auth NAME` 手动切换。`/route on|off|status` 控制自动路由（对已登记账号默认开启）。只有收到原生用量限制才执行故障切换；校验当前凭据身份，标记已受限账号，选择下一可用账号并恢复原生 thread。每次恢复链内每个账号最多尝试一次；依据服务端实际返回的重置时间解除本地受限标记，未知重置时间则需用户重新核对。不会修改服务端用量限制，也不会盲目重放原始指令。所有账号均受限则停止。账号切换与执行共用同一 CODEX_HOME 租约；Dry Run 不修改凭据。并发修改凭据的客户端应使用不同目录。

## 升级与运行状态

`.supercodex/runtime` 保存原生线程索引、会话偏好、已观察的 Goal/Plan/子代理状态、控制请求与交互记录。RPC 参数保持结构化，已观察的控制请求不会因归档失败而重放。原生事件、stderr 与运行诊断保存在本地。两种终端界面与事件检查共用按实际字节推进的 UTF-8 日志读取器，未完成的记录等待换行，检测到截断或文件替换时重置读取游标。原生消息按 thread 和 turn 隔离，助手最终文本替换流式内容，工具输出不会回退到无关的 item。直接 attach 时优先使用可用的事件日志，不重复读取原生会话 JSONL；更早的历史可以单独打开。CLI 与 TUI 共用按线程归属的状态快照；其他线程的已结束运行记录不能提供当前线程的日志或 Goal。原生 Goal 观测（包括清除目标）优先于历史回退记录。

`supercodex init` 初始化本地运行目录，并将 `.supercodex/` 加入 `.gitignore`。`supercodex status` 与 `supercodex doctor` 仅检查，不写入工程文件。`supercodex run --goal "objective"` 开始原生 Goal，`supercodex run --run-id ID` 恢复保存会话。需要交互时使用 managed TUI 或 attach。旧 CLI 命令 `supercodex interrupt --message "text"` 用于排队发送用户消息；停止当前轮次请使用 TUI 的 `/interrupt`。

升级注意：SuperCodex 不生成或注入开发工作流指令，也不读取旧监督器计划或状态文件。现有项目文件和会话历史保持原样。请单独检查项目 `AGENTS.md` 中的废弃规则，因为 Codex 自身可能仍会读取它。

## 验证

源码开发先运行 `npm ci`，再运行 `npm test`（编译、协议、跨 turn、会话恢复、多问题回答及实际 OpenTUI 前端测试）。测试场景和冒烟测试入口位于 `tests/`，不随 npm 包发布；实际认证 Codex 集成还需使用目标版本实机验证。

[English README](README.md)
