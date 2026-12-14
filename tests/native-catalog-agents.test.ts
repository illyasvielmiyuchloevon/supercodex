import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeModels, loadNativeModels, findNativeModel } from "../src/native-models.js";
import { nativeSlashCall } from "../src/native-commands.js";
import { NativeSessionProjection, readNativeSessionInfo, saveNativeSessionInfo } from "../src/native-session-info.js";
test("model catalog exposes server-provided reasoning capabilities and pagination",async()=>{
 const sample={id:"new-model",model:"model-id",displayName:"Native model",hidden:false,isDefault:true,defaultReasoningEffort:"high",supportedReasoningEfforts:[{reasoningEffort:"persistent",description:"Long running"}]};
 const calls:unknown[]=[];
 const models=await loadNativeModels({async request(_method,params){calls.push(params);return calls.length===1?{data:[sample],nextCursor:"more"}:{data:[{...sample,id:"hidden",hidden:true}],nextCursor:null};}});
 assert.equal(models.length,1);assert.equal(findNativeModel(models)?.efforts[0]?.id,"persistent");
 assert.deepEqual(calls,[{includeHidden:false},{includeHidden:false,cursor:"more"}]);
 assert.deepEqual(decodeModels({data:[{}]}),[]);
});
test("native slash commands use actual protocol methods, not slash text",()=>{
 assert.deepEqual(nativeSlashCall("compact","","/project"),{method:"thread/compact/start",params:{threadId:"$thread"}});
 assert.deepEqual(nativeSlashCall("review","","/project"),{method:"review/start",params:{threadId:"$thread",delivery:"inline",target:{type:"uncommittedChanges"}}});
 assert.equal(nativeSlashCall("mcp","","/project")?.method,"mcpServerStatus/list");
 assert.equal(nativeSlashCall("goal","status","/project")?.method,"thread/goal/get");
 assert.equal(nativeSlashCall("unmapped","","/project"),null);
});
test("agent projection scopes native child state to the current thread tree",()=>{
 const state=new NativeSessionProjection();state.setRoot("root");
 state.consume({method:"thread/started",params:{thread:{id:"child",parentThreadId:"root",agentNickname:"Explorer",status:{type:"active"}}}});
 state.consume({method:"thread/started",params:{thread:{id:"unrelated",parentThreadId:"other",status:{type:"idle"}}}});
 state.consume({method:"item/completed",params:{threadId:"root",item:{type:"collabAgentToolCall",senderThreadId:"root",receiverThreadIds:["child"],agentsStates:{child:{status:"completed",message:"done"}}}}});
 assert.equal(state.snapshot().agents.length,1);assert.equal(state.snapshot().agents[0]?.status,"completed");
 state.consume({method:"thread/goal/updated",params:{threadId:"root",goal:{status:"active"}}});
 assert.equal(state.snapshot().goal?.status,"active");
});


test("native projections belong to one native thread and never inherit another thread's goal",async()=>{
 const project=await mkdtemp(join(tmpdir(),"supercodex-projection-"));
 const projection=new NativeSessionProjection();
 assert.equal(projection.consume({method:"thread/goal/updated",params:{goal:{objective:"unscoped"}}}),false);
 projection.setRoot("thread-a");
 projection.consume({method:"thread/goal/updated",params:{threadId:"thread-a",goal:{objective:"A",status:"active"}}});
 projection.consume({method:"turn/plan/updated",params:{threadId:"thread-a",plan:[{step:"A"}]}});
 await saveNativeSessionInfo(project,"run",projection.snapshot());
 assert.equal((await readNativeSessionInfo(project,"run","thread-a")).goal?.objective,"A");
 assert.deepEqual(await readNativeSessionInfo(project,"run","thread-b"),{threadId:null,agents:[]});
 projection.setRoot("thread-b");
 assert.equal(projection.snapshot().goal,undefined);
 assert.equal(projection.snapshot().plan,undefined);
 const dir=join(project,".supercodex","runtime");
 await mkdir(dir,{recursive:true});
 const old={agents:[],goal:{objective:"old unscoped"}};
 const file=join(dir,"native-session-info.json");
 await writeFile(file,JSON.stringify(old));
 assert.deepEqual(await readNativeSessionInfo(project,undefined,"thread-a"),{threadId:null,agents:[]});
 assert.deepEqual(JSON.parse(await readFile(file,"utf8")),old);
});


test("native session projection discards malformed cached rows",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-invalid-projection-"));
  const agent={id:"a",parent:"root",name:"Explorer",role:null,model:null,effort:null,status:"active"};
  const dir=join(project,".supercodex","runtime");
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,"native-session-info.json"),JSON.stringify({threadId:"root",agents:[null,{},agent],plan:[null,"old", {step:"Native step"}]}));
  const info=await readNativeSessionInfo(project,undefined,"root");
  assert.deepEqual(info.agents,[agent]);
  assert.deepEqual(info.plan,[{step:"Native step"}]);
});
