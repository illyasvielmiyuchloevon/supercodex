import assert from "node:assert/strict";
import test from "node:test";
import { accountAvailable, runWithAccountRouting, selectAccount, type AccountRoutingBackend } from "../src/account-router.js";
import type { CodexRunResult, NativeRunRequest } from "../src/types.js";

const initial: NativeRunRequest={prompt:"/goal build",threadId:null,resume:false,resumeOnly:false};
function result(classification:string,threadId="thread-1"): CodexRunResult {
  return {classification,returnCode:classification==="success"?0:1,threadId,command:[],durationSeconds:0,eventLogPath:"",promptPath:"",stderrPath:""};
}
function backendFixture(){
  const accounts=["a","b","c"];
  let active="a";
  const limited=new Set<string>();
  const backend: AccountRoutingBackend={
    listAccounts:async()=>accounts,routingActiveAccount:async()=>active,
    markUsageLimited:async account=>{limited.add(account);},
    eligibleAccounts:async()=>accounts.filter(account=>!limited.has(account)),
    activateRoutedAccount:async account=>{active=account;},
  };
  return {backend,limited};
}
test("routes only on a reported usage limit and reconnects the original native thread",async()=>{
  const {backend,limited}=backendFixture();
  const attempts: NativeRunRequest[]=[];
  const routes:string[]=[];
  const final=await runWithAccountRouting(backend,initial,async attempt=>{
    attempts.push(attempt);
    return result(attempts.length===1?"usage_limit":"success");
  },async()=>true,async(from,to)=>{routes.push(from+"->"+to);});
  assert.equal(final.returnCode,0);
  assert.deepEqual(routes,["a->b"]);
  assert.deepEqual([...limited],["a"]);
  assert.equal(attempts[1]?.threadId,"thread-1");
  assert.equal(attempts[1]?.prompt,"");
  assert.equal(attempts[1]?.reactivateGoal,"automatic");
});
test("exhausted pool stops after each authorized account is tried once",async()=>{
  const {backend}=backendFixture();
  let count=0;
  const final=await runWithAccountRouting(backend,initial,async()=>{count++;return result("usage_limit");},async()=>true,async()=>{});
  assert.equal(count,3);
  assert.equal(final.classification,"usage_limit");
});
test("unknown failures and disabled routing do not switch accounts",async()=>{
  for(const [classification,enabled] of [["network_transient",true],["usage_limit",false]] as const){
    const {backend}=backendFixture();
    let count=0;
    await runWithAccountRouting(backend,initial,async()=>{count++;return result(classification);},async()=>enabled,async()=>{throw Error("unexpected switch");});
    assert.equal(count,1);
  }
});
test("eligibility uses actual reset timestamp and skips visited accounts",()=>{
  assert.equal(accountAvailable({resetAt:123},124),true);
  assert.equal(accountAvailable({resetAt:123},122),false);
  assert.equal(accountAvailable({resetAt:null},999),false);
  assert.equal(selectAccount(["a","b","c"],["a","b","c"],"a",new Set(["b"])),"c");
});


test("routing never attributes a limit to an unverified credential alias",async()=>{
  const {backend,limited}=backendFixture();
  backend.routingActiveAccount=async()=>null;
  let runs=0;
  const final=await runWithAccountRouting(backend,initial,async()=>{runs++;return result("usage_limit");},async()=>true,async()=>{throw Error("unexpected routing");});
  assert.equal(runs,1);
  assert.equal(final.classification,"usage_limit");
  assert.equal(limited.size,0);
});
