import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {parseNativeRpc,validateNativeRpc,readNativeRpcResults,saveNativeRpcResult} from "../src/native-rpc.js";
import {clarificationPrompt} from "../src/clarification.js";

test("RPC preserves native method and arguments, including omitted params",()=>{
  assert.deepEqual(parseNativeRpc('thread/goal/get {"threadId":"$thread"}'),{method:"thread/goal/get",params:{threadId:"$thread"}});
  assert.deepEqual(parseNativeRpc("account/logout"),{method:"account/logout"});
  assert.throws(()=>parseNativeRpc("turn/start {}"),/dedicated/);
  assert.throws(()=>parseNativeRpc("model/list []"),/JSON object/);
});
test("RPC responses are isolated per run",async()=>{
  const root=await mkdtemp(join(tmpdir(),"supercodex-rpc-"));
  await saveNativeRpcResult(root,"a",{id:"one",method:"model/list",result:{data:[]}});
  assert.equal((await readNativeRpcResults(root,"a")).length,1);
  assert.deepEqual(await readNativeRpcResults(root,"b"),[]);
});
test("clarification is bounded and does not authorize execution",()=>{
  const prompt=clarificationPrompt("Build a game");
  assert.match(prompt,/at most 10/);
  assert.match(prompt,/without implementing/);
  assert.match(prompt,/Do not start implementation or a native goal automatically/);
  assert.match(prompt,/Build a game/);
});


test("structured RPC validation preserves native arguments and rejects lifecycle requests",()=>{
  const params={threadId:"$thread",nested:{text:"line\n二",flag:false,optional:null},items:[1,2]};
  const validated=validateNativeRpc("thread/read",params);
  assert.equal(validated.params,params);
  assert.deepEqual(validated,parseNativeRpc("thread/read "+JSON.stringify(params)));
  assert.deepEqual(validateNativeRpc("model/list"),{method:"model/list"});
  assert.throws(()=>validateNativeRpc("turn/start",{}),/dedicated/);
  assert.throws(()=>validateNativeRpc("model/list",[]),/JSON object/);
  assert.throws(()=>validateNativeRpc("model/list",null),/JSON object/);
  assert.throws(()=>validateNativeRpc("model/list {}"),/Usage/);
});
