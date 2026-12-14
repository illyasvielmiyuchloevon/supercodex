import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { NativeSession, closeOwnedSession, defaultNativeSessionConfig, terminalSessionConfig, resumableThreadId, type Runner } from "../src/native-session.js";
import { saveSessionRecord, saveRuntimeRecord } from "../src/workspace.js";
import { requestSteer, readPendingControls, controlPendingDir } from "../src/control.js";
import type { CodexRunResult } from "../src/types.js";
import { CodexAuthManager } from "../src/auth.js";
import { defaultAppServerOptions } from "../src/app-server.js";
import { patchSessionSettings, readSessionSettings } from "../src/settings.js";
import { saveNativeSessionInfo } from "../src/native-session-info.js";

function result(threadId:string, overrides:Partial<CodexRunResult>={}):CodexRunResult {
  return {returnCode:0,classification:"success",threadId,turnId:"turn",promptPath:"prompt",eventLogPath:"events",stderrPath:"stderr",durationSeconds:0,command:["codex","app-server"],...overrides};
}
async function project():Promise<string>{return mkdtemp(join(tmpdir(),"supercodex-native-"));}
function recorder(response:CodexRunResult) {
  const calls:Parameters<Runner["run"]>[0][]=[];
  const runner:Runner={async run(input){calls.push(input);return response;}};
  return {calls,runner};
}
test("new goal dispatches once with no generated project governance documents",async()=>{
  const root=await project();
  const {calls,runner}=recorder(result("thr",{goalStatus:"complete"}));
  assert.equal(await new NativeSession({...defaultNativeSessionConfig(root),initialPrompt:"/goal Build all"},runner).run(),0);
  assert.equal(calls.length,1);
  assert.equal(calls[0]?.prompt,"/goal Build all");
  assert.equal(calls[0]?.resume,false);
  for(const name of ["FINAL_GOAL.md","PRD.md","ARCHITECTURE.md","PLAN.md","AUTO_DEV_STATE.json"]){
    await assert.rejects(readFile(join(root,".supercodex",name),"utf8"));
  }
  await assert.rejects(readFile(join(root,"AGENTS.md"),"utf8"));
  await assert.rejects(readFile(join(root,".supercodex","AGENTS.md"),"utf8"));
  const session=JSON.parse(await readFile(join(root,".supercodex","runtime","session.json"),"utf8"));
  assert.equal(session.goal_status,"complete");
  assert.equal(session.plan_review_completed,undefined);
});
test("start reconnects a saved native thread without any synthetic prompt",async()=>{
  const root=await project();
  await saveSessionRecord(root,{thread_id:"thr",lastClassification:"goal_paused"});
  const {calls,runner}=recorder(result("thr",{goalStatus:"complete"}));
  assert.equal(await new NativeSession(defaultNativeSessionConfig(root),runner).run(),0);
  assert.equal(calls[0]?.threadId,"thr");
  assert.equal(calls[0]?.prompt,"");
  assert.equal(calls[0]?.resumeOnly,true);
  assert.equal(calls[0]?.reactivateGoal,"user");
});
test("stale legacy delivered state does not block or schedule a new message",async()=>{
  const root=await project();
  await mkdir(join(root,".supercodex"),{recursive:true});
  const state='{"decision":"DELIVERED","cycle":9}';
  await writeFile(join(root,".supercodex","AUTO_DEV_STATE.json"),state);
  await saveSessionRecord(root,{thread_id:"thr",lastClassification:"success"});
  await requestSteer(root,"Explain the code");
  const {calls,runner}=recorder(result("thr"));
  assert.equal(await new NativeSession(defaultNativeSessionConfig(root),runner).run(),0);
  assert.equal(calls[0]?.prompt,"Explain the code");
  assert.equal(calls[0]?.threadId,"thr");
  assert.equal(await readFile(join(root,".supercodex","AUTO_DEV_STATE.json"),"utf8"),state);
});
test("failed or interrupted native turns are not silently retried",async()=>{
  for(const classification of ["network_transient","usage_limit","operator_interrupt"]){
    const root=await project();
    const code=classification==="operator_interrupt"?130:1;
    const {calls,runner}=recorder(result("thr",{classification,returnCode:code}));
    assert.equal(await new NativeSession({...defaultNativeSessionConfig(root),initialPrompt:"Run once"},runner).run(),code);
    assert.equal(calls.length,1);
  }
});
test("clarification is a separate fresh read-only request, not a goal",async()=>{
  const root=await project();
  await saveSessionRecord(root,{thread_id:"old"});
  await requestSteer(root,"/clarify Build a game");
  const {calls,runner}=recorder(result("new"));
  await new NativeSession(defaultNativeSessionConfig(root),runner).run();
  assert.equal(calls[0]?.clarify,true);
  assert.equal(calls[0]?.threadId,null);
  assert.equal(calls[0]?.prompt,"/clarify Build a game");
});
test("interrupted runtime thread remains resumable",async()=>{
  const root=await project();
  await saveRuntimeRecord(root,{status:"running",thread_id:"live"});
  const {calls,runner}=recorder(result("live"));
  await new NativeSession(defaultNativeSessionConfig(root),runner).run();
  assert.equal(calls[0]?.threadId,"live");
  assert.equal(resumableThreadId({thread_id:"t",lastClassification:"goal_blocked"}),"t");
  assert.equal(resumableThreadId({thread_id:"t",dryRun:true}),null);
});


test("native sessions preserve user-authored instructions even when legacy files remain",async()=>{
  const root=await project();
  const content="# Project instructions\nKeep my instructions intact.";
  await writeFile(join(root,"AGENTS.md"),content);
  const {runner}=recorder(result("thr"));
  await new NativeSession({...defaultNativeSessionConfig(root),initialPrompt:"Check project"},runner).run();
  assert.equal(await readFile(join(root,"AGENTS.md"),"utf8"),content);
});


test("queued first message and continuation use the same native session path", async () => {
  const root = await project();
  const { calls, runner } = recorder(result("thread"));
  const session = new NativeSession(defaultNativeSessionConfig(root), runner);
  await requestSteer(root, "First user message");
  assert.equal(await session.run(), 0);
  assert.equal(calls[0]?.prompt, "First user message");
  assert.equal(calls[0]?.threadId, null);
  assert.deepEqual(await readPendingControls(root), []);
  await requestSteer(root, "Continue the native thread");
  assert.equal(await session.run(), 0);
  assert.equal(calls[1]?.prompt, "Continue the native thread");
  assert.equal(calls[1]?.threadId, "thread");
  assert.equal(calls.length, 2);
  assert.deepEqual(await readPendingControls(root), []);
});


test("a persisted interrupt from an older frontend is never replayed as a user prompt", async () => {
  const root = await project();
  const dir = controlPendingDir(root);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "old-stop.json"), JSON.stringify({
    id: "old-stop", action: "interrupt", status: "pending",
    message: "obsolete injected prompt", createdAt: "2026-04-30T00:00:00.000Z"
  }));
  const { calls, runner } = recorder(result("native-thread"));
  await requestSteer(root, "actual user message");
  assert.equal(await new NativeSession(defaultNativeSessionConfig(root), runner).run(), 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.prompt, "actual user message");
  assert.deepEqual(await readPendingControls(root), []);
});


test("real session records do not duplicate App Server diagnostic fields", async () => {
  const root = await project();
  const { runner } = recorder(result("native-thread"));
  await new NativeSession({...defaultNativeSessionConfig(root), initialPrompt: "Check code"}, runner).run();
  const stored = JSON.parse(await readFile(join(root, ".supercodex", "runtime", "session.json"), "utf8"));
  assert.equal(stored.thread_id, "native-thread");
  assert.equal(stored.lastEventLog, "events");
  assert.equal(stored.lastStderrLog, "stderr");
  for (const key of ["lastReturnCode", "lastPromptLog", "lastCommand"]) assert.equal(stored[key], undefined);
});

test("dry-run retains diagnostics without creating an App Server runtime record", async () => {
  const root = await project();
  await new NativeSession({...defaultNativeSessionConfig(root), initialPrompt: "Inspect", dryRun: true}).run();
  const stored = JSON.parse(await readFile(join(root, ".supercodex", "runtime", "session.json"), "utf8"));
  assert.equal(stored.dryRun, true);
  assert.equal(stored.lastReturnCode, 0);
  assert.match(stored.lastCommand, /app-server/);
  assert.equal(await readFile(stored.lastPromptLog, "utf8"), "Inspect");
  await assert.rejects(readFile(join(root, ".supercodex", "runtime", "runtime.json"), "utf8"), {code: "ENOENT"});
});


test("session completion preserves metadata only for the same native thread", async () => {
  const root = await project();
  const metadata = { thread_id: "old", title: "Old title", preview: "Old preview", nativeSessionPath: "old-history", goal_objective: "Old goal" };
  await saveSessionRecord(root, metadata);
  const same = recorder(result("old"));
  await new NativeSession({...defaultNativeSessionConfig(root),initialPrompt:"Continue"}, same.runner).run();
  const file = join(root, ".supercodex", "runtime", "session.json");
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.title, metadata.title);
  assert.equal(saved.preview, metadata.preview);
  assert.equal(saved.nativeSessionPath, metadata.nativeSessionPath);
  assert.equal(saved.goal_objective, metadata.goal_objective);
  const fresh = recorder(result("new"));
  await new NativeSession({...defaultNativeSessionConfig(root),initialPrompt:"/clarify New request"}, fresh.runner).run();
  const replaced = JSON.parse(await readFile(file, "utf8"));
  assert.equal(replaced.thread_id, "new");
  for (const key of ["title","preview","nativeSessionPath","goal_objective"]) assert.equal(replaced[key], undefined);
});


test("goal selection uses the submitted native command rather than a separate mode flag", async () => {
  const root=await project();
  await saveSessionRecord(root,{thread_id:"existing",goal_objective:"Build all"});
  const same=recorder(result("existing"));
  await new NativeSession({...defaultNativeSessionConfig(root),initialPrompt:"/goal Build all"},same.runner).run();
  assert.equal(same.calls[0]?.threadId,"existing");
  assert.equal(same.calls[0]?.prompt,"/goal Build all");
  const next=recorder(result("fresh"));
  await new NativeSession({...defaultNativeSessionConfig(root),initialPrompt:"/goal New goal"},next.runner).run();
  assert.equal(next.calls[0]?.threadId,null);
  assert.equal(next.calls[0]?.prompt,"/goal New goal");
});

test("queued input cannot inherit a stale explicit goal-mode flag", async () => {
  const root=await project();
  await saveSessionRecord(root,{thread_id:"existing",goal_objective:"Original"});
  await requestSteer(root,"Explain the current work");
  const {calls,runner}=recorder(result("existing"));
  await new NativeSession({...defaultNativeSessionConfig(root),initialPrompt:"/goal Unsubmitted"},runner).run();
  assert.equal(calls[0]?.threadId,"existing");
  assert.equal(calls[0]?.prompt,"Explain the current work");
  const saved=JSON.parse(await readFile(join(root,".supercodex","runtime","session.json"),"utf8"));
  assert.equal(saved.goal_objective,"Original");
});


test("normal completion records diagnostics without duplicating the result in progress.log",async()=>{
  const root=await project();
  const {runner}=recorder(result("thread"));
  await new NativeSession({...defaultNativeSessionConfig(root),initialPrompt:"Inspect"},runner).run();
  const saved=JSON.parse(await readFile(join(root,".supercodex","runtime","session.json"),"utf8"));
  assert.equal(saved.lastClassification,"success");
  await assert.rejects(readFile(join(root,".supercodex","logs","supercodex","progress.jsonl"),"utf8"),{code:"ENOENT"});
});


test("closing a completed owned run retires only its unused close request",async()=>{
  const root=await project();
  const message=await requestSteer(root,"Keep this pending message","run");
  await closeOwnedSession(root,"run",Promise.resolve(0));
  const remaining=await readPendingControls(root,"run");
  assert.deepEqual(remaining.map(item=>item.id),[message.id]);
});

test("terminal frontends share startup defaults without changing native options",async()=>{
  const root=await project();
  const authManager=new CodexAuthManager({codexHome:join(root,"codex"),root:join(root,"auth")});
  const input={project:root,runId:"run",goal:"  Build  ",authManager,appServerOptions:{...defaultAppServerOptions,model:"native-model",sandbox:"read-only" as const}};
  const line=terminalSessionConfig(input),tui=terminalSessionConfig(input,true);
  assert.equal(line.initialPrompt,"/goal Build");
  assert.equal(line.appServerOptions.model,"native-model");
  assert.equal(line.appServerOptions.sandbox,"read-only");
  assert.equal(line.appServerOptions.streamConsole,false);
  assert.equal(line.sessionConsole,false);
  assert.equal(line.keepAlive,false);
  assert.deepEqual(tui,{...line,keepAlive:true});
  assert.equal(input.appServerOptions.streamConsole,true);
});


test("queued account selection shares the session lease and dry-run leaves credentials untouched",async()=>{
  const root=await project();
  const manager=new CodexAuthManager({codexHome:join(root,"codex"),root:join(root,"accounts")});
  await mkdir(manager.codexHome,{recursive:true});
  const a=JSON.stringify({OPENAI_API_KEY:"fixture-a"}),b=JSON.stringify({OPENAI_API_KEY:"fixture-b"});
  await writeFile(manager.codexAuthPath(),a);await manager.captureCurrent("a");
  await writeFile(manager.codexAuthPath(),b);await manager.captureCurrent("b");
  await patchSessionSettings(root,{pendingAuthName:"a"});
  const config=defaultNativeSessionConfig(root,{initialPrompt:"Inspect",authManager:manager});
  await new NativeSession({...config,dryRun:true}).run();
  assert.equal(await readFile(manager.codexAuthPath(),"utf8"),b);
  assert.equal((await readSessionSettings(root)).pendingAuthName,"a");
  const release=await manager.acquireRoutingLease();
  try{
    const {runner}=recorder(result("native"));
    await assert.rejects(new NativeSession(config,runner).run(),/holds the shared Codex account lease/);
    assert.equal((await readSessionSettings(root)).pendingAuthName,"a");
  }finally{await release();}
  const runner:Runner={async run(){
    assert.equal(await readFile(manager.codexAuthPath(),"utf8"),a);
    await assert.rejects(manager.acquireRoutingLease(),/holds the shared Codex account lease/);
    return result("native");
  }};
  assert.equal(await new NativeSession(config,runner).run(),0);
  assert.equal((await readSessionSettings(root)).pendingAuthName,null);
  const later=await manager.acquireRoutingLease();await later();
});

test("explicit goal thread selection follows the latest native observation",async()=>{
  const root=await project();
  await saveSessionRecord(root,{thread_id:"native",goal_objective:"Old goal"});
  await saveNativeSessionInfo(root,undefined,{threadId:"native",agents:[],goal:{objective:"Current goal",status:"paused"}});
  const {runner,calls}=recorder(result("native"));
  await new NativeSession(defaultNativeSessionConfig(root,{initialPrompt:"/goal Current goal"}),runner).run();
  assert.equal(calls[0]?.threadId,"native");
  await saveNativeSessionInfo(root,undefined,{threadId:"native",agents:[],goal:null});
  await new NativeSession(defaultNativeSessionConfig(root,{initialPrompt:"/goal Current goal"}),runner).run();
  assert.equal(calls[1]?.threadId,null);
});
