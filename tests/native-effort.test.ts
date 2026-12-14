import assert from "node:assert/strict";
import test from "node:test";
import { parseReasoningEffort, persistentEffortPatch } from "../src/settings.js";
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
