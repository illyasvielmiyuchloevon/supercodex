# SuperCodex contributor instructions

SuperCodex is a native Codex CLI orchestration frontend, not a software-delivery supervisor.
- Do not reintroduce generated PRD/PLAN/FINAL_GOAL documents, synthetic work cycles, acceptance gates, or external supervisor prompt injection.
- Command, model, settings, session and native request selectors must occupy their own layout region above the composer; never cover the composer or settings bar.
- Build a focused orchestration workspace in the spirit of T3 Code. Keep common operations simple and use native responses directly, without redundant settings or frontend entitlement checks.
- Use the native thread/turn/goal lifecycle. Share request types and reuse native observations; do not infer goal completion from a turn, impose implicit execution deadlines, or replay an ambiguous submission.
- Keep requirement clarification separate and read-only; ask at most ten necessary questions and let the user choose when to execute.
- Preserve user files and run isolation. Validate local records at their boundary; dispatch approvals only to the native request ID recorded by the live connection. Never restore pending approvals or partial question answers from a finished connection; retain composer drafts independently.
- Persist only the native-session fields used by the frontend; scope cached observations to their source thread or model catalog identity. Workspace defaults fill only missing session preferences; undefined patches leave fields unchanged, null restores native defaults, and unchanged settings do not rewrite timestamps or files. Use the actual submitted native command instead of separate execution-mode flags.
- Keep one native thread identifier and shared status snapshot; unrelated completed runtime records must not contribute to saved-thread observations. Preserve structured RPC arguments and claimed controls. Read request-specific results directly, skip consumed records, and drain connection-owned work before marking a run finished.
- Keep the English and Chinese README as the user documentation. Remove duplicated or obsolete guidance rather than maintaining parallel manuals.
- Share command parsing, picker dispatch, saved-thread continuation and configuration normalization across terminal views. Use exact thread/turn/item identities (separate from standalone process IDs); never guess ownership from the previous tool. Final assistant snapshots replace stream text. Share byte-counted, UTF-8-safe log reading between terminal views and event inspection; history is a snapshot, not a second live stream. History browsing stays passive; credential switching uses the existing connection lease.
- Keep renderer fixtures and test runners under `tests/`; do not ship test scenarios or test-only startup flags in the production frontend.
- Add regression tests for protocol and UI changes; run npm test when the environment permits. Report actual test results and limitations.
