import { randomUUID } from "node:crypto";
import { open, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { defaultCodexHome } from "./auth.js";
import { readNativeSessionInfo } from "./native-session-info.js";
import { copySessionPreferences, defaultRunId, sanitizeRunId, supercodexDataRoot } from "./settings.js";
import type { JsonObject } from "./types.js";
import { loadNativeSessionState, saveSessionRecord, sessionRecordPath, runtimeRecordPath } from "./workspace.js";

export type RunSessionSource = "supercodex" | "codex";

export interface RunSessionSummary {
  runId: string;
  root: string;
  hasSession: boolean;
  hasRuntime: boolean;
  threadId: string | null;
  turnId: string | null;
  status: string | null;
  classification: string | null;
  updatedAt: string | null;
  mtimeMs: number;
  source?: RunSessionSource;
  cwd?: string | null;
  nativePath?: string | null;
  originator?: string | null;
  preview?: string | null;
  name?: string | null;
}

export interface RunSessionsPayload {
  count: number;
  resumableCount: number;
  sessions: RunSessionSummary[];
}

export async function listRunSessions(projectInput: string,codexHome=defaultCodexHome()): Promise<RunSessionSummary[]> {
  const project = resolve(projectInput);
  const supercodexSessions=await listLocalRuns(project);
  const codexSessions=await listCodexSessionsForProject(project,codexHome);
  return mergeRunSessions(supercodexSessions,codexSessions).sort(compareRunSessions);
}

async function listLocalRuns(project:string):Promise<RunSessionSummary[]>{
  const runIds = new Set<string>([defaultRunId]);
  const runsDir = join(project, ".supercodex", "runtime", "runs");
  try {
    for (const entry of await readdir(runsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        runIds.add(sanitizeRunId(entry.name));
      }
    }
  } catch {
    // Missing runs directory is normal for a default-only project.
  }

  return (await Promise.all([...runIds].map(runId=>readRunSession(project,runId))))
    .filter(session=>session.hasSession||session.hasRuntime||Boolean(session.threadId)).sort(compareRunSessions);
}

/** Use the native thread index as the session directory. Local records supply
 * existing SuperCodex run IDs, not additional threads omitted by Codex. */
export async function listNativeThreadSessions(projectInput:string,request:(method:string,params:JsonObject)=>Promise<JsonObject>):Promise<RunSessionSummary[]>{
  const project=resolve(projectInput);
  const local=await listLocalRuns(project);
  const rows=new Map<string,RunSessionSummary>();
  let cursor:string|undefined;
  const seen=new Set<string>();
  do{
    const response=await request("thread/list",{cwd:project,archived:false,sortKey:"updated_at",limit:100,...(cursor?{cursor}:{})});
    if(!Array.isArray(response.data))throw Error("Codex did not return a thread list.");
    for(const item of response.data){
      if(!isObject(item)||typeof item.id!=="string"||!item.id||typeof item.cwd!=="string"||!sameProjectPath(item.cwd,project))continue;
      if(rows.has(item.id))continue;
      const existing=local.find(row=>row.threadId===item.id);
      const runId=existing?.runId??sanitizeRunId("codex-"+item.id);
      const time=typeof item.updatedAt==="number"&&Number.isFinite(item.updatedAt)?item.updatedAt*1000:0;
      const date=time>0&&time<=8640000000000000?new Date(time).toISOString():null;
      rows.set(item.id,{
        runId,root:existing?.root??supercodexDataRoot(project,runId),
        hasSession:existing?.hasSession??false,hasRuntime:existing?.hasRuntime??false,
        threadId:item.id,turnId:null,
        status:isObject(item.status)?firstString(item.status.type):firstString(item.status),
        classification:null,updatedAt:date,mtimeMs:time,
        source:"codex",cwd:item.cwd,nativePath:firstString(item.path,existing?.nativePath),
        name:sessionPreview(firstString(item.name)),preview:sessionPreview(firstString(item.preview,existing?.preview))
      });
    }
    cursor=typeof response.nextCursor==="string"&&response.nextCursor?response.nextCursor:undefined;
    if(cursor){if(seen.has(cursor))throw Error("Codex repeated a thread-list cursor.");seen.add(cursor);}
  }while(cursor);
  return [...rows.values()].sort(compareRunSessions);
}

export async function prepareRunSessionForResume(projectInput: string, session: RunSessionSummary): Promise<RunSessionSummary> {
  const project = resolve(projectInput);
  if (session.source !== "codex" || session.hasSession || !session.threadId) {
    return session;
  }

  const runId = sanitizeRunId(session.runId);
  const root = supercodexDataRoot(project, runId);
  await saveSessionRecord(project, {
    thread_id: session.threadId,
    turn_id: session.turnId,
    title:session.name??null,
    preview:session.preview??null,
    nativeSessionPath: session.nativePath ?? null,
  }, runId);

  return {
    ...session,
    runId,
    root,
    hasSession: true,
  };
}

export function createFreshRunId(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return sanitizeRunId(`session-${stamp}-${randomUUID().slice(0, 8)}`);
}

/** Continue the same Codex thread through a fresh local control channel.
 * Do not copy runtime state, pending controls, approvals or account switches. */
export async function bindSavedThread(project: string, fromRunId: string, options: { title?: string | null; nativeHistoryLoaded?: boolean } = {}): Promise<string> {
  const snapshot = await loadNativeSessionState(project, fromRunId);
  const { session, runtime } = snapshot;
  const thread = firstString(session.thread_id, runtime.thread_id);
  if (!thread) throw Error("Open a saved session first.");
  const next = createFreshRunId();
  await copySessionPreferences(project, fromRunId, next);
  await saveSessionRecord(project, {
    thread_id: thread,
    nativeSessionPath: firstString(session.nativeSessionPath, runtime.nativeSessionPath),
    lastEventLog: options.nativeHistoryLoaded ? null : firstString(runtime.eventLogPath, session.lastEventLog),
    lastStderrLog: options.nativeHistoryLoaded ? null : firstString(runtime.stderrPath, session.lastStderrLog),
    title: firstString(options.title, session.title, session.name),
    preview: session.preview,
    goal_status: snapshot.goalStatus,
    goal_objective: session.goal_objective,
  }, next);
  return next;
}

export async function runSessionsPayload(project: string,codexHome=defaultCodexHome()): Promise<RunSessionsPayload> {
  const sessions = await listRunSessions(project,codexHome);
  return {
    count: sessions.length,
    resumableCount: sessions.filter((session) => session.hasSession || session.threadId).length,
    sessions,
  };
}

export function resolveRunSessionSelector(sessions: RunSessionSummary[], selector: string): RunSessionSummary | null {
  const trimmed = selector.trim();
  if (!trimmed) {
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    const index = Number.parseInt(trimmed, 10) - 1;
    return sessions[index] ?? null;
  }
  const sanitized = sanitizeRunId(trimmed);
  return sessions.find((session) =>
    session.runId === trimmed ||
    session.runId === sanitized ||
    Boolean(session.threadId && session.threadId.startsWith(trimmed))
  ) ?? null;
}

export function formatRunSessions(sessions: RunSessionSummary[], maxRows = 12): string {
  if (sessions.length === 0) {
    return "No saved Codex/SuperCodex sessions were found for this project.";
  }
  const resumable = sessions.filter((session) => session.hasSession || session.threadId).length;
  const lines = [
    `Found ${sessions.length} saved Codex/SuperCodex session(s) for this project; ${resumable} can be selected.`,
    "Use /resume <number> or /start <run-id> to open history without execution. Send a message to continue.",
    "",
  ];
  sessions.slice(0, Math.max(1, maxRows)).forEach((session, index) => {
    lines.push(`${index + 1}. ${formatRunSession(session)}`);
  });
  if (sessions.length > maxRows) {
    lines.push(`... ${sessions.length - maxRows} more session(s). Use /runs for the full JSON list.`);
  }
  return lines.join("\n");
}

export function formatRunSession(session: RunSessionSummary): string {
  const thread = session.threadId ? `thread ${shortId(session.threadId)}` : "no saved thread";
  const status = session.classification ?? session.status ?? "unknown";
  const updated = session.updatedAt ?? (session.mtimeMs > 0 ? new Date(session.mtimeMs).toISOString() : "unknown time");
  const source = session.source ?? "supercodex";
  return `${session.runId} | ${thread} | ${status} | ${updated} | ${source}`;
}

async function readRunSession(project: string, runId: string): Promise<RunSessionSummary> {
  const root = supercodexDataRoot(project, runId);
  const sessionPath = sessionRecordPath(project, runId);
  const runtimePath = runtimeRecordPath(project, runId);
  const [{session, runtime}, rootStat, sessionStat, runtimeStat] = await Promise.all([
    loadNativeSessionState(project, runId),
    statIfPresent(root),
    statIfPresent(sessionPath),
    statIfPresent(runtimePath),
  ]);
  const hasSession = Boolean(sessionStat);
  const hasRuntime = Boolean(runtimeStat);
  const mtimeMs = Math.max(rootStat?.mtimeMs ?? 0, sessionStat?.mtimeMs ?? 0, runtimeStat?.mtimeMs ?? 0);
  const updatedAt = firstString(session.updatedAt, runtime.updatedAt);
  const nativeInfo = await readNativeSessionInfo(project, runId, firstString(session.thread_id, runtime.thread_id));
  const goal = isObject(nativeInfo.goal) ? nativeInfo.goal : {};
  return {
    runId,
    root,
    hasSession,
    hasRuntime,
    threadId: firstString(session.thread_id, runtime.thread_id),
    turnId: firstString(session.turn_id, runtime.turn_id),
    status: firstString(runtime.status),
    classification: firstString(session.lastClassification, runtime.classification),
    updatedAt,
    mtimeMs: updatedAt ? Date.parse(updatedAt) || mtimeMs : mtimeMs,
    source: "supercodex",
    cwd: project,
    nativePath: firstString(session.nativeSessionPath, runtime.nativeSessionPath),
    originator: firstString(session.originator),
    name:sessionPreview(firstString(session.title,session.name)),
    preview: sessionPreview(firstString(goal.objective,session.preview,session.title,session.name)),
  };
}

async function listCodexSessionsForProject(project: string,codexHome:string): Promise<RunSessionSummary[]> {
  const sessionsRoot = join(codexHome, "sessions");
  let files: string[];
  try {
    files = await collectJsonlFiles(sessionsRoot);
  } catch {
    return [];
  }

  const sessions = await Promise.all(files.map((file) => readCodexSessionForProject(project, file)));
  return sessions.filter((session): session is RunSessionSummary => Boolean(session));
}

async function collectJsonlFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(root, { withFileTypes: true });
  await Promise.all(entries.map(async (entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectJsonlFiles(path));
      return;
    }
    if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      files.push(path);
    }
  }));
  return files;
}

async function readCodexSessionForProject(project: string, filePath: string): Promise<RunSessionSummary | null> {
  const metadata = await readCodexSessionMetadata(filePath);
  if (!metadata?.id || !metadata.cwd || !sameProjectPath(metadata.cwd, project)) {
    return null;
  }

  const runId = sanitizeRunId(`codex-${metadata.id}`);
  const root = supercodexDataRoot(project, runId);
  const sessionPath = join(root, "session.json");
  const runtimePath = join(root, "runtime.json");
  const [fileStat, rootStat, sessionStat, runtimeStat] = await Promise.all([
    statIfPresent(filePath),
    statIfPresent(root),
    statIfPresent(sessionPath),
    statIfPresent(runtimePath),
  ]);
  const hasSession = Boolean(sessionStat);
  const hasRuntime = Boolean(runtimeStat);
  const mtimeMs = Math.max(fileStat?.mtimeMs ?? 0, rootStat?.mtimeMs ?? 0, sessionStat?.mtimeMs ?? 0,
    runtimeStat?.mtimeMs ?? 0, metadata.timestamp ? Date.parse(metadata.timestamp) || 0 : 0);

  return {
    runId,
    root,
    hasSession,
    hasRuntime,
    threadId: metadata.id,
    turnId: null,
    status: metadata.source ?? "codex",
    classification: null,
    updatedAt: metadata.timestamp,
    mtimeMs,
    source: "codex",
    cwd: metadata.cwd,
    nativePath: filePath,
    originator: metadata.originator,
    preview: await readNativeSessionPreview(filePath),
  };
}

export function sessionPreview(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  return value.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 240) || null;
}

// Read only a bounded prefix and only actual user-authored message content.
async function readNativeSessionPreview(path: string): Promise<string | null> {
  try {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(64 * 1024);
      const {bytesRead} = await handle.read(buffer, 0, buffer.length, 0);
      for (const line of buffer.subarray(0, bytesRead).toString("utf8").split(/\r?\n/)) {
        let record: unknown;
        try { record = JSON.parse(line); } catch { continue; }
        if (!isObject(record) || !isObject(record.payload)) continue;
        const item = record.payload;
        if (record.type === "event_msg" && item.type === "user_message") return sessionPreview(firstString(item.message));
        if (record.type === "response_item" && item.type === "message" && item.role === "user") {
          const text = Array.isArray(item.content) ? item.content.filter(isObject).map(c=>firstString(c.text)??"").join(" ") : firstString(item.content);
          // Avoid exposing injected environment instructions as user previews.
          if (text && !/^\s*<(?:environment_context|user_instructions)>/i.test(text)) return sessionPreview(text);
        }
      }
      return null;
    } finally { await handle.close(); }
  } catch { return null; }
}

async function readCodexSessionMetadata(filePath: string): Promise<{ id: string | null; cwd: string | null; timestamp: string | null; originator: string | null; source: string | null } | null> {
  let firstLine: string;
  try {
    firstLine = (await readFirstLine(filePath)).trim();
  } catch {
    return null;
  }
  if (!firstLine) {
    return null;
  }

  let parsed: JsonObject;
  try {
    parsed = JSON.parse(firstLine) as JsonObject;
  } catch {
    return null;
  }
  if (parsed.type !== "session_meta" || !isObject(parsed.payload)) {
    return null;
  }
  const payload = parsed.payload;
  return {
    id: firstString(payload.id),
    cwd: firstString(payload.cwd),
    timestamp: firstString(payload.timestamp, parsed.timestamp),
    originator: firstString(payload.originator),
    source: firstString(payload.source),
  };
}

async function readFirstLine(filePath: string): Promise<string> {
  const handle = await open(filePath, "r");
  try {
    const chunks: Buffer[] = [];
    const buffer = Buffer.alloc(64 * 1024);
    let position = 0;
    let total = 0;
    const maxBytes = 1024 * 1024;
    while (total < maxBytes) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, maxBytes - total), position);
      if (bytesRead === 0) {
        break;
      }
      const chunk = buffer.subarray(0, bytesRead);
      const newlineIndex = chunk.indexOf(0x0a);
      if (newlineIndex >= 0) {
        chunks.push(chunk.subarray(0, newlineIndex));
        break;
      }
      chunks.push(Buffer.from(chunk));
      position += bytesRead;
      total += bytesRead;
    }
    return Buffer.concat(chunks).toString("utf8").replace(/\r$/, "");
  } finally {
    await handle.close();
  }
}

function mergeRunSessions(supercodexSessions: RunSessionSummary[], codexSessions: RunSessionSummary[]): RunSessionSummary[] {
  const result: RunSessionSummary[] = [];
  const seenRunIds = new Set<string>();
  const seenThreadIds = new Set<string>();
  const add = (session: RunSessionSummary) => {
    const runId = sanitizeRunId(session.runId);
    const threadId = session.threadId;
    if (seenRunIds.has(runId)) {
      return;
    }
    if (threadId && seenThreadIds.has(threadId)) {
      const existing = result.find(item => item.threadId === threadId);
      if (existing && !existing.preview && session.preview) existing.preview = session.preview;
      if (existing && !existing.name && session.name) existing.name=session.name;
      if (existing && !existing.nativePath && session.nativePath) existing.nativePath=session.nativePath;
      return;
    }
    seenRunIds.add(runId);
    if (threadId) {
      seenThreadIds.add(threadId);
    }
    result.push(session);
  };
  supercodexSessions.forEach(add);
  codexSessions.forEach(add);
  return result;
}

function compareRunSessions(a: RunSessionSummary, b: RunSessionSummary): number {
  const byTime = b.mtimeMs - a.mtimeMs;
  if (byTime !== 0) return byTime;
  if (a.runId === defaultRunId) return -1;
  if (b.runId === defaultRunId) return 1;
  return a.runId.localeCompare(b.runId);
}

async function statIfPresent(path: string) {
  try {
    return await stat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }
  return null;
}

function shortId(value: string): string {
  return value.length <= 12 ? value : `${value.slice(0, 8)}...${value.slice(-4)}`;
}

function sameProjectPath(left: string, right: string): boolean {
  return normalizeComparePath(left) === normalizeComparePath(right);
}

function normalizeComparePath(value: string): string {
  const resolved = resolve(value).replace(/[\\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
