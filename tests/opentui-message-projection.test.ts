import { test } from "node:test";
import assert from "node:assert/strict";
import { TuiMessageProjection, messagesToTranscriptLines } from "../src/opentui/message-projection.js";

test("message projection builds user, assistant, command, file, and error messages", () => {
  const projection = new TuiMessageProjection();

  projection.consumeEvent({
    method: "item/completed",
    params: {
      item: {
        type: "userMessage",
        id: "user-1",
        content: [{ type: "text", text: "hello codex" }],
      },
    },
  });
  projection.consumeEvent({
    method: "item/started",
    params: { item: { type: "agentMessage", id: "assistant-1", phase: "commentary", text: "" } },
  });
  projection.consumeEvent({
    method: "item/agentMessage/delta",
    params: { itemId: "assistant-1", delta: "working" },
  });
  projection.consumeEvent({
    method: "item/agentMessage/delta",
    params: { itemId: "assistant-1", delta: " now" },
  });
  projection.consumeEvent({
    method: "item/started",
    params: { item: { type: "commandExecution", id: "cmd-1", command: "npm test" } },
  });
  projection.consumeEvent({
    method: "item/commandExecution/outputDelta",
    params: { itemId: "cmd-1", delta: "pass\n" },
  });
  projection.consumeEvent({
    method: "item/completed",
    params: { item: { type: "commandExecution", id: "cmd-1", command: "npm test", exitCode: 0 } },
  });
  projection.consumeEvent({
    method: "item/completed",
    params: {
      item: {
        type: "fileChange",
        id: "file-1",
        status: "completed",
        changes: [
          { type: "modified", path: "src/a.ts" },
          { type: "created", path: "src/new.ts" },
          { type: "deleted", path: "src/old.ts" },
        ],
      },
    },
  });
  projection.consumeEvent({ method: "warning", params: { message: "careful" } });

  const messages = projection.snapshot().messages;
  assert.deepEqual(messages.map((message) => message.role), ["user", "assistant", "command", "file", "error"]);
  assert.equal(messages[0]?.parts[0]?.text, "hello codex");
  assert.equal(messages[1]?.parts[0]?.text, "working now");
  assert.equal(messages[2]?.parts.some((part) => part.type === "command" && part.text === "npm test"), true);
  assert.equal(messages[2]?.parts.some((part) => part.type === "status" && part.text.includes("output hidden")), true);
  assert.equal(messages[2]?.parts.find((part) => part.type === "command-output")?.text, "pass\n");
  assert.equal(messages[2]?.metadata?.exitCode,0);
  assert.equal(messages[3]?.parts.some((part) => part.text.includes("changes=3")), true);
  assert.equal(messages[3]?.parts.some((part) => part.type === "file-change" && part.text.includes("M src/a.ts")), true);
  assert.equal(messages[3]?.parts.some((part) => part.type === "file-change" && part.text.includes("A src/new.ts")), true);
  assert.equal(messages[3]?.parts.some((part) => part.type === "file-change" && part.text.includes("D src/old.ts")), true);
  assert.equal(messages[4]?.parts[0]?.type, "error");

  const lines = messagesToTranscriptLines(messages);
  assert.equal(lines.some((line) => line.includes("[assistant] working now")), true);
  assert.equal(lines.some((line) => line.includes("[codex command] npm test")), true);
  assert.equal(lines.some((line) => line.includes("[codex fileChange] M src/a.ts")), true);
});

test("message projection exposes local and stderr messages", () => {
  const projection = new TuiMessageProjection();
  projection.appendLocal("local ready");
  projection.appendStderr("stderr line");

  const messages = projection.snapshot().messages;
  assert.equal(messages[0]?.role, "system");
  assert.equal(messages[1]?.role, "error");
  assert.equal(messages[1]?.parts[0]?.type, "stderr");
});

test("message projection merges completed assistant text with streamed deltas", () => {
  const projection = new TuiMessageProjection();
  projection.consumeEvent({
    method: "item/agentMessage/delta",
    params: { itemId: "assistant-merge", delta: "第一段\n\n" },
  });
  projection.consumeEvent({
    method: "item/agentMessage/delta",
    params: { itemId: "assistant-merge", delta: "第二段" },
  });
  projection.consumeEvent({
    method: "item/completed",
    params: {
      item: {
        type: "agentMessage",
        id: "assistant-merge",
        phase: "final",
        text: "第一段\n\n第二段\n\n第三段",
      },
    },
  });

  const message = projection.snapshot().messages.find((entry) => entry.metadata?.id === "assistant-merge");
  assert.ok(message);
  assert.equal(message.parts.filter((part) => part.type === "text").length, 1);
  assert.equal(message.parts[0]?.text, "第一段\n\n第二段\n\n第三段");
});


test("command output preview remains bounded and native diff updates replace the same turn card",()=>{
  const projection=new TuiMessageProjection();
  projection.consumeEvent({method:"item/started",params:{item:{type:"commandExecution",id:"bounded",command:"test"}}});
  for(let i=0;i<3;i++)projection.consumeEvent({method:"item/commandExecution/outputDelta",params:{itemId:"bounded",delta:"x".repeat(10000)}});
  const command=projection.snapshot().messages.find(m=>m.metadata?.id==="bounded");
  assert.equal(command?.parts.find(p=>p.type==="command-output")?.text.length,16000);
  projection.consumeEvent({method:"turn/diff/updated",params:{turnId:"t1",diff:"@@ -1 +1 @@\n-a\n+b"}});
  projection.consumeEvent({method:"turn/diff/updated",params:{turnId:"t1",diff:"@@ -1 +1 @@\n-a\n+c"}});
  const changes=projection.snapshot().messages.filter(m=>m.title==="Native turn diff"&&m.metadata?.turnId==="t1");
  assert.equal(changes.length,1);
  assert.equal(changes[0]?.metadata?.diff,"@@ -1 +1 @@\n-a\n+c");
});


test("structured transcript suppresses routine lifecycle and native plan JSON without hiding failures",()=>{
  const projection=new TuiMessageProjection();
  projection.consumeEvent({method:"turn/started",params:{}});
  projection.consumeEvent({method:"thread/goal/updated",params:{goal:{status:"active",objective:"Build"}}});
  projection.consumeEvent({method:"turn/plan/updated",params:{plan:[{step:"Inspect",status:"inProgress"}]}});
  projection.consumeEvent({method:"turn/completed",params:{turn:{status:"completed"}}});
  assert.equal(projection.snapshot().messages.length,0);
  projection.consumeEvent({method:"turn/completed",params:{turn:{status:"failed",error:{message:"fixture failure"}}}});
  assert.equal(projection.snapshot().messages[0]?.parts[0]?.text,"fixture failure");
});

test("explicit native tool output never attaches to the previous item",()=>{
  const projection=new TuiMessageProjection();
  projection.consumeEvent({method:"item/started",params:{item:{type:"commandExecution",id:"cmd-old",command:"old"}}});
  projection.consumeEvent({method:"item/commandExecution/outputDelta",params:{itemId:"cmd-new",delta:"new output\n"}});
  projection.consumeEvent({method:"item/commandExecution/outputDelta",params:{itemId:"cmd-old",delta:"old output\n"}});
  projection.consumeEvent({method:"item/started",params:{item:{type:"commandExecution",id:"cmd-new",command:"new"}}});
  const completion={method:"item/completed",params:{item:{type:"commandExecution",id:"cmd-new",command:"new",exitCode:0}}};
  projection.consumeEvent(completion);
  projection.consumeEvent({method:"item/commandExecution/outputDelta",params:{itemId:"cmd-new",delta:"tail\n"}});
  projection.consumeEvent(completion);
  projection.consumeEvent({method:"item/started",params:{item:{type:"fileChange",id:"file-old",changes:[]}}});
  projection.consumeEvent({method:"item/fileChange/outputDelta",params:{itemId:"file-new",delta:"new patch"}});
  projection.consumeEvent({method:"item/completed",params:{item:{type:"fileChange",id:"file-new",changes:[{type:"modified",path:"new.ts"}]}}});
  const messages=projection.snapshot().messages;
  assert.deepEqual(messages.map(m=>m.metadata?.id),["cmd-old","cmd-new","file-old","file-new"]);
  const part=(id:string,type:string)=>messages.find(m=>m.metadata?.id===id)?.parts.find(p=>p.type===type)?.text;
  assert.equal(part("cmd-old","command-output"),"old output\n");
  assert.equal(part("cmd-new","command-output"),"new output\ntail\n");
  assert.equal(part("cmd-new","command"),"new");
  assert.equal(messages.find(m=>m.metadata?.id==="cmd-new")?.parts.filter(p=>p.text.startsWith("completed exit=")).length,1);
  assert.equal(messages.find(m=>m.metadata?.id==="file-old")?.parts.some(p=>p.status==="output-summary"),false);
  assert.equal(messages.find(m=>m.metadata?.id==="file-new")?.parts.some(p=>p.status==="output-summary"),true);
});

test("completed assistant text is authoritative and late MCP progress cannot reopen a completed item",()=>{
  const projection=new TuiMessageProjection();
  projection.consumeEvent({method:"item/agentMessage/delta",params:{itemId:"answer",delta:"an incorrect long partial response"}});
  const completion={method:"item/completed",params:{item:{type:"agentMessage",id:"answer",text:"Correct answer"}}};
  projection.consumeEvent(completion);
  projection.consumeEvent(completion);
  projection.consumeEvent({method:"item/agentMessage/delta",params:{itemId:"answer",delta:"late duplicate"}});
  projection.consumeEvent({method:"item/completed",params:{item:{type:"mcpToolCall",id:"mcp",server:"fixture",tool:"read",status:"completed"}}});
  projection.consumeEvent({method:"item/mcpToolCall/progress",params:{itemId:"mcp",message:"late progress"}});
  const messages=projection.snapshot().messages;
  assert.deepEqual(messages.find(m=>m.metadata?.id==="answer")?.parts.filter(p=>p.type==="text").map(p=>p.text),["Correct answer"]);
  assert.equal(messages.find(m=>m.metadata?.id==="mcp")?.status,"completed");
  assert.equal(messages.find(m=>m.metadata?.id==="mcp")?.parts.some(p=>p.text==="late progress"),false);
});

test("exact native identity isolates threads, turns, roles and punctuation",()=>{
  const projection=new TuiMessageProjection();
  const scopeA={threadId:"thread-a",turnId:"turn-1"};
  const scopeB={threadId:"thread-b",turnId:"turn-1"};
  const scopeC={threadId:"thread-a",turnId:"turn-2"};
  projection.appendLocal("local message");
  const stream=(scope:object,id:string,text:string)=>projection.consumeEvent({method:"item/agentMessage/delta",params:{...scope,itemId:id,delta:text}});
  const finish=(scope:object,id:string,text:string)=>projection.consumeEvent({method:"item/completed",params:{...scope,item:{type:"agentMessage",id,text,phase:"final"}}});
  stream(scopeA,"same/id","partial A");
  stream(scopeB,"same/id","partial B");
  stream(scopeA,"same-id","punctuation");
  stream(scopeC,"same/id","partial C");
  stream(scopeA,"local:1","native not local");
  finish(scopeB,"same/id","final B");
  finish(scopeA,"same/id","final A");
  finish(scopeC,"same/id","final C");
  stream(scopeA,"same/id","late delta must not append");
  projection.consumeEvent({method:"item/started",params:{...scopeA,item:{type:"agentMessage",id:"same/id",text:"late start"}}});
  for(const scope of [scopeA,scopeB]){
    projection.consumeEvent({method:"turn/diff/updated",params:{...scope,diff:scope.threadId}});
  }
  projection.consumeEvent({method:"item/started",params:{...scopeA,item:{type:"commandExecution",id:"same/id",command:"test"}}});
  projection.consumeEvent({method:"item/commandExecution/outputDelta",params:{...scopeA,itemId:"same/id",delta:"command output"}});
  const messages=projection.snapshot().messages;
  assert.equal(new Set(messages.map(m=>m.id)).size,messages.length);
  assert.deepEqual(messages.filter(m=>m.role==="assistant").map(m=>m.parts.filter(p=>p.type==="text").map(p=>p.text).join("")),["final A","final B","punctuation","final C","native not local"]);
  assert.deepEqual(messages.filter(m=>m.title==="Native turn diff").map(m=>m.metadata?.diff),["thread-a","thread-b"]);
  assert.equal(messages.find(m=>m.role==="command")?.parts.find(p=>p.type==="command-output")?.text,"command output");
  assert.equal(messages.find(m=>m.role==="assistant")?.title,"assistant final");
});

test("missing item IDs and standalone exec processes cannot inherit a named tool's output",()=>{
  const projection=new TuiMessageProjection();
  const scope={threadId:"thread",turnId:"turn"};
  projection.consumeEvent({method:"item/started",params:{...scope,item:{type:"commandExecution",id:"process",command:"named command"}}});
  projection.consumeEvent({method:"command/exec/outputDelta",params:{...scope,processId:"process",delta:"standalone output"}});
  projection.consumeEvent({method:"item/commandExecution/outputDelta",params:{...scope,delta:"anonymous output"}});
  projection.consumeEvent({method:"item/commandExecution/outputDelta",params:{...scope,itemId:"process",delta:"named output"}});
  projection.consumeEvent({method:"item/completed",params:{...scope,item:{type:"commandExecution",id:"process",command:"named command",exitCode:0}}});
  projection.consumeEvent({method:"item/started",params:{...scope,item:{type:"commandExecution",id:"process",command:"late command",status:"inProgress"}}});
  const messages=projection.snapshot().messages;
  assert.deepEqual(messages.map(m=>m.parts.find(p=>p.type==="command-output")?.text),["named output","standalone output","anonymous output"]);
  assert.equal(messages[0]?.status,"completed");
  assert.equal(messages[0]?.parts.find(p=>p.type==="command")?.text,"named command");
});

test("unscoped log identity and native history identity stay separate",()=>{
  const projection=new TuiMessageProjection();
  for(const source of ["first-log","second-log"]){
    projection.consumeEvent({method:"item/agentMessage/delta",params:{itemId:"same",delta:source}},source);
    projection.appendExternalPart({source,id:"same",role:"assistant",title:"assistant",text:"history "+source});
  }
  const messages=projection.snapshot().messages;
  assert.equal(new Set(messages.map(m=>m.id)).size,4);
  assert.deepEqual(messages.map(m=>m.parts[0]?.text),["first-log","history first-log","second-log","history second-log"]);
});
