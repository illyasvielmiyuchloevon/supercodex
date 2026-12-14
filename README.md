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

Native Goal requires `thread/goal/get` and `thread/goal/set`. Unsupported versions fail explicitly; no implicit continuation deadline is imposed. Optional `--timeout-seconds` and `--idle-timeout-seconds` still apply.

## TUI

The workspace contains the conversation, composer, model/account/permission footer and F1 Help. The sidebar shows observed Codex Goal, Plan and subagents; it hides without native content or in narrow terminals. F2 toggles it.

TUI configuration merges project `.supercodex/tui.json`, `.supercodex/runtime/tui.json`, named-run `tui.json`, and `SUPERCODEX_TUI_CONFIG` in that order, then environment overrides. The saved project language takes precedence. Invalid non-object files are ignored.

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

Multiple open conversations appear as tabs. Click a tab or press F8 to switch; F5 searches open and saved sessions and can create a blank tab. Switching never interrupts a native turn. Each tab keeps its own composer draft, transcript and settings. Pending approvals and partial question answers belong only to a live connection; ending it clears that tab's interaction cache. History and direct attach to a finished run do not restore expired requests. Use `/close` to close the current tab and connection, or `/exit` to close all owned connections. Ordinary Codex authentication supports independent simultaneous App Server connections. The existing saved-account router retains its exclusive writable credential lease; other tabs remain browsable/editable and starting another thread releases idle connections without interrupting a running turn.

Session discovery uses paginated `thread/list`; opening history uses `thread/read` or the local history fallback. Browsing is passive. A rendered history snapshot is kept separate from the live event log during continuation. `/rename <name>` updates the native thread title; sending a message continues that thread through a fresh local control channel.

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

RPC calls share the active connection; results and errors appear once in the transcript. Metadata and approval responses use their original request IDs. Lifecycle operations have dedicated commands to avoid concurrent turn ownership. RPCs that create additional long-lived sessions or require client-side capabilities are not yet fully projected by the managed UI. The native CLI passthrough is the complete CLI fallback, not a claim of full managed-UI parity.

## Persistent mode, live connection and account routing

The home screen queries `model/list` without opening a thread. OpenTUI stays connected between turns; closing an owned session drains its connection work first.

- `/model` and `/reasoning` directly display the models and selected model’s supported reasoning efforts returned by model/list. Switching models keeps a compatible effort or selects the new model’s default. If discovery fails, keep the last successful list and allow retry. Select settings through `/settings` or the clickable footer; changes apply to the next turn and confirmation appears as a toast. Home preferences are saved per project in `.supercodex/workspace-preferences.json`. New drafts fill missing preferences from the workspace and source tab, without replacing explicit destination settings. An omitted or undefined patch field leaves its existing value unchanged; null clears the override to use the native Codex default, and false remains an explicit value. Unchanged normalized session settings keep their existing file and timestamp. `/effort` is an alias. `/persistent on|off|status` (alias `/continuous`) selects native persistent reasoning for future turns; off restores the saved previous effort or inherits the native default when none was saved. Support depends on the model.
- Native commands: `/compact`, `/review [instructions]`, `/rename`, `/skills`, `/mcp`, `/apps`, `/plugins`, `/usage [thread]`, `/limits`, `/config`, `/goal status`.
- `/agents` shows observed child thread states; select an agent or use `/agent <thread-id>` to inspect it. `/events [method-prefix]` displays recent structured events. Not every official CLI-only command or advanced agent action has a dedicated managed control.

Register explicitly authorized accounts with `supercodex auth add --name NAME` and select one with `/auth NAME`. `/route on|off|status` controls transport routing (enabled by default for registered accounts). On an explicit usage-limit result, the current credential identity is checked and the account marked limited. The next eligible account is selected once per recovery chain, preserving the native thread. Known server reset timestamps expire local markers; unknown resets require the user to recheck the account. No server quota is changed. If no saved eligible account remains, the run stops; no ambiguous original instruction is replayed. Credential changes and execution share the same CODEX_HOME lease. Dry runs do not change credentials. Use separate homes for concurrent credential-changing clients.

## Runtime state and upgrade

`.supercodex/runtime` stores native thread references, session preferences, observed Goal/Plan/agent state, control requests and interaction records. RPC arguments stay structured; observed controls cannot be replayed if archival fails. Native event/stderr logs and runtime diagnostics remain local. Both terminal views and event inspection share a byte-counted UTF-8 log reader; partial records wait for their newline, and detected truncation or file replacement resets the read cursor. Native items are scoped by thread and turn, final assistant text replaces its stream, and tool output never falls back to an unrelated item. When attaching directly, the available event log is preferred over re-reading the native session JSONL; older history can be opened separately. CLI status and TUI share a thread-scoped snapshot; unrelated finished runtime records cannot supply another thread's logs or goal. Native Goal observations, including a clear, take precedence over saved fallbacks.

`supercodex init` initializes local runtime storage and adds `.supercodex/` to `.gitignore`. `supercodex status` and `supercodex doctor` inspect without writing project files. `supercodex run --goal "objective"` starts a native goal; `supercodex run --run-id ID` reconnects a saved native session. For interactive questions use managed TUI or attach. The legacy shell command `supercodex interrupt --message "text"` queues a user message; use TUI `/interrupt` to stop the current turn.

Upgrade: SuperCodex does not generate or inject workflow instructions or read legacy supervisor planning/state files. Existing project files and session history are left intact. Review obsolete instructions in your project's `AGENTS.md` separately, because Codex itself may still read them.

## Development

Tests cover protocol creation and multi-turn goal observation, session recovery, run isolation, clarification and question responses. For source development, run `npm ci` then `npm test` (build, Node tests and real OpenTUI renderer tests, including compiled production components). Fixtures and smoke runners live under `tests/` and are not shipped in the npm package. Real authenticated Codex compatibility also requires a manual integration run with the target CLI.

[中文说明](README.zh-CN.md)
