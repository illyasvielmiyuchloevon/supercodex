import assert from "node:assert/strict";
import test from "node:test";
import {mkdir,mkdtemp,readFile,stat,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {AppServerClient,AppServerRunner,defaultAppServerOptions,queryNativeModelCatalog} from "../src/app-server.js";
import {requestCloseSession,requestNativeRpc,requestSteer} from "../src/control.js";
import {readPendingInteractions,answerInteraction} from "../src/interactions.js";
import {readNativeRpcResults} from "../src/native-rpc.js";
import {loadRuntimeRecord} from "../src/workspace.js";
import {credentialIdentity} from "../src/auth.js";
async function until<T>(read:()=>Promise<T|undefined>,timeout=12_000):Promise<T>{
  const start=Date.now();
  while(Date.now()-start<timeout){const value=await read();if(value!==undefined)return value;await new Promise(r=>setTimeout(r,100));}
  throw Error("Timed out waiting for mock native server");
}
test("real stdio host: native goal, two continuation turns, question response, idle RPC and follow-up share one process",{timeout:30_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"native-stdio-integration-"));
  const fixture=fileURLToPath(new URL("./fixtures/native-app-server.js",import.meta.url));
  const runner=new AppServerRunner({...defaultAppServerOptions,codexBin:process.execPath,codexArgsPrefix:[fixture],streamConsole:false,startupTimeoutSeconds:5,idleTimeoutSeconds:10},null);
  const running=runner.run({project:root,prompt:"/goal Build fixture",keepAlive:true});
  try{
    const pending=await until(async()=> (await readPendingInteractions(root))[0]);
    assert.equal(pending.method,"item/tool/requestUserInput");
    await answerInteraction(root,JSON.stringify({lang:"Rust",scope:"CLI"}),pending.id);
    await until(async()=>{const runtime=await loadRuntimeRecord(root);return runtime.status==="connected"?runtime:undefined;});
    const first=await requestNativeRpc(root,"test/ping",undefined);
    const one=await until(async()=>(await readNativeRpcResults(root)).find(r=>r.id===first.id));
    assert.equal((one.result as Record<string,unknown>).turnCount,2);
    await requestSteer(root,"follow up");
    // A connected snapshot can still describe the previous turn. Wait for the
    // actual third completion notification before issuing the next idle RPC.
    await until(async()=>{
      const runtime=await loadRuntimeRecord(root);
      if(runtime.status!=="connected"||runtime.goal_status!=="complete"||typeof runtime.eventLogPath!=="string")return undefined;
      const log=await readFile(runtime.eventLogPath,"utf8").catch(()=>"");
      const done=log.split(/\r?\n/).some(line=>{try{const event=JSON.parse(line);return event.method==="turn/completed"&&event.params?.turn?.id==="turn-3";}catch{return false;}});
      return done?runtime:undefined;
    });
    const second=await requestNativeRpc(root,"test/ping",undefined);
    const two=await until(async()=>{const r=(await readNativeRpcResults(root)).find(r=>r.id===second.id);return (r?.result as Record<string,unknown>|undefined)?.turnCount===3?r:undefined;});
    assert.equal((two.result as Record<string,unknown>).pid,(one.result as Record<string,unknown>).pid);
  }finally{await requestCloseSession(root);const result=await running;assert.equal(result.returnCode,0);assert.equal(result.threadId,"native-test-thread");}
});
test("credential identity is stable across token refresh and scoped to user and account",()=>{
  const sample=(user:string,account:string,extra:string)=>Buffer.from(JSON.stringify({tokens:{account_id:account,id_token:"x."+Buffer.from(JSON.stringify({sub:user,extra})).toString("base64url")+".x",access_token:extra}}));
  assert.equal(credentialIdentity(sample("user","a","old")),credentialIdentity(sample("user","a","new")));
  assert.notEqual(credentialIdentity(sample("user","a","old")),credentialIdentity(sample("other","a","old")));
  assert.notEqual(credentialIdentity(sample("user","a","old")),credentialIdentity(sample("user","b","old")));
});


test("home model discovery uses metadata RPC only: no thread, goal or turn",{timeout:20_000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"native-catalog-only-"));
  try{
    const trace=join(root,"methods.txt");
    const fixture=fileURLToPath(new URL("./fixtures/native-app-server.js",import.meta.url));
    const models=await queryNativeModelCatalog(root,{...defaultAppServerOptions,codexBin:process.execPath,codexArgsPrefix:[fixture,"--catalog-only",trace],startupTimeoutSeconds:5,streamConsole:false},null);
    assert.equal(models[0]?.model,"mock");
    assert.deepEqual((await readFile(trace,"utf8")).trim().split(/\r?\n/),["initialize","initialized","model/list"]);
    await assert.rejects(stat(join(root,".supercodex","runtime")));
  }finally{await rm(root,{recursive:true,force:true});}
});


test("cancel a stalled metadata-only process before opening a native session",{timeout:20000},async()=>{
  const root=await mkdtemp(join(tmpdir(),"native-catalog-abort-"));
  const controller=new AbortController();
  try{
    const trace=join(root,"methods.txt");
    const fixture=fileURLToPath(new URL("./fixtures/native-app-server.js",import.meta.url));
    const result=queryNativeModelCatalog(root,{...defaultAppServerOptions,codexBin:process.execPath,codexArgsPrefix:[fixture,"--catalog-only",trace,"--catalog-stall"],startupTimeoutSeconds:5,streamConsole:false},null,controller.signal);
    const rejected=assert.rejects(result);
    await until(async()=>{const methods=await readFile(trace,"utf8").catch(()=>"");return methods.includes("model/list")?methods:undefined;});
    controller.abort();await rejected;
    assert.deepEqual((await readFile(trace,"utf8")).trim().split(/\r?\n/),["initialize","initialized","model/list"]);
    await assert.rejects(stat(join(root,".supercodex","runtime")));
  }finally{controller.abort();await rm(root,{recursive:true,force:true});}
});


test("client drains final replies and ordered stderr after process exit and shares shutdown", {timeout:20_000}, async()=>{
  const root=await mkdtemp(join(tmpdir(),"native-final-response-"));
  const fixture=fileURLToPath(new URL("./fixtures/native-app-server.js",import.meta.url));
  const events=join(root,"events.jsonl"),stderr=join(root,"stderr.log");
  const client=new AppServerClient({...defaultAppServerOptions,codexBin:process.execPath,codexArgsPrefix:[fixture],streamConsole:false},root,stderr,events);
  try {
    await client.start();
    const result=await client.request("test/exit-reply",undefined,5000);
    assert.deepEqual(result,{finished:true});
    const a=client.stop(),b=client.stop();
    assert.equal(a,b);
    await Promise.all([a,b]);
    assert.equal(client.hasExited(),true);
    assert.match(await readFile(events,"utf8"),/"test\/final"/);
    assert.equal((await readFile(stderr,"utf8")).trim().replace(/\r\n/g,"\n"),"final stderr one\nfinal stderr two");
  } finally {await client.stop();await rm(root,{recursive:true,force:true});}
});

test("a diagnostic write failure does not drop a native protocol reply", {timeout:20_000}, async()=>{
  const root=await mkdtemp(join(tmpdir(),"native-event-log-failure-"));
  const fixture=fileURLToPath(new URL("./fixtures/native-app-server.js",import.meta.url));
  const events=join(root,"events.jsonl");
  await mkdir(events);
  const client=new AppServerClient({...defaultAppServerOptions,codexBin:process.execPath,codexArgsPrefix:[fixture],streamConsole:false,startupTimeoutSeconds:5},root,join(root,"stderr.log"),events);
  try {
    await client.start();
    const result=await client.request("test/ping",undefined,5000);
    assert.equal(result.turnCount,0);
  } finally {await client.stop();await rm(root,{recursive:true,force:true});}
});
