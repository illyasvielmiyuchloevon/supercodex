import assert from "node:assert/strict";
import test from "node:test";
import {mkdir,mkdtemp,readFile,rm,writeFile,readdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {CodexAuthManager} from "../src/auth.js";
import {defaultAppServerOptions} from "../src/app-server.js";
import {catalogScope,readCatalogCache,writeCatalogCache,WorkspaceModelCatalog} from "../src/model-catalog.js";
import {normalizeNativeModels,type NativeModel} from "../src/native-models.js";
import {modelPreference,effortPreference} from "../src/model-preferences.js";
const model:NativeModel={id:"official",model:"native-id",displayName:"Native",description:"Catalog sample",isDefault:true,defaultReasoningEffort:"high",efforts:[{id:"high",description:"High"},{id:"persistent",description:"Persistent"}]};
async function fixture(){
  const project=await mkdtemp(join(tmpdir(),"catalog-unit-"));
  const manager=new CodexAuthManager({root:join(project,"auth"),codexHome:join(project,"codex")});
  await mkdir(manager.codexHome,{recursive:true});
  const setAuth=(key:string)=>writeFile(manager.codexAuthPath(),JSON.stringify({OPENAI_API_KEY:key}));
  const scope=()=>catalogScope(project,defaultAppServerOptions,manager,{});
  return {project,manager,setAuth,scope};
}
test("cache scope follows actual credential identity and configuration, never stores raw secrets",async()=>{
  const f=await fixture();
  try{
    assert.equal((await f.scope()).persistent,false);
    await f.setAuth("synthetic-A");
    const a=await f.scope();assert.equal(a.persistent,true);
    await writeCatalogCache(f.project,a,[model]);
    const stored=await readFile(join(f.project,".supercodex","catalog-v1",a.key+".json"),"utf8");
    assert.ok(!stored.includes("synthetic-A"));assert.ok(!stored.includes(f.manager.codexHome));
    await f.setAuth("synthetic-B");const b=await f.scope();assert.notEqual(a.key,b.key);assert.equal(await readCatalogCache(f.project,b),null);
    await f.setAuth("synthetic-A");assert.equal((await f.scope()).key,a.key);
    await writeFile(f.manager.codexConfigPath(),'model_provider = "example"');
    assert.notEqual((await f.scope()).key,a.key);
    await rm(f.manager.codexAuthPath());const unknown=await f.scope();assert.equal(unknown.persistent,false);
    await writeCatalogCache(f.project,unknown,[model]);assert.equal(await readCatalogCache(f.project,unknown),null);
    assert.equal((await readdir(join(f.project,".supercodex","catalog-v1"))).length,1);
  }finally{await rm(f.project,{recursive:true,force:true});}
});
test("controller hydrates locally, refresh failure keeps previous catalog, scope change isolates it",async()=>{
  const f=await fixture();
  try{
    await f.setAuth("fixture-A");const a=await f.scope();await writeCatalogCache(f.project,a,[model]);
    let queries=0;let failing=true;
    const controller=new WorkspaceModelCatalog(f.project,f.scope,async()=>{queries++;if(failing)throw Error("offline");return [{...model,model:"new-id"}];},()=>{});
    await controller.syncScope();assert.equal(controller.snapshot().source,"cached");assert.equal(queries,0);
    await controller.refresh();assert.equal(queries,0);
    await controller.refresh(true);assert.equal(queries,1);assert.equal(controller.snapshot().models[0]?.model,"native-id");assert.equal(controller.snapshot().failed,true);
    failing=false;await controller.refresh(true);assert.equal(controller.snapshot().source,"native");assert.equal(controller.snapshot().models[0]?.model,"new-id");
    await f.setAuth("fixture-B");await controller.syncScope();assert.equal(controller.snapshot().source,"none");assert.equal(controller.snapshot().models.length,0);
    assert.equal((await readCatalogCache(f.project,a))?.models[0]?.model,"new-id");
    controller.close();
  }finally{await rm(f.project,{recursive:true,force:true});}
});
test("execution suspension cancels discovery and prevents a concurrent retry",async()=>{
  const f=await fixture();
  try{
    await f.setAuth("fixture-A");
    let signal:AbortSignal|undefined;let started!:()=>void;
    const startedPromise=new Promise<void>(r=>started=r);
    const controller=new WorkspaceModelCatalog(f.project,f.scope,async s=>{signal=s;started();await new Promise<void>(r=>s.addEventListener("abort",()=>r(),{once:true}));return [model];},()=>{});
    const pending=controller.refresh(true);await startedPromise;
    await controller.suspend();await pending;assert.equal(signal?.aborted,true);assert.equal(controller.snapshot().models.length,0);
    await controller.refresh(true);assert.equal(controller.snapshot().refreshing,false);
    controller.resume();controller.close();
  }finally{await rm(f.project,{recursive:true,force:true});}
});
test("offline model and effort preferences remain editable but unverified",()=>{
  assert.deepEqual(modelPreference("custom",[],"none",null),{patch:{model:"custom"},unverified:true,adjustedEffort:false});
  assert.deepEqual(modelPreference("official",[model],"cached","low").patch,{model:"native-id",reasoningEffort:"high",nonPersistentEffort:null});
  assert.equal(modelPreference("official",[model],"native","high").unverified,false);
  assert.equal(modelPreference("--default",[],"none",null).patch.model,null);
  assert.equal(effortPreference("xhigh",model,"cached",{},"high").unverified,true);
  assert.throws(()=>effortPreference("xhigh",model,"native",{},"high"),/does not advertise/);
  assert.equal(effortPreference("persistent",model,"native",{reasoningEffort:"high"},"high").patch.nonPersistentEffort,"high");
  assert.equal(effortPreference("--default",undefined,"none",{},"high").patch.reasoningEffort,null);
  assert.equal(normalizeNativeModels([{...model,secret:"not stored"}])[0]?.model,"native-id");
  assert.ok(!JSON.stringify(normalizeNativeModels([{...model,secret:"not stored"}])).includes("not stored"));
});
