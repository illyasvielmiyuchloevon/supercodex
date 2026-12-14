import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { supercodexDataRoot } from "./settings.js";
import { isNativeGoalStatus, type JsonObject } from "./types.js";
import { readNativeSessionInfo } from "./native-session-info.js";
import { appendLogBestEffort, nowIso, readJson, readText, writeJsonAtomic } from "./fs-utils.js";

const supercodexGitignoreRules = [".supercodex/"] as const;

export async function ensureSupercodexGitignore(project: string): Promise<boolean> {
  const gitignore = join(project, ".gitignore");
  const existing = await readText(gitignore, "");
  const existingLines = existing.split(/\r?\n/);
  const normalizedExisting = new Set(existingLines.map(normalizeGitignoreRule));
  const missing = supercodexGitignoreRules.filter((rule) => !normalizedExisting.has(normalizeGitignoreRule(rule)));
  if (missing.length === 0) {
    return false;
  }

  const additions: string[] = [];
  if (existing && !existing.endsWith("\n") && !existing.endsWith("\r")) {
    additions.push("");
  }
  if (!existingLines.some((line) => normalizeGitignoreRule(line) === "# supercodex runtime state")) {
    additions.push("# supercodex runtime state");
  }
  additions.push(...missing);
  await mkdir(project, { recursive: true });
  await writeFile(gitignore, `${existing}${additions.join("\n")}\n`, "utf8");
  return true;
}

/** Read each persisted record once, then derive the native session snapshot. */
export async function loadNativeSessionState(projectInput: string, runId?: string | null) {
  const project = resolve(projectInput);
  const [saved, runtime] = await Promise.all([
    readJson<unknown>(sessionRecordPath(project, runId), {}).then(sessionRecord),
    loadRuntimeRecord(project, runId),
  ]);
  const session = recoverSession(saved, runtime);
  // The live runtime can replace the saved thread through recoverSession. A
  // finished runtime for a different thread cannot supply that thread's logs,
  // turn ID, diagnostics or goal. Raw runtime records remain available separately.
  const sameThread = !session.thread_id || !runtime.thread_id || runtime.thread_id === session.thread_id;
  const threadRuntime: JsonObject = sameThread ? runtime : {};
  const nativeInfo = await readNativeSessionInfo(project, runId, session.thread_id ?? threadRuntime.thread_id);
  // A native clear event is an explicit absence, not a missing cache entry.
  const fallback = threadRuntime.goal_status !== undefined ? threadRuntime.goal_status : session.goal_status;
  const goalStatus = nativeInfo.goal === null ? null :
    isNativeGoalStatus(nativeInfo.goal?.status) ? nativeInfo.goal.status :
    isNativeGoalStatus(fallback) ? fallback : null;
  return { session, runtime: threadRuntime, nativeInfo, goalStatus, status: threadRuntime.status ?? "idle" };
}

export function sessionRecordPath(project: string, runId?: string | null): string {
  return join(supercodexDataRoot(project, runId), "session.json");
}

export function runtimeRecordPath(project: string, runId?: string | null): string {
  return join(supercodexDataRoot(project, runId), "runtime.json");
}

export async function saveSessionRecord(project: string, data: JsonObject, runId?: string | null): Promise<void> {
  await writeJsonAtomic(sessionRecordPath(project, runId), { ...sessionRecord(data), updatedAt: nowIso() });
}

export async function loadRuntimeRecord(project: string, runId?: string | null): Promise<JsonObject> {
  return runtimeRecord(await readJson<unknown>(runtimeRecordPath(project, runId), {}));
}

export async function saveRuntimeRecord(project: string, data: JsonObject, runId?: string | null): Promise<void> {
  await writeJsonAtomic(runtimeRecordPath(project, runId), { ...runtimeRecord(data), updatedAt: nowIso() });
}

export function isActiveRuntimeStatus(value: unknown): boolean {
  return value === "starting" || value === "thread-started" || value === "running";
}

export function isLiveRuntimeStatus(value: unknown): boolean {
  return isActiveRuntimeStatus(value) || value === "connected";
}

function recoverSession(session: JsonObject, runtime: JsonObject): JsonObject {
  const runtimeThread = firstRuntimeString(runtime.thread_id);
  const runtimeStatus = firstRuntimeString(runtime.status);
  if (!runtimeThread || !isLiveRuntimeStatus(runtimeStatus)) return session;
  // A new native thread must not inherit the old thread's title, history path,
  // goal or diagnostics. Runtime details stay in the separate runtime record.
  const metadata = session.thread_id === runtimeThread ? session : {};
  return {
    ...metadata,
    thread_id: runtimeThread,
    turn_id: firstRuntimeString(runtime.turn_id),
  };
}

export async function recordProgress(project: string, event: string, message: string): Promise<void> {
  await appendLogBestEffort(
    join(project, ".supercodex", "logs", "supercodex", "progress.jsonl"),
    `${JSON.stringify({ timestamp: nowIso(), event, message })}\n`,
    project,
  );
}

function normalizeGitignoreRule(value: string): string {
  return value.trim().replaceAll("\\", "/").replace(/^\/+/, "");
}
// Persist only fields owned by the native-session frontend. Unknown historical
// scheduler metadata is ignored; reading never rewrites the user's files.
const sharedRecordFields = ["thread_id", "turn_id", "goal_status", "updatedAt"] as const;
const sessionFields = [...sharedRecordFields, "goal_objective", "title", "name", "preview",
  "nativeSessionPath", "originator", "lastClassification", "lastEventLog", "lastStderrLog",
  "dryRun", "lastReturnCode", "lastPromptLog", "lastCommand"] as const;
const runtimeFields = [...sharedRecordFields, "status", "eventLogPath", "stderrPath",
  "promptPath", "command", "startedAt", "classification", "returnCode", "durationSeconds",
  "nativeSessionPath"] as const;

function projectRecord(value: unknown, fields: readonly string[]): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const input = value as JsonObject;
  const result: JsonObject = {};
  for (const key of fields) {
    if (!Object.hasOwn(input, key)) continue;
    const field = input[key];
    if (key === "dryRun") {
      if (typeof field === "boolean") result[key] = field;
    } else if (["returnCode", "lastReturnCode", "durationSeconds"].includes(key)) {
      if (typeof field === "number" && Number.isFinite(field)) result[key] = field;
    } else if (field === null || typeof field === "string") {
      result[key] = field;
    }
  }
  // The historical session_id alias is normalized at this boundary only.
  const thread = firstRuntimeString(input.thread_id, input.session_id);
  if (thread) result.thread_id = thread;
  return result;
}

function sessionRecord(value: unknown): JsonObject {
  return projectRecord(value, sessionFields);
}

function runtimeRecord(value: unknown): JsonObject {
  return projectRecord(value, runtimeFields);
}

function firstRuntimeString(...values: unknown[]): string | null {
  return values.find((value): value is string => typeof value === "string" && value.trim().length > 0) ?? null;
}
