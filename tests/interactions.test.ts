import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  answerInteraction,
  captureInteractionRequest,
  chooseInteraction,
  isInteractionRequest,
  handledInteractionsDir,
  markInteractionHandled,
  readInteractionResponses,
  readPendingInteractions,
} from "../src/interactions.js";
import { saveRuntimeRecord } from "../src/workspace.js";

test("captures command approval request and writes selected response", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-interaction-"));
  await saveRuntimeRecord(project,{status:"running"},"run-a");
  const request = {
    id: 42,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "item-1",
      command: "npm test",
      cwd: project,
      availableDecisions: ["accept", "acceptForSession", "decline"],
    },
  };

  assert.equal(isInteractionRequest(request), true);
  const record = await captureInteractionRequest(project, request, "run-a");
  assert.equal(record.title, "Command Approval");
  assert.equal(record.choices.map((choice) => choice.id).join(","), "accept,accept-session,decline");

  const response = await chooseInteraction(project, record.id, "accept-session", "run-a");
  assert.deepEqual(response.response, { decision: "acceptForSession" });

  const responses = await readInteractionResponses(project, "run-a");
  assert.equal(responses.length, 1);
  assert.equal(responses[0]!.requestId, 42);

  await markInteractionHandled(project, responses[0]!, "run-a");
  assert.equal((await readInteractionResponses(project, "run-a")).length, 0);
  assert.equal((await readPendingInteractions(project, "run-a")).length, 0);
});

test("answers request_user_input with freeform response", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-user-input-"));
  await saveRuntimeRecord(project,{status:"running"},"default");
  await captureInteractionRequest(
    project,
    {
      id: "request-1",
      method: "item/tool/requestUserInput",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "item-1",
        questions: [{ id: "direction", header: "Direction", question: "Choose direction", isOther: true, isSecret: false, options: null }],
      },
    },
    "default",
  );

  const response = await answerInteraction(project, "继续当前 Stage，但先补测试", null, "default");
  assert.deepEqual(response.response, {
    answers: {
      direction: {
        answers: ["继续当前 Stage，但先补测试"],
      },
    },
  });
});

test("multi-question input requires every ID and sends native response shape", async () => {
  const project=await mkdtemp(join(tmpdir(),"supercodex-multi-input-"));
  await saveRuntimeRecord(project,{status:"running"},"run-multi");
  const record=await captureInteractionRequest(project,{id:7,method:"item/tool/requestUserInput",params:{questions:[
    {id:"language",question:"Language?",isOther:false,options:[{label:"Rust"},{label:"TypeScript"}]},
    {id:"scope",question:"Scope?",isOther:true,options:null},
  ]}},"run-multi");
  assert.match(record.summary,/\[language\]/);
  assert.match(record.summary,/\[scope\]/);
  await assert.rejects(answerInteraction(project,'{"language":"Rust"}',record.id,"run-multi"),/scope/);
  await assert.rejects(chooseInteraction(project,record.id,"accept","run-multi"),/Invalid choice/);
  const response=await answerInteraction(project,'{"language":"Rust","scope":"CLI"}',record.id,"run-multi");
  assert.deepEqual(response.response,{answers:{language:{answers:["Rust"]},scope:{answers:["CLI"]}}});
});

test("wrong approval choice never falls back to accept", async () => {
  const project=await mkdtemp(join(tmpdir(),"supercodex-bad-choice-"));
  await saveRuntimeRecord(project,{status:"running"},"run");
  const record=await captureInteractionRequest(project,{id:8,method:"item/commandExecution/requestApproval",params:{command:"npm test",availableDecisions:["accept","decline"]}},"run");
  await assert.rejects(chooseInteraction(project,record.id,"invalid","run"),/Invalid choice/);
  assert.equal((await readInteractionResponses(project,"run")).length,0);
});


test("handling one native request preserves the other pending requests",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-approval-isolation-"));
  await saveRuntimeRecord(project,{status:"running"},"run");
  const request=(id:number)=>({id,method:"item/commandExecution/requestApproval",params:{command:"npm test",availableDecisions:["accept","decline"]}});
  const first=await captureInteractionRequest(project,request(1),"run");
  const second=await captureInteractionRequest(project,request(2),"run");
  await chooseInteraction(project,first.id,"decline","run");
  const [response]=await readInteractionResponses(project,"run");
  assert.equal(response?.id,first.id);
  await markInteractionHandled(project,response!,"run");
  assert.deepEqual((await readPendingInteractions(project,"run")).map(item=>item.id),[second.id]);
  assert.deepEqual(await readInteractionResponses(project,"run"),[]);
  const dir=handledInteractionsDir(project,"run");
  const files=await readdir(dir);
  assert.equal(files.length,1);
  const archived=JSON.parse(await readFile(join(dir,files[0]!),"utf8"));
  assert.equal(archived.id,first.id);
  assert.equal(archived.status,"handled");
});


test("malformed cached interactions are ignored rather than rendered as native choices",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-invalid-interaction-"));
  await saveRuntimeRecord(project,{status:"running"},"default");
  await captureInteractionRequest(project,{id:1,method:"item/commandExecution/requestApproval",params:{command:"npm test",availableDecisions:["decline"]}});
  const [record]=await readPendingInteractions(project);
  assert.ok(record);
  await writeFile(record.path,JSON.stringify({...record,choices:[null]}));
  assert.deepEqual(await readPendingInteractions(project),[]);
  await writeFile(record.path,JSON.stringify({...record,method:"unknown/approval"}));
  assert.deepEqual(await readPendingInteractions(project),[]);
  await writeFile(record.path,JSON.stringify(record));
  assert.equal((await readPendingInteractions(project)).length,1);
});

test("finished runs hide cached approvals and questions without rewriting historical files",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-finished-interactions-"));
  const approval={id:9,method:"item/commandExecution/requestApproval",params:{command:"old command",availableDecisions:["accept","decline"]}};
  const question={id:10,method:"item/tool/requestUserInput",params:{questions:[{id:"q",question:"old question",isOther:true,options:null}]}};
  await saveRuntimeRecord(project,{status:"running"},"old");
  await saveRuntimeRecord(project,{status:"connected"},"live");
  const old=await captureInteractionRequest(project,approval,"old");
  const oldQuestion=await captureInteractionRequest(project,question,"old");
  const live=await captureInteractionRequest(project,approval,"live");
  const records=await readPendingInteractions(project,"old");
  assert.equal(records.length,2);
  const contents=await Promise.all(records.map(record=>readFile(record.path,"utf8")));
  await saveRuntimeRecord(project,{status:"finished"},"old");
  assert.deepEqual(await readPendingInteractions(project,"old"),[]);
  await assert.rejects(chooseInteraction(project,old.id,"accept","old"),/No pending/);
  await assert.rejects(answerInteraction(project,"stale",oldQuestion.id,"old"),/No pending/);
  assert.deepEqual(await readInteractionResponses(project,"old"),[]);
  assert.deepEqual(await Promise.all(records.map(record=>readFile(record.path,"utf8"))),contents);
  assert.deepEqual((await readPendingInteractions(project,"live")).map(record=>record.id),[live.id]);
  await chooseInteraction(project,live.id,"decline","live");
  assert.equal((await readInteractionResponses(project,"live")).length,1);
});
