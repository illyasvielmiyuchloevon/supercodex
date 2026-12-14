# SuperCodex contributor instructions

SuperCodex is a native Codex CLI orchestration frontend, not a software-delivery supervisor.
- Do not reintroduce generated PRD/PLAN/FINAL_GOAL documents, synthetic work cycles, acceptance gates, or external supervisor prompt injection.
- Command, model, settings, session and native request selectors must occupy their own layout region above the composer; never cover the composer or settings bar.
- Build a focused orchestration workspace in the spirit of T3 Code. Keep common operations simple and use native responses directly, without redundant settings or frontend entitlement checks.
- Use the installed Codex app-server protocol and native thread/turn/goal lifecycle. Do not equate a completed turn with a completed goal, or replay an ambiguous submission.
- Keep requirement clarification separate and read-only; ask at most ten necessary questions and let the user choose when to execute.
- Preserve existing user files and run isolation. Never silently approve an unknown interaction or replay request IDs from another connection.
- Persist only the native-session fields used by the frontend; scope cached observations to their source thread or model catalog identity. Use the actual submitted native command instead of separate execution-mode flags.
- Keep one native thread identifier and separate preferences from live controls. Validate structured RPC arguments directly; retain a claimed control's observation state until it is archived. Share event formatting and avoid duplicate result logs.
- Keep the English and Chinese README as the user documentation. Remove duplicated or obsolete guidance rather than maintaining parallel manuals.
- Reuse the same command parser and saved-thread continuation path in both terminal frontends. Browsing history must never reuse a live control channel.
- Keep renderer fixtures and test runners under `tests/`; do not ship test scenarios or test-only startup flags in the production frontend.
- Add regression tests for protocol and UI changes; run npm test when the environment permits. Report actual test results and limitations.
