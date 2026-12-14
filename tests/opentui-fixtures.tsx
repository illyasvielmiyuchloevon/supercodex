import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Renderable, TextareaRenderable } from "@opentui/core";
import { testRender } from "@opentui/solid";
import { createSignal } from "solid-js";
import { readJson } from "../src/fs-utils.js";
import { CodexAuthManager } from "../src/auth.js";
import { defaultAppServerOptions } from "../src/app-server.js";
import { requestSteer, readPendingControls } from "../src/control.js";
import { patchSessionSettings } from "../src/settings.js";
import type { NativeModel } from "../src/native-models.js";
import { emptyCatalog } from "../src/model-catalog.js";
import { captureInteractionRequest, type InteractionRecord } from "../src/interactions.js";
import type { RunSessionSummary } from "../src/run-sessions.js";
import { TuiTranscriptSource } from "../src/tui-transcript.js";
import { loadNativeSessionState, saveSessionRecord, saveRuntimeRecord } from "../src/workspace.js";
import type { JsonObject } from "../src/types.js";
import { saveTuiLanguage } from "../src/opentui/config";
import type { TuiLocale } from "../src/tui-i18n.js";
import type { TuiMessage } from "../src/opentui/message-projection";
import type { AgentPickerRecord } from "../src/opentui/picker";
import { NativeWorkspaceView, OpenTuiRuntime, handleOpenTuiCommand, commandHelpPicker, languagePicker, resumeSessionsPicker, settingsPicker, modelPicker, reasoningEffortPicker, permissionsPresetPicker, sandboxModePicker, approvalPolicyPicker, stopConfirmationPicker } from "../src/opentui-app";

export async function smokeOperateActivityInspector(width:number):Promise<{initial:string;detail:string;approval:string;submitted:string}> {
  let setRequests!:(records:InteractionRecord[])=>void;
  let submitted="";
  const sample: TuiMessage[]=[
    {id:"command",role:"command",title:"command",status:"completed",metadata:{exitCode:1,durationMs:340},parts:[{id:"command-line",type:"command",text:"npm test"},{id:"command-output",type:"command-output",text:"fatal fixture output"}]},
    {id:"file",role:"file",title:"Native patch",status:"completed",metadata:{diff:"diff --git a/ui.ts b/ui.ts\n--- a/ui.ts\n+++ b/ui.ts\n@@ -1,2 +1,2 @@\n-const oldValue = 1;\n+const newValue = 2;\n // context"},parts:[{id:"file-line",type:"file-change",text:"ui.ts"}]},
  ];
  const Fixture=()=>{
    const [requests,updateRequests]=createSignal<InteractionRecord[]>([]);
    setRequests=updateRequests;
    return <NativeWorkspaceView project="C:/work/studio" runId="activity-fixture" mode="managed"
      transcript={["canonical fallback"]} messages={sample} structuredByDefault={true} activityInspectorByDefault={true}
      status={{runtimeStatus:"connected",settings:{model:"fixture-model",reasoningEffort:"high"}}}
      tuiConfig={{theme:"studio",themeMode:"dark",resolvedMode:"dark"}}
      interactions={requests()} onSubmit={text=>{submitted=text;}}/>;
  };
  const setup=await testRender(()=><Fixture/>,{width,height:34});
  try{
    await setup.renderOnce();
    const initial=setup.captureCharFrame();
    if(width>=94)setup.mockInput.pressArrow("down");
    else setup.mockInput.pressEnter();
    await new Promise(resolve=>setTimeout(resolve,0));
    await setup.renderOnce();
    const detail=setup.captureCharFrame();
    setRequests([{id:"approval",requestId:7,method:"item/commandExecution/requestApproval",status:"pending",
      title:"Command Approval",summary:"echo fixture",choices:[{id:"accept",label:"accept",response:{decision:"accept"}},{id:"decline",label:"decline",response:{decision:"decline"}}],params:{},createdAt:"2026-12-14T00:00:00Z",respondedAt:null,handledAt:null}]);
    await setup.renderOnce();
    const approval=setup.captureCharFrame();
    return {initial,detail,approval,submitted};
  }finally{setup.renderer.destroy();}
}

export async function smokeLocalizedCommands(width:number,locale:TuiLocale,help=false):Promise<string>{
  const setup=await testRender(()=><NativeWorkspaceView
    project="C:/work/中文と日本語" runId="locale-fixture" mode="managed"
    transcript={["Codex native fixture"]} status={{runtimeStatus:"connected",settings:{model:"fixture-model",reasoningEffort:"high"}}}
    interactions={[]} tuiConfig={{locale,language:locale,theme:"studio"}}
    inputValue={help?"":"/"} picker={help?commandHelpPicker(locale):null}
    structuredByDefault={false}/>,{width,height:36});
  try{
    await setup.renderOnce();
    await new Promise(resolve=>setTimeout(resolve,65));
    await setup.renderOnce();
    return setup.captureCharFrame();
  }finally{setup.renderer.destroy();}
}

export async function smokeLocalizedSwitch():Promise<{zh:string;ja:string;choice:string}>{
  let change!:(locale:TuiLocale)=>void;
  let chosen="";
  const Fixture=()=>{
    const [locale,setLocale]=createSignal<TuiLocale>("zh-CN");
    change=setLocale;
    return <NativeWorkspaceView project="C:/work/locale" runId="locale-switch" mode="managed"
      transcript={["Original output 日本語 / English / 中文"]} status={{runtimeStatus:"connected"}}
      tuiConfig={{locale:locale(),language:locale()}} interactions={[]}
      picker={languagePicker(locale())} onPickerChoice={id=>{chosen=id;}}/>;
  };
  const setup=await testRender(()=><Fixture/>,{width:110,height:34});
  try{
    await setup.renderOnce();
    await new Promise(resolve=>setTimeout(resolve,65));
    await setup.renderOnce();
    const zh=setup.captureCharFrame();
    change("ja");
    await setup.renderOnce();
    const ja=setup.captureCharFrame();
    setup.mockInput.pressArrow("down");
    await new Promise(resolve=>setTimeout(resolve,0));
    setup.mockInput.pressEnter();
    await new Promise(resolve=>setTimeout(resolve,0));
    return {zh,ja,choice:chosen};
  }finally{setup.renderer.destroy();}
}

/**
 * Validate real renderable bounds, not only a guessed popup position.
 * The same mounted workbench is resized with menus open and a multiline draft.
 */
export async function smokeDockedSelectors():Promise<{frames:number;sample:string;compact:string;scroll:string}>{
  let prompt:TextareaRenderable|undefined;
  let setMenu!:(menu:AgentPickerRecord|null)=>void;
  let setRequests!:(requests:InteractionRecord[])=>void;
  let setLocale!:(locale:TuiLocale)=>void;
  let chosen="";
  const models:NativeModel[]=Array.from({length:24},(_,i)=>({
    id:"dock-model-"+i,model:"dock-model-"+i,displayName:"Dock Model "+(i+1),
    description:"Model description 日本語 中文",isDefault:i===0,
    defaultReasoningEffort:"medium",efforts:[{id:"medium",description:"Balanced"},{id:"high",description:"High"}]
  }));
  const modelRecord=modelPicker("dock-model-0",{...emptyCatalog(),models,source:"native"});
  const menus=[
    modelRecord,
    reasoningEffortPicker("medium",models[0],{...emptyCatalog(),models,source:"native"}),
    permissionsPresetPicker({}),sandboxModePicker("read-only"),approvalPolicyPicker("on-request"),
    settingsPicker("en"),languagePicker("en"),stopConfirmationPicker(),
    resumeSessionsPicker([fakeRunSession("dock-history","history-thread","success","2026-12-14T00:00:00Z")],"dock-history"),
    commandHelpPicker("en")
  ];
  const approval:InteractionRecord={id:"dock-request",requestId:8,method:"item/commandExecution/requestApproval",status:"pending",title:"Command Approval",summary:"git status",choices:[{id:"accept",label:"accept",response:{decision:"accept"}},{id:"decline",label:"decline",response:{decision:"decline"}}],params:{},createdAt:"2026-12-14T00:00:00Z",respondedAt:null,handledAt:null};
  const Fixture=()=>{
    const [menu,updateMenu]=createSignal<AgentPickerRecord|null>(null);
    const [requests,updateRequests]=createSignal<InteractionRecord[]>([]);
    const [locale,updateLocale]=createSignal<TuiLocale>("en");
    setMenu=updateMenu;setRequests=updateRequests;setLocale=updateLocale;
    return <NativeWorkspaceView project="C:/work/selector-layout" runId="dock" mode="managed"
      transcript={Array.from({length:60},(_,i)=>"Conversation line "+i)}
      status={{runtimeStatus:"connected",settings:{model:"dock-model",reasoningEffort:"high"},nativeGoal:{objective:"Native goal",status:"active"}}}
      sessionTabs={[{id:"dock",label:"Current",threadId:null,state:"connected",pending:0},{id:"other",label:"Other",threadId:null,state:"idle",pending:0}]}
      tuiConfig={{locale:locale(),language:locale(),theme:"studio"}} interactions={requests()} picker={menu()}
      promptInputReady={input=>prompt=input} onPickerChoice={id=>{chosen=id;}}/>;
  };
  const setup=await testRender(()=><Fixture/>,{width:130,height:20});
  const find=(node:Renderable,id:string):Renderable|undefined=>{
    if(node.id===id)return node;
    for(const child of node.getChildren()){
      const result=find(child,id);if(result)return result;
    }
    return undefined;
  };
  let frames=0,sample="",compact="",scroll="";
  const render=async()=>{await setup.renderOnce();return setup.captureCharFrame();};
  const verify=async(width:number,height:number,label:string)=>{
    const frame=await render();
    const root=setup.renderer.root;
    const panel=find(root,"workspace-picker-panel"),composer=find(root,"workspace-composer"),footer=find(root,"workspace-settings-bar");
    const body=find(root,"workspace-transcript-area");
    const bounds=(node:Renderable|undefined)=>node?[node.x,node.y,node.width,node.height]:null;
    if(!panel||!composer||!footer||!body||!prompt||panel.height<1||prompt.height<1||
      panel.y<2||panel.y+panel.height>composer.y||
      composer.y+composer.height>footer.y||footer.y+footer.height>height||
      body.y+body.height>panel.y||panel.x!==composer.x||panel.width!==composer.width||
      panel.x<0||panel.x+panel.width>width||
      prompt.y<composer.y||prompt.y+prompt.height>composer.y+composer.height){
      throw Error("Overlapping docked layout "+label+" "+width+"x"+height+" "+JSON.stringify({panel:bounds(panel),composer:bounds(composer),footer:bounds(footer),body:bounds(body),prompt:bounds(prompt)})+"\n"+frame);
    }
    if(frame.split(/\r?\n/).length>height+1)throw Error("Frame exceeds terminal height");
    frames++;return frame;
  };
  try{
    await render();await new Promise(r=>setTimeout(r,20));
    if(!prompt)throw Error("Missing workspace composer");
    // Reproduce the reported short, wide window, then resize the same open menu.
    for(const size of [{width:130,height:20},{width:48,height:12},{width:96,height:30},{width:42,height:9},{width:144,height:42}]){
      setup.resize(size.width,size.height);
      await render();
      for(const locale of ["en","zh-CN","ja"] as const){
        setLocale(locale);
        setRequests([]);
        for(const menu of menus){
          setMenu(menu);
          prompt.setText("draft-marker\nsecond line\nthird line\nfourth line\nfifth line\nsixth line\nseventh line\neighth line");
          prompt.gotoBufferEnd();
          const frame=await verify(size.width,size.height,locale+" "+menu.id);
          if(menu.id==="codex-model"&&locale==="zh-CN"&&size.height===20)sample=frame;
          if(menu.id==="codex-model"&&locale==="en"&&size.height===9)compact=frame;
        }
        setMenu(null);prompt.setText("/");prompt.gotoBufferEnd();
        await verify(size.width,size.height,locale+" autocomplete");
        setRequests([approval]);prompt.setText("approval draft");
        await verify(size.width,size.height,locale+" native approval");
        setRequests([]);
      }
    }
    setup.resize(130,20);setLocale("en");setRequests([]);setMenu(modelRecord);prompt.setText("draft-marker");
    await render();setup.mockInput.pressKey("END");await render();scroll=await verify(130,20,"scroll to last model");
    if(!scroll.includes("Dock Model 24")||!scroll.includes("draft-marker"))throw Error("Last option or draft not visible\n"+scroll);
    setup.mockInput.pressEnter();await render();
    if(chosen!=="dock-model-23")throw Error("Wrong selected model: "+chosen);
    setMenu(null);await render();
    if(!prompt.plainText.includes("draft-marker"))throw Error("Closing the menu changed the draft");
    return {frames,sample,compact,scroll};
  }finally{setup.renderer.destroy();}
}

export async function smokeRenderOpenTuiStudio(width:number):Promise<string>{
  const patch="diff --git a/demo.ts b/demo.ts\n--- a/demo.ts\n+++ b/demo.ts\n@@ -1,2 +1,2 @@\n-const oldValue = 1;\n+const newValue = 2;\n // context";
  const setup=await testRender(()=>(
    <NativeWorkspaceView project="C:/work/studio" runId="studio" mode="managed"
      transcript={["canonical transcript fallback"]} structuredByDefault={true}
      messages={[
        {id:"answer",role:"assistant",title:"assistant",status:"completed",parts:[{id:"answer-part",type:"text",text:"## Native result\n- Review output\n~~~ts\nconst value = 1;\n~~~"}]},
        {id:"change",role:"file",title:"Patch",status:"completed",metadata:{diff:patch},parts:[{id:"change-part",type:"file-change",text:"demo.ts"}]},
      ]}
      status={{runtimeStatus:"connected",settings:{model:"mock-model",reasoningEffort:"high"}}}
      interactions={[]} onShowSessions={()=>{}} onShowAgents={()=>{}}/>
  ),{width,height:40});
  try {
    await setup.renderOnce();
    return setup.captureCharFrame();
  } finally {setup.renderer.destroy();}
}

export async function smokeRenderOpenTuiWorkbench(): Promise<{wide: string; narrow: string}> {
  const frames: string[] = [];
  for (const size of [{width: 140, height: 42}, {width: 60, height: 22}]) {
    const setup = await testRender(() => (
      <NativeWorkspaceView
        project="C:/work/中文项目/supercodex"
        runId="workbench-smoke"
        mode="managed"
        transcript={["[operator] inspect the native Goal", "[assistant] Native continuation stays visible."]}
        status={{
          runtimeStatus: "connected",
          settings: {model: "mock-model", reasoningEffort: "persistent", sandbox: "read-only", approvalPolicy: "on-request"},
          nativeGoal: {status: "active", objective: "Verify native UI"},
          nativeAgentCount: 1,
          nativeAgents: [{name: "Explorer", status: "running"}],
          nativePlan: [{step: "Inspect layout", status: "completed"}],
        }}
        interactions={[]}
      />
    ), size);
    try {
      await setup.renderOnce();
      frames.push(setup.captureCharFrame());
    } finally {
      setup.renderer.destroy();
    }
  }
  return {wide: frames[0]!, narrow: frames[1]!};
}

export async function smokeRenderOpenTui(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      transcript={["user: hello", "assistant: working"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "running" }}
      interactions={[]}
      sessionActive={true}
    />
  ), { width: 100, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiPanels(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      inputValue="/"
      transcript={["system: choose a command or answer the request"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "running" }}
      interactions={[
        {
          id: "interaction-1",
          requestId: 1,
          method: "item/commandExecution/requestApproval",
          status: "pending",
          title: "Command Approval",
          summary: "npm test",
          choices: [
            { id: "accept", label: "accept", response: { decision: "accept" } },
            { id: "decline", label: "decline", response: { decision: "decline" } },
          ],
          params: {},
          createdAt: "2026-05-01T00:00:00.000Z",
          respondedAt: null,
          handledAt: null,
        },
      ]}
    />
  ), { width: 100, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiResumePicker(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="default"
      mode="managed"
      transcript={["system: resume picker smoke"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "idle" }}
      interactions={[]}
      picker={resumeSessionsPicker([
        fakeRunSession("session-2026-05-01T09-02-50-057Z-edb26450", "019de2c7-3899-7943-b31e-151cb1462631", "success", "2026-05-01T09:16:24.871Z"),
        fakeRunSession("default", "019de246-1d38-70d0-918c-4318bcf9e64a", "failed", "2026-05-01T06:59:38.707Z"),
      ], "default")}
      pickerSelection={0}
    />
  ), { width: 96, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiSecondaryCommandPicker(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="default"
      mode="managed"
      transcript={["system: secondary command picker smoke"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5", reasoningEffort: "medium" }, runtimeStatus: "idle" }}
      interactions={[]}
      picker={reasoningEffortPicker("medium",fixtureCatalog()[0],{...emptyCatalog(),models:fixtureCatalog(),source:"native"})}
      pickerSelection={2}
    />
  ), { width: 96, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

function fixtureCatalog():NativeModel[]{
  return ["gpt-5.5","gpt-5.4-mini"].map((model,i)=>({id:model,model,displayName:model,description:"Fixture model",defaultReasoningEffort:"medium",isDefault:i===0,efforts:[{id:"medium",description:"Balanced"},{id:"high",description:"High"},{id:"xhigh",description:"Extra high"},{id:"persistent",description:"Persistent"}]}));
}

export async function smokeRenderOpenTuiModelPicker(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="default"
      mode="managed"
      transcript={["system: model picker smoke"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "idle" }}
      interactions={[]}
      picker={modelPicker("gpt-5.5",{...emptyCatalog(),models:fixtureCatalog(),source:"native"})}
      pickerSelection={0}
    />
  ), { width: 96, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiPermissionsPicker(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="default"
      mode="managed"
      transcript={["system: permissions picker smoke"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{
        mode: "execution",
        phase: "execution",
        settings: { sandbox: "danger-full-access", approvalPolicy: "never" },
        effectiveCodexConfig: { sandbox: "danger-full-access", approvalPolicy: "never" },
        runtimeStatus: "idle",
      }}
      interactions={[]}
      picker={permissionsPresetPicker({
        settings: { sandbox: "danger-full-access", approvalPolicy: "never" },
        effectiveCodexConfig: { sandbox: "danger-full-access", approvalPolicy: "never" },
      })}
      pickerSelection={0}
    />
  ), { width: 96, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeChooseSlashCommandWithEnter(): Promise<{ command: string; submit: boolean; input: string }> {
  return smokeChooseSlashCommandInputWithEnter("/");
}

export async function smokeChooseSlashPrefixCommandWithEnter(): Promise<{ command: string; submit: boolean; input: string }> {
  return smokeChooseSlashCommandInputWithEnter("/mo");
}

export async function smokeRouteOpenTuiStartCommand(): Promise<{ started: string[]; resumed: string[]; fresh: string[] }> {
  const transcript = new TuiTranscriptSource();
  const calls: { started: string[]; resumed: string[]; fresh: string[] } = { started: [], resumed: [], fresh: [] };
  const authManager = {
    async listAccounts() {
      return [];
    },
    async activeAccount() {
      return null;
    },
  } as unknown as CodexAuthManager;

  await handleOpenTuiCommand({
    commandLine: "/start saved-run",
    project: "C:\\repo",
    runId: "default",
    mode: "managed",
    authManager,
    transcript,
    publishTranscript: () => {},
    currentSessionTask: null,
    status: {},
    startSavedRun: async (runId) => {
      calls.started.push(runId);
    },
    resumeSavedRun: async (runId) => {
      calls.resumed.push(runId);
    },
    startFreshSession: async (prompt) => {
      calls.fresh.push(prompt ?? "");
    },
    startGoalSession: async () => {},
  });

  return calls;
}

async function smokeChooseSlashCommandInputWithEnter(inputValue: string): Promise<{ command: string; submit: boolean; input: string }> {
  let prompt: TextareaRenderable | undefined;
  let command = "";
  let submit = false;
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="default"
      mode="managed"
      transcript={["system: slash enter smoke"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "idle" }}
      interactions={[]}
      inputValue={inputValue}
      promptInputReady={(textarea) => {
        prompt = textarea;
      }}
      onCommandChoice={(suggestion, textarea, shouldSubmit) => {
        command = `/${suggestion.name}`;
        submit = shouldSubmit;
        if (shouldSubmit) {
          textarea.setText("");
        }
      }}
    />
  ), { width: 96, height: 30 });
  await setup.renderOnce();
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
  await setup.renderOnce();
  if (!prompt) {
    throw new Error("OpenTUI prompt textarea was not mounted.");
  }
  setup.mockInput.pressEnter();
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
  await setup.renderOnce();
  const result = { command, submit, input: prompt.plainText };
  setup.renderer.destroy();
  return result;
}

function fakeRunSession(runId: string, threadId: string, classification: string, updatedAt: string): RunSessionSummary {
  return {
    runId,
    root: `C:\\repo\\.supercodex\\runtime\\runs\\${runId}`,
    hasSession: true,
    hasRuntime: true,
    threadId,
    turnId: null,
    status: "finished",
    classification,
    updatedAt,
    mtimeMs: Date.parse(updatedAt),
  };
}

export async function smokeSubmitOpenTuiPromptMultiline(): Promise<string> {
  let submitted = "";
  let prompt: TextareaRenderable | undefined;
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      transcript={["system: compose a multiline prompt"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "idle" }}
      interactions={[]}
      promptInputReady={(textarea) => {
        prompt = textarea;
      }}
      onSubmit={(value) => {
        submitted = value;
      }}
    />
  ), { width: 100, height: 30, otherModifiersMode: true });
  await setup.renderOnce();
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
  await setup.renderOnce();
  if (!prompt) {
    throw new Error("OpenTUI prompt textarea was not mounted.");
  }
  prompt.insertText("first line");
  prompt.newLine();
  prompt.insertText("second line");
  prompt.submit();
  await setup.renderOnce();
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
  setup.renderer.destroy();
  return submitted;
}

export async function smokeRenderOpenTuiLongTranscript(): Promise<string> {
  const transcript = Array.from({ length: 80 }, (_, index) =>
    index === 79
      ? "[operator] final visible message with enough words to exercise OpenTUI word wrapping inside the session scrollbox"
      : `[codex item] transcript line ${index.toString().padStart(2, "0")}`,
  );
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      transcript={transcript}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "running" }}
      interactions={[]}
    />
  ), { width: 100, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiStructuredMessages(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      transcript={[]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      messages={[
        {
          id: "user-1",
          role: "user",
          title: "user",
          status: "completed",
          parts: [{ id: "user-1-part-1", type: "text", text: "please run the checks" }],
        },
        {
          id: "assistant-1",
          role: "assistant",
          title: "assistant",
          status: "completed",
          parts: [{ id: "assistant-1-part-1", type: "text", text: "running verification\n\nfirst paragraph stays first\nsecond paragraph stays second" }],
        },
        {
          id: "cmd-1",
          role: "command",
          title: "command",
          status: "completed",
          parts: [
            { id: "cmd-1-part-1", type: "command", text: "npm test" },
            { id: "cmd-1-part-2", type: "command-output", text: "48 passed" },
          ],
        },
        {
          id: "file-1",
          role: "file",
          title: "file change",
          status: "completed",
          parts: [{ id: "file-1-part-1", type: "file-change", text: "updated src/opentui/message-list.tsx" }],
        },
      ]}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "running" }}
      interactions={[]}
    />
  ), { width: 110, height: 34 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiMixedWidthAssistantText(): Promise<string> {
  const text = "对齐结果里有一个实际不一致：`.supercodex` 已标记交付并记录 commit/push，但三份要求严格遵守的架构/迁移文档仍写着 S18-T4 “open/pending”。这不是重新规划问题，是交付状态回写漏项；我会把这些文档和 FINAL_GOAL 澄清段同步到当前状态，然后跑边界/文档卫生验证。";
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="mixed-width"
      mode="managed"
      transcript={[]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      messages={[
        {
          id: "assistant-mixed-width",
          role: "assistant",
          title: "assistant",
          status: "completed",
          parts: [{ id: "assistant-mixed-width-part-1", type: "text", text }],
        },
      ]}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "running" }}
      interactions={[]}
    />
  ), { width: 100, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiResponsiveMetadata(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      transcript={["metadata stays visible"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      messages={[
        {
          id: "assistant-1",
          role: "assistant",
          title: "assistant",
          status: "completed",
          parts: [{ id: "assistant-1-part-1", type: "text", text: "metadata stays visible" }],
        },
      ]}
      status={{
        mode: "execution",
        phase: "execution",
        stage: "stage-22",
        task: "S22-T3",
        settings: { model: "gpt-5.5", reasoningEffort: "xhigh" },
        runtimeStatus: "running",
        activeAuth: "account-2",
        threadId: "019dded9-4175-7eb0-8037-28b6fcf8fede",
        turnId: "019dded9-4196-7042-aa41-dab9021cc7c4",
      }}
      interactions={[]}
    />
  ), { width: 72, height: 28 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiPrefersCanonicalTranscriptLines(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      transcript={["canonical line from transcript"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      messages={[
        {
          id: "stale-message",
          role: "assistant",
          title: "assistant",
          status: "completed",
          parts: [{ id: "stale-message-part", type: "text", text: "stale structured message" }],
        },
      ]}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "running" }}
      interactions={[]}
    />
  ), { width: 100, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiDialogHost(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      transcript={["dialog host smoke"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "running" }}
      interactions={[]}
      dialogs={[
        {
          id: "dialog-1",
          title: "Dialog Host",
          body: "Reusable overlay stack is active.",
          kind: "permission",
          actions: [
            { id: "cancel", label: "Cancel", variant: "muted" },
            { id: "continue", label: "Continue", variant: "primary" },
          ],
        },
      ]}
    />
  ), { width: 100, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiToastsAndErrorBoundary(): Promise<string> {
  const toastSetup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      transcript={["toast smoke"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "running" }}
      interactions={[]}
      toasts={[{ id: "toast-1", message: "Saved settings", variant: "success" }]}
    />
  ), { width: 100, height: 30 });
  await toastSetup.renderOnce();
  const toastFrame = toastSetup.captureCharFrame();
  toastSetup.renderer.destroy();

  const errorSetup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      transcript={["error smoke"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "running" }}
      interactions={[]}
      forceError="render failure"
    />
  ), { width: 100, height: 30 });
  await errorSetup.renderOnce();
  const errorFrame = errorSetup.captureCharFrame();
  errorSetup.renderer.destroy();
  return `${toastFrame}\n---error---\n${errorFrame}`;
}

export async function smokeRenderOpenTuiCustomTheme(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      transcript={["theme config smoke"]}
      tuiConfig={{
        theme: "opencode",
        themeMode: "light",
        resolvedMode: "light",
        mouse: false,
        targetFps: 30,
        colors: { primary: "#3b7dd8", panel: "#f5f5f5" },
        sourceFiles: ["C:\\repo\\.supercodex\\tui.json"],
      }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "idle" }}
      interactions={[]}
    />
  ), { width: 100, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiViewportMatrix(): Promise<string> {
  const frames: string[] = [];
  const sizes = [
    { width: 60, height: 22 },
    { width: 96, height: 30 },
    { width: 140, height: 42 },
  ];
  for (const size of sizes) {
    const setup = await testRender(() => (
      <NativeWorkspaceView
        project="C:\\repo"
        runId={`matrix-${size.width}x${size.height}`}
        mode="managed"
        inputValue="matrix input"
        transcript={Array.from({ length: 64 }, (_, index) => `matrix ${size.width}x${size.height} transcript ${index}`)}
        messages={[
          {
            id: `matrix-message-${size.width}`,
            role: "assistant",
            title: "assistant",
            status: "completed",
            parts: [{ id: "part-1", type: "text", text: `matrix ${size.width}x${size.height} message block stays framed` }],
          },
        ]}
        tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
        status={{
          mode: "execution",
          phase: "execution",
          stage: "stage-24",
          task: "S24-T3",
          settings: { model: "gpt-5.5", reasoningEffort: "xhigh" },
          runtimeStatus: "running",
        }}
        interactions={[]}
        dialogs={[
          {
            id: `matrix-dialog-${size.width}`,
            title: "Viewport Matrix",
            body: `Dialog remains inside ${size.width}x${size.height}.`,
            kind: "info",
            actions: [{ id: "close", label: "Close", variant: "primary" }],
          },
        ]}
        toasts={[{ id: `matrix-toast-${size.width}`, message: "Matrix toast", variant: "info" }]}
      />
    ), size);
    await setup.renderOnce();
    frames.push(setup.captureCharFrame());
    setup.renderer.destroy();
  }
  return frames.join("\n---viewport---\n");
}

export async function smokeRenderOpenTuiRunningControls(): Promise<string> {
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="running-controls"
      mode="managed"
      transcript={["[operator] inspect runtime state", "[codex turn] running"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{
        mode: "execution",
        phase: "execution",
        settings: { model: "gpt-5.5", reasoningEffort: "xhigh" },
        runtimeStatus: "running",
      }}
      interactions={[]}
      sessionActive={true}
      picker={stopConfirmationPicker()}
    />
  ), { width: 110, height: 32 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeOperateStopPickerWithKeyboard(): Promise<{ action: string; frame: string }> {
  let action = "";
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="running-controls"
      mode="managed"
      transcript={["[codex turn] running"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{
        mode: "execution",
        phase: "execution",
        settings: { model: "gpt-5.5", reasoningEffort: "xhigh" },
        runtimeStatus: "running",
      }}
      interactions={[]}
      sessionActive={true}
      picker={stopConfirmationPicker()}
      onPickerChoice={(optionId) => {
        action = optionId;
      }}
    />
  ), { width: 110, height: 32 });
  await setup.renderOnce();
  setup.mockInput.pressArrow("down");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.mockInput.pressEnter();
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
  await setup.renderOnce();
  setup.renderer.destroy();
  return { action, frame };
}

export async function smokeOperateCodexInteractionPickerWithKeyboard(): Promise<{ choice: string; frame: string }> {
  let choice = "";
  const setup = await testRender(() => (
    <NativeWorkspaceView
      project="C:\\repo"
      runId="interaction-controls"
      mode="managed"
      transcript={["[codex turn] awaiting approval"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{
        mode: "execution",
        phase: "execution",
        settings: { model: "gpt-5.5", reasoningEffort: "xhigh" },
        runtimeStatus: "running",
      }}
      interactions={[
        {
          id: "interaction-approval",
          requestId: 8,
          method: "item/commandExecution/requestApproval",
          status: "pending",
          title: "Command Approval",
          summary: "npm test",
          choices: [
            { id: "accept", label: "accept", response: { decision: "accept" } },
            { id: "accept-session", label: "accept for session", response: { decision: "acceptForSession" } },
            { id: "decline", label: "decline", response: { decision: "decline" } },
          ],
          params: {},
          createdAt: "2026-05-01T00:00:00.000Z",
          respondedAt: null,
          handledAt: null,
        },
      ]}
      sessionActive={true}
      onInteractionChoice={(choiceId) => {
        choice = choiceId;
      }}
    />
  ), { width: 110, height: 32 });
  await setup.renderOnce();
  setup.mockInput.pressArrow("down");
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.mockInput.pressEnter();
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
  await setup.renderOnce();
  setup.renderer.destroy();
  return { choice, frame };
}

export async function smokeRenderOpenTuiTranscriptUpdateBurst(): Promise<{ frame: string; durationMs: number }> {
  let setLines!: (lines: string[]) => void;
  let setMessages!: (messages: TuiMessage[]) => void;
  const BurstView = () => {
    const [lines, updateLines] = createSignal(["burst update 0"]);
    const [messages, updateMessages] = createSignal<TuiMessage[]>([]);
    setLines = updateLines;
    setMessages = updateMessages;
    return (
      <NativeWorkspaceView
        project="C:\\repo"
        runId="burst"
        mode="managed"
        transcript={lines()}
        messages={messages()}
        tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
        status={{
          mode: "execution",
          phase: "execution",
          stage: "stage-24",
          task: "S24-T3",
          settings: { model: "gpt-5.5" },
          runtimeStatus: "running",
        }}
        interactions={[]}
      />
    );
  };
  const setup = await testRender(() => <BurstView />, { width: 110, height: 32 });
  await setup.renderOnce();
  const start = performance.now();
  for (let index = 1; index <= 24; index++) {
    setLines(Array.from({ length: 40 }, (_, line) => `burst update ${index} line ${line}`));
    setMessages([
      {
        id: `burst-${index}`,
        role: "assistant",
        title: "assistant",
        status: "running",
        parts: [{ id: `burst-${index}-part`, type: "text", text: `burst update ${index} message remains stable` }],
      },
    ]);
    await setup.renderOnce();
  }
  const durationMs = performance.now() - start;
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return { frame, durationMs };
}

/** Test the production runtime, not a standalone picker. No real model calls. */
export async function smokeOperateNativeWorkspace():Promise<{home:string;model:string;changed:string;history:string;newHome:string;menus:string[];launches:number;continuedThread:string;oldPending:number;newPending:string[]}>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-workspace-render-"));
  const manager=new CodexAuthManager({root:join(project,"auth"),codexHome:join(project,"codex")});
  let prompt:TextareaRenderable|undefined;
  let launches=0,continuedThread="";
  let newPending:string[]=[];
  let setup:Awaited<ReturnType<typeof testRender>>|undefined;
  try{
    await saveTuiLanguage(project,"en");
    const history=join(project,"history.jsonl");
    await writeFile(history,JSON.stringify({type:"response_item",payload:{type:"message",role:"assistant",content:[{type:"output_text",text:"Saved conversation content"}]}})+"\n","utf8");
    await saveSessionRecord(project,{thread_id:"saved-native-thread",nativeSessionPath:history,goal_status:"active"},"saved-run");
    await saveRuntimeRecord(project,{status:"running",thread_id:"saved-native-thread",turn_id:"stale-turn"},"saved-run");
    await requestSteer(project,"OLD pending instruction","saved-run");
    await captureInteractionRequest(project,{id:8,method:"item/commandExecution/requestApproval",params:{command:"old approval",threadId:"saved-native-thread",turnId:"stale-turn"}},"saved-run");
    setup=await testRender(()=><OpenTuiRuntime project={project} initialRunId="default" mode="managed" authManager={manager}
      appServerOptions={defaultAppServerOptions} initialTuiConfig={{locale:"en",language:"en",theme:"studio"}} onExit={()=>{}}
      onPromptReady={input=>prompt=input} catalogLoader={async()=>fixtureCatalog()} metadataReader={async()=>{throw Error("local history fixture");}}
      sessionRunner={async input=>{launches++;const state=await loadNativeSessionState(project,input.runId);continuedThread=String(state.session.thread_id??"");newPending=(await readPendingControls(project,input.runId)).map(c=>String(c.message??""));return 0;}}/>,{width:120,height:36});
    const render=async()=>{await setup!.renderOnce();return setup!.captureCharFrame();};
    const wait=async(predicate:(frame:string)=>boolean,label:string)=>{
      const start=Date.now();let frame="";
      while(Date.now()-start<5000){frame=await render();if(predicate(frame))return frame;await new Promise(r=>setTimeout(r,15));}
      throw new Error("Workspace fixture timeout: "+label+"\n"+frame);
    };
    const enter=async(value:string)=>{
      if(!prompt)throw Error("Missing workspace composer");
      prompt.setText(value);prompt.gotoBufferEnd();prompt.focus();
      await render();setup!.mockInput.pressEnter();await new Promise(r=>setTimeout(r,20));await render();
    };
    const down=async()=>{setup!.mockInput.pressArrow("down");await render();};
    const choose=async()=>{setup!.mockInput.pressEnter();await new Promise(r=>setTimeout(r,20));await render();};
    const home=await wait(f=>f.includes("New session")&&f.includes("gpt-5.5"),"initial native model list");
    await enter("/model");
    const model=await wait(f=>f.includes("Slash commands > /model")&&f.includes("gpt-5.4-mini"),"model picker");
    for(let i=0;i<8;i++){const frame=await render();if(frame.split("\n").some(row=>row.trimStart().startsWith("> ")&&row.includes("gpt-5.4-mini")))break;await down();}
    await choose();
    const changed=await wait(f=>f.includes("Model set for next turn: gpt-5.4-mini")&&!f.includes("Slash commands > /model"),"selected model feedback");
    const menus:string[]=[];
    for(const [command,title] of [["/reasoning","Slash commands > /reasoning"],["/permissions","Slash commands > /permissions"],["/sandbox","Slash commands > /sandbox"],["/approval","Slash commands > /approval"],["/persistent","Persistent"],["/route","Account routing"],["/language","Select interface language"]]){
      await enter(command!);
      await wait(f=>f.includes(title!),command!+" opens");
      menus.push(command!);
      // Apply the current valid selection rather than introducing test-only
      // keyboard APIs; each menu must close after one Enter.
      await choose();
      await wait(f=>!f.includes(title!)||command==="/persistent"||command==="/route",command!+" closes");
    }
    await enter("/start saved-run");
    const historyFrame=await wait(f=>f.includes("Saved conversation content")&&f.includes("Saved session"),"passive history");
    if(launches!==0)throw Error("Home or history executed a native session");
    if(historyFrame.includes("old approval")||historyFrame.includes("Command Approval"))throw Error("Stale interaction visible in history");
    await enter("/new");
    const newHome=await wait(f=>f.includes("New session")&&!f.includes("Saved conversation content"),"blank new workspace");
    if(launches!==0)throw Error("Blank /new executed a session");
    await enter("/sessions");
    await wait(f=>f.includes("Resume Sessions")&&f.includes("saved-run"),"history picker");
    await choose();
    await wait(f=>f.includes("Saved conversation content")&&f.includes("Saved session"),"history selection");
    await enter("Continue explicitly");
    await wait(()=>launches===1&&continuedThread==="saved-native-thread"&&newPending.includes("Continue explicitly"),"explicit continuation");
    const oldPending=(await readPendingControls(project,"saved-run")).length;
    return {home,model,changed,history:historyFrame,newHome,menus,launches,continuedThread,oldPending,newPending};
  }finally{
    setup?.renderer.destroy();
    await new Promise(r=>setTimeout(r,30));
    await rm(project,{recursive:true,force:true}).catch(()=>{});
  }
}

/** Production renderer + actual child-process JSON-RPC transport, no inference. */
export async function smokeNativeModelSelectors():Promise<{home:string;models:string;efforts:string;changed:string;methods:string[];launches:number;saved:JsonObject}>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-native-selectors-"));
  const manager=new CodexAuthManager({root:join(project,"auth"),codexHome:join(project,"codex")});
  const trace=join(project,"methods.txt");
  const fixture=fileURLToPath(new URL("./fixtures/native-app-server"+(import.meta.url.endsWith(".tsx")?".ts":".js"),import.meta.url));
  const appServerOptions={...defaultAppServerOptions,codexBin:process.execPath,codexArgsPrefix:[fixture,"--catalog-only",trace,"--selector-catalog"],streamConsole:false,startupTimeoutSeconds:5};
  let prompt:TextareaRenderable|undefined;
  let launches=0;
  let setup:Awaited<ReturnType<typeof testRender>>|undefined;
  const render=async()=>{await setup!.renderOnce();return setup!.captureCharFrame();};
  const wait=async(predicate:(frame:string)=>boolean,label:string)=>{
    const start=Date.now();let frame="";
    while(Date.now()-start<6000){frame=await render();if(predicate(frame))return frame;await new Promise(r=>setTimeout(r,15));}
    throw Error("Native selector fixture timeout: "+label+"\n"+frame);
  };
  const enter=async(command:string)=>{
    if(!prompt)throw Error("Missing workspace composer");
    prompt.setText(command);prompt.gotoBufferEnd();prompt.focus();await render();setup!.mockInput.pressEnter();
    await new Promise(r=>setTimeout(r,20));await render();
  };
  const select=async(label:string)=>{
    for(let i=0;i<12;i++){
      const frame=await render();
      if(frame.split("\n").some(row=>row.trimStart().startsWith("> ")&&row.includes(label))){
        setup!.mockInput.pressEnter();await new Promise(r=>setTimeout(r,20));return;
      }
      setup!.mockInput.pressArrow("down");await render();
    }
    throw Error("Could not select "+label);
  };
  const prefs=()=>readJson<JsonObject>(join(project,".supercodex","workspace-preferences.json"),{});
  try{
    await saveTuiLanguage(project,"en");
    setup=await testRender(()=><OpenTuiRuntime project={project} initialRunId="default" mode="managed" authManager={manager}
      appServerOptions={appServerOptions} initialTuiConfig={{locale:"en",language:"en",theme:"studio"}} onExit={()=>{}}
      onPromptReady={input=>prompt=input} sessionRunner={async()=>{launches++;return 1;}}/>,{width:120,height:36});
    const home=await wait(f=>f.includes("fixture-alpha")&&f.includes("low")&&f.includes("New session"),"startup model/list");
    await enter("/model");
    const models=await wait(f=>f.includes("Slash commands > /model")&&f.includes("fixture-alpha")&&f.includes("fixture-beta"),"model/list choices");
    if(/Enter model ID|Use configured default|Verify on use|Unverified preset|Refresh catalog/.test(models))throw Error("Unexpected non-model choices");
    await select("fixture-beta");
    await wait(f=>!f.includes("Slash commands > /model")&&f.includes("fixture-beta ▾")&&f.includes("medium ▾"),"switch to native model default effort");
    await enter("/reasoning");
    const efforts=await wait(f=>f.includes("Slash commands > /reasoning")&&f.includes("persistent")&&f.includes("max"),"selected model's thinking depths");
    if(/Unverified preset|Enter effort ID|Use configured default|Verify on use|^\s*[* >]+\s*\d+\.\s+(?:low|high)\s/m.test(efforts))throw Error("Non-native effort choices");
    await select("max");
    const changed=await wait(f=>!f.includes("Slash commands > /reasoning")&&f.includes("fixture-beta ▾")&&f.includes("max ▾"),"saved selection");
    const start=Date.now();let saved=await prefs();
    while((saved.model!=="fixture-beta"||saved.reasoningEffort!=="max")&&Date.now()-start<5000){await new Promise(r=>setTimeout(r,20));saved=await prefs();}
    if(saved.model!=="fixture-beta"||saved.reasoningEffort!=="max")throw Error("Native settings not persisted");
    const methods=(await readFile(trace,"utf8")).trim().split(/\r?\n/);
    if(methods.join(",")!=="initialize,initialized,model/list"||launches!==0)throw Error("Unexpected transport calls: "+methods.join(","));
    return {home,models,efforts,changed,methods,launches,saved};
  }finally{
    setup?.renderer.destroy();
    await new Promise(r=>setTimeout(r,30));
    await rm(project,{recursive:true,force:true}).catch(()=>{});
  }
}

/** Exercise native history browsing and rename through the real stdio adapter. */
export async function smokeNativeThreadWorkspace():Promise<{list:string;history:string;renamed:string;home:string;methods:string[];launches:number}>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-native-history-"));
  const manager=new CodexAuthManager({root:join(project,"auth"),codexHome:join(project,"codex")});
  const trace=join(project,"methods.txt");
  const fixture=fileURLToPath(new URL("./fixtures/native-app-server"+(import.meta.url.endsWith(".tsx")?".ts":".js"),import.meta.url));
  const appServerOptions={...defaultAppServerOptions,codexBin:process.execPath,codexArgsPrefix:[fixture,"--catalog-only",trace,"--history-catalog"],streamConsole:false,startupTimeoutSeconds:5};
  let prompt:TextareaRenderable|undefined;
  let launches=0;
  let setup:Awaited<ReturnType<typeof testRender>>|undefined;
  const render=async()=>{await setup!.renderOnce();return setup!.captureCharFrame();};
  const wait=async(predicate:(frame:string)=>boolean,label:string)=>{
    const start=Date.now();let frame="";
    while(Date.now()-start<6000){frame=await render();if(predicate(frame))return frame;await new Promise(r=>setTimeout(r,15));}
    throw Error("Native history fixture timeout: "+label+"\n"+frame);
  };
  const enter=async(command:string)=>{
    if(!prompt)throw Error("Missing workspace composer");
    prompt.setText(command);prompt.gotoBufferEnd();prompt.focus();await render();setup!.mockInput.pressEnter();
    await new Promise(r=>setTimeout(r,20));await render();
  };
  try{
    await saveTuiLanguage(project,"en");
    setup=await testRender(()=><OpenTuiRuntime project={project} initialRunId="default" mode="managed" authManager={manager}
      appServerOptions={appServerOptions} initialTuiConfig={{locale:"en",language:"en",theme:"studio"}} onExit={()=>{}}
      onPromptReady={input=>prompt=input} sessionRunner={async()=>{launches++;return 1;}}/>,{width:120,height:36});
    await wait(f=>f.includes("New session")&&f.includes("mock"),"startup");
    await enter("/sessions");
    const list=await wait(f=>f.includes("Resume Sessions")&&f.includes("Terrain work")&&f.includes("Castle design"),"native directory");
    if(list.includes("Other project"))throw Error("Unrelated project in directory");
    setup.mockInput.pressEnter();
    const history=await wait(f=>f.includes("Saved session")&&f.includes("Native saved request")&&f.includes("Native saved response"),"native thread/read");
    await enter("/rename Terrain review");
    const renamed=await wait(f=>f.includes("Terrain review")&&f.includes("Session renamed"),"native rename");
    await enter("/new");
    const home=await wait(f=>f.includes("New session")&&!f.includes("Native saved response"),"new draft");
    await enter("/sessions");
    await wait(f=>f.includes("Terrain review")&&f.includes("Castle design"),"updated native directory");
    const methods=(await readFile(trace,"utf8")).trim().split(/\r?\n/);
    if(launches!==0||methods.some(m=>!["initialize","initialized","model/list","thread/list","thread/read","thread/name/set"].includes(m))||
       methods.filter(m=>m==="thread/list").length!==4||methods.filter(m=>m==="thread/read").length!==1||
       methods.filter(m=>m==="thread/name/set").length!==1)throw Error("Unexpected history RPCs: "+methods.join(","));
    return {list,history,renamed,home,methods,launches};
  }finally{
    setup?.renderer.destroy();
    await new Promise(r=>setTimeout(r,30));
    await rm(project,{recursive:true,force:true}).catch(()=>{});
  }
}

/** Two independent real stdio children, both requesting approval with the same
 * JSON-RPC ID. No model calls: the fixture observes exact thread ownership. */
export async function smokeParallelSessionTabs():Promise<{waiting:string;alpha:string;beta:string;draft:string;methods:JsonObject[]}>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-parallel-tabs-"));
  const manager=new CodexAuthManager({root:join(project,"auth"),codexHome:join(project,"codex")});
  const trace=join(project,"trace.jsonl");
  const fixture=fileURLToPath(new URL("./fixtures/native-app-server"+(import.meta.url.endsWith(".tsx")?".ts":".js"),import.meta.url));
  const options={...defaultAppServerOptions,codexBin:process.execPath,codexArgsPrefix:[fixture,"--parallel-workspace",trace],streamConsole:false,startupTimeoutSeconds:5};
  let prompt:TextareaRenderable|undefined;
  let setup:Awaited<ReturnType<typeof testRender>>|undefined;
  let exited=false;
  const render=async()=>{await setup!.renderOnce();return setup!.captureCharFrame();};
  const wait=async(predicate:(frame:string)=>boolean,label:string)=>{
    const start=Date.now();let frame="";
    while(Date.now()-start<10000){frame=await render();if(predicate(frame))return frame;await new Promise(r=>setTimeout(r,25));}
    throw Error("Parallel workspace fixture timeout: "+label+"\n"+frame);
  };
  const enter=async(command:string)=>{
    if(!prompt)throw Error("Missing workspace composer");
    prompt.setText(command);prompt.gotoBufferEnd();prompt.focus();await render();setup!.mockInput.pressEnter();
    await new Promise(r=>setTimeout(r,20));await render();
  };
  const next=async()=>{setup!.mockInput.pressKey("F8");await render();};
  const methods=async()=> (await readFile(trace,"utf8").catch(()=>"")).trim().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line) as JsonObject);
  try{
    await saveTuiLanguage(project,"en");
    setup=await testRender(()=><OpenTuiRuntime project={project} initialRunId="default" mode="managed" authManager={manager}
      appServerOptions={options} initialTuiConfig={{locale:"en",language:"en",theme:"studio"}} onExit={()=>{exited=true;}}
      onPromptReady={input=>prompt=input}/>,{width:120,height:36});
    await wait(f=>f.includes("New session")&&f.includes("mock"),"startup");
    await enter("Alpha task");
    await wait(f=>f.includes("Command Approval")&&f.includes("check Alpha task"),"alpha pending");
    // Switch away from a native approval without dismissing or answering it.
    setup.mockInput.pressKey("F5");
    await wait(f=>f.includes("Resume Sessions")&&f.includes("+ New session"),"workspace navigation from approval");
    setup.mockInput.pressKey("END");await render();setup.mockInput.pressEnter();
    await wait(f=>f.includes("New session")&&f.includes("! Alpha task")&&!f.includes("check Alpha task"),"new tab");
    await enter("Beta task");
    const waiting=await wait(f=>f.includes("check Beta task")&&f.includes("! Alpha task")&&f.includes("! Beta task"),"two pending threads");
    let seen=await methods();
    if(seen.filter(m=>m.method==="turn/start").length!==2||seen.some(m=>m.method==="turn/interrupt"||m.method==="thread/resume"||m.response))throw Error("Navigation triggered execution or approval");
    await next();
    await wait(f=>f.includes("check Alpha task")&&!f.includes("check Beta task"),"alpha selected");
    setup.mockInput.pressEnter();
    const alpha=await wait(f=>f.includes("Result Alpha task accept")&&!f.includes("Command Approval")&&f.includes("! Beta task"),"alpha approval isolated");
    // A draft belongs to the tab, including when the other tab has a pending request.
    if(!prompt)throw Error("Missing draft composer");
    prompt.setText("unsent alpha draft");prompt.gotoBufferEnd();await render();
    await next();await wait(f=>f.includes("check Beta task")&&!f.includes("unsent alpha draft"),"beta selected");
    setup.mockInput.pressArrow("down");await render();
    setup.mockInput.pressEnter();
    const beta=await wait(f=>f.includes("Result Beta task decline")&&!f.includes("Command Approval")&&!f.includes("Result Alpha task accept"),"beta approval isolated");
    await next();const draft=await wait(f=>f.includes("unsent alpha draft")&&f.includes("Result Alpha task accept")&&!f.includes("Result Beta task decline"),"alpha draft restored");
    seen=await methods();
    const responses=seen.filter(m=>m.response);
    if(responses.length!==2||responses[0]?.decision!=="accept"||responses[1]?.decision!=="decline"||responses[0]?.pid===responses[1]?.pid)throw Error("Incorrect approval ownership");
    // Close only the selected idle connection; the other tab remains available.
    await enter("/close");
    await wait(f=>f.includes("Result Beta task decline")&&!f.includes("unsent alpha draft"),"close selected tab");
    await enter("/exit");await wait(()=>exited,"exit closes remaining connections");
    return {waiting,alpha,beta,draft,methods:seen};
  }finally{
    if(setup&&!exited){try{await enter("/exit");await wait(()=>exited,"fixture cleanup");}catch{}}
    setup?.renderer.destroy();
    await new Promise(r=>setTimeout(r,30));
    await rm(project,{recursive:true,force:true}).catch(()=>{});
  }
}

/** Keep live partial answers across tabs, but never restore them after the owner ends. */
export async function smokeFinishedInteractionCache():Promise<{partial:string;restored:string;ended:string;attached:string}>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-finished-question-tabs-"));
  const manager=new CodexAuthManager({root:join(project,"auth"),codexHome:join(project,"codex")});
  let setup:Awaited<ReturnType<typeof testRender>>|undefined;
  let prompt:TextareaRenderable|undefined;
  let owner="";
  let release!:()=>void;
  const finish=new Promise<void>(resolve=>{release=resolve;});
  let runnerDone:Promise<void>|undefined;
  const render=async()=>{await setup!.renderOnce();return setup!.captureCharFrame();};
  const wait=async(predicate:(frame:string)=>boolean,label:string)=>{
    const start=Date.now();let frame="";
    while(Date.now()-start<8000){frame=await render();if(predicate(frame))return frame;await new Promise(r=>setTimeout(r,25));}
    throw Error("Finished interaction fixture timeout: "+label+"\n"+frame);
  };
  const enter=async(value:string)=>{
    if(!prompt)throw Error("Missing workspace composer");
    prompt.setText(value);prompt.gotoBufferEnd();prompt.focus();await render();setup!.mockInput.pressEnter();
    await new Promise(r=>setTimeout(r,20));await render();
  };
  const next=async()=>{setup!.mockInput.pressKey("F8");await render();};
  try{
    await saveTuiLanguage(project,"en");
    setup=await testRender(()=><OpenTuiRuntime project={project} initialRunId="default" mode="managed" authManager={manager}
      appServerOptions={defaultAppServerOptions} initialTuiConfig={{locale:"en",language:"en",theme:"studio"}} onExit={()=>{}}
      onPromptReady={input=>prompt=input} catalogLoader={async()=>fixtureCatalog()} metadataReader={async()=>{throw Error("local fixture");}}
      sessionRunner={input=>{
        owner=input.runId;
        runnerDone=(async()=>{
          await saveRuntimeRecord(project,{status:"running",thread_id:"question-thread",turn_id:"question-turn"},owner);
          await captureInteractionRequest(project,{id:90,method:"item/tool/requestUserInput",params:{threadId:"question-thread",turnId:"question-turn",questions:[
            {id:"first",question:"Select first stage",options:[{label:"Stage A"},{label:"Stage B"}]},
            {id:"second",question:"Select second stage",options:[{label:"Stage C"},{label:"Stage D"}]},
          ]}},owner);
          await finish;
          // Simulate a finished run whose old request file remains on disk.
          await saveRuntimeRecord(project,{status:"finished",thread_id:"question-thread"},owner);
        })();
        return runnerDone.then(()=>0);
      }}/>,{width:120,height:36});
    await wait(f=>f.includes("New session")&&f.includes("gpt-5.5"),"startup");
    await enter("Question session");
    await wait(f=>f.includes("Select first stage"),"first native question");
    setup.mockInput.pressEnter();
    const partial=await wait(f=>f.includes("Select second stage"),"partial answer");
    setup.mockInput.pressKey("F5");
    await wait(f=>f.includes("Resume Sessions")&&f.includes("+ New session"),"session navigation");
    setup.mockInput.pressKey("END");await render();setup.mockInput.pressEnter();
    await wait(f=>f.includes("New session")&&f.includes("! Question session")&&!f.includes("Select second stage"),"second tab");
    if(!prompt)throw Error("Missing draft composer");
    prompt.setText("independent composer draft");prompt.gotoBufferEnd();await render();
    await next();
    const restored=await wait(f=>f.includes("Codex question 2/2")&&f.includes("Reply to Codex"),"live partial answer restored");
    await next();
    await wait(f=>f.includes("independent composer draft")&&!f.includes("Select second stage"),"background question tab");
    release();
    await runnerDone;
    await wait(f=>f.includes("independent composer draft")&&!f.includes("! Question session"),"background connection finished");
    await next();
    const ended=await wait(f=>f.includes("Question session")&&f.includes("Ready")&&!f.includes("Codex question 1/2")&&!f.includes("Codex question 2/2")&&!f.includes("Reply to Codex")&&!f.includes("Waiting for input"),"finished cache not restored");
    setup.renderer.destroy();setup=undefined;
    await new Promise(r=>setTimeout(r,50));
    await patchSessionSettings(project,{model:"finished-fixture-model"},owner);
    await captureInteractionRequest(project,{id:91,method:"item/commandExecution/requestApproval",params:{command:"expired fixture command",availableDecisions:["accept","decline"]}},owner);
    setup=await testRender(()=><OpenTuiRuntime project={project} initialRunId={owner} mode="attach" authManager={manager}
      appServerOptions={defaultAppServerOptions} initialTuiConfig={{locale:"en",language:"en",theme:"studio"}} onExit={()=>{}}
      onPromptReady={input=>prompt=input}/>,{width:120,height:36});
    const attached=await wait(f=>f.includes("finished-fixture-model")&&!f.includes("Select first stage")&&!f.includes("Select second stage")&&!f.includes("expired fixture command")&&!f.includes("Command Approval"),"finished direct attach");
    return {partial,restored,ended,attached};
  }finally{
    release();
    await runnerDone?.catch(()=>{});
    setup?.renderer.destroy();
    await new Promise(r=>setTimeout(r,30));
    await rm(project,{recursive:true,force:true}).catch(()=>{});
  }
}
