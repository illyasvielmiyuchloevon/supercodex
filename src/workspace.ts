import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { supervisorDataRoot } from "./settings.js";
import type { JsonObject, ProjectSnapshot, WorkItem } from "./types.js";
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

// Compatibility projection for existing TUI components. Legacy governance
// documents remain on disk but never participate in live session scheduling.
export async function loadSnapshotForRun(projectInput: string, runId?: string | null): Promise<ProjectSnapshot> {
  const project = resolve(projectInput);
  const supervisorSession = await loadRecoverableSupervisorSession(project, runId);
  const runtime = await loadSupervisorRuntime(project, runId);
  const goalStatus = runtime.goal_status ?? supervisorSession.goal_status ?? null;
  return {
    project, state: { mode: "native", phase: goalStatus ?? runtime.status ?? "idle" },
    autoDevState: {}, docsPresent: {}, missingDocs: [], planTasks: [],
    supervisorSession, done: goalStatus === "complete", phaseLocked: false,
  };
}

// Display adapter for the old TUI layout, not a work scheduler.
export function chooseNextWork(snapshot: ProjectSnapshot): WorkItem {
  return { kind: snapshot.done ? "done" : "operator_intervention", title: snapshot.done ? "Native goal complete" : "Codex session", reason: "Codex controls execution and continuation.", source: "native" };
}

export function supervisorSessionPath(project: string, runId?: string | null): string {
  return join(supervisorDataRoot(project, runId), "session.json");
}

export function supervisorRuntimePath(project: string, runId?: string | null): string {
  return join(supervisorDataRoot(project, runId), "runtime.json");
}

export async function saveSupervisorSession(project: string, data: JsonObject, runId?: string | null): Promise<void> {
  await writeJsonAtomic(supervisorSessionPath(project, runId), { ...data, updatedAt: nowIso() });
}

export async function loadSupervisorRuntime(project: string, runId?: string | null): Promise<JsonObject> {
  return normalizeLoadedRuntimeData(project, await readJson<JsonObject>(supervisorRuntimePath(project, runId), {}));
}

export async function saveSupervisorRuntime(project: string, data: JsonObject, runId?: string | null): Promise<void> {
  await writeJsonAtomic(supervisorRuntimePath(project, runId), { ...data, updatedAt: nowIso() });
}

export async function loadRecoverableSupervisorSession(project: string, runId?: string | null): Promise<JsonObject> {
  const session = normalizeLoadedRuntimeData(project, await readJson<JsonObject>(supervisorSessionPath(project, runId), {}));
  const runtime = normalizeLoadedRuntimeData(project, await readJson<JsonObject>(supervisorRuntimePath(project, runId), {}));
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
    stage_id: firstRuntimeString(runtime.stage_id),
    task_id: firstRuntimeString(runtime.task_id),
    work_kind: firstRuntimeString(runtime.work_kind, session.work_kind),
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
function normalizeLoadedRuntimeData(_project: string, data: JsonObject): JsonObject {
  return data;
}
function isObject(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function firstRuntimeString(...values: unknown[]): string | null {
  return values.find((value): value is string => typeof value === "string" && value.trim().length > 0) ?? null;
}
