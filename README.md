# SuperCodex

SuperCodex is an OpenTUI/TypeScript orchestration frontend for the installed OpenAI Codex CLI. Codex owns goals, continuation, tools, planning, testing, review, repair and completion. SuperCodex does not impose an external development or acceptance loop.

## Interface languages and command layout

Command, model, reasoning, settings, saved-session and native approval selectors are docked above the composer. They never cover the composer or settings bar; their lists shrink and scroll as the draft grows or the terminal resizes.

English, Simplified Chinese and Japanese are supported. The default follows the system locale, with English fallback. Use `/language` (or `/lang`) to select a language, or `/language zh-CN`, `/language ja`, `/language en`, `/language auto`. Changes apply immediately and the project preference is saved in `.supercodex/tui-language.json`. Before an interactive preference is saved, set `SUPERCODEX_TUI_LANGUAGE` or the TUI configuration's `language` field.

Type `/` or `/help` for the command list. Wide terminals use aligned command/description columns; narrow terminals use stacked rows. The selected command shows its argument syntax (very narrow terminals may wrap or truncate it). Codex messages, command names, model IDs, paths, server errors and user content are not translated.

## Install and run

Requires Node.js 20+, Bun and a compatible Codex CLI (native Goal integration targets the 0.177.4 protocol).

```sh
npm install -g @eirui/supercodex
supercodex
```

For source development: `npm ci`, `npm test`, `npm run build`. Native Goal requires the installed CLI to expose `thread/goal/get` and `thread/goal/set`; unsupported versions fail explicitly.

## TUI

The default interface contains the conversation, composer, a compact model/account/permission footer and F1 Help. Studio supports light/dark and existing custom themes. The sidebar displays only observed Codex Goal, Plan and subagents; it hides when there is no native content or the terminal is narrow. F2 toggles it.

| Key | Action |
|---|---|
| F1 | Keyboard help |
| F2 | Sidebar |
| F3 | Raw / structured transcript |
| F4 | Expand / fold tools |
| F5 | Sessions |
| F6 | Native agents |
| F7 | Activity inspector |
| F8 | Next open tab |

Type `/` for commands, Enter to send, Shift/Alt/Ctrl+Enter or Ctrl+J for newline, Esc to stop the current turn or close an overlay. Native approvals and questions take priority. Expand tool output and diffs for inline/split review, context folding and bounded previews. Markdown supports inline styles, lexical highlighting, line numbers and wrapped tables. F3 and `/events` expose detailed events on demand.

## Session management

Multiple open conversations appear as tabs. Click a tab or press F8 to switch; F5 searches open and saved sessions and can create a blank tab. Switching never interrupts a native turn. Each tab keeps its own draft, transcript, settings and pending requests. Use `/close` to close the current tab and connection, or `/exit` to close all owned connections. Ordinary Codex authentication supports independent simultaneous App Server connections. The existing saved-account router retains its exclusive writable credential lease; other tabs remain browsable/editable and starting another thread releases idle connections without interrupting a running turn.

The header's New and Sessions controls use the same paths as /new and F5. The directory prefers Codex's paginated `thread/list` for the current project. Opening a saved conversation uses `thread/read`, not `thread/resume`. Use `/rename <name>` to call `thread/name/set` and update the title after success. Local history files remain a fallback if native reads fail. Sending a message continues the native thread.

## Managed OpenTUI

| Command | Behavior |
| --- | --- |
| Plain text | Send a normal message or steer the active turn; keep the current thread. |
| /new [prompt] | Open a blank composer; send only if a prompt is supplied. |
| /goal <objective> | Create a native Codex Goal and observe all its continuation turns. |
| /start [run-id], /resume [run-id], /sessions | Browse and open history without executing. |
| /clarify <request> | Clarify requirements in a separate read-only session, without implementation. |
| /rpc <method> [JSON object] | Call a native app-server method on the live connection. |
| /interactions | Show outstanding native requests. |
| /answer <text-or-json> | Reply to Codex's question or MCP elicitation. |
| /approve, /deny, /cancel | Respond to an applicable native approval request. |
| /interrupt, /pause, /resume current | Interrupt the current native turn, pause or resume the native goal. Send a separate message to continue. |
| /status, /runs | Inspect status and saved sessions. |
| /settings | Open the interactive settings hub. |

The clarification prompt asks only necessary questions, up to ten; native question requests are counted within the clarification run. It returns a clarified objective for the user to approve and does not automatically create a goal or write governance files. Ordinary follow-up messages may start normal execution; use a new /clarify session for another clarification.

Native user-input requests display question IDs and choices. For a single question, type an answer or an option number. For multiple questions, use the sequential native picker, or submit a JSON object, e.g. `/answer {"language":"Rust","scope":"CLI"}`. Every question must receive an answer. Secret-input workflows require the official client; the managed question wizard rejects secret answers.

## Native CLI and protocol escape hatches

```sh
supercodex codex -- --help
supercodex codex -- resume
supercodex codex -- exec "Inspect this repository"
```

The `codex` subcommand inherits the terminal and forwards arguments without translating them or rewriting Codex configuration. Use it for native TUI-only commands, continuous modes, and capabilities not yet represented by dedicated SuperCodex UI controls. Set SUPERCODEX_CODEX_BIN to select the installed executable.

During a live managed session:
```text
/rpc model/list {}
/rpc thread/goal/get {"threadId":"$thread"}
/rpc account/rateLimits/read
```

RPC calls use the same connection; results/errors appear in the transcript. Lifecycle operations have dedicated commands to avoid concurrent turn ownership. RPCs that create additional long-lived sessions or require client-side capabilities are not yet fully projected by the managed UI. The native CLI passthrough is the complete CLI fallback, not a claim of full managed-UI parity.

## Persistent mode, live connection and account routing

The home screen automatically calls model/list over a metadata-only App Server connection without opening a thread or starting a turn. A session starts only when a message or explicit execution command is submitted; the live app-server connection is retained between turns. Opening saved history is passive. Both the OpenTUI and line-mode frontend bind a saved thread to a fresh local control queue on explicit continuation. Browsing history does not replay old messages or answer old approvals. Opening, creating or switching tabs does not stop running turns. Only when using a shared saved-account credential store may starting another connection require releasing an idle connection or waiting for the active turn to finish.

- `/model` and `/reasoning` directly display the models and selected model’s supported reasoning efforts returned by model/list. Switching models keeps a compatible effort or selects the new model’s default. If discovery fails, keep the last successful list and allow retry. Select settings through `/settings` or the clickable footer; changes apply to the next turn and confirmation appears as a toast. Home preferences are saved per project in `.supercodex/workspace-preferences.json`. `/effort` is an alias. `/persistent on|off|status` (alias `/continuous`) selects native persistent reasoning for future turns; off restores the saved previous effort or inherits the native default when none was saved. Support depends on the model.
- Native commands: `/compact`, `/review [instructions]`, `/rename`, `/skills`, `/mcp`, `/apps`, `/plugins`, `/usage [thread]`, `/limits`, `/config`, `/goal status`.
- `/agents` shows observed child thread states; select an agent or use `/agent <thread-id>` to inspect it. `/events [method-prefix]` displays recent structured events. Not every official CLI-only command or advanced agent action has a dedicated managed control.

Register explicitly authorized accounts with `supercodex auth add --name NAME` and select one with `/auth NAME`. `/route on|off|status` controls transport routing (enabled by default for registered accounts). On an explicit usage-limit result, the current credential identity is checked and the account marked limited. The next eligible account is selected once per recovery chain, preserving the native thread. Known server reset timestamps expire local markers; unknown resets require the user to recheck the account. No server quota is changed. If no saved eligible account remains, the run stops; no ambiguous original instruction is replayed. Switching accounts uses the same local CODEX_HOME and requires exclusive managed access; use separate homes for concurrent managed processes. Do not run competing credential-changing clients against the shared home.

## Runtime state and upgrade

`.supercodex/runtime` stores the native Codex `thread_id`, goal status, user control requests and interaction records. Historical `session_id` aliases are normalized at the storage boundary; new records use `thread_id` alone. Session metadata and live runtime diagnostics contain only the fields used by the frontend. Goal, Plan and agent projections are associated with their native thread; old unscoped projections are ignored until Codex supplies current observations. Old model catalog arrays without a scope are not reused. Old queued settings and account-switch controls are ignored; session preferences are stored directly. Logs are local. The frontend does not read or generate legacy FINAL_GOAL, PRD, ARCHITECTURE, PLAN or AUTO_DEV_STATE files; existing files are left intact. There is no external development or acceptance loop. Account routing is a transport recovery feature, not an agent workflow. Native failure, interruption, pause, budget and usage limits are surfaced instead of reported as delivery success.

`supercodex init` initializes local runtime storage and adds `.supercodex/` to `.gitignore`. `supercodex status` and `supercodex doctor` inspect without writing project files. `supercodex run --goal "objective"` starts a native goal; `supercodex run --run-id ID` reconnects a saved native session. Goal requests use the same native command path as OpenTUI; the local record identifies the thread, not goal completion. For interactive questions use managed TUI or attach. The legacy shell command `supercodex interrupt --message "text"` queues a user message; use TUI `/interrupt` to stop the current turn.

Upgrade note: SuperCodex does not generate or inject AGENTS.md. The repository's own AGENTS.md contains contributor instructions, not a generated workflow template. If an older project still contains an AGENTS.md with milestone or delivery-loop instructions, review and remove only the obsolete instructions: the native Codex CLI can still read that file. Upgrading does not automatically delete project documents or session history; abandoned scheduling fields are filtered from native runtime records.

## Development

Tests cover protocol creation and multi-turn goal observation, session recovery, run isolation, clarification and question responses. Run `npm test` (Node tests plus real OpenTUI renderer tests, including compiled production components). Fixtures and smoke runners live under `tests/` and are not shipped in the npm package. Real authenticated Codex compatibility also requires a manual integration run with the target CLI.

[中文说明](README.zh-CN.md)
