import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { supercodexDataRoot } from "./settings.js";
import type { JsonObject } from "./types.js";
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
    readJson<JsonObject>(sessionRecordPath(project, runId), {}).then(nativeRecord),
    loadRuntimeRecord(project, runId),
  ]);
  const session = recoverSession(saved, runtime);
  const sameThread = !runtime.thread_id || runtime.thread_id === session.thread_id;
  return { session, runtime, goalStatus: (sameThread ? runtime.goal_status : undefined) ?? session.goal_status ?? null,
    status: runtime.status ?? "idle" };
}

export function sessionRecordPath(project: string, runId?: string | null): string {
  return join(supercodexDataRoot(project, runId), "session.json");
}

export function runtimeRecordPath(project: string, runId?: string | null): string {
  return join(supercodexDataRoot(project, runId), "runtime.json");
}

export async function saveSessionRecord(project: string, data: JsonObject, runId?: string | null): Promise<void> {
  await writeJsonAtomic(sessionRecordPath(project, runId), { ...nativeRecord(data), updatedAt: nowIso() });
}

export async function loadRuntimeRecord(project: string, runId?: string | null): Promise<JsonObject> {
  return nativeRecord(await readJson<JsonObject>(runtimeRecordPath(project, runId), {}));
}

export async function saveRuntimeRecord(project: string, data: JsonObject, runId?: string | null): Promise<void> {
  await writeJsonAtomic(runtimeRecordPath(project, runId), { ...nativeRecord(data), updatedAt: nowIso() });
}

function recoverSession(session: JsonObject, runtime: JsonObject): JsonObject {
  const runtimeThread = firstRuntimeString(runtime.thread_id);
  const runtimeStatus = firstRuntimeString(runtime.status);
  if (!runtimeThread || !runtimeStatus || !["starting", "thread-started", "running", "connected"].includes(runtimeStatus)) return session;
  // A new native thread must not inherit the old thread's title, history path,
  // goal or diagnostics. Runtime details stay in the separate runtime record.
  const metadata = session.thread_id === runtimeThread ? session : {};
  return {
    ...metadata,
    thread_id: runtimeThread,
    turn_id: firstRuntimeString(runtime.turn_id),
    ...(runtime.goal_status !== undefined ? { goal_status: runtime.goal_status } : {}),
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
// Filter abandoned state at the boundary, not by deleting the user's files.
function nativeRecord(data: JsonObject): JsonObject {
  const copy = { ...data };
  // Older records called the same native thread a session. Normalize only at
  // this storage boundary; never create a second identifier in new records.
  const thread = firstRuntimeString(copy.thread_id, copy.session_id);
  if (thread) copy.thread_id = thread;
  delete copy.session_id;
  delete copy.recoveredFromRuntime;
  for (const key of ["mode","phase","stage","stage_id","task","task_id","work_kind","nextWork",
    "currentStageId","currentTaskId","milestone","milestone_id","cycle","plan_review_completed",
    "autoDevState","docsPresent","missingDocs","planTasks","phaseLocked","done"]) {
    delete copy[key];
  }
  return copy;
}
function firstRuntimeString(...values: unknown[]): string | null {
  return values.find((value): value is string => typeof value === "string" && value.trim().length > 0) ?? null;
}
