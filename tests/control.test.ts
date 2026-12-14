import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile, readdir, stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  handleAttachInput,
  resumeSelectionMessage,
} from "../src/tui.js";
import { controlHandledDir, controlPendingDir, readPendingControls, requestSteer, requestTurnInterrupt, markControlObserved, markControlHandled } from "../src/control.js";
import { bindSavedThread, createFreshRunId, formatRunSessions, listRunSessions, listNativeThreadSessions, prepareRunSessionForResume, resolveRunSessionSelector } from "../src/run-sessions.js";
import { readSessionSettings, patchSessionSettings, settingsPath, initializeWorkspaceDraft, saveWorkspacePreferences, copySessionPreferences } from "../src/settings.js";
import { parseSlashCommand, shouldShowSlashPalette, slashCommandSuggestions } from "../src/tui-commands.js";
import { loadNativeSessionState, loadRuntimeRecord, saveRuntimeRecord, saveSessionRecord } from "../src/workspace.js";
import type { CodexAuthManager } from "../src/auth.js";
import { saveNativeSessionInfo } from "../src/native-session-info.js";
import { captureInteractionRequest, readInteractionResponses } from "../src/interactions.js";

test("control queue stores and handles run-scoped steering requests", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-control-"));
  const request = await requestSteer(project, "stop and inspect the failing test", "run-a");

  const pending = await readPendingControls(project, "run-a");
  assert.equal(pending.length, 1);
  assert.equal(pending[0]!.id, request.id);
  assert.equal(pending[0]!.message, "stop and inspect the failing test");

  await markControlHandled(project, pending[0]!, "run-a");
  assert.equal((await readPendingControls(project, "run-a")).length, 0);
});

test("obsolete control.json interrupts are left intact and never replayed", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-legacy-control-"));
  await mkdir(join(project, ".supercodex", "runtime"), { recursive: true });
  await writeFile(
    join(project, ".supercodex", "runtime", "control.json"),
    JSON.stringify({
      id: "legacy-1",
      action: "interrupt",
      status: "pending",
      message: "legacy message",
      createdAt: "2026-04-30T00:00:00.000Z",
      observedAt: null,
      handledAt: null,
    }),
    "utf8",
  );

  const pending = await readPendingControls(project, "default");
  assert.equal(pending.length, 0);
  assert.equal(JSON.parse(await readFile(join(project, ".supercodex", "runtime", "control.json"),"utf8")).status,"pending");
});

test("attach slash commands update next-turn settings and immediately switch auth when idle", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-attach-"));
  const usedAccounts: string[] = [];
  const authManager = {
    async listAccounts() {
      return ["account-1", "account-2"];
    },
    async activeAccount() {
      return usedAccounts.at(-1) ?? "account-1";
    },
    async useAccount(name: string) {
      usedAccounts.push(name);
      return join(project, "auth", name);
    },
  } as unknown as CodexAuthManager;

  assert.equal(await handleAttachInput(project, "default", "/model gpt-5.5", authManager), false);
  assert.equal(await handleAttachInput(project, "default", "/reasoning xhigh", authManager), false);
  assert.equal(await handleAttachInput(project, "default", "/auth account-2", authManager), false);

  const settings = await readSessionSettings(project, "default");
  assert.equal(settings.model, "gpt-5.5");
  assert.equal(settings.reasoningEffort, "xhigh");
  assert.equal(settings.pendingAuthName, null);
  assert.deepEqual(usedAccounts, ["account-2"]);
});

test("attach slash auth queues next-turn switch while a run is active", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-attach-running-"));
  const usedAccounts: string[] = [];
  const authManager = {
    async listAccounts() {
      return ["account-1", "account-2"];
    },
    async activeAccount() {
      return "account-1";
    },
    async useAccount(name: string) {
      usedAccounts.push(name);
      return join(project, "auth", name);
    },
  } as unknown as CodexAuthManager;
  await saveRuntimeRecord(project, { status: "running" }, "default");

  assert.equal(await handleAttachInput(project, "default", "/auth account-2", authManager), false);

  const settings = await readSessionSettings(project, "default");
  assert.equal(settings.pendingAuthName, "account-2");
  assert.deepEqual(usedAccounts, []);
});

test("attach slash help and plain steering work without an active run", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-attach-help-"));
  const authManager = {
    async listAccounts() {
      return [];
    },
    async activeAccount() {
      return null;
    },
  } as unknown as CodexAuthManager;

  assert.equal(await handleAttachInput(project, "default", "/", authManager), false);
  assert.equal(await handleAttachInput(project, "default", "/help", authManager), false);
  assert.equal(await handleAttachInput(project, "default", "stop and inspect the current plan", authManager), false);

  const pending = await readPendingControls(project, "default");
  assert.equal(pending.length, 1);
  assert.equal(pending[0]!.message, "stop and inspect the current plan");
});

test("slash command palette opens while typing a leading slash", () => {
  assert.equal(shouldShowSlashPalette("/", 1), true);
  assert.equal(shouldShowSlashPalette("/mod", 4), true);
  assert.equal(shouldShowSlashPalette(" /mod", 5), false);
  assert.equal(shouldShowSlashPalette("/model gpt-5.5", 7), false);

  const all = slashCommandSuggestions("/");
  assert.ok(all.some((item) => item.name === "model"));
  assert.ok(all.some((item) => item.name === "reasoning"));
  assert.ok(all.some((item) => item.name === "new"));
  assert.equal(slashCommandSuggestions("/mod")[0]?.name, "model");
  assert.equal(slashCommandSuggestions("/think")[0]?.name, "reasoning");
  assert.equal(slashCommandSuggestions("/cl")[0]?.name, "clarify");
});

test("both terminal frontends parse native commands and aliases consistently", () => {
  for (const value of ["", "   ", "plain text", "implement the next stage"]) assert.equal(parseSlashCommand(value), null);
  for (const [value, command, arg] of [
    ["/", "", ""], ["/start", "start", ""], ["/run default", "start", "default"],
    ["/start walnut-main", "start", "walnut-main"], ["/new", "new", ""],
    ["/clear", "new", ""], ["/new inspect the next task", "new", "inspect the next task"],
    ["/goal", "goal", ""], ["/goal Build the whole product", "goal", "Build the whole product"],
    ["/resume", "resume", ""], ["/resume 2", "resume", "2"],
    [" /RESUME session-2026-05-01 ", "resume", "session-2026-05-01"],
    ["/think\tmax", "reasoning", "max"],
  ]) assert.deepEqual(parseSlashCommand(value!), {command, arg});
});

test("run session discovery lists current project sessions and resolves manual selectors", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-sessions-"));
  await mkdir(join(project, ".supercodex", "runtime", "runs", "session-a"), { recursive: true });
  await mkdir(join(project, ".supercodex", "runtime", "runs", "session-b"), { recursive: true });
  await writeFile(
    join(project, ".supercodex", "runtime", "session.json"),
    JSON.stringify({ thread_id: "thr-default", lastClassification: "success", updatedAt: "2026-05-01T01:00:00.000Z" }),
    "utf8",
  );
  await writeFile(
    join(project, ".supercodex", "runtime", "runs", "session-a", "session.json"),
    JSON.stringify({ thread_id: "thr-a", turn_id: "turn-a", lastClassification: "success", updatedAt: "2026-05-01T02:00:00.000Z" }),
    "utf8",
  );
  await writeFile(
    join(project, ".supercodex", "runtime", "runs", "session-b", "session.json"),
    JSON.stringify({ thread_id: "thr-b", turn_id: "turn-b", lastClassification: "failed", updatedAt: "2026-05-01T03:00:00.000Z" }),
    "utf8",
  );

  const sessions = await listRunSessions(project);
  assert.equal(sessions.length, 3);
  assert.equal(sessions[0]!.runId, "session-b");
  assert.equal(resolveRunSessionSelector(sessions, "1")?.runId, "session-b");
  assert.equal(resolveRunSessionSelector(sessions, "session-a")?.threadId, "thr-a");
  assert.equal(resolveRunSessionSelector(sessions, "thr-default")?.runId, "default");
  assert.match(formatRunSessions(sessions), /Found 3 saved Codex\/SuperCodex session/);
  assert.match(formatRunSessions(sessions), /without execution/);
  assert.match(resumeSelectionMessage("session-a"), /No execution started\. Send a message to continue\./);
});

test("run session discovery does not invent a default session for a fresh project", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-empty-sessions-"));
  assert.deepEqual(await listRunSessions(project), []);
  assert.match(formatRunSessions([]), /No saved Codex\/SuperCodex sessions/);
});

test("run session discovery includes Codex native sessions scoped to the current project", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-native-project-"));
  const otherProject = await mkdtemp(join(tmpdir(), "supercodex-native-other-"));
  const codexHome = await mkdtemp(join(tmpdir(), "supercodex-codex-home-"));
  const sessionsDir = join(codexHome, "sessions", "2026", "05", "01");
  const nativeId = "019de35e-43c2-7f23-b549-d6670ab52a01";
  const otherId = "019de35e-43c2-7f23-b549-d6670ab52a02";
  await mkdir(sessionsDir, { recursive: true });
  await writeFile(
    join(sessionsDir, `rollout-2026-05-01T19-48-19-${nativeId}.jsonl`),
    `${JSON.stringify({
      timestamp: "2026-05-01T19:48:19.000Z",
      type: "session_meta",
      payload: {
        id: nativeId,
        timestamp: "2026-05-01T19:48:19.000Z",
        cwd: project,
        originator: "codex",
        source: "vscode",
      },
    })}\n`,
    "utf8",
  );
  await writeFile(
    join(sessionsDir, `rollout-2026-05-01T19-49-19-${otherId}.jsonl`),
    `${JSON.stringify({
      timestamp: "2026-05-01T19:49:19.000Z",
      type: "session_meta",
      payload: {
        id: otherId,
        timestamp: "2026-05-01T19:49:19.000Z",
        cwd: otherProject,
        originator: "codex",
        source: "vscode",
      },
    })}\n`,
    "utf8",
  );

  const previousCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  try {
    const sessions = await listRunSessions(project);
    assert.equal(sessions.length, 1);
    const native = sessions[0]!;
    assert.equal(native.source, "codex");
    assert.equal(native.threadId, nativeId);
    assert.equal(native.runId, `codex-${nativeId}`);
    assert.equal(resolveRunSessionSelector(sessions, nativeId.slice(0, 8))?.runId, native.runId);
    assert.match(formatRunSessions(sessions), /codex/);

    const prepared = await prepareRunSessionForResume(project, native);
    assert.equal(prepared.hasSession, true);
    const stub = JSON.parse(await readFile(join(project, ".supercodex", "runtime", "runs", native.runId, "session.json"), "utf8"));
    assert.equal(stub.thread_id, nativeId);
    assert.equal(stub.importedFrom, undefined);
    const merged = (await listRunSessions(project)).filter((session) => session.threadId === nativeId);
    assert.equal(merged.length, 1);
    assert.equal(merged[0]?.nativePath, native.nativePath);
  } finally {
    if (previousCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previousCodexHome;
    }
  }
});

test("fresh managed sessions use sanitized unique run IDs", () => {
  const first = createFreshRunId();
  const second = createFreshRunId();
  assert.match(first, /^session-[A-Za-z0-9_.-]+$/);
  assert.notEqual(first, second);
});

test("old scheduler preferences cannot override native session navigation",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-native-settings-"));
  await mkdir(join(project,".supercodex","runtime"),{recursive:true});
  await writeFile(join(project,".supercodex","runtime","settings.json"),JSON.stringify({model:"native-model",reasoningEffort:"high",forceFreshNext:true,paused:true,cycle:99}));
  assert.deepEqual(await readSessionSettings(project),{model:"native-model",reasoningEffort:"high"});
});


test("native thread directory follows pagination and does not add stale local threads",async()=>{
  const project=await mkdtemp(join(tmpdir(),"native-thread-directory-"));
  await saveRuntimeRecord(project,{thread_id:"archived-or-absent",status:"running"},"old-run");
  await saveRuntimeRecord(project,{thread_id:"native-a",status:"running"},"existing-run");
  const calls:unknown[]=[];
  const rows=await listNativeThreadSessions(project,async(method,params)=>{
    calls.push([method,params]);
    const row=(id:string,name:string,updatedAt:number,cwd=project)=>({id,name,preview:"User prompt",cwd,updatedAt,path:null,status:{type:"notLoaded"}});
    return params.cursor?{data:[row("native-b","Castle",1),row("native-a","Terrain",2),row("foreign","Other",3,project+"-other")],nextCursor:null}:{data:[row("native-a","Terrain",2)],nextCursor:"next"};
  });
  assert.equal(calls.length,2);
  assert.deepEqual(rows.map(r=>[r.threadId,r.runId,r.name]),[["native-a","existing-run","Terrain"],["native-b","codex-native-b","Castle"]]);
  assert.equal(rows[0]?.status,"notLoaded");
});


test("obsolete setting and auth control entries are ignored without altering files", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-obsolete-controls-"));
  const dir = controlPendingDir(project);
  await mkdir(dir, { recursive: true });
  for (const action of ["set_settings", "auth_use"]) {
    const data = { id: action, action, status: "pending", settings: { model: "obsolete" }, authName: "obsolete", createdAt: "2026-04-30T00:00:00.000Z" };
    await writeFile(join(dir, action + ".json"), JSON.stringify(data));
  }
  const stop = await requestTurnInterrupt(project);
  const pending = await readPendingControls(project);
  assert.deepEqual(pending.map(request => request.id), [stop.id]);
  assert.equal(pending[0]?.message, undefined);
  for (const action of ["set_settings", "auth_use"]) {
    assert.equal(JSON.parse(await readFile(join(dir, action + ".json"), "utf8")).status, "pending");
  }
});


test("history continuation binds the native thread to a clean local control channel", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-history-bind-"));
  const old = "old-run";
  await saveSessionRecord(project, { thread_id: "native-thread", title: "Terrain", goal_status: "paused", goal_objective: "Build terrain", nativeSessionPath: "old-history" }, old);
  await saveRuntimeRecord(project, { thread_id: "native-thread", turn_id: "stale-turn", status: "running", eventLogPath: "old-events", stderrPath: "old-stderr" }, old);
  await patchSessionSettings(project, { model: "native-model", reasoningEffort: "max", pendingAuthName: "old-account" }, old);
  const queued = await requestSteer(project, "obsolete queued message", old);
  const next = await bindSavedThread(project, old);
  assert.notEqual(next, old);
  const snapshot = await loadNativeSessionState(project, next);
  assert.equal(snapshot.session.thread_id, "native-thread");
  assert.equal(snapshot.session.title, "Terrain");
  assert.equal(snapshot.session.goal_objective, "Build terrain");
  assert.equal(snapshot.session.lastEventLog, "old-events");
  assert.equal(snapshot.session.lastStderrLog, "old-stderr");
  assert.equal(snapshot.session.turn_id, undefined);
  assert.deepEqual(snapshot.runtime, {});
  assert.deepEqual(await readPendingControls(project, next), []);
  assert.deepEqual((await readPendingControls(project, old)).map(c=>c.id), [queued.id]);
  const settings = await readSessionSettings(project, next);
  assert.equal(settings.model, "native-model");
  assert.equal(settings.reasoningEffort, "max");
  assert.equal(settings.pendingAuthName, undefined);
  const projected = await bindSavedThread(project, old, { nativeHistoryLoaded: true });
  const projectedSession = (await loadNativeSessionState(project, projected)).session;
  assert.equal(projectedSession.lastEventLog, null);
  assert.equal(projectedSession.lastStderrLog, null);
});

test("line-mode history is not an active control channel", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-passive-line-"));
  const authManager = {} as CodexAuthManager;
  await saveRuntimeRecord(project, { thread_id: "old-thread", status: "running" }, "old");
  for (const value of ["old message", "/interrupt", "/approve", "/answer stale", "/pause"]) {
    assert.equal(await handleAttachInput(project, "old", value, authManager, { historyOnly: true }), false);
  }
  assert.deepEqual(await readPendingControls(project, "old"), []);
});


test("connected runtime queues an account switch instead of mutating a live connection",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-connected-auth-"));
  await saveRuntimeRecord(project,{status:"connected",thread_id:"thread"});
  const manager={async useAccount(){throw new Error("must not switch immediately");}} as unknown as CodexAuthManager;
  await handleAttachInput(project,"default","/auth account-b",manager);
  assert.equal((await readSessionSettings(project)).pendingAuthName,"account-b");
});


test("control observation preserves the original record path and timestamp through archival",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-control-observed-"));
  await requestSteer(project,"User message","run");
  const pending=(await readPendingControls(project,"run"))[0]!;
  const observed=await markControlObserved(pending);
  assert.equal(observed.path,pending.path);
  assert.equal(observed.status,"observed");
  assert.ok(observed.observedAt);
  assert.deepEqual(await readPendingControls(project,"run"),[]);
  await markControlHandled(project,observed,"run");
  const dir=controlHandledDir(project,"run");
  const files=await readdir(dir);
  assert.equal(files.length,1);
  const archived=JSON.parse(await readFile(join(dir,files[0]!),"utf8"));
  assert.equal(archived.status,"handled");
  assert.equal(archived.observedAt,observed.observedAt);
  assert.ok(archived.handledAt);
  assert.equal(archived.path,undefined);
});

test("failed control archival does not make an observed request replayable",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-control-archive-failure-"));
  await requestSteer(project,"Only once");
  const pending=(await readPendingControls(project))[0]!;
  await writeFile(controlHandledDir(project),"not a directory");
  await assert.rejects(markControlHandled(project,pending));
  assert.deepEqual(await readPendingControls(project),[]);
  const stored=JSON.parse(await readFile(pending.path,"utf8"));
  assert.equal(stored.status,"observed");
  assert.ok(stored.observedAt);
});


test("local history index retains bounded metadata and actual user previews",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-history-index-"));
  const home=await mkdtemp(join(tmpdir(),"supercodex-history-home-"));
  const dir=join(home,"sessions");
  await mkdir(dir,{recursive:true});
  const meta=(id:string,extra={})=>({type:"session_meta",payload:{id,cwd:project,originator:"codex",timestamp:"2026-05-01T00:00:00.000Z",...extra}});
  const msg=(text:string)=>({type:"response_item",payload:{type:"message",role:"user",content:[{text}]}});
  const lines=[meta("short"),msg("<environment_context>injected</environment_context>"),msg("  Actual   request  ")];
  await writeFile(join(dir,"short.jsonl"),lines.map(x=>JSON.stringify(x)).join("\n")+"\n");
  await writeFile(join(dir,"long.jsonl"),[meta("long",{large:"a".repeat(70*1024)}),msg("Outside preview bound")].map(x=>JSON.stringify(x)).join("\n")+"\n");
  await writeFile(join(dir,"invalid.jsonl"),"null\n");
  const rows=await listRunSessions(project,home);
  assert.equal(rows.length,2);
  assert.equal(rows.find(x=>x.threadId==="short")?.preview,"Actual request");
  assert.equal(rows.find(x=>x.threadId==="long")?.preview,null);
});

test("history binding uses the observed native objective and does not revive a cleared goal",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-history-goal-"));
  await saveSessionRecord(project,{thread_id:"native",goal_objective:"Old goal",goal_status:"active"},"old");
  await saveNativeSessionInfo(project,"old",{threadId:"native",agents:[],goal:{objective:"New goal",status:"paused"}});
  const first=await bindSavedThread(project,"old");
  assert.equal((await loadNativeSessionState(project,first)).session.goal_objective,"New goal");
  await saveNativeSessionInfo(project,"old",{threadId:"native",agents:[],goal:null});
  const second=await bindSavedThread(project,"old");
  const snapshot=await loadNativeSessionState(project,second);
  assert.equal(snapshot.goalStatus,null);
  assert.equal(snapshot.session.goal_objective,undefined);
});

test("a finished runtime for a different thread cannot contaminate history continuation",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-history-stale-runtime-"));
  await saveSessionRecord(project,{thread_id:"saved",title:"Saved",turn_id:"saved-turn",nativeSessionPath:"saved-history",lastEventLog:"saved-events",lastStderrLog:"saved-stderr",goal_status:"paused"},"old");
  await saveRuntimeRecord(project,{thread_id:"other",turn_id:"other-turn",status:"finished",eventLogPath:"other-events",stderrPath:"other-stderr",nativeSessionPath:"other-history",goal_status:"active",classification:"failed"},"old");
  const snapshot=await loadNativeSessionState(project,"old");
  assert.equal(snapshot.session.thread_id,"saved");
  assert.deepEqual(snapshot.runtime,{});
  assert.equal(snapshot.goalStatus,"paused");
  assert.equal((await loadRuntimeRecord(project,"old")).thread_id,"other");
  const continued=await bindSavedThread(project,"old");
  const bound=(await loadNativeSessionState(project,continued)).session;
  assert.equal(bound.thread_id,"saved");
  assert.equal(bound.nativeSessionPath,"saved-history");
  assert.equal(bound.lastEventLog,"saved-events");
  assert.equal(bound.lastStderrLog,"saved-stderr");
  assert.equal(bound.turn_id,undefined);
  // An actually live replacement still supersedes the saved thread.
  await saveRuntimeRecord(project,{thread_id:"other",turn_id:"live-turn",status:"running",eventLogPath:"live-events"},"old");
  const live=await loadNativeSessionState(project,"old");
  assert.equal(live.session.thread_id,"other");
  assert.equal(live.session.title,undefined);
  assert.equal(live.runtime.eventLogPath,"live-events");
});

test("workspace and run preferences share normalization without copying pending controls",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-preferences-boundary-"));
  await patchSessionSettings(project,{model:"previous"},"invalid");
  const invalidPath=settingsPath(project,"invalid");
  await writeFile(invalidPath,"null");
  assert.deepEqual(await readSessionSettings(project,"invalid"),{});
  assert.equal(await readFile(invalidPath,"utf8"),"null");
  const workspacePath=join(project,".supercodex","workspace-preferences.json");
  await writeFile(workspacePath,"null");
  await initializeWorkspaceDraft(project,"empty");
  assert.deepEqual(await readSessionSettings(project,"empty"),{});
  await writeFile(workspacePath,JSON.stringify({model:"  native-model  ",reasoningEffort:null,autoRoute:false,pendingAuthName:"old",legacyMode:"supervisor"}));
  await initializeWorkspaceDraft(project,"draft");
  const draft=await readSessionSettings(project,"draft");
  assert.equal(draft.model,"native-model");
  assert.equal(draft.reasoningEffort,null);
  assert.equal(draft.autoRoute,false);
  assert.equal(draft.pendingAuthName,undefined);
  assert.equal(draft.legacyMode,undefined);
  await patchSessionSettings(project,{pendingAuthName:"queued"},"draft");
  await copySessionPreferences(project,"draft","fresh");
  const fresh=await readSessionSettings(project,"fresh");
  assert.equal(fresh.model,"native-model");
  assert.equal(fresh.reasoningEffort,null);
  assert.equal(fresh.autoRoute,false);
  assert.equal(fresh.pendingAuthName,undefined);
  await saveWorkspacePreferences(project,await readSessionSettings(project,"draft"));
  assert.deepEqual(JSON.parse(await readFile(workspacePath,"utf8")),{model:"native-model",reasoningEffort:null,autoRoute:false});
});

test("workspace defaults fill only missing run fields, including explicit null and false",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-settings-inheritance-"));
  await saveWorkspacePreferences(project,{model:"workspace-model",reasoningEffort:"high",sandbox:"workspace-write",approvalPolicy:"on-request",autoRoute:true});
  await patchSessionSettings(project,{model:"session-model",reasoningEffort:null,autoRoute:false,pendingAuthName:"queued"},"draft");
  await initializeWorkspaceDraft(project,"draft");
  const current=await readSessionSettings(project,"draft");
  assert.equal(current.model,"session-model");
  assert.equal(current.reasoningEffort,null);
  assert.equal(current.autoRoute,false);
  assert.equal(current.sandbox,"workspace-write");
  assert.equal(current.approvalPolicy,"on-request");
  assert.equal(current.pendingAuthName,"queued");
  const path=settingsPath(project,"draft");
  const contents=await readFile(path,"utf8");
  await initializeWorkspaceDraft(project,"draft");
  assert.equal(await readFile(path,"utf8"),contents);
  // New tabs inherit explicit source preferences over workspace defaults.
  await patchSessionSettings(project,{model:null,autoRoute:false,pendingAuthName:"old"},"source");
  await patchSessionSettings(project,{approvalPolicy:"never"},"new");
  await initializeWorkspaceDraft(project,"new","source");
  const next=await readSessionSettings(project,"new");
  assert.equal(next.model,null);
  assert.equal(next.autoRoute,false);
  assert.equal(next.reasoningEffort,"high");
  assert.equal(next.approvalPolicy,"never");
  assert.equal(next.pendingAuthName,undefined);
});

test("undefined and normalized no-op patches preserve settings and file timestamps",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-settings-noop-"));
  assert.deepEqual(await patchSessionSettings(project,{model:undefined},"empty"),{});
  await assert.rejects(stat(settingsPath(project,"empty")),error=>(error as NodeJS.ErrnoException).code==="ENOENT");
  await patchSessionSettings(project,{model:"native",reasoningEffort:null,autoRoute:false,pendingAuthName:"queued"},"run");
  const path=settingsPath(project,"run");
  const current=await readSessionSettings(project,"run");
  const fixed={...current,updatedAt:"2026-01-01T00:00:00.000Z"};
  await writeFile(path,JSON.stringify(fixed,null,2)+"\n");
  await utimes(path,new Date("2026-01-01T00:00:00Z"),new Date("2026-01-01T00:00:00Z"));
  const before=await stat(path);
  const contents=await readFile(path,"utf8");
  const unchanged=await patchSessionSettings(project,{model:"  native  ",reasoningEffort:undefined,autoRoute:undefined,pendingAuthName:undefined,sandbox:undefined},"run");
  assert.deepEqual(unchanged,fixed);
  assert.equal(await readFile(path,"utf8"),contents);
  assert.equal((await stat(path)).mtimeMs,before.mtimeMs);
  const changed=await patchSessionSettings(project,{model:null,pendingAuthName:null},"run");
  assert.equal(changed.model,null);
  assert.equal(changed.pendingAuthName,null);
  assert.equal(changed.reasoningEffort,null);
  assert.equal(changed.autoRoute,false);
  assert.notEqual(changed.updatedAt,fixed.updatedAt);
  assert.deepEqual(await readSessionSettings(project,"run"),changed);
});

test("line attach to a finished run cannot queue replies to retained interaction records",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-finished-line-"));
  const manager={} as CodexAuthManager;
  const request=await captureInteractionRequest(project,{id:12,method:"item/commandExecution/requestApproval",params:{command:"old approval",availableDecisions:["accept","decline"]}},"finished");
  await saveRuntimeRecord(project,{status:"finished"},"finished");
  for(const command of ["/approve "+request.id,"/deny","/cancel","/answer stale","/interactions"]){
    assert.equal(await handleAttachInput(project,"finished",command,manager),false);
  }
  assert.deepEqual(await readInteractionResponses(project,"finished"),[]);
});
