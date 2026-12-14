import assert from "node:assert/strict";
import test from "node:test";
import { parseReasoningEffort, persistentEffortPatch } from "../src/settings.js";
import { readDisplaySetting } from "../src/model-preferences.js";
test("native reasoning effort supports persistent and new model-dependent IDs",()=>{
  for(const effort of ["none","minimal","low","medium","high","xhigh","max","persistent","future_mode"]) assert.equal(parseReasoningEffort(effort),effort);
  assert.throws(()=>parseReasoningEffort("bad effort"));
  const enabled=persistentEffortPatch({reasoningEffort:"high"},true);
  assert.deepEqual(enabled,{reasoningEffort:"persistent",nonPersistentEffort:"high"});
  assert.deepEqual(persistentEffortPatch(enabled,false),{reasoningEffort:"high",nonPersistentEffort:null});
});


test("leaving persistent mode without a saved effort inherits the native default", () => {
  assert.deepEqual(persistentEffortPatch({reasoningEffort:"persistent"},false),{reasoningEffort:null,nonPersistentEffort:null});
  assert.deepEqual(persistentEffortPatch({reasoningEffort:"persistent",nonPersistentEffort:null},false),{reasoningEffort:null,nonPersistentEffort:null});
});


test("shared display settings inherit native defaults and respect explicit next-turn overrides",()=>{
  const status={settings:{model:null,reasoningEffort:"high",sandbox:null,approvalPolicy:"never"},effectiveCodexConfig:{model:"native",reasoningEffort:"low",sandbox:"read-only",approvalPolicy:"on-request"},catalogDefault:"catalog",catalogDefaultEffort:"medium"};
  assert.equal(readDisplaySetting(status,"model"),"native");
  assert.equal(readDisplaySetting(status,"reasoningEffort"),"high");
  assert.equal(readDisplaySetting(status,"sandbox"),"read-only");
  assert.equal(readDisplaySetting(status,"approvalPolicy"),"never");
  assert.equal(readDisplaySetting({catalogDefault:"catalog"},"model"),"catalog");
  assert.equal(readDisplaySetting({settings:[],"effectiveCodexConfig":null},"sandbox"),null);
});
