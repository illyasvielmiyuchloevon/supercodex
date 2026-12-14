/** UI localization only. Never translate protocol values, paths, commands or model content. */
export type TuiLocale = "en" | "zh-CN" | "ja";
export type TuiLanguage = TuiLocale | "auto";
export const tuiLanguages = ["en","zh-CN","ja","auto"] as const;
export function normalizeTuiLanguage(value: unknown): TuiLanguage | undefined {
  if(typeof value!=="string")return undefined;
  const raw=value.trim().toLowerCase().replaceAll("_","-").split(".")[0]!;
  if(raw==="auto"||raw==="system")return "auto";
  if(raw==="中文"||raw==="简体中文"||raw==="chinese"||raw==="zh"||raw.startsWith("zh-"))return "zh-CN";
  if(raw==="日本語"||raw==="日文"||raw==="japanese"||raw==="ja"||raw==="jp"||raw.startsWith("ja-"))return "ja";
  if(raw==="english"||raw==="en"||raw.startsWith("en-"))return "en";
  return undefined;
}
export function resolveTuiLocale(language: TuiLanguage = "auto", env: NodeJS.ProcessEnv = process.env, systemLocale = Intl.DateTimeFormat().resolvedOptions().locale): TuiLocale {
  if(language!=="auto")return language;
  for(const value of [env.LC_ALL,env.LC_MESSAGES,env.LANG,systemLocale]){
    const found=normalizeTuiLanguage(value);
    if(found&&found!=="auto")return found;
  }
  return "en";
}
export const languageNames: Record<TuiLanguage,string> = {"en":"English","zh-CN":"简体中文","ja":"日本語","auto":"System / 系统 / システム"};
type Pair = readonly [zh:string,ja:string];
const ui: Readonly<Record<string,Pair>> = {
  "FILE":["文件","ファイル"],"unchanged lines hidden":["行未修改内容已隐藏","行の未変更部分を非表示"],"end code":["代码结束","コード終了"],"code":["代码","コード"],"SOURCE":["源码","ソース"],
  "Type filter · ↑↓ Select · Enter insert · Esc close":["输入筛选 · ↑↓ 选择 · Enter 插入 · Esc 关闭","絞り込み · ↑↓ 選択 · Enter 挿入 · Esc 閉じる"],
  "New session":["新会话","新しいセッション"],"Open saved session":["打开历史会话","保存済みセッションを開く"],"Settings":["设置","設定"],"Model":["模型","モデル"],"Reasoning":["思考强度","推論強度"],"Account":["账号","アカウント"],"Permissions":["权限","権限"],"Sandbox":["沙箱","サンドボックス"],"Approval":["审批","承認"],"Persistent":["持续模式","持続モード"],"Account routing":["账号路由","アカウント切替"],"Enabled":["已启用","有効"],"Disabled":["已停用","無効"],"on":["开启","オン"],"off":["关闭","オフ"],"default":["默认","既定"],"Session not found":["未找到会话","セッションが見つかりません"],"Open a saved session first.":["请先打开历史会话。","保存済みセッションを先に開いてください。"],"Command is not available in this session.":["当前会话不可用此命令。","このセッションでは使用できません。"],"Model not in native catalog":["模型不在原生目录中","モデルがネイティブ一覧にありません"],"Model set for next turn":["下一轮模型已设置","次のターンのモデルを設定"],"Reasoning set for next turn":["下一轮思考强度已设置","次のターンの推論強度を設定"],"Account switched":["账号已切换","アカウントを切り替えました"],"Account queued for next turn":["下一轮账号已设置","次のターンのアカウントを設定"],"Permissions saved for next turn":["下一轮权限已保存","次のターンの権限を保存"],"Sandbox saved for next turn":["下一轮沙箱已保存","次のターンのサンドボックスを保存"],"Approval saved for next turn":["下一轮审批策略已保存","次のターンの承認設定を保存"],"Loading native model catalog…":["正在读取原生模型目录…","モデル一覧を取得中…"],"Catalog unavailable · use explicit model ID":["目录不可用 · 手动输入模型 ID","一覧を取得できません · モデル ID を入力"],"Catalog unavailable · use explicit effort":["目录不可用 · 手动输入强度","一覧を取得できません · 推論強度を入力"],"Enter model ID":["输入模型 ID","モデル ID を入力"],"Enter effort ID":["输入思考强度","推論強度を入力"],"Use an explicit model ID":["手动指定模型 ID","モデル ID を指定"],"Use an explicit reasoning effort":["手动指定思考强度","推論強度を指定"],"Current configured model":["当前配置的模型","現在の設定モデル"],
  "Inherit Codex configuration":["继承 Codex 配置","Codex の設定を継承"],"Saved session":["历史会话","保存済みセッション"],
  "Ready":["就绪","準備完了"],"Connected":["已连接","接続済み"],"Connecting":["连接中","接続中"],"Running":["运行中","実行中"],"Error":["错误","エラー"],"Waiting for input":["等待输入","入力待ち"],"attach":["附加","接続"],
  "Help":["帮助","ヘルプ"],"Keyboard shortcuts":["快捷键","キーボードショートカット"],"Close":["关闭","閉じる"],"Cancel":["取消","キャンセル"],"Reset":["重置","リセット"],"UI Error":["界面错误","UI エラー"],
  "Details":["详情","詳細"],"Raw/cards":["原始记录／卡片","ログ／カード"],"Fold tools":["折叠工具","ツールを折りたたむ"],"Sessions":["会话","セッション"],"Agents":["代理","エージェント"],"Activity":["活动","アクティビティ"],"Send":["发送","送信"],"New line":["换行","改行"],"Stop/close":["停止／关闭","停止／閉じる"],"Scroll":["滚动","スクロール"],"Copy":["复制","コピー"],"History":["历史","履歴"],"Commands":["命令","コマンド"],
  "Reply to Codex":["回复 Codex","Codex に回答"],"Steer":["追加指令","追加指示"],"Your answer":["输入回答","回答を入力"],"Send a follow-up":["发送追加指令","追加指示を送信"],"Message Codex · / commands":["向 Codex 发送消息 · / 命令","Codex にメッセージ · / コマンド"],"Esc stop":["Esc 停止","Esc 停止"],
  "Full access":["完全访问","フルアクセス"],"No approval":["无需审批","承認なし"],"Read only":["只读","読み取り専用"],"Workspace":["工作区","ワークスペース"],
  "GOAL":["目标","目標"],"PLAN":["计划","計画"],"AGENTS":["代理团队","エージェント"],"Agent":["代理","エージェント"],"No active goal, plan or agents.":["暂无目标、计划或代理。","実行中の目標・計画・エージェントはありません。"],
  "USER":["用户","ユーザー"],"ASSISTANT":["助手","アシスタント"],"REASONING":["推理","推論"],"COMMAND":["命令","コマンド"],"FILE CHANGE":["文件修改","ファイル変更"],"TOOL":["工具","ツール"],"ERROR":["错误","エラー"],"SYSTEM":["系统","システム"],
  "Completed":["已完成","完了"],"Failed":["失败","失敗"],"Waiting":["等待中","待機中"],"Unknown":["未知","不明"],"View diff":["查看差异","差分を表示"],"exit":["退出码","終了コード"],
  "active":["进行中","進行中"],"running":["运行中","実行中"],"inProgress":["进行中","進行中"],"complete":["已完成","完了"],"completed":["已完成","完了"],"succeeded":["成功","成功"],"success":["成功","成功"],"connected":["已连接","接続済み"],"paused":["已暂停","一時停止"],"blocked":["受阻","ブロック中"],"usageLimited":["用量受限","使用量制限"],"budgetLimited":["预算受限","予算制限"],"waiting":["等待中","待機中"],"failed":["失败","失敗"],"error":["错误","エラー"],"pending":["待处理","保留中"],"unknown":["未知","不明"],"interrupted":["已中断","中断済み"],"idle":["空闲","待機"],
  "none":["无","なし"],"minimal":["极低","最小"],"low":["低","低"],"medium":["中","中"],"high":["高","高"],"xhigh":["极高","非常に高い"],"max":["最大","最大"],"persistent":["持续","持続"],
  "Slash commands":["快捷命令","スラッシュコマンド"],"Command":["命令","コマンド"],"Description":["说明","説明"],"Usage":["用法","使用法"],"Search":["搜索","検索"],"type to filter":["输入筛选词","入力して絞り込み"],"SELECTED":["已选中","選択中"],"No options available.":["暂无选项。","選択肢がありません。"],"No matching results. Clear the query to see all.":["没有匹配项，清空搜索可查看全部。","一致する項目がありません。検索語を消去してください。"],
  "Up/Down select · Enter apply · Esc close":["↑↓ 选择 · Enter 应用 · Esc 关闭","↑↓ 選択 · Enter 適用 · Esc 閉じる"],"Up/Down select | Enter apply | Esc close":["↑↓ 选择 · Enter 应用 · Esc 关闭","↑↓ 選択 · Enter 適用 · Esc 閉じる"],
  "Type filter · Up/Down select · Enter load · Esc close":["输入筛选 · ↑↓ 选择 · Enter 加载 · Esc 关闭","絞り込み · ↑↓ 選択 · Enter 読込 · Esc 閉じる"],"Up/Down · Enter inspect · Esc close":["↑↓ 选择 · Enter 查看 · Esc 关闭","↑↓ 選択 · Enter 表示 · Esc 閉じる"],"↑↓ Select · Enter choose · Esc cancel":["↑↓ 选择 · Enter 确认 · Esc 取消","↑↓ 選択 · Enter 決定 · Esc キャンセル"],"Up/Down select | Enter choose | Esc keep running":["↑↓ 选择 · Enter 确认 · Esc 继续","↑↓ 選択 · Enter 決定 · Esc 続行"],
  "Language":["界面语言","表示言語"],"Select interface language":["选择界面语言","表示言語を選択"],"Follow system language":["跟随系统语言","システム言語に従う"],"Language saved":["语言已保存","言語を保存しました"],"Unknown language. Use /language en, zh-CN, ja or auto.":["不支持该语言。使用 /language en、zh-CN、ja 或 auto。","未対応の言語です。/language en、zh-CN、ja、auto を使用してください。"],
  "Resume Sessions · select to load, type to search":["恢复会话 · 输入搜索词","セッション再開 · 入力して検索"],"No saved Codex/SuperCodex sessions were found for this project.":["此项目没有已保存的会话。","このプロジェクトに保存済みのセッションはありません。"],
  "Codex Model - select the model for the next Codex turn.":["Codex 模型 · 下一轮生效","Codex モデル · 次のターンから適用"],"Native model catalog is not available yet. Try /model <id>.":["模型目录尚不可用，可输入 /model <id>。","モデル一覧は未取得です。/model <id> を試してください。"],
  "Reasoning Effort - select the next Codex turn effort.":["思考强度 · 下一轮生效","推論強度 · 次のターンから適用"],"native persistent execution (model-dependent)":["原生持续执行（取决于模型）","ネイティブ持続実行（モデル依存）"],"maximum reasoning (model-dependent)":["最大思考强度（取决于模型）","最大推論強度（モデル依存）"],"extra high reasoning":["极高思考强度","非常に高い推論強度"],"deeper reasoning":["深入思考","より深い推論"],"balanced default":["均衡思考","バランス重視"],"faster response":["更快响应","応答速度重視"],
  "Codex Agents":["Codex 代理","Codex エージェント"],"Live native child threads · select to inspect":["原生子会话 · 选择查看","ネイティブ子スレッド · 選択して確認"],"No native subagent events have been observed for this thread.":["当前会话暂无原生子代理事件。","このスレッドの子エージェントイベントはまだありません。"],
  "Codex Auth Account - select the active or next-turn account.":["Codex 账号 · 选择当前或下一轮账号","Codex アカウント · 現在または次ターンに適用"],"saved account":["已保存账号","保存済みアカウント"],"No saved Codex auth accounts were found.":["没有已保存的 Codex 账号。","保存済みの Codex アカウントがありません。"],
  "Codex Permissions":["Codex 权限","Codex 権限"],"Default permissions":["默认权限","既定の権限"],"Auto-review":["自动审查","自動レビュー"],"Custom":["自定义","カスタム"],"normal default: danger-full-access, approval never":["完全访问，无需审批","フルアクセス、承認なし"],"workspace-write, approval on-request":["工作区可写，按需审批","ワークスペース書込、要求時に承認"],"danger-full-access, approval never":["完全访问，无需审批","フルアクセス、承認なし"],
  "Codex Sandbox - select the next turn sandbox mode.":["沙箱模式 · 下一轮生效","サンドボックス · 次のターンから適用"],"no sandbox":["无沙箱限制","サンドボックス制限なし"],"workspace writes allowed":["允许写入工作区","ワークスペースへの書込を許可"],"read-only filesystem":["只读文件系统","読み取り専用ファイルシステム"],
  "Codex Approval - select when Codex asks before commands.":["审批策略 · 选择确认时机","承認ポリシー · 確認するタイミング"],"never ask":["从不询问","確認しない"],"model may ask":["模型按需询问","必要に応じて確認"],"ask after failure":["失败后询问","失敗時に確認"],"ask for untrusted commands":["不受信任命令需审批","信頼されていないコマンドを確認"],
  "Stop current turn?":["停止当前轮次？","現在のターンを停止しますか？"],"Stop interrupts the active Codex turn through the SuperCodex control channel.":["中断正在执行的 Codex 轮次。","実行中の Codex ターンを中断します。"],"Stop":["停止","停止"],"Keep Running":["继续运行","実行を続ける"],"interrupt the active Codex turn":["中断当前 Codex 轮次","現在の Codex ターンを中断"],"dismiss this prompt":["关闭此提示","この確認を閉じる"],
  "Command Approval":["命令审批","コマンドの承認"],"File Change Approval":["文件修改审批","ファイル変更の承認"],"Permission Request":["权限请求","権限リクエスト"],"User Input Request":["用户输入请求","ユーザー入力リクエスト"],"MCP Elicitation":["MCP 输入请求","MCP 入力リクエスト"],"Apply Patch Approval":["补丁审批","パッチ適用の承認"],"Exec Command Approval":["命令执行审批","コマンド実行の承認"],"Codex Interaction":["Codex 交互","Codex インタラクション"],
  "accept":["允许","許可"],"accept for this turn":["本轮允许","このターンで許可"],"accept for session":["本会话允许","セッション中は許可"],"acceptForSession":["本会话允许","セッション中は許可"],"approved":["允许","許可"],"approved_for_session":["本会话允许","セッション中は許可"],"decline":["拒绝","拒否"],"denied":["拒绝","拒否"],"cancel":["取消","キャンセル"],"abort":["中止","中止"],"Accept with empty content or use /answer for form content.":["允许空内容，或使用 /answer 填写表单。","空の内容で許可するか、/answer でフォームに回答します。"],"Other — type an answer":["其他 · 输入回答","その他 · 回答を入力"],"Enter a free-form answer":["输入自定义回答","自由形式の回答を入力"],"Codex question":["Codex 提问","Codex の質問"],"No choices are available for this Codex interaction.":["此交互没有可选项。","この操作に選択肢はありません。"],
  "ACTIVITY INSPECTOR":["活动检查器","アクティビティ詳細"],"Esc close":["Esc 关闭","Esc 閉じる"],"ALL":["全部","すべて"],"FAILED":["失败","失敗"],"RUNNING":["运行中","実行中"],"WAITING":["等待中","待機中"],"events · newest first":["条事件 · 最新优先","件 · 新しい順"],"No matching native activity.":["没有匹配的原生活动。","一致するネイティブアクティビティはありません。"],"DETAILS":["详情","詳細"],"DETAILS · Tab back":["详情 · Tab 返回","詳細 · Tab 戻る"],"Select a native activity to inspect its details.":["选择一条活动查看详情。","アクティビティを選択して詳細を確認します。"],"↑↓ Select · PgUp/PgDn Detail · D Diff mode · C Context · Enter Fold · Esc Close":["↑↓ 选择 · PgUp/PgDn 详情 · D 布局 · C 上下文 · Enter 折叠 · Esc 关闭","↑↓ 選択 · PgUp/PgDn 詳細 · D 表示切替 · C 文脈 · Enter 折りたたむ · Esc 閉じる"],"↑↓ Select/scroll · Enter Detail · Tab Back · F Filter · Esc Close":["↑↓ 选择／滚动 · Enter 详情 · Tab 返回 · F 筛选 · Esc 关闭","↑↓ 選択／スクロール · Enter 詳細 · Tab 戻る · F 絞り込み · Esc 閉じる"],
  "SIDE-BY-SIDE DIFF":["并排差异","左右比較"],"INLINE DIFF":["行内差异","インライン差分"],"[ Split view ]":["[ 并排 ]","[ 左右比較 ]"],"[ Inline view ]":["[ 行内 ]","[ インライン ]"],"Inline":["行内","インライン"],"[ Show context ]":["[ 显示上下文 ]","[ 文脈を表示 ]"],"[ Hide context ]":["[ 隐藏上下文 ]","[ 文脈を隠す ]"]," OLD · BEFORE":[" 旧 · 修改前"," 旧 · 変更前"]," NEW · AFTER":[" 新 · 修改后"," 新 · 変更後"],"file(s)":["个文件","ファイル"],"Preview limited; full native patch is in the event log.":["预览有限；完整补丁见事件日志。","プレビューには上限があります。完全なパッチはイベントログを確認してください。"],
  "No active Codex turn is running.":["没有正在运行的 Codex 轮次。","実行中の Codex ターンはありません。"],"Stop requested for the active Codex turn.":["已请求停止当前轮次。","現在のターンの停止を要求しました。"],"Copied":["已复制","コピーしました"],"No live native connection. Use /start to reconnect.":["原生连接未建立。使用 /start 重新连接。","ネイティブ接続がありません。/start で再接続してください。"],"No native event log in this session.":["此会话没有原生事件日志。","このセッションにはイベントログがありません。"],
};
export function tr(locale: TuiLocale, source: string): string {
  if(locale==="en")return source;
  const translated=ui[source];
  return translated?.[locale==="zh-CN"?0:1]??source;
}
const commands:Readonly<Record<string,Pair>>={
  start:["打开历史会话（不执行）","履歴を開く（実行しない）"],new:["新建会话","新しいセッションを開始"],goal:["设置原生目标","ネイティブ目標を設定"],clarify:["澄清需求，不执行开发","要件の確認のみ行う"],rpc:["调用原生 App Server 方法","App Server のメソッドを呼び出す"],status:["查看会话和设置状态","セッションと設定の状態を表示"],runs:["列出保存的会话","保存済みセッションを一覧表示"],sessions:["搜索并恢复会话","セッションを検索・再開"],model:["切换下一轮模型","次のターンのモデルを選択"],reasoning:["调整思考强度","推論強度を変更"],persistent:["切换持续思考模式","持続推論モードを切り替え"],route:["设置账号自动路由","アカウントの自動切替を設定"],compact:["压缩原生上下文","ネイティブ文脈を圧縮"],review:["启动原生代码审查","ネイティブコードレビューを開始"],rename:["重命名会话","セッション名を変更"],skills:["查看原生技能","ネイティブスキルを表示"],mcp:["查看 MCP 服务与工具","MCP サーバーとツールを表示"],apps:["查看原生应用","ネイティブアプリを表示"],plugins:["查看原生插件","ネイティブプラグインを表示"],usage:["查看用量","使用量を表示"],limits:["查看原生额度限制","使用量制限を表示"],config:["查看有效配置","有効な設定を表示"],events:["查看原生协议事件","ネイティブイベントを表示"],agents:["查看代理团队","エージェントを表示"],agent:["检查指定代理会话","指定エージェントを確認"],auth:["切换已保存的账号","保存済みアカウントを切り替え"],permissions:["设置权限模式","権限モードを設定"],sandbox:["设置沙箱模式","サンドボックスを設定"],approval:["设置审批策略","承認ポリシーを設定"],"fresh-next":["下一条消息创建新会话","次のメッセージで新規セッション"],interrupt:["中断当前轮次","現在のターンを中断"],interactions:["查看待处理交互","未処理の操作を表示"],approve:["批准请求","リクエストを許可"],"approve-session":["批准本会话内的请求","セッション内で許可"],deny:["拒绝请求","リクエストを拒否"],cancel:["取消请求","リクエストをキャンセル"],answer:["回答原生提问","ネイティブの質問に回答"],pause:["暂停原生目标","ネイティブ目標を一時停止"],resume:["打开历史或显式恢复目标","履歴を開く／明示的に目標を再開"],settings:["打开设置","設定を開く"],language:["切换界面语言","表示言語を切り替え"],help:["查看命令帮助","コマンドヘルプを表示"],exit:["退出界面","終了"],
};
export function commandDescription(locale:TuiLocale,name:string,fallback:string):string {
  return locale==="en"?fallback:commands[name]?.[locale==="zh-CN"?0:1]??fallback;
}
export function translateStatus(locale:TuiLocale,value:unknown):string {
  return tr(locale,String(value??"unknown"));
}
