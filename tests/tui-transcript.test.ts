import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdtemp, open, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TuiTranscriptSource } from "../src/tui-transcript.js";
import { LogTail } from "../src/log-tail.js";
import { recentNativeEvents } from "../src/native-events.js";

test("tui transcript source loads the complete existing app-server log before following new output", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-transcript-"));
  const eventLogPath = join(project, "app-server.jsonl");
  const stderrPath = join(project, "app-server-stderr.log");
  const eventLines = [
    jsonLine({ method: "turn/started", params: {} }),
    jsonLine({ method: "item/agentMessage/delta", params: { delta: "first-visible-from-start\n" } }),
  ];
  for (let index = 0; index < 1200; index++) {
    eventLines.push(jsonLine({ method: "item/agentMessage/delta", params: { delta: `history-${index}\n` } }));
  }
  eventLines.push(jsonLine({ method: "item/started", params: { item: { type: "commandExecution", command: "npm test" } } }));
  eventLines.push(jsonLine({ method: "item/commandExecution/outputDelta", params: { delta: "command-output\n" } }));
  await writeFile(eventLogPath, eventLines.join(""), "utf8");
  await writeFile(stderrPath, "stderr-from-start\n", "utf8");

  const transcript = new TuiTranscriptSource({ maxLines: 2000 });
  await transcript.sync({ eventLogPath, stderrPath });

  const firstSnapshot = transcript.snapshot();
  assert.equal(firstSnapshot.lines.some((line) => line.includes("first-visible-from-start")), true);
  assert.equal(firstSnapshot.lines.some((line) => line.includes("[codex command] npm test")), true);
  assert.equal(firstSnapshot.lines.some((line) => line.includes("command-output")), false);
  assert.equal(firstSnapshot.lines.some((line) => line.includes("[codex app-server] stderr-from-start")), true);
  assert.equal(firstSnapshot.messages.some((message) => message.role === "assistant" && message.parts.some((part) => part.text.includes("first-visible-from-start"))), true);
  assert.equal(firstSnapshot.messages.some((message) => message.role === "command" && message.parts.some((part) => part.text.includes("npm test"))), true);
  assert.equal(firstSnapshot.messages.some((message) => message.role === "command" && message.parts.some((part) => part.type === "status" && part.text.includes("output hidden"))), true);
  assert.equal(firstSnapshot.messages.some((message) => message.role === "error" && message.parts.some((part) => part.text.includes("stderr-from-start"))), true);

  await appendFile(eventLogPath, jsonLine({ method: "item/agentMessage/delta", params: { delta: "new-output-after-attach\n" } }), "utf8");
  await transcript.sync({ eventLogPath, stderrPath });

  assert.equal(transcript.snapshot().lines.some((line) => line.includes("new-output-after-attach")), true);
});

test("tui transcript source preserves prior turn transcript when the runtime log path changes", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-transcript-"));
  const first = join(project, "first-app-server.jsonl");
  const second = join(project, "second-app-server.jsonl");
  await writeFile(first, jsonLine({ method: "item/agentMessage/delta", params: { delta: "first-turn-output\n" } }), "utf8");
  await writeFile(second, jsonLine({ method: "item/agentMessage/delta", params: { delta: "second-turn-output\n" } }), "utf8");

  const transcript = new TuiTranscriptSource();
  await transcript.sync({ eventLogPath: first });
  await transcript.sync({ eventLogPath: second });

  const lines = transcript.snapshot().lines;
  assert.equal(lines.some((line) => line.includes("first-turn-output")), true);
  assert.equal(lines.some((line) => line.includes("second-turn-output")), true);
});

test("tui transcript source buffers partial JSONL lines before projecting assistant text", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-transcript-"));
  const eventLogPath = join(project, "app-server.jsonl");
  const first = jsonLine({ method: "item/agentMessage/delta", params: { itemId: "assistant-partial", delta: "第一段\n\n" } });
  const second = jsonLine({ method: "item/agentMessage/delta", params: { itemId: "assistant-partial", delta: "第二段" } });
  const splitAt = Math.floor(first.length / 2);
  await writeFile(eventLogPath, first.slice(0, splitAt), "utf8");

  const transcript = new TuiTranscriptSource();
  await transcript.sync({ eventLogPath });

  let snapshot = transcript.snapshot();
  assert.equal(snapshot.lines.some((line) => line.includes("第一段")), false);
  assert.equal(snapshot.lines.some((line) => line.includes("[codex app-server]")), false);

  await appendFile(eventLogPath, `${first.slice(splitAt)}${second}`, "utf8");
  await transcript.sync({ eventLogPath });

  snapshot = transcript.snapshot();
  const firstIndex = snapshot.lines.findIndex((line) => line.includes("第一段"));
  const secondIndex = snapshot.lines.findIndex((line) => line.includes("第二段"));
  assert.notEqual(firstIndex, -1);
  assert.notEqual(secondIndex, -1);
  assert.equal(firstIndex < secondIndex, true);
  const message = snapshot.messages.find((entry) => entry.role === "assistant");
  assert.ok(message);
  assert.equal(message.parts.some((part) => part.text.includes("第一段\n\n第二段")), true);
});

test("tui transcript source loads Codex native session JSONL history", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-transcript-"));
  const nativeSessionPath = join(project, "codex-session.jsonl");
  const eventLogPath = join(project, "app-server.jsonl");
  const callId = "call_native_shell";
  await writeFile(
    nativeSessionPath,
    [
      jsonLine({ type: "session_meta", payload: { id: "019native", cwd: project, base_instructions: { text: "do not show me" } } }),
      jsonLine({ type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "developer-only" }] } }),
      jsonLine({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "继续修复 /resume" }] } }),
      jsonLine({ type: "response_item", payload: { type: "message", role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "我来加载历史。" }] } }),
      jsonLine({ type: "response_item", payload: { type: "function_call", name: "shell_command", arguments: JSON.stringify({ command: "npm test", workdir: project }), call_id: callId } }),
      jsonLine({ type: "response_item", payload: { type: "function_call_output", call_id: callId, output: "tests passed\n" } }),
    ].join(""),
    "utf8",
  );
  await writeFile(eventLogPath, jsonLine({ method: "item/agentMessage/delta", params: { delta: "continued-output\n" } }), "utf8");

  const transcript = new TuiTranscriptSource({ maxLines: 1000 });
  await transcript.sync({ nativeSessionPath });
  await transcript.sync({ nativeSessionPath });
  await transcript.sync({ nativeSessionPath, eventLogPath });

  const snapshot = transcript.snapshot();
  assert.equal(snapshot.lines.some((line) => line.includes("[user] 继续修复 /resume")), true);
  assert.equal(snapshot.lines.some((line) => line.includes("[assistant] 我来加载历史。")), true);
  assert.equal(snapshot.lines.some((line) => line.includes("[codex command] npm test")), true);
  assert.equal(snapshot.lines.some((line) => line.includes("tests passed")), true);
  assert.equal(snapshot.lines.some((line) => line.includes("continued-output")), true);
  assert.equal(snapshot.lines.some((line) => line.includes("developer-only")), false);
  assert.equal(snapshot.lines.filter((line) => line.includes("[user] 继续修复 /resume")).length, 1);
  assert.equal(snapshot.messages.some((message) => message.role === "user" && message.parts.some((part) => part.text === "继续修复 /resume")), true);
  assert.equal(snapshot.messages.some((message) => message.role === "assistant" && message.parts.some((part) => part.text === "我来加载历史。")), true);
  const commandMessage = snapshot.messages.find((message) => message.role === "command" && message.parts.some((part) => part.text === "npm test"));
  assert.ok(commandMessage);
  assert.equal(commandMessage.parts.some((part) => part.type === "command-output" && part.text.includes("tests passed")), true);
});

test("tui transcript source projects local operator input as a visible user message", () => {
  const transcript = new TuiTranscriptSource();
  transcript.appendUser("请继续修复 TUI");

  const snapshot = transcript.snapshot();
  assert.equal(snapshot.lines.some((line) => line.includes("[operator] 请继续修复 TUI")), true);
  assert.equal(snapshot.messages.some((message) => message.role === "user" && message.parts.some((part) => part.text === "请继续修复 TUI")), true);
});

test("tui transcript source hides noisy Codex model refresh timeout stderr", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-transcript-"));
  const stderrPath = join(project, "app-server-stderr.log");
  await writeFile(
    stderrPath,
    [
      "2026-05-01T14:42:24.247447Z ERROR codex_models_manager::manager: failed to refresh available models: timeout waiting for child process to exit",
      "real stderr",
      "",
    ].join("\n"),
    "utf8",
  );

  const transcript = new TuiTranscriptSource();
  await transcript.sync({ stderrPath });

  const snapshot = transcript.snapshot();
  assert.equal(snapshot.lines.some((line) => line.includes("failed to refresh available models")), false);
  assert.equal(snapshot.lines.some((line) => line.includes("real stderr")), true);
  assert.equal(snapshot.messages.some((message) => message.parts.some((part) => part.text.includes("failed to refresh available models"))), false);
  assert.equal(snapshot.messages.some((message) => message.parts.some((part) => part.text.includes("real stderr"))), true);
});

test("tui transcript source compacts large native tool output", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-transcript-"));
  const nativeSessionPath = join(project, "codex-session.jsonl");
  const callId = "call_large_read";
  const largeOutput = Array.from({ length: 60 }, (_, index) => `line ${index.toString().padStart(2, "0")} ${"x".repeat(40)}`).join("\n");
  await writeFile(
    nativeSessionPath,
    [
      jsonLine({ type: "response_item", payload: { type: "function_call", name: "shell_command", arguments: JSON.stringify({ command: "Get-Content src/large.ts" }), call_id: callId } }),
      jsonLine({ type: "response_item", payload: { type: "function_call_output", call_id: callId, output: largeOutput } }),
    ].join(""),
    "utf8",
  );

  const transcript = new TuiTranscriptSource();
  await transcript.sync({ nativeSessionPath });

  const snapshot = transcript.snapshot();
  assert.equal(snapshot.lines.some((line) => line.includes("Get-Content src/large.ts")), true);
  assert.equal(snapshot.lines.some((line) => line.includes("[output hidden: 60 lines")), true);
  assert.equal(snapshot.lines.some((line) => line.includes("line 59")), false);
});

function jsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}


test("native thread history projects saved messages and tools without an active connection",()=>{
  const source=new TuiTranscriptSource();
  source.loadThreadHistory({id:"saved",turns:[{id:"t",status:"completed",items:[{id:"u",type:"userMessage",content:[{type:"text",text:"saved question"}]},{id:"a",type:"agentMessage",text:"saved answer"},{id:"c",type:"commandExecution",command:"git status",status:"completed",exitCode:0,aggregatedOutput:"clean"}]}]});
  const snapshot=source.snapshot();
  assert.ok(snapshot.messages.some(m=>m.role==="user"&&m.parts.some(p=>p.text.includes("saved question"))));
  assert.ok(snapshot.messages.some(m=>m.role==="assistant"&&m.parts.some(p=>p.text.includes("saved answer"))));
  assert.ok(snapshot.messages.some(m=>m.role==="command"));
  assert.ok(snapshot.lines.join("\n").includes("saved answer"));
});

test("incremental logs decode split Chinese and emoji bytes separately for each file",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-transcript-utf8-"));
  const eventLogPath=join(project,"events.jsonl"),stderrPath=join(project,"stderr.log");
  const event=Buffer.from(jsonLine({method:"item/agentMessage/delta",params:{threadId:"t",turnId:"1",itemId:"a",delta:"中文🙂日本語"}}));
  const error=Buffer.from("错误🚀\r\n");
  const eventSplit=event.indexOf(Buffer.from("中"))+1;
  const errorSplit=error.indexOf(Buffer.from("🚀"))+2;
  await writeFile(eventLogPath,event.subarray(0,eventSplit));
  await writeFile(stderrPath,error.subarray(0,errorSplit));
  const transcript=new TuiTranscriptSource();
  await transcript.sync({eventLogPath,stderrPath});
  assert.deepEqual(transcript.snapshot().messages,[]);
  await appendFile(eventLogPath,event.subarray(eventSplit));
  await appendFile(stderrPath,error.subarray(errorSplit));
  await Promise.all([transcript.sync({eventLogPath,stderrPath}),transcript.sync({eventLogPath,stderrPath})]);
  const snapshot=transcript.snapshot();
  assert.equal(snapshot.messages.find(m=>m.role==="assistant")?.parts[0]?.text,"中文🙂日本語");
  assert.equal(snapshot.messages.find(m=>m.role==="error")?.parts[0]?.text,"错误🚀");
  assert.equal(snapshot.lines.some(l=>l.includes("\uFFFD")),false);
  assert.equal(snapshot.messages.length,2);
});

test("UTF-8 characters crossing the internal read chunk boundary remain intact",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-transcript-chunk-"));
  const eventLogPath=join(project,"events.jsonl");
  const header=JSON.stringify({method:"item/agentMessage/delta",params:{itemId:"long",delta:""}}).split('""')[0]!+'"';
  const padding="x".repeat(65535-Buffer.byteLength(header));
  const text=padding+"🧪汉字";
  const event=Buffer.from(jsonLine({method:"item/agentMessage/delta",params:{itemId:"long",delta:text}}));
  assert.equal(event.indexOf(Buffer.from("🧪")),65535);
  await writeFile(eventLogPath,event);
  const transcript=new TuiTranscriptSource();
  await transcript.sync({eventLogPath});
  assert.equal(transcript.snapshot().messages[0]?.parts[0]?.text,text);
});

test("log cursor advances only by bytes returned even when a read ends before the stat size",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-transcript-short-read-"));
  const eventLogPath=join(project,"events.jsonl");
  const first=jsonLine({method:"item/agentMessage/delta",params:{itemId:"first",delta:"first message"}});
  const second=jsonLine({method:"item/agentMessage/delta",params:{itemId:"second",delta:"中文 second"}});
  const data=Buffer.from(first+second);
  const split=data.indexOf(Buffer.from("中"))+1;
  await writeFile(eventLogPath,data);
  const probe=await open(eventLogPath,"r");
  const prototype=Object.getPrototypeOf(probe) as {read:(buffer:Buffer,offset:number,length:number,position:number)=>Promise<{bytesRead:number;buffer:Buffer}>};
  await probe.close();
  const original=prototype.read;
  let calls=0;
  const transcript=new TuiTranscriptSource();
  prototype.read=async function(this:typeof probe,buffer,offset,length,position){
    if(calls++===0)return original.call(this,buffer,offset,Math.min(length,split),position);
    return {bytesRead:0,buffer};
  };
  try{
    await transcript.sync({eventLogPath});
    assert.deepEqual(transcript.snapshot().messages.map(m=>m.parts[0]?.text),["first message"]);
    assert.equal(calls,2);
  }finally{prototype.read=original;}
  await transcript.sync({eventLogPath});
  assert.deepEqual(transcript.snapshot().messages.map(m=>m.parts[0]?.text),["first message","中文 second"]);
  assert.equal(await transcript.sync({eventLogPath}),false);
});

test("truncation and replacement discard the old decoder and partial record without losing new bytes",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-transcript-rotation-"));
  const stderrPath=join(project,"stderr.log");
  const incomplete=Buffer.concat([Buffer.from("stale incomplete ".repeat(10)),Buffer.from("中").subarray(0,1)]);
  await writeFile(stderrPath,incomplete);
  const transcript=new TuiTranscriptSource();
  await transcript.sync({stderrPath});
  await writeFile(stderrPath,"new error\n");
  await transcript.sync({stderrPath});
  await rename(stderrPath,stderrPath+".old");
  await writeFile(stderrPath,"new alert\n");
  await transcript.sync({stderrPath});
  assert.deepEqual(transcript.snapshot().messages.map(m=>m.parts[0]?.text),["new error","new alert"]);
  assert.equal(await transcript.sync({stderrPath}),false);
});

test("raw and structured transcript reconcile final-only, corrected, interleaved and replayed assistant items",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-transcript-final-"));
  const eventLogPath=join(project,"events.jsonl");
  const delta=(threadId:string,turnId:string,itemId:string,text:string)=>jsonLine({method:"item/agentMessage/delta",params:{threadId,turnId,itemId,delta:text}});
  const final=(threadId:string,turnId:string,id:string,text:string)=>jsonLine({method:"item/completed",params:{threadId,turnId,item:{type:"agentMessage",id,text,phase:"final"}}});
  await writeFile(eventLogPath,delta("a","1","same","incorrect streamed answer")+delta("b","1","same","partial B"));
  const transcript=new TuiTranscriptSource();
  await transcript.sync({eventLogPath});
  assert.ok(transcript.snapshot().lines.join("\n").includes("incorrect streamed answer"));
  await appendFile(eventLogPath,final("a","1","same","correct A")+final("b","1","same","correct B")+final("a","1","same","correct A")+delta("a","1","same","late duplicate")+final("a","2","same","final without delta"));
  await transcript.sync({eventLogPath});
  const snapshot=transcript.snapshot();
  assert.deepEqual(snapshot.messages.filter(m=>m.role==="assistant").map(m=>m.parts[0]?.text),["correct A","correct B","final without delta"]);
  assert.deepEqual(snapshot.lines,["[assistant] correct A","[assistant] correct B","[assistant] final without delta"]);
});

test("native history call IDs and final text do not leak between different files",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-transcript-history-scope-"));
  const first=join(project,"a.jsonl"),second=join(project,"b.jsonl");
  const history=(payload:object)=>jsonLine({type:"response_item",payload});
  await writeFile(first,history({type:"function_call",name:"shell_command",arguments:JSON.stringify({command:"first command"}),call_id:"shared"})+history({type:"function_call_output",call_id:"shared",output:"first output"})+history({type:"message",role:"assistant",id:"message",content:[{type:"output_text",text:"old answer"}]})+history({type:"message",role:"assistant",id:"message",content:[{type:"output_text",text:"correct answer"}]}));
  await writeFile(second,history({type:"function_call",name:"other_tool",arguments:"{}",call_id:"shared"})+history({type:"function_call_output",call_id:"shared",output:"second output"})+history({type:"message",role:"assistant",id:"message",content:[{type:"output_text",text:"second answer"}]}));
  const transcript=new TuiTranscriptSource();
  await transcript.sync({nativeSessionPath:first});
  await transcript.sync({nativeSessionPath:second});
  const snapshot=transcript.snapshot();
  assert.deepEqual(snapshot.messages.filter(m=>m.role==="assistant").map(m=>m.parts[0]?.text),["correct answer","second answer"]);
  assert.equal(snapshot.lines.some(l=>l.includes("old answer")),false);
  assert.equal(snapshot.messages.find(m=>m.role==="command")?.parts.find(p=>p.type==="command-output")?.text,"first output");
  assert.equal(snapshot.messages.find(m=>m.role==="tool")?.parts.some(p=>p.text==="second output"),true);
});

test("live events are not duplicated by polling a native session history at the same time",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-transcript-sources-"));
  const nativeSessionPath=join(project,"history.jsonl"),eventLogPath=join(project,"events.jsonl");
  const history=(id:string,text:string)=>jsonLine({type:"response_item",payload:{type:"message",role:"assistant",id,content:[{type:"output_text",text}]}});
  await writeFile(nativeSessionPath,history("old","saved history"));
  const transcript=new TuiTranscriptSource();
  await transcript.sync({nativeSessionPath});
  await appendFile(nativeSessionPath,history("new","live response"));
  await writeFile(eventLogPath,jsonLine({method:"item/completed",params:{threadId:"t",turnId:"1",item:{id:"new",type:"agentMessage",text:"live response"}}}));
  await transcript.sync({nativeSessionPath,eventLogPath});
  assert.deepEqual(transcript.snapshot().messages.map(m=>m.parts[0]?.text),["saved history","live response"]);
  assert.deepEqual(transcript.snapshot().lines,["[assistant] saved history","[assistant] live response"]);
  const attached=new TuiTranscriptSource();
  await attached.sync({nativeSessionPath,eventLogPath});
  assert.deepEqual(attached.snapshot().messages.map(m=>m.parts[0]?.text),["live response"]);
});

test("bounded line tail discards only the incomplete first record and preserves exact boundaries",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-bounded-tail-"));
  const path=join(project,"tail.log");
  const first=Buffer.from("discard中文🙂\n"),rest=Buffer.from("keep中文\nlast\n");
  await writeFile(path,Buffer.concat([first,rest]));
  const lines:string[]=[];
  const aligned=new LogTail(rest.length);
  await aligned.poll(path,line=>lines.push(line));
  assert.deepEqual(lines,["keep中文","last"]);
  const partial=new LogTail(rest.length+2);
  const partialLines:string[]=[];
  await partial.poll(path,line=>partialLines.push(line));
  assert.deepEqual(partialLines,lines);
  await appendFile(path,Buffer.from("追加🚀\n"));
  await partial.poll(path,line=>partialLines.push(line));
  assert.deepEqual(partialLines,["keep中文","last","追加🚀"]);
});

test("native event inspection shares complete-record reading and skips malformed records",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-recent-events-"));
  const path=join(project,"events.jsonl");
  const first=jsonLine({method:"item/agentMessage/delta",params:{delta:"中文🙂"}});
  const last=jsonLine({method:"item/agentMessage/delta",params:{delta:"final",access_token:"secret"}});
  await writeFile(path,first+"null\nnot-json\n"+last+JSON.stringify({method:"item/agentMessage/delta",params:{delta:"not complete"}}));
  const recent=await recentNativeEvents(path,"item/",2);
  assert.deepEqual(recent,[{method:"item/agentMessage/delta",params:{delta:"中文🙂"}},{method:"item/agentMessage/delta",params:{delta:"final",access_token:"[redacted]"}}]);
  const transcript=new TuiTranscriptSource();
  await transcript.sync({eventLogPath:path});
  const snapshot=transcript.snapshot();
  assert.ok(snapshot.lines.join("\n").includes("final"));
  assert.equal(snapshot.lines.join("\n").includes("not complete"),false);
});
