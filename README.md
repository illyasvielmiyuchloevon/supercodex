# SuperCodex

SuperCodex is an OpenTUI/TypeScript orchestration frontend for the installed OpenAI Codex CLI. Codex owns goals, continuation, tools, planning, testing, review, repair and completion. SuperCodex does not impose an external development or acceptance loop.



## Refined Studio workspace

Studio is the default theme (automatic light/dark; explicit existing themes and custom colors still work). F7 opens the Activity Inspector: arrows select observed native activity, PgUp/PgDn scroll details, F filters, D switches diff layout, C toggles unchanged context, Esc closes. Wide terminals show activity and details together; narrow terminals use Enter for details and Tab to return. Native approvals and questions take priority.

Structured messages support inline emphasis, code and visible link targets, basic multilingual lexical syntax coloring and code line numbers, and balanced wrapping tables. F3 preserves the raw transcript. Diff review groups files/hunks, uses separate line-number gutters and semantic surfaces, and supports manual layout/context controls with a narrow-width fallback. Large patches and outputs remain bounded previews. Session search supports paste and committed Unicode input, with a selected summary preview. The renderer does not claim full CommonMark or full language-semantic analysis.

## Native TUI studio

- **F2** toggles details, **F3** toggles structured cards/raw transcript, and **F4** expands/folds tool cards (click individual cards to toggle).
- **F5** or `/sessions [query]` opens local session search, previews and selection. Enter loads the selected session without automatically running a model; use `/start <run-id>` or send a message to continue.
- **F6** or `/agents` opens observed native agent states and thread inspection.
- Expanded native patch cards use inline diff below 88 available content cells and side-by-side diff otherwise, with line numbers, context, additions and deletions. Large patches and output use bounded previews; consult the native local logs for complete records.
- Assistant cards render basic Markdown headings, fenced code, lists, quotes and tables. F3 restores the raw transcript. The activity animation indicates actual execution only, not estimated completion.
- Session previews are derived from existing local metadata and a bounded native history prefix, without model calls or global configuration changes.

## Install and run

Requires Node.js 20+, Bun and a compatible Codex CLI (native Goal integration targets the 0.177.4 protocol).

```sh
npm install -g @eirui/supercodex
supercodex
```

For source development: `npm ci`, `npm test`, `npm run build`. Native Goal requires the installed CLI to expose `thread/goal/get` and `thread/goal/set`; unsupported versions fail explicitly.

## Workbench layout

- The header shows native connection/activity, session and working directory. The conversation retains canonical transcript lines, with role-based styling and compact output spacing.
- The right details pane groups session, model/account, permissions and diagnostics. Goal, subagents and plan display only observed native protocol data.
- Below 72 columns or 23 rows the pane hides automatically. Press **F2** or click the footer details hint to toggle it (minimum 58 columns and 18 rows). An explicit choice is kept for the current TUI.
- The composer distinguishes ordinary messages, active-turn steering and pending native requests. Enter submits, Shift/Alt/Ctrl+Enter or Ctrl+J inserts a newline, Esc requests stop, and / opens commands. Existing Ctrl+P/N history, Ctrl+S/R stash and Ctrl+C selection-copy remain available.
- Pickers expose a focus marker, keyboard hints and terminal-cell-aware layout. Existing theme and permission settings remain compatible.

## Managed OpenTUI

| Command | Behavior |
| --- | --- |
| Plain text | Send a normal message or steer the active turn; keep the current thread. |
| /new [prompt] | Start a separate session. |
| /goal <objective> | Create a native Codex Goal and observe all its continuation turns. |
| /start [run-id] | Reconnect to a saved thread and its actual native goal. |
| /clarify <request> | Clarify requirements in a separate read-only session, without implementation. |
| /rpc <method> [JSON object] | Call a native app-server method on the live connection. |
| /interactions | Show outstanding native requests. |
| /answer <text-or-json> | Reply to Codex's question or MCP elicitation. |
| /approve, /deny, /cancel | Respond to an applicable native approval request. |
| /interrupt, /pause, /resume current | Control execution or the native goal. |
| /status, /runs, /resume | Inspect and select sessions. |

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

Managed TUI opens an app-server connection and retains it between turns. `/new` or `/start` closes the previous idle connection; active turns must be interrupted first.

- `/model` and `/reasoning` use the live server model catalog. `/effort` is an alias. `/persistent on|off|status` (alias `/continuous`) selects native persistent reasoning for future turns; off restores the saved previous effort. Support depends on the model.
- Native commands: `/compact`, `/review [instructions]`, `/rename`, `/skills`, `/mcp`, `/apps`, `/plugins`, `/usage [thread]`, `/limits`, `/config`, `/goal status`.
- `/agents` shows observed child thread states; select an agent or use `/agent <thread-id>` to inspect it. `/events [method-prefix]` displays recent structured events. Not every official CLI-only command or advanced agent action has a dedicated managed control.

Register explicitly authorized accounts with `supercodex auth add --name NAME` and select one with `/auth NAME`. `/route on|off|status` controls transport routing (enabled by default for registered accounts). On an explicit usage-limit result, the current credential identity is checked and the account marked limited. The next eligible account is selected once per recovery chain, preserving the native thread. Known server reset timestamps expire local markers; unknown resets require the user to recheck the account. No server quota is changed. If no saved eligible account remains, the run stops; no ambiguous original instruction is replayed. Switching accounts uses the same local CODEX_HOME and requires exclusive managed access; use separate homes for concurrent managed processes. Do not run competing credential-changing clients against the shared home.

## Runtime state and upgrade

`.supercodex/runtime` stores session IDs, native goal status, operator controls and interaction records. Logs are local. The frontend does not read or generate legacy FINAL_GOAL, PRD, ARCHITECTURE, PLAN or AUTO_DEV_STATE files; existing files are left intact. There is no external development or acceptance loop. Account routing is a transport recovery feature, not an agent workflow. Native failure, interruption, pause, budget and usage limits are surfaced instead of reported as delivery success.

`supercodex init` creates runtime storage only. `supercodex run --goal "objective"` starts a native goal; `supercodex run --run-id ID` reconnects a saved native session. For interactive questions use managed TUI or attach.

## Development

Tests cover protocol creation and multi-turn goal observation, session recovery, run isolation, clarification and question responses. Run `npm test` (Node tests plus real OpenTUI renderer tests). Real authenticated Codex compatibility also requires a manual integration run with the target CLI.

[中文说明](README.zh-CN.md) · [Usage guide](dosc/USAGE_GUIDE.md)
