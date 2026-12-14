import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { requestCloseSession, requestSteer } from "../src/control.js";
import { captureInteractionRequest, chooseInteraction, readInteractionResponses } from "../src/interactions.js";
import { writeFile } from "node:fs/promises";
import { AppServerRunner, GoalTurnJournal, defaultAppServerOptions } from "../src/app-server.js";
import { patchSessionSettings } from "../src/settings.js";
import { loadNativeSessionState, saveRuntimeRecord } from "../src/workspace.js";
test("idle native session accepts subsequent messages and closes explicitly",async()=>{
  const project=await mkdtemp(join(tmpdir(),"native-idle-"));
  const runner=new AppServerRunner(defaultAppServerOptions,null) as unknown as {
    waitForIdleAction(input:Record<string,unknown>):Promise<Record<string,unknown>>;
  };
  const input={client:{hasExited:()=>false},project,threadId:"t",journal:new GoalTurnJournal(),seen:new Set(),liveRequests:new Map(),rpcTasks:new Set()};
  await requestSteer(project,"next user turn");
  assert.deepEqual(await runner.waitForIdleAction(input),{kind:"message",text:"next user turn"});
  await requestCloseSession(project);
  assert.deepEqual(await runner.waitForIdleAction(input),{kind:"close"});
});
test("idle native session uses queued manual account switch at turn boundary",async()=>{
  const project=await mkdtemp(join(tmpdir(),"native-idle-"));
  await patchSessionSettings(project,{pendingAuthName:"b"});
  const runner=new AppServerRunner(defaultAppServerOptions,null) as unknown as {waitForIdleAction(input:Record<string,unknown>):Promise<Record<string,unknown>>};
  assert.deepEqual(await runner.waitForIdleAction({client:{hasExited:()=>false},project,threadId:"t",journal:new GoalTurnJournal(),seen:new Set(),liveRequests:new Map(),rpcTasks:new Set()}),{kind:"auth",name:"b"});
});
test("connected runtime retains its native thread ID",async()=>{
  const project=await mkdtemp(join(tmpdir(),"native-idle-"));
  await saveRuntimeRecord(project,{status:"connected",thread_id:"thread-1"});
  assert.equal((await loadNativeSessionState(project)).session.thread_id,"thread-1");
});


test("only the live connection's native request ID can receive an approval response",async()=>{
  const project=await mkdtemp(join(tmpdir(),"native-response-id-"));
  await saveRuntimeRecord(project,{status:"running"});
  const record=await captureInteractionRequest(project,{id:42,method:"item/commandExecution/requestApproval",params:{command:"npm test",availableDecisions:["accept","decline"]}});
  await chooseInteraction(project,record.id,"decline");
  const [response]=await readInteractionResponses(project);
  assert.ok(response);
  const runner=new AppServerRunner({...defaultAppServerOptions,streamConsole:false}) as unknown as {
    respondToInteractions(client:unknown,project:string,runId:undefined,requests:Map<string,string|number>):Promise<void>;
  };
  const sent:unknown[]=[];
  const client={respond(id:unknown,result:unknown){sent.push([id,result]);}};
  const requests=new Map<string,string|number>([[record.id,42]]);
  await writeFile(response.path,JSON.stringify({...response,requestId:43}));
  await runner.respondToInteractions(client,project,undefined,requests);
  assert.deepEqual(sent,[]);
  assert.equal(requests.get(record.id),42);
  await writeFile(response.path,JSON.stringify(response));
  await runner.respondToInteractions(client,project,undefined,requests);
  await runner.respondToInteractions(client,project,undefined,requests);
  assert.deepEqual(sent,[[42,{decision:"decline"}]]);
  assert.equal(requests.size,0);
  assert.deepEqual(await readInteractionResponses(project),[]);
});
