import { fitSessionTabs } from "../src/opentui/session-tabs";
import { smokeOperateNativeWorkspace, smokeNativeModelSelectors, smokeNativeThreadWorkspace, smokeParallelSessionTabs, smokeFinishedInteractionCache } from "./opentui-fixtures";
import { smokeLocalizedCommands, smokeLocalizedSwitch } from "./opentui-fixtures";
import { commandAvailable, slashCommandSuggestions } from "../src/tui-commands";
import { tr } from "../src/tui-i18n";
import { displayCellWidth as localeCells } from "../src/display-width";
import { describe, expect, test } from "bun:test";
import type { AgentToastRecord } from "../src/opentui/toast";
import { formatSuggestionRow } from "../src/opentui/autocomplete";
import { messagePartDisplayLines } from "../src/opentui/message-list";
import { wrapTranscriptLineForDisplay, transcriptRole, transcriptBlockGap } from "../src/opentui/session-view";
import { pickerPanelLayout,workspaceInputLayout } from "../src/opentui/input-layout";
import { smokeDockedSelectors } from "./opentui-fixtures";
import { fitFooterItems, compactSessionFields } from "../src/opentui/footer";
import { hasNativeSidebarContent } from "../src/opentui/status-sidebar";
import { pushToast, removeToastById, stableSidebarWidth, workbenchSidebarWidth, fitWorkbenchPair, stopConfirmationPicker } from "../src/opentui-app";
import { localizePicker } from "../src/opentui/localize-picker";
import { smokeChooseSlashCommandWithEnter, smokeChooseSlashPrefixCommandWithEnter, smokeOperateCodexInteractionPickerWithKeyboard, smokeOperateStopPickerWithKeyboard, smokeRenderOpenTui, smokeRenderOpenTuiCustomTheme, smokeRenderOpenTuiDialogHost, smokeRenderOpenTuiLongTranscript, smokeRenderOpenTuiMixedWidthAssistantText, smokeRenderOpenTuiModelPicker, smokeRenderOpenTuiPanels, smokeRenderOpenTuiPermissionsPicker, smokeRenderOpenTuiPrefersCanonicalTranscriptLines, smokeRenderOpenTuiResponsiveMetadata, smokeRenderOpenTuiResumePicker, smokeRenderOpenTuiRunningControls, smokeRenderOpenTuiSecondaryCommandPicker, smokeRenderOpenTuiStructuredMessages, smokeRenderOpenTuiToastsAndErrorBoundary, smokeRenderOpenTuiTranscriptUpdateBurst, smokeRenderOpenTuiViewportMatrix, smokeRouteOpenTuiStartCommand, smokeSubmitOpenTuiPromptMultiline, smokeRenderOpenTuiWorkbench, smokeRenderOpenTuiStudio, smokeOperateActivityInspector } from "./opentui-fixtures";
import { displayCellWidth } from "../src/display-width";
import { SUPERCODEX_VERSION } from "../src/version";
import { testRender } from "@opentui/solid";
import { NativeDiffView } from "../src/opentui/diff-view";
import { themeForStatus } from "../src/opentui/theme";
import { diffMode, parseUnifiedDiff, markdownRows, observedToolState, filterSavedSessions, nativeDiff, activityGlyph } from "../src/opentui/studio-layout";
import type { RunSessionSummary } from "../src/run-sessions";

describe("OpenTUI frontend", () => {
  test("native sidebar ignores milestone state and footer retains security warnings",()=>{
    expect(hasNativeSidebarContent({stage:"stage-1",task:"T1",nextWork:"old",mode:"execution"})).toBe(false);
    expect(hasNativeSidebarContent({nativePlan:[{step:"native step",status:"inProgress"}]})).toBe(true);
    expect(compactSessionFields({settings:{model:"model",reasoningEffort:"high",sandbox:"danger-full-access",approvalPolicy:"never"},activeAuth:"main",stage:"legacy"})).toEqual({items:["model","high","main"],warning:"Full access · No approval"});
  });

  test("activity inspector renders wide and narrow views, handles keyboard navigation, and yields to approvals",async()=>{
    for(const width of [144,60]){
      const frames=await smokeOperateActivityInspector(width);
      expect(frames.initial).toContain("ACTIVITY INSPECTOR");
      expect(frames.initial).toContain("ui.ts");
      if(width>=94){
        expect(frames.initial).toContain("SIDE-BY-SIDE DIFF");
        expect(frames.detail).toContain("fatal fixture output");
        expect(frames.detail).toContain("exit 1");
      }else{
        expect(frames.detail).toContain("INLINE DIFF");
        expect(frames.detail).toContain("newValue");
      }
      expect(frames.approval).toContain("Command Approval");
      expect(frames.approval).not.toContain("ACTIVITY INSPECTOR");
      expect(frames.submitted).toBe("");
      if(width===144)console.log("STUDIO_ACTIVITY_FRAME_BEGIN\n"+frames.initial+"\nSTUDIO_ACTIVITY_FRAME_END");
    }
  });

  test("studio renders Markdown, native patch disclosure and discoverable shortcuts", async () => {
    const frame=await smokeRenderOpenTuiStudio(144);
    expect(frame).toContain("Native result");
    expect(frame).toContain("Review output");
    expect(frame).toContain("const value = 1;");
    expect(frame).toContain("FILE CHANGE");
    expect(frame).toContain("View diff");
    expect(frame).toContain("F1 Help");
    for(const label of ["F3 Raw","F4 Tools","F5 Sessions","F6 Agents","F7 Activity","MODEL & ACCOUNT","OpenTUI managed"])expect(frame).not.toContain(label);
    expect(frame).not.toContain("canonical transcript fallback");
    expect(frame).not.toContain("SIDE-BY-SIDE DIFF");
  });

  test("native diff renderer switches at actual pane width and preserves old/new hunk lines", async () => {
    const diff="diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -10,2 +10,2 @@\n-旧文本 old\n+新文本 new\n unchanged";
    const rows=parseUnifiedDiff(diff);
    const change=rows.find(row=>row.kind==="line"&&row.left?.kind==="delete");
    expect(change).toEqual({kind:"line",left:{kind:"delete",number:10,text:"旧文本 old"},right:{kind:"add",number:10,text:"新文本 new"}});
    expect(diffMode(60)).toBe("inline");
    expect(diffMode(108)).toBe("side-by-side");
    for(const width of [60,108]){
      const setup=await testRender(()=><NativeDiffView diff={diff} width={width} theme={themeForStatus({})}/>,{width,height:20});
      try{
        await setup.renderOnce();
        const frame=setup.captureCharFrame();
        expect(frame).toContain(width===60?"INLINE DIFF":"SIDE-BY-SIDE DIFF");
        expect(frame).toContain("old");
        expect(frame).toContain("new");
        expect(frame).toContain("unchanged");
        if(width===108){expect(frame).toContain("BEFORE");expect(frame).toContain("AFTER");}
      }finally{setup.renderer.destroy();}
    }
  });

  test("Markdown rows retain code indentation and narrow table contents",()=>{
    const markdown="# 标题\n- list\n~~~ts\n  const x = 1;\n~~~\n| 名称 | Value |\n| --- | --- |\n| 中文 | long-value |";
    const wide=markdownRows(markdown,80);
    expect(wide.some(row=>row.kind==="heading"&&row.text==="标题")).toBe(true);
    expect(wide.some(row=>row.kind==="code"&&row.text==="  const x = 1;")).toBe(true);
    expect(wide.some(row=>row.kind==="table"&&row.text.includes("中文"))).toBe(true);
    const narrow=markdownRows(markdown,12);
    expect(narrow.every(row=>displayCellWidth(row.text)<=12)).toBe(true);
    expect(narrow.filter(row=>row.kind==="table").map(row=>row.text).join("")).toContain("long-value");
  });

  test("observed tool state, diff extraction, local search and spinner are deterministic",()=>{
    const command={id:"c",role:"command" as const,title:"command",parts:[],status:"completed",metadata:{exitCode:1}};
    expect(observedToolState(command)).toBe("failed");
    expect(observedToolState({...command,metadata:{status:"awaitingApproval"}})).toBe("waiting");
    expect(observedToolState({...command,metadata:{exitCode:0}})).toBe("success");
    expect(nativeDiff({id:"f",role:"file",title:"patch",parts:[],metadata:{changes:[{path:"a",diff:"@@ -1 +1 @@\n-old\n+new"}]}})).toContain("+new");
    const base:RunSessionSummary={runId:"one",root:"",hasSession:true,hasRuntime:true,threadId:"abc",turnId:null,status:"done",classification:"success",updatedAt:null,mtimeMs:1,preview:"Fix terrain"};
    const sessions=[base,{...base,runId:"two",threadId:"xyz",preview:"修复城市",classification:"failure"}];
    expect(filterSavedSessions(sessions,"terrain success").map(s=>s.runId)).toEqual(["one"]);
    expect(filterSavedSessions(sessions,"城市 failure").map(s=>s.runId)).toEqual(["two"]);
    expect(new Set([0,1,2,3].map(activityGlyph)).size).toBe(4);
    expect(activityGlyph(4)).toBe(activityGlyph(0));
  });

  test("renders native session details on wide terminals and a focused transcript on narrow terminals", async () => {
    const {wide, narrow} = await smokeRenderOpenTuiWorkbench();
    expect(wide).toContain("GOAL");
    expect(wide).toContain("PLAN");
    expect(wide).toContain("AGENTS");
    expect(wide).toContain("Verify native UI");
    expect(wide).toContain("Explorer");
    expect(wide).toContain("Inspect layout");
    expect(wide).toContain("persistent");
    expect(wide).toContain("F1 Help");
    expect(wide).not.toContain("MODEL & ACCOUNT");
    expect(narrow).not.toContain("Verify native UI");
    expect(narrow).toContain("F1 Help");
    expect(narrow).toContain("mock-model");
    expect(narrow).toContain("Native continuation");
  });

  test("honors an explicit sidebar toggle without starving very small terminals", () => {
    expect(workbenchSidebarWidth(60, 22)).toBe(0);
    expect(workbenchSidebarWidth(60, 22, true)).toBeGreaterThan(0);
    expect(workbenchSidebarWidth(140, 42, false)).toBe(0);
    expect(workbenchSidebarWidth(50, 22, true)).toBe(0);
    expect(workbenchSidebarWidth(140, 16, true)).toBe(0);
    expect(workbenchSidebarWidth(100, 30)).toBeGreaterThan(0);
  });

  test("fits headers and status fields using terminal cells, preserving the project tail", () => {
    for (const width of [20, 40, 60, 80, 140]) {
      const pair = fitWorkbenchPair("SuperCodex", "C:/projects/中文项目/ゲーム/🚀/supercodex", width, true);
      expect(displayCellWidth(pair.left) + displayCellWidth(pair.right)).toBeLessThanOrEqual(width - 2);
      if (width >= 40) expect(pair.right.endsWith("supercodex")).toBe(true);
      const footer = fitFooterItems(["model 中文模型🚀", "effort persistent", "req 2"], width);
      expect(displayCellWidth(footer)).toBeLessThanOrEqual(width);
    }
    expect(fitFooterItems(["model test", "effort high"], 16)).toBe("model test");
  });

  test("does not treat prose as a failure or insert blank lines inside command output", () => {
    expect(transcriptRole("No tests failed.")).toBe("plain");
    expect(transcriptRole("[error] native host exited")).toBe("error");
    expect(transcriptRole("[operator] continue")).toBe("operator");
    expect(transcriptRole("[codex command] git status")).toBe("tool");
    expect(transcriptBlockGap("line 1", "line 2")).toBe(0);
    expect(transcriptBlockGap("[operator] first", "[operator] second")).toBe(0);
    expect(transcriptBlockGap("[assistant] done", "[operator] next")).toBe(1);
    expect(transcriptBlockGap("", "[operator] next")).toBe(0);
  });

  test("fits picker chrome and scroll rows into a reserved region",()=>{
    const layout=pickerPanelLayout({width:56,availableRows:8,itemCount:20,subtitle:true,searchable:true,preview:true});
    expect(layout.totalRows).toBeLessThanOrEqual(8);
    expect(layout.optionRows).toBeGreaterThanOrEqual(1);
    expect(layout.rowWidth).toBeLessThan(layout.width);
  });

  test("renders with the real OpenTUI Solid renderer", async () => {
    const frame = await smokeRenderOpenTui();
    expect(frame).toContain("SuperCodex");
    expect(frame).toContain(`SuperCodex v${SUPERCODEX_VERSION}`);
    expect(frame).not.toContain("OpenTUI managed");
    expect(frame).toContain("F1 Help");
    expect(frame).toContain("assistant: working");
    expect(frame).not.toContain("exiOpenTUI");
  });

  test("native approval takes precedence over the slash palette without overlapping overlays", async () => {
    const frame = await smokeRenderOpenTuiPanels();
    expect(frame).not.toContain("Slash commands");
    expect(frame).toContain("Command Approval");
    expect(frame).toContain("npm test");
    expect(frame).toContain("accept");
  });

  test("keeps slash command syntax and options inside the docked region",()=>{
    const input=workspaceInputLayout({width:60,height:24,headerRows:1,footerRows:1,text:"/",pickerOpen:true,interactionPending:false});
    const layout=pickerPanelLayout({width:input.composerWidth,availableRows:input.pickerRows,itemCount:20,hasDetails:true,commandColumns:true});
    expect(layout.totalRows+input.composerRows+input.gap+2).toBeLessThanOrEqual(24);
    expect(layout.syntaxRows).toBeGreaterThan(0);
    expect(layout.optionRows).toBeGreaterThan(0);

    const row = formatSuggestionRow({
      usage: "/reasoning <minimal|low|medium|high|xhigh>",
      description: "Queue reasoning effort for the next turn.",
    }, 24);
    expect(row.length).toBeLessThanOrEqual(24);
    expect(row.endsWith("...")).toBe(true);
  });

  test("renders a keyboard-selectable resume session picker", async () => {
    const frame = await smokeRenderOpenTuiResumePicker();
    expect(frame).toContain("Sessions");
    expect(frame).toContain("Resume Sessions");
    expect(frame).toContain("Search:");
    expect(frame).toContain("session-2026");
    expect(frame).toContain("default");
    expect(frame).toContain("Enter load");
  });

  test("renders secondary command choices with the shared picker", async () => {
    const frame = await smokeRenderOpenTuiSecondaryCommandPicker();
    expect(frame).toContain("Slash commands > /reasoning");
    expect(frame).toContain("Select thinking depth");
    expect(frame).toContain("medium");
    expect(frame).toContain("xhigh");
    expect(frame).toContain("Enter apply");
  });

  test("renders model choices with the shared picker", async () => {
    const frame = await smokeRenderOpenTuiModelPicker();
    expect(frame).toContain("Slash commands > /model");
    expect(frame).toContain("Select model");
    expect(frame).toContain("gpt-5.5");
    expect(frame).toContain("gpt-5.4-mini");
    expect(frame).toContain("Enter apply");
  });

  test("renders Codex permission choices with the shared picker", async () => {
    const frame = await smokeRenderOpenTuiPermissionsPicker();
    expect(frame).toContain("Slash commands > /permissions");
    expect(frame).toContain("Codex Permissions");
    expect(frame).toContain("Default permissions");
    expect(frame).toContain("Auto-review");
    expect(frame).toContain("Full access");
    expect(frame).toContain("danger-full-access");
    expect(frame).toContain("Enter apply");
  });

  test("submits a slash command selection on enter instead of requiring manual completion", async () => {
    const result = await smokeChooseSlashCommandWithEnter();
    expect(result.command).toBe("/start");
    expect(result.submit).toBe(true);
    expect(result.input).toBe("");
  });

  test("routes /start to passive history opening, never execution", async () => {
    const result = await smokeRouteOpenTuiStartCommand();
    expect(result.started).toEqual([]);
    expect(result.resumed).toEqual(["saved-run"]);
    expect(result.fresh).toEqual([]);
  });

  test("submits a filtered slash command selection instead of the partial query", async () => {
    const result = await smokeChooseSlashPrefixCommandWithEnter();
    expect(result.command).toBe("/model");
    expect(result.submit).toBe(true);
    expect(result.input).toBe("");
  });

  test("submits multiline prompt text from the OpenTUI textarea", async () => {
    const submitted = await smokeSubmitOpenTuiPromptMultiline();
    expect(submitted).toBe("first line\nsecond line");
  });

  test("keeps long transcript inside the OpenTUI scrollbox", async () => {
    const frame = await smokeRenderOpenTuiLongTranscript();
    expect(frame).toContain("final visible message");
    expect(frame).toContain("F1 Help");
    expect(frame).not.toContain("transcript line 00");
  });

  test("renders structured message parts instead of flat transcript rows", async () => {
    const frame = await smokeRenderOpenTuiStructuredMessages();
    expect(frame).toContain("USER");
    expect(frame).toContain("ASSISTANT");
    expect(frame).toContain("first paragraph stays first");
    expect(frame).toContain("second paragraph stays second");
    expect(frame.indexOf("first paragraph stays first")).toBeLessThan(frame.indexOf("second paragraph stays second"));
    expect(frame).toContain("COMMAND");
    expect(frame).toContain("$ npm test");
    expect(frame).toContain("FILE CHANGE");
  });

  test("pre-wraps mixed Chinese and ASCII text before OpenTUI rendering", () => {
    const text = "按照项目规则，这个 Phase6 属于最终覆盖目标审核，我会做一个独立验收检查；Explorer 只做缺口核查。";
    const messageLines = messagePartDisplayLines({ type: "text", text }, 34);
    const transcriptLines = wrapTranscriptLineForDisplay(`[operator] ${text}`, 36);

    expect(messageLines.length).toBeGreaterThan(1);
    expect(transcriptLines.length).toBeGreaterThan(1);
    expect(messageLines.every((line) => displayCellWidth(line) <= 34)).toBe(true);
    expect(transcriptLines.every((line) => displayCellWidth(line) <= 36)).toBe(true);
    expect(messageLines.join("")).toBe(text);
    expect(transcriptLines.join("")).toBe(`[operator] ${text}`);
  });

  test("keeps ASCII state tokens intact in mixed Chinese assistant text", async () => {
    const text = "对齐结果里有一个实际不一致：`.supercodex` 已标记交付并记录 commit/push，但三份要求严格遵守的架构/迁移文档仍写着 S18-T4 “open/pending”。这不是重新规划问题，是交付状态回写漏项；我会把这些文档和 FINAL_GOAL 澄清段同步到当前状态，然后跑边界/文档卫生验证。";
    const lines = messagePartDisplayLines({ type: "text", text }, 68);

    expect(lines.every((line) => displayCellWidth(line) <= 68)).toBe(true);
    expect(lines.join("")).toBe(text);
    expect(lines.some((line) => line.includes("`.supercodex`"))).toBe(true);
    expect(lines.some((line) => line.includes("commit/push"))).toBe(true);
    expect(lines.some((line) => line.includes("S18-T4"))).toBe(true);
    expect(lines.some((line) => line.includes("“open/pending”"))).toBe(true);

    const frame = await smokeRenderOpenTuiMixedWidthAssistantText();
    const frameLines = frame.split(/\r?\n/).map((line) => line.trimEnd());
    // Styled inline code conceals delimiters; the raw transcript assertion above still preserves them.
    expect(frame).toContain(".supercodex");
    expect(frame).not.toContain("`.supercodex`");
    expect(frame).toContain("commit/push");
    expect(frame).toContain("S18-T4");
    expect(frame).toContain("“open/pending”");
    expect(hasAdjacentSplit(frameLines, "com", "mit/push")).toBe(false);
    expect(hasAdjacentSplit(frameLines, "open/p", "ending")).toBe(false);
  });

  test("keeps native model settings visible while suppressing legacy scheduler metadata", async () => {
    const frame = await smokeRenderOpenTuiResponsiveMetadata();
    expect(frame).toContain("metadata stays visible");
    expect(frame).toContain("gpt-5.5");
    expect(frame).toContain("xhigh");
    for(const label of ["msgs 1","stage-22","S22-T3","MODEL & ACCOUNT","nextWork","phase"])expect(frame).not.toContain(label);
  });

  test("prefers canonical transcript lines over stale structured messages", async () => {
    const frame = await smokeRenderOpenTuiPrefersCanonicalTranscriptLines();
    expect(frame).toContain("canonical line from transcript");
    expect(frame).not.toContain("stale structured message");
  });

  test("uses a continuous sidebar width without the old 96-column breakpoint", () => {
    expect(stableSidebarWidth(95)).toBe(stableSidebarWidth(96));
    expect(stableSidebarWidth(60)).toBeGreaterThan(0);
    expect(stableSidebarWidth(140)).toBeGreaterThan(stableSidebarWidth(96));
  });

  test("renders an absolute dialog host overlay", async () => {
    const frame = await smokeRenderOpenTuiDialogHost();
    expect(frame).toContain("Dialog Host");
    expect(frame).toContain("Reusable overlay stack is active.");
    expect(frame).toContain("Continue");
    expect(frame).toContain("esc");
  });

  test("renders toast feedback and recoverable UI errors", async () => {
    const frame = await smokeRenderOpenTuiToastsAndErrorBoundary();
    expect(frame).toContain("Saved settings");
    expect(frame).toContain("UI Error");
    expect(frame).toContain("render failure");
    expect(frame).toContain("Reset");
  });

  test("can dismiss transient toast feedback by id", () => {
    let toasts: AgentToastRecord[] = [{ id: "old", message: "old toast", variant: "info" }];
    const id = pushToast((update) => {
      toasts = update(toasts);
    }, "Stop requested for the active Codex turn.", "warning");
    expect(toasts.some((toast) => toast.id === id)).toBe(true);
    toasts = removeToastById(toasts, id);
    expect(toasts.some((toast) => toast.id === id)).toBe(false);
    expect(toasts.some((toast) => toast.id === "old")).toBe(true);
  });

  test("renders local TUI theme/config metadata", async () => {
    const frame = await smokeRenderOpenTuiCustomTheme();
    expect(frame).not.toContain("theme opencode/light");
    expect(frame).not.toContain("mouse off");
    expect(frame).toContain("F1 Help");
    expect(frame).toContain("theme config smoke");
  });

  test("renders active SuperCodex/codex state and stop confirmation affordance", async () => {
    const frame = await smokeRenderOpenTuiRunningControls();
    expect(frame).toContain("Running");
    expect(frame).not.toContain("SUPERCODEX RUNNING");
    // Esc closes the confirmation while it is open; it must not advertise stopping.
    expect(frame).not.toContain("Esc stop");
    expect(frame).toContain("Stop current turn?");
    expect(frame).toContain("Keep Running");
  });

  test("uses the shared picker keyboard controls for the Esc stop confirmation", async () => {
    const result = await smokeOperateStopPickerWithKeyboard();
    expect(result.frame).toContain("Stop current turn?");
    expect(result.frame).toContain("Keep Running");
    expect(result.action).toBe("cancel");
  });

  test("uses the shared picker keyboard controls for Codex interaction requests", async () => {
    const result = await smokeOperateCodexInteractionPickerWithKeyboard();
    expect(result.frame).toContain("Command Approval");
    expect(result.frame).toContain("accept for session");
    expect(result.choice).toBe("accept-session");
  });

  test("renders a viewport matrix with dialog, toast, long transcript, and prompt", async () => {
    const frame = await smokeRenderOpenTuiViewportMatrix();
    expect(frame).toContain("matrix 60x22");
    expect(frame).toContain("matrix 140x42");
    expect(frame).toContain("Viewport Matrix");
    expect(frame).toContain("Matrix toast");
    expect(frame).toContain("F1 Help");
    expect(frame).not.toContain("undefined");
    expect(frame).not.toContain("exiOpenTUI");
  });

  test("renders repeated transcript updates within a stable budget", async () => {
    const result = await smokeRenderOpenTuiTranscriptUpdateBurst();
    expect(result.frame).toContain("burst update 24");
    expect(result.frame).toContain("F1 Help");
    expect(result.durationMs).toBeLessThan(1500);
  });
});

function hasAdjacentSplit(lines: string[], leftEnd: string, rightStart: string): boolean {
  return lines.some((line, index) => line.includes(leftEnd) && (lines[index + 1] ?? "").trimStart().startsWith(rightStart));
}


test("real command picker aligns names and descriptions in English, Chinese and Japanese",async()=>{
  for(const locale of ["en","zh-CN","ja"] as const){
    for(const help of [false,true]){
      const frame=await smokeLocalizedCommands(120,locale,help);
      const commands=slashCommandSuggestions("/",1,locale).slice(0,3);
      const columns=commands.map(c=>{
        const line=frame.split(/\r?\n/).find(row=>row.includes("/"+c.name+" ")&&row.includes(c.description));
        expect(line,locale+" "+c.name).toBeDefined();
        return [localeCells(line!.slice(0,line!.indexOf("/"+c.name))),localeCells(line!.slice(0,line!.indexOf(c.description)))];
      });
      expect(new Set(columns.map(c=>c[0])).size).toBe(1);
      expect(new Set(columns.map(c=>c[1])).size).toBe(1);
      expect(frame).toContain(tr(locale,"Slash commands"));
    }
  }
});
test("narrow CJK command picker preserves command names and selected syntax",async()=>{
  for(const locale of ["zh-CN","ja"] as const){
    const frame=await smokeLocalizedCommands(48,locale);
    expect(frame).toContain("/start");
    expect(frame).toContain("/new");
    expect(frame).toContain(tr(locale,"Usage"));
    expect(frame).toContain("[run-id]");
    expect(frame.split(/\r?\n/).every(line=>localeCells(line)<=48)).toBe(true);
  }
});
test("locale changes re-render a live picker while preserving original option IDs",async()=>{
  const result=await smokeLocalizedSwitch();
  expect(result.zh).toContain("界面语言");
  expect(result.ja).toContain("表示言語");
  expect(result.zh).toContain("F1 帮助");
  expect(result.ja).toContain("F1 ヘルプ");
  expect(result.choice).toBe("zh-CN");
});


test("production workspace opens settings on home and only executes an explicitly submitted history continuation",async()=>{
  const result=await smokeOperateNativeWorkspace();
  expect(result.home).toContain("New session");
  expect(result.model).toContain("gpt-5.4-mini");
  expect(result.changed).toContain("Model set for next turn: gpt-5.4-mini");
  expect(result.history).toContain("Saved conversation content");
  expect(result.newHome).toContain("New session");
  expect(result.menus).toHaveLength(7);
  expect(result.launches).toBe(1);
  expect(result.continuedThread).toBe("saved-native-thread");
  expect(result.oldPending).toBe(1);
  expect(result.newPending).toEqual(["Continue explicitly"]);
},30000);


test("home exposes real settings and hides commands requiring a live native turn",()=>{
  const home={mode:"managed" as const,live:false,thread:false,goal:false,pending:false,events:false};
  const names=slashCommandSuggestions("/",1,"en",home).map(item=>item.name);
  for(const name of ["model","reasoning","settings","permissions","auth","persistent","route","sessions","language","new"])expect(names).toContain(name);
  for(const name of ["review","compact","interrupt","pause","approve","deny","answer","rpc","fresh-next"])expect(names).not.toContain(name);
  expect(commandAvailable("interrupt",{...home,live:true,thread:true,running:false})).toBe(false);
});


test("home model and thinking-depth selectors use real stdio model/list, save selected values, and never start a thread",async()=>{
  const r=await smokeNativeModelSelectors();
  expect(r.home).toContain("fixture-alpha");
  expect(r.models).toContain("fixture-beta");
  expect(r.efforts).toContain("max");
  expect(r.efforts).toContain("persistent");
  expect(r.changed).toContain("max ▾");
  expect(r.methods).toEqual(["initialize","initialized","model/list"]);
  expect(r.launches).toBe(0);
  expect(r.saved.model).toBe("fixture-beta");
  expect(r.saved.reasoningEffort).toBe("max");
},30000);


test("native history opens saved thread items and renames without execution",async()=>{
  const r=await smokeNativeThreadWorkspace();
  expect(r.list).toContain("Terrain work");
  expect(r.history).toContain("Native saved response");
  expect(r.renamed).toContain("Terrain review");
  expect(r.home).toContain("New session");
  expect(r.launches).toBe(0);
  expect(r.methods).toContain("thread/name/set");
  expect(r.methods).not.toContain("thread/resume");
  expect(r.methods).not.toContain("turn/start");
},30000);


test("workspace switches two live native sessions, isolates approvals and restores drafts",async()=>{
  const r=await smokeParallelSessionTabs();
  expect(r.waiting).toContain("! Alpha task");
  expect(r.waiting).toContain("! Beta task");
  expect(r.alpha).toContain("Result Alpha task accept");
  expect(r.beta).toContain("Result Beta task decline");
  expect(r.draft).toContain("unsent alpha draft");
  expect(r.methods.filter(m=>m.method==="turn/start")).toHaveLength(2);
  expect(r.methods.filter(m=>m.response)).toHaveLength(2);
},60000);

test("tab bar keeps active tab visible within CJK terminal cell widths",()=>{
  const rows=Array.from({length:12},(_,i)=>({id:String(i),threadId:null,label:"会话 日本語 "+i,state:"idle" as const,pending:0}));
  for(const width of [20,32,48,80,120]){
    const visible=fitSessionTabs(rows,"10",width);
    expect(visible.some(row=>row.tab.id==="10")).toBe(true);
    const hidden=rows.length-visible.length;
    expect(visible.reduce((n,row)=>n+localeCells(row.text)+2,0)+Math.max(0,visible.length-1)+(hidden?localeCells("+"+hidden)+1:0)).toBeLessThanOrEqual(width);
  }
});


test("all selectors dock above the composer across real resize, long drafts and three locales",async()=>{
  const result=await smokeDockedSelectors();
  expect(result.frames).toBeGreaterThanOrEqual(180);
  expect(result.scroll).toContain("Dock Model 24");
  expect(result.scroll).toContain("draft-marker");
  console.log("DOCKED_SELECTOR_FRAME_BEGIN\n"+result.sample+"\nDOCKED_SELECTOR_FRAME_END");
  console.log("COMPACT_SELECTOR_FRAME_BEGIN\n"+result.compact+"\nCOMPACT_SELECTOR_FRAME_END");
},60000);

test("native stop confirmation localizes built-in labels without changing option IDs",()=>{
  const original=stopConfirmationPicker();
  const zh=localizePicker(original,"zh-CN");
  const ja=localizePicker(original,"ja");
  expect(zh.options.map(o=>o.id)).toEqual(["stop","cancel"]);
  expect(zh.options.map(o=>o.label)).toEqual(["停止","继续运行"]);
  expect(zh.options[0]?.description).toBe("中断当前 Codex 轮次");
  expect(ja.options.map(o=>o.label)).toEqual(["停止","実行を続ける"]);
});

test("finished connections never restore approvals or partial question drafts, including direct attach",async()=>{
  const r=await smokeFinishedInteractionCache();
  expect(r.partial).toContain("Select second stage");
  expect(r.restored).toContain("Codex question 2/2");
  expect(r.ended).not.toContain("Codex question 1/2");
  expect(r.ended).not.toContain("Codex question 2/2");
  expect(r.ended).not.toContain("Reply to Codex");
  expect(r.ended).not.toContain("Waiting for input");
  expect(r.attached).toContain("finished-fixture-model");
  expect(r.attached).not.toContain("Command Approval");
},60000);
