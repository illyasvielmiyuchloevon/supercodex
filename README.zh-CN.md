# SuperCodex

SuperCodex 是基于 OpenTUI / TypeScript 的 Codex CLI 编排和交互前端。Goal、持续执行、规划、开发、测试、审核、修复和最终完成判断由 Codex 原生机制负责。SuperCodex 不再提供外部自动开发状态机，仅保留需求澄清工作流与会话编排、交互界面。



## Studio 精细化工作台

默认主题为 Studio（自动适配深浅色；原主题与自定义颜色仍有效）。F7 打开 Activity Inspector：上下键选择实际原生工具事件，PgUp/PgDn 阅读详情，F 筛选，D 切换 Diff，C 隐藏/恢复上下文，Esc 关闭。宽窗口并列显示活动与详情，窄窗口 Enter 进入详情、Tab 返回列表。原生审批和问题优先。

结构化会话支持行内强调、代码及链接文本、基础多语言代码词法着色和行号、平衡换行表格；原始记录通过 F3 保留。Diff 按文件与 hunk 分组，左右独立行号、语义颜色与背景，支持手动切换视图（宽度不足时回退行内）和隐藏未变更上下文。大 patch/工具输出保持有界预览。会话搜索支持粘贴及已提交的 Unicode 输入，显示选中摘要。此渲染器不宣称实现完整 CommonMark 或完整语言语义分析。

## 原生 TUI 工作台

- **F2**：展开/隐藏详情栏；**F3**：结构化卡片 / 原始记录；**F4**：展开/折叠全部工具卡片（单卡片支持鼠标点击）。
- **F5** 或 `/sessions [query]`：本地会话搜索、摘要预览与加载。Enter 仅加载选中的会话，不自动运行模型；使用 `/start <run-id>` 或发送指令后再继续。
- **F6** 或 `/agents`：查看实际收到的原生代理状态，选择代理后读取原生线程。
- Native patch 卡片展开后，在内容区不足 88 列时显示 Inline Diff，否则显示 Side-by-Side Diff，保留行号、增删颜色和上下文。大型 patch 与命令输出显示有界预览，完整记录仍以本地 Codex 日志为准。
- Assistant 卡片显示基础 Markdown（标题、围栏代码、列表、引用、表格），F3 可切回原始记录。模型等待或用户输入、审批时不会模拟进度；运行时动画仅表示实际执行状态。
- 会话摘要只从本地已有目标/会话元数据与原生历史的有限前缀读取，不调用模型，也不写入全局配置。

## 安装与启动

需要 Node.js 20+、Bun 及兼容的 Codex CLI。原生 Goal 接入以 0.177.4 协议为基线；旧版本缺少 Goal API 时明确报错。

```sh
npm install -g @eirui/supercodex
supercodex
```

源码开发：`npm ci`、`npm test`、`npm run build`。

## 工作台布局

- 顶部显示原生连接/执行状态与会话、工作目录。正文保留完整的规范会话记录，以角色区分消息、工具与错误，不在每个物理输出行之间插入空行。
- 右侧详情栏按会话、模型与账号、权限、诊断分组。Goal、子代理与计划只显示已收到的原生协议数据，不生成外部计划或虚构进度。
- 宽度低于 72 列或高度低于 23 行时默认聚焦会话。按 **F2** 或点击底部详情提示可切换右栏（至少 58 列、18 行）；显式选择在当前 TUI 内保留。
- 底部输入框根据正常对话、执行中 steering 或待处理原生请求显示不同提示。Enter 提交，Shift/Alt/Ctrl+Enter 或 Ctrl+J 换行，Esc 请求停止当前 turn；/ 打开命令。Ctrl+P/N 浏览历史，Ctrl+S/R 暂存/恢复输入，Ctrl+C 复制选区。原有快捷键仍然有效。
- 选择器显示焦点箭头与键盘提示，按实际终端字符单元限制选项宽度。现有主题、自定义颜色和权限配置保持兼容。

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

Managed TUI 在打开时连接 app-server，并在 turn 之间保持连接。切换会话先关闭空闲连接；执行中的 turn 需要先中断。

- `/model` 和 `/reasoning` 读取原生模型目录；`/effort` 是思考强度别名。`/persistent on|off|status`（别名 `/continuous`）为后续 turn 开关原生持续思考，关闭恢复此前强度；是否支持取决于模型。
- 原生命令：`/compact`、`/review [instructions]`、`/rename`、`/skills`、`/mcp`、`/apps`、`/plugins`、`/usage [thread]`、`/limits`、`/config`、`/goal status`。
- `/agents` 显示实际收到的子代理状态；选择代理或使用 `/agent <thread-id>` 查看原生 thread。`/events [method-prefix]` 查看近期结构化协议事件。官方 TUI 专有功能与高级代理操作尚未全部具备专用控件。

通过 `supercodex auth add --name NAME` 保存明确授权的账号，`/auth NAME` 手动切换。`/route on|off|status` 控制自动路由（对已登记账号默认开启）。只有收到原生用量限制才执行故障切换；校验当前凭据身份，标记已受限账号，选择下一可用账号并恢复原生 thread。每次恢复链内每个账号最多尝试一次；依据服务端实际返回的重置时间解除本地受限标记，未知重置时间则需用户重新核对。不会修改服务端用量限制，也不会盲目重放原始指令。所有账号均受限则停止。账号切换复用同一个 CODEX_HOME，因此共享凭据目录的 managed 进程需要独占，多个并发进程应使用不同 CODEX_HOME，避免其他客户端同时改写凭据。

## 升级与运行状态

保留本地 `.supercodex/runtime` 会话、交互和控制信息，以及日志。旧项目中的 FINAL_GOAL、PRD、ARCHITECTURE、PLAN、AUTO_DEV_STATE 不会被读取用于调度，也不会被自动删除。取消外部验收、重规划和无条件故障重放；账号路由只负责原生连接恢复。原生失败、暂停、阻塞及预算状态按实际结果展示。

`supercodex init` 只初始化运行目录。`supercodex run --goal "objective"` 开始原生 Goal，`supercodex run --run-id ID` 恢复保存会话。需要交互时使用 managed TUI 或 attach。

## 验证

`npm test` 包含协议、跨 turn、会话恢复、多问题回答与 OpenTUI 测试；实际认证 Codex 集成还需使用目标版本实机验证。

[English README](README.md) · [使用指南](dosc/USAGE_GUIDE.zh-CN.md)
