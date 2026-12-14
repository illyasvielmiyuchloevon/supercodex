import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { supervisorDataRoot } from "./settings.js";
import type { JsonObject } from "./types.js";
import { appendLogBestEffort, nowIso, readJson, readText, writeJsonAtomic } from "./fs-utils.js";

const supercodexGitignoreRules = [".supercodex/"] as const;

export async function ensureSupervisorGitignore(project: string): Promise<boolean> {
  return ensureSupercodexGitignore(project);
}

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

/** Native session state only; old milestone and delivery files are not read. */
export async function loadNativeSessionState(projectInput: string, runId?: string | null) {
  const project = resolve(projectInput);
  const session = await loadRecoverableSupervisorSession(project, runId);
  const runtime = await loadSupervisorRuntime(project, runId);
  return { session, runtime, goalStatus: runtime.goal_status ?? session.goal_status ?? null,
    status: runtime.status ?? "idle" };
}

export function supervisorSessionPath(project: string, runId?: string | null): string {
  return join(supervisorDataRoot(project, runId), "session.json");
}

export function supervisorRuntimePath(project: string, runId?: string | null): string {
  return join(supervisorDataRoot(project, runId), "runtime.json");
}

export async function saveSupervisorSession(project: string, data: JsonObject, runId?: string | null): Promise<void> {
  await writeJsonAtomic(supervisorSessionPath(project, runId), { ...nativeRecord(data), updatedAt: nowIso() });
}

export async function loadSupervisorRuntime(project: string, runId?: string | null): Promise<JsonObject> {
  return nativeRecord(await readJson<JsonObject>(supervisorRuntimePath(project, runId), {}));
}

export async function saveSupervisorRuntime(project: string, data: JsonObject, runId?: string | null): Promise<void> {
  await writeJsonAtomic(supervisorRuntimePath(project, runId), { ...nativeRecord(data), updatedAt: nowIso() });
}

export async function loadRecoverableSupervisorSession(project: string, runId?: string | null): Promise<JsonObject> {
  const session = nativeRecord(await readJson<JsonObject>(supervisorSessionPath(project, runId), {}));
  const runtime = nativeRecord(await readJson<JsonObject>(supervisorRuntimePath(project, runId), {}));
  if (!isObject(runtime)) {
    return session;
  }
  const runtimeThread = firstRuntimeString(runtime.thread_id, runtime.session_id);
  const runtimeStatus = firstRuntimeString(runtime.status);
  const activeRuntime = Boolean(runtimeThread && runtimeStatus && new Set(["starting", "thread-started", "running", "connected"]).has(runtimeStatus));
  if (!activeRuntime) {
    return session;
  }
  return {
    ...session,
    ...runtime,
    thread_id: runtimeThread,
    session_id: firstRuntimeString(runtime.session_id, runtime.thread_id),
    turn_id: firstRuntimeString(runtime.turn_id),
    recoveredFromRuntime: true,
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
  for (const key of ["mode","phase","stage","stage_id","task","task_id","work_kind","nextWork",
    "currentStageId","currentTaskId","milestone","milestone_id","cycle","plan_review_completed",
    "autoDevState","docsPresent","missingDocs","planTasks","phaseLocked","done"]) {
    delete copy[key];
  }
  return copy;
}
function isObject(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function firstRuntimeString(...values: unknown[]): string | null {
  return values.find((value): value is string => typeof value === "string" && value.trim().length > 0) ?? null;
}
