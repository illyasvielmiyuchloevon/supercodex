import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, access } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ensureSupercodexGitignore, loadNativeSessionState, saveSessionRecord, saveRuntimeRecord } from "../src/workspace.js";
import { saveNativeSessionInfo } from "../src/native-session-info.js";
import { readSessionSettings, patchSessionSettings, copySessionPreferences } from "../src/settings.js";

test("native status ignores legacy PRD, PLAN and delivery state without deleting them",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-workspace-"));
  await mkdir(join(root,".supercodex"));
  const plan="# PLAN\n- [x] Task 1: old";
  await writeFile(join(root,".supercodex","PLAN.md"),plan);
  await writeFile(join(root,".supercodex","AUTO_DEV_STATE.json"),'{"decision":"DELIVERED"}');
  const snapshot=await loadNativeSessionState(root);
  assert.equal(snapshot.goalStatus,null);
  assert.equal(snapshot.status,"idle");
  assert.deepEqual(Object.keys(snapshot).sort(),["goalStatus","nativeInfo","runtime","session","status"]);
  assert.equal(await readFile(join(root,".supercodex","PLAN.md"),"utf8"),plan);
});
test("native goal state is run scoped",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-workspace-"));
  await saveSessionRecord(root,{thread_id:"a",goal_status:"complete"},"a");
  await saveSessionRecord(root,{thread_id:"b",goal_status:"paused"},"b");
  assert.equal((await loadNativeSessionState(root,"a")).goalStatus,"complete");
  assert.equal((await loadNativeSessionState(root,"b")).goalStatus,"paused");
  await saveRuntimeRecord(root,{status:"running",thread_id:"c",goal_status:"active"},"b");
  assert.equal((await loadNativeSessionState(root,"b")).session.thread_id,"c");
});
test("runtime gitignore is idempotent",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-workspace-"));
  await writeFile(join(root,".gitignore"),"node_modules/\n");
  assert.equal(await ensureSupercodexGitignore(root),true);
  assert.equal(await ensureSupercodexGitignore(root),false);
  assert.match(await readFile(join(root,".gitignore"),"utf8"),/^\.supercodex\/$/m);
});

test("legacy scheduler metadata is excluded from recovered and newly written native records",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-native-state-"));
  const dir=join(root,".supercodex","runtime");
  await mkdir(dir,{recursive:true});
  const old={thread_id:"old",goal_status:"paused",stage_id:"stage-1",task_id:"T1",cycle:8,work_kind:"stage_gate"};
  await writeFile(join(dir,"session.json"),JSON.stringify(old));
  const recovered=await loadNativeSessionState(root);
  assert.equal(recovered.session.thread_id,"old");
  assert.equal(recovered.session.stage_id,undefined);
  assert.equal(recovered.session.task_id,undefined);
  assert.equal(recovered.session.cycle,undefined);
  assert.equal(JSON.parse(await readFile(join(dir,"session.json"),"utf8")).stage_id,"stage-1");
  await saveRuntimeRecord(root,{thread_id:"old",status:"running",stage_id:"discard",task_id:"discard"});
  assert.equal(JSON.parse(await readFile(join(dir,"runtime.json"),"utf8")).stage_id,undefined);
});


test("native runtime settings never inherit obsolete supervisor settings, including per-run settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "supercodex-old-settings-"));
  for (const runId of ["default", "parallel"]) {
    const oldDir = runId === "default"
      ? join(root, ".supercodex", "supervisor")
      : join(root, ".supercodex", "supervisor", "runs", runId);
    await mkdir(oldDir, { recursive: true });
    const oldPath = join(oldDir, "settings.json");
    const oldConfig = JSON.stringify({ model: "obsolete", sandbox: "danger-full-access", approvalPolicy: "never", pendingAuthName: "old", phase: "delivery" });
    await writeFile(oldPath, oldConfig);
    assert.deepEqual(await readSessionSettings(root, runId), {});
    await patchSessionSettings(root, { model: "native", sandbox: "read-only" }, runId);
    const current = await readSessionSettings(root, runId);
    assert.equal(current.model, "native");
    assert.equal(current.sandbox, "read-only");
    assert.equal(current.approvalPolicy, undefined);
    assert.equal(current.pendingAuthName, undefined);
    assert.equal(await readFile(oldPath, "utf8"), oldConfig);
  }
});


test("legacy thread aliases are normalized at the record boundary without rewriting historical files", async () => {
  const root = await mkdtemp(join(tmpdir(), "supercodex-thread-record-"));
  const dir = join(root, ".supercodex", "runtime");
  await mkdir(dir, { recursive: true });
  const old = { session_id: "native-old", recoveredFromRuntime: true, stage_id: "discard" };
  await writeFile(join(dir, "session.json"), JSON.stringify(old));
  const snapshot = await loadNativeSessionState(root);
  assert.equal(snapshot.session.thread_id, "native-old");
  assert.equal(snapshot.session.session_id, undefined);
  assert.equal(snapshot.session.recoveredFromRuntime, undefined);
  assert.equal(snapshot.session.stage_id, undefined);
  assert.deepEqual(JSON.parse(await readFile(join(dir, "session.json"), "utf8")), old);
  await saveSessionRecord(root, { thread_id: "native-new", session_id: "native-old" });
  const stored = JSON.parse(await readFile(join(dir, "session.json"), "utf8"));
  assert.equal(stored.thread_id, "native-new");
  assert.equal(stored.session_id, undefined);
  await saveRuntimeRecord(root, { status: "connected", session_id: "runtime-thread", turn_id: "turn" });
  const recovered = await loadNativeSessionState(root);
  assert.equal(recovered.session.thread_id, "runtime-thread");
  assert.equal(recovered.session.turn_id, "turn");
  assert.equal(recovered.runtime.session_id, undefined);
});

test("session preference copying preserves unset native defaults and never transfers pending auth", async () => {
  const root = await mkdtemp(join(tmpdir(), "supercodex-native-preferences-"));
  await patchSessionSettings(root, { model: "native-model", sandbox: null, pendingAuthName: "old" }, "old");
  await copySessionPreferences(root, "old", "new");
  const copied = await readSessionSettings(root, "new");
  assert.equal(copied.model, "native-model");
  assert.equal(copied.sandbox, null);
  assert.equal(copied.approvalPolicy, undefined);
  assert.equal(copied.reasoningEffort, undefined);
  assert.equal(copied.pendingAuthName, undefined);
});


test("status and doctor do not initialize or modify a project", async () => {
  const root = await mkdtemp(join(tmpdir(), "supercodex-readonly-cli-"));
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const gitignore = join(root, ".gitignore");
  const original = "node_modules/\n";
  await writeFile(gitignore, original);
  for (const command of ["status", "doctor"]) {
    const result = spawnSync(process.execPath, [
      cli, command, "--project", root,
      "--supercodex-home", join(root, "auth"),
      "--codex-home", join(root, "codex"),
      "--codex-bin", join(root, "missing-codex"),
    ], { encoding: "utf8", env: {...process.env, SUPERCODEX_BUN_BIN: join(root, "missing-bun")} });
    assert.ifError(result.error);
    assert.equal(result.status, command === "status" ? 0 : 1, result.stderr);
    assert.equal(JSON.parse(result.stdout).project, root);
    assert.equal(await readFile(gitignore, "utf8"), original);
    await assert.rejects(access(join(root, ".supercodex")), { code: "ENOENT" });
    await assert.rejects(access(join(root, "auth")), { code: "ENOENT" });
  }
});


test("runtime recovery keeps different native threads' metadata separate", async () => {
  const root = await mkdtemp(join(tmpdir(), "supercodex-thread-recovery-"));
  await saveSessionRecord(root, { thread_id: "old", title: "Old title", nativeSessionPath: "old-history", goal_objective: "old goal", goal_status: "complete", lastEventLog: "old-events" });
  await saveRuntimeRecord(root, { thread_id: "new", turn_id: "new-turn", status: "running", eventLogPath: "new-events", goal_status: "active" });
  const snapshot = await loadNativeSessionState(root);
  assert.equal(snapshot.session.thread_id, "new");
  assert.equal(snapshot.session.turn_id, "new-turn");
  assert.equal(snapshot.goalStatus, "active");
  for (const field of ["title", "nativeSessionPath", "goal_objective", "lastEventLog", "eventLogPath", "status"]) assert.equal(snapshot.session[field], undefined);
  assert.equal(snapshot.runtime.eventLogPath, "new-events");
  await saveSessionRecord(root, { thread_id: "new", title: "New title", goal_objective: "new goal" });
  const same = await loadNativeSessionState(root);
  assert.equal(same.session.title, "New title");
  assert.equal(same.session.goal_objective, "new goal");
  assert.equal(same.session.eventLogPath, undefined);
});


test("native record boundaries exclude unknown fields and opposite-record metadata", async () => {
  const root=await mkdtemp(join(tmpdir(),"supercodex-record-boundary-"));
  const dir=join(root,".supercodex","runtime");
  await mkdir(dir,{recursive:true});
  const old={thread_id:"native",title:"Keep title",goal_status:"active",eventLogPath:"runtime-only",unknownSupervisorFlag:true,executionCycle:4};
  await writeFile(join(dir,"session.json"),JSON.stringify(old));
  const read=(await loadNativeSessionState(root)).session;
  assert.equal(read.title,"Keep title");
  assert.equal(read.eventLogPath,undefined);
  assert.equal(read.unknownSupervisorFlag,undefined);
  assert.equal(read.executionCycle,undefined);
  assert.deepEqual(JSON.parse(await readFile(join(dir,"session.json"),"utf8")),old);
  await saveSessionRecord(root,old);
  await saveRuntimeRecord(root,{thread_id:"native",status:"connected",goal_status:null,eventLogPath:"events",title:"session-only",unknownSupervisorFlag:true});
  const snapshot=await loadNativeSessionState(root);
  assert.equal(snapshot.goalStatus,null);
  assert.equal(snapshot.session.title,"Keep title");
  assert.equal(snapshot.runtime.eventLogPath,"events");
  assert.equal(snapshot.runtime.title,undefined);
  assert.equal(snapshot.runtime.unknownSupervisorFlag,undefined);
  assert.equal(snapshot.session.eventLogPath,undefined);
});


test("CLI permission flags share the native settings parser", async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-cli-permissions-"));
  const cli=fileURLToPath(new URL("../src/cli.js",import.meta.url));
  const common=[cli,"status","--project",root,"--supercodex-home",join(root,"auth"),"--codex-home",join(root,"codex")];
  const valid=spawnSync(process.execPath,[...common,"--sandbox","read-only","--approval","on-request"],{encoding:"utf8"});
  assert.ifError(valid.error);
  assert.equal(valid.status,0,valid.stderr);
  const status=JSON.parse(valid.stdout);
  assert.equal(status.codexPermissions.appServerThreadSandbox,"read-only");
  assert.equal(status.codexPermissions.appServerThreadApprovalPolicy,"on-request");
  for(const flag of ["--sandbox","--approval"]){
    const invalid=spawnSync(process.execPath,[...common,flag,"not-a-native-value"],{encoding:"utf8"});
    assert.ifError(invalid.error);
    assert.equal(invalid.status,1);
    assert.ok(invalid.stderr.trim());
  }
});


test("malformed persisted native fields are not passed into the UI",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-malformed-state-"));
  await saveSessionRecord(root,{thread_id:"native",title:{bad:true},nativeSessionPath:[],goal_status:42,dryRun:"false",lastReturnCode:0});
  await saveRuntimeRecord(root,{thread_id:"native",status:["running"],eventLogPath:{bad:true},durationSeconds:2.5,returnCode:"0"});
  const snapshot=await loadNativeSessionState(root);
  assert.equal(snapshot.session.thread_id,"native");
  assert.equal(snapshot.session.title,undefined);
  assert.equal(snapshot.session.nativeSessionPath,undefined);
  assert.equal(snapshot.session.dryRun,undefined);
  assert.equal(snapshot.session.lastReturnCode,0);
  assert.equal(snapshot.goalStatus,null);
  assert.equal(snapshot.status,"idle");
  assert.equal(snapshot.runtime.eventLogPath,undefined);
  assert.equal(snapshot.runtime.durationSeconds,2.5);
  assert.equal(snapshot.runtime.returnCode,undefined);
});


test("scoped native goal observations override fallback fields and explicit clear stays cleared",async()=>{
  const root=await mkdtemp(join(tmpdir(),"native-goal-snapshot-"));
  await saveSessionRecord(root,{thread_id:"thread",goal_status:"active"});
  await saveRuntimeRecord(root,{thread_id:"thread",status:"connected",goal_status:"paused"});
  assert.equal((await loadNativeSessionState(root)).goalStatus,"paused");
  await saveNativeSessionInfo(root,undefined,{threadId:"thread",agents:[],goal:{status:"complete",objective:"Build"}});
  const snapshot=await loadNativeSessionState(root);
  assert.equal(snapshot.goalStatus,"complete");
  assert.equal(snapshot.nativeInfo.goal?.objective,"Build");
  await saveNativeSessionInfo(root,undefined,{threadId:"thread",agents:[],goal:null});
  assert.equal((await loadNativeSessionState(root)).goalStatus,null);
  await saveNativeSessionInfo(root,undefined,{threadId:"other",agents:[],goal:{status:"complete"}});
  assert.equal((await loadNativeSessionState(root)).goalStatus,"paused");
});
