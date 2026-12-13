import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { requestCloseSession, requestSteer } from "../src/control.js";
import { AppServerRunner, GoalTurnJournal, defaultAppServerOptions } from "../src/app-server.js";
import { patchSupervisorSettings } from "../src/settings.js";
import { loadSnapshotForRun, saveSupervisorRuntime } from "../src/workspace.js";
test("idle native session accepts subsequent messages and closes explicitly",async()=>{
  const project=await mkdtemp(join(tmpdir(),"native-idle-"));
  const runner=new AppServerRunner(defaultAppServerOptions,null) as unknown as {
    waitForIdleAction(input:Record<string,unknown>):Promise<Record<string,unknown>>;
  };
  const input={client:{hasExited:()=>false},project,threadId:"t",journal:new GoalTurnJournal(),seen:new Set(),liveRequests:new Set(),rpcTasks:new Set()};
  await requestSteer(project,"next user turn");
  assert.deepEqual(await runner.waitForIdleAction(input),{kind:"message",text:"next user turn"});
  await requestCloseSession(project);
  assert.deepEqual(await runner.waitForIdleAction(input),{kind:"close"});
});
test("idle native session uses queued manual account switch at turn boundary",async()=>{
  const project=await mkdtemp(join(tmpdir(),"native-idle-"));
  await patchSupervisorSettings(project,{pendingAuthName:"b"});
  const runner=new AppServerRunner(defaultAppServerOptions,null) as unknown as {waitForIdleAction(input:Record<string,unknown>):Promise<Record<string,unknown>>};
  assert.deepEqual(await runner.waitForIdleAction({client:{hasExited:()=>false},project,threadId:"t",journal:new GoalTurnJournal(),seen:new Set(),liveRequests:new Set(),rpcTasks:new Set()}),{kind:"auth",name:"b"});
});
test("connected runtime retains its native thread ID",async()=>{
  const project=await mkdtemp(join(tmpdir(),"native-idle-"));
  await saveSupervisorRuntime(project,{status:"connected",thread_id:"thread-1"});
  assert.equal((await loadSnapshotForRun(project)).supervisorSession.thread_id,"thread-1");
});
