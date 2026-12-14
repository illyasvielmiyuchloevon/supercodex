import assert from "node:assert/strict";
import test from "node:test";
import {mkdtemp,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {advanceQuestion,questionStep,questionView,retainQuestionDrafts} from "../src/native-question-flow.js";
import {recentNativeEvents,redactNativeValue} from "../src/native-events.js";
import type {InteractionRecord} from "../src/interactions.js";
const record:InteractionRecord={id:"r",requestId:1,method:"item/tool/requestUserInput",status:"pending",title:"questions",summary:"",choices:[],params:{questions:[
  {id:"language",question:"Language?",header:"Language",isOther:false,isSecret:false,options:[{label:"Rust"},{label:"C++"}]},
  {id:"scope",question:"Scope?",isOther:true,isSecret:false,options:[{label:"CLI"}]},
]},createdAt:"",respondedAt:null,handledAt:null};
test("native question wizard presents one question at a time and retains all answers",()=>{
 let draft={answers:{}};
 assert.equal(questionView(record,draft).title,"Codex question 1/2 · Language");
 assert.throws(()=>advanceQuestion(record,draft,"Python"),/Choose/);
 draft=advanceQuestion(record,draft,"option-1",true);
 assert.equal(questionStep(record,draft).question?.id,"scope");
 draft=advanceQuestion(record,draft,"other",true);
 assert.equal(questionView(record,draft).choices.length,0);
 draft=advanceQuestion(record,draft,"Desktop");
 assert.equal(questionStep(record,draft).question,undefined);
 assert.deepEqual(draft.answers,{language:["C++"],scope:["Desktop"]});
});
test("event inspector preserves method and structured parameters and redacts credentials",async()=>{
 const root=await mkdtemp(join(tmpdir(),"native-events-"));
 const path=join(root,"events.jsonl");
 await writeFile(path,[{method:"thread/goal/updated",params:{goal:{status:"active",tokensUsed:42}}},{method:"account/updated",params:{accessToken:"secret"}}].map(x=>JSON.stringify(x)).join("\n")+"\n");
 assert.deepEqual(await recentNativeEvents(path,"thread/goal"),[{method:"thread/goal/updated",params:{goal:{status:"active",tokensUsed:42}}}]);
 assert.deepEqual(redactNativeValue({refresh_token:"x",tokensUsed:42}),{refresh_token:"[redacted]",tokensUsed:42});
});

test("partial answers are retained only for still-pending native questions",()=>{
  const request=(id:string,method="item/tool/requestUserInput"):InteractionRecord=>({id,method} as InteractionRecord);
  const drafts={first:{answers:{q:["first"]}},second:{answers:{q:["second"]},freeform:true},approval:{answers:{q:["wrong kind"]}}};
  const retained=retainQuestionDrafts(drafts,[request("second"),request("approval","item/commandExecution/requestApproval")]);
  assert.deepEqual(retained,{second:drafts.second});
  assert.equal(retainQuestionDrafts(retained,[request("second")]),retained);
  assert.deepEqual(retainQuestionDrafts(retained,[]),{});
  assert.deepEqual(retainQuestionDrafts({},[request("first")]),{});
});
