import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson } from "./fs-utils.js";
import { createCliRenderer, type CliRendererConfig, type KeyEvent, type Renderable, type TextareaRenderable } from "@opentui/core";
import { render, testRender, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { batch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { CodexAuthManager, readEffectiveCodexConfig } from "./auth.js";
import { defaultAppServerOptions, queryNativeModelCatalog, withNativeMetadata, type AppServerOptions } from "./app-server.js";
import { requestSteer, requestTurnInterrupt, requestNativeRpc, requestPause, requestResume, requestCloseSession, readPendingControls } from "./control.js";
import { parseNativeRpc, readNativeRpcResults } from "./native-rpc.js";
import { findNativeModel, readNativeModelRecord, type NativeModel } from "./native-models.js";
import { catalogScope, emptyCatalog, WorkspaceModelCatalog, type CatalogView } from "./model-catalog.js";
import { modelPreference, effortPreference, preferredEffort } from "./model-preferences.js";
import { nativeSlashCall } from "./native-commands.js";
import { readNativeSessionInfo, type NativeAgentInfo } from "./native-session-info.js";
import { questionView, questionStep, advanceQuestion, nativeQuestions, type QuestionDraft } from "./native-question-flow.js";
import { recentNativeEvents } from "./native-events.js";
import {
  answerInteraction,
  captureInteractionRequest,
  chooseInteraction,
  readPendingInteractions,
  type InteractionRecord,
} from "./interactions.js";
import {
  copySupervisorSessionPreferences,
  initializeWorkspaceDraft,
  saveWorkspacePreferences,
  parseApprovalPolicy,
  parsePermissionSetting,
  parseReasoningEffort,
  persistentEffortPatch,
  parseSandboxMode,
  patchSupervisorSettings,
  readSupervisorSettings,
  sanitizeRunId,
} from "./settings.js";
import { defaultSupervisorConfig, Supervisor } from "./supervisor.js";
import { formatRunSessions, listRunSessions, listNativeThreadSessions, prepareRunSessionForResume, resolveRunSessionSelector, type RunSessionSummary } from "./run-sessions.js";
import { canonicalSlashCommandName, slashHelpText, slashCommandSuggestions, commandAvailable, type CommandContext, type SlashCommandSuggestion } from "./tui-commands.js";
import { TuiTranscriptSource } from "./tui-transcript.js";
import { loadNativeSessionState, loadSupervisorRuntime, saveSupervisorSession, saveSupervisorRuntime } from "./workspace.js";
import { SUPERCODEX_VERSION } from "./version.js";
import { displayCellWidth, shortenByCellWidth, sliceTextEndByCellWidth, padRightCells } from "./display-width.js";
import type { JsonObject } from "./types.js";
import { managedPlainTextAction } from "./managed-input.js";
import { readAgentTuiConfig, saveTuiLanguage, type AgentTuiConfig } from "./opentui/config";
import { tr, languageNames, normalizeTuiLanguage, resolveTuiLocale, translateStatus, type TuiLocale, type TuiLanguage, tuiLanguages } from "./tui-i18n.js";
import { TuiLocaleContext, useTuiLocale } from "./opentui/i18n-context.js";
import { localizePicker } from "./opentui/localize-picker.js";
import { handleDialogKey as handleSharedDialogKey } from "./opentui/dialog-stack";
import type { TuiMessage } from "./opentui/message-projection";
import { DialogHost, type AgentDialogAction, type AgentDialogRecord } from "./opentui/dialog-host";
import { OpenTuiErrorBoundary } from "./opentui/error-boundary";
import { SessionFooter } from "./opentui/footer";
import { SessionTabs, type SessionTabSummary } from "./opentui/session-tabs";
import { cancelActionForInteraction } from "./opentui/interaction-dialog";
import { interactionPickerRecord } from "./opentui/interaction-picker-record";
import type { AgentPickerRecord } from "./opentui/picker";
import { AgentPrompt } from "./opentui/prompt";
import { SessionTranscript, type SessionTranscriptHandle } from "./opentui/session-view";
import { StatusSidebar, hasNativeSidebarContent } from "./opentui/status-sidebar";
import { ActivityInspector, type ActivityInspectorHandle } from "./opentui/activity-inspector";
import { activityGlyph, filterSavedSessions, brief } from "./opentui/studio-layout.js";
import { applyTerminalTitle, consoleOptionsForSelectionCopy, copyRendererSelection, handleCtrlCCopyOnly, restoreTerminalTitle, terminalTitleForRun } from "./opentui/terminal-lifecycle";
import { themeForStatus } from "./opentui/theme";
import { ToastStack, type AgentToastRecord } from "./opentui/toast";
import { win32DisableProcessedInput, win32FlushInputBuffer, win32InstallCtrlCGuard } from "./opentui/win32";

type Mode = "managed" | "attach";

export interface OpenTuiViewProps {
  project: string;
  runId: string;
  mode: Mode;
  transcript: string[];
  messages?: TuiMessage[];
  tuiConfig?: AgentTuiConfig;
  status: JsonObject;
  interactions: InteractionRecord[];
  dialogs?: AgentDialogRecord[];
  picker?: AgentPickerRecord | null;
  pickerSelection?: number;
  toasts?: AgentToastRecord[];
  forceError?: string;
  inputValue?: string;
  promptInputId?: string;
  promptInputReady?: (textarea: TextareaRenderable) => void;
  supervisorActive?: boolean;
  home?:boolean;
  commandContext?:CommandContext;
  onSettingCommand?:(command:string)=>void;
  onNewSession?:()=>void;
  sessionTabs?:SessionTabSummary[];
  onSwitchTab?:(id:string)=>void;
  onError?:(error:unknown)=>void;
  structuredByDefault?: boolean;
  activityInspectorByDefault?: boolean;
  onShowSessions?: () => void | Promise<void>;
  onShowAgents?: () => void | Promise<void>;
  onInspectAgent?: (id:string) => void | Promise<void>;
  commandSelection?: number;
  interactionSelection?: number;
  onSubmit?: (value: string, textarea: TextareaRenderable) => void | Promise<void>;
  onCommandSelection?: (next: number) => void;
  onCommandChoice?: (suggestion: SlashCommandSuggestion, textarea: TextareaRenderable, submit: boolean) => void | Promise<void>;
  onInteractionSelection?: (next: number) => void;
  onInteractionChoice?: (choiceId: string) => void | Promise<void>;
  onDialogClose?: (dialog: AgentDialogRecord) => void;
  onDialogAction?: (dialog: AgentDialogRecord, action: AgentDialogAction) => void | Promise<void>;
  onPickerSelection?: (next: number) => void;
  onPickerChoice?: (optionId: string) => void | Promise<void>;
  onPickerClose?: () => void;
  onSelectionCopied?: (copied: boolean) => void;
  onStopRequest?: () => void | Promise<void>;
  onScroll?: (delta: number) => void;
  onExit?: () => void | Promise<void>;
}

export function AgentSupervisorOpenTuiView(props: OpenTuiViewProps) {
  return <TuiLocaleContext.Provider value={()=>props.tuiConfig?.locale??resolveTuiLocale(props.tuiConfig?.language??"en")}>
    <LocalizedOpenTuiView {...props}/>
  </TuiLocaleContext.Provider>;
}
function LocalizedOpenTuiView(props:OpenTuiViewProps){
  const locale=useTuiLocale();
  const t=(source:string)=>tr(locale(),source);
  let transcriptView: SessionTranscriptHandle | undefined;
  let inspectorHandle: ActivityInspectorHandle | undefined;
  const [inspectorOpen,setInspectorOpen]=createSignal(Boolean(props.activityInspectorByDefault));
  const renderer = useRenderer();
  const dimensions = useTerminalDimensions();
  const [interactionSelection, setInteractionSelection] = createSignal(props.interactionSelection ?? 0);
  const [dialogSelection, setDialogSelection] = createSignal(0);
  const [pickerSelection, setPickerSelection] = createSignal(props.pickerSelection ?? 0);

  const theme = createMemo(() => themeForStatus(props.status, props.tuiConfig));
  const activity = createMemo(() => activityStatus(props.status, Boolean(props.supervisorActive)));
  const [paletteOpen,setPaletteOpen]=createSignal(false);
  const [structured, setStructured] = createSignal(Boolean(props.structuredByDefault));
  const [expandTools, setExpandTools] = createSignal(false);
  const [activityTick, setActivityTick] = createSignal(0);
  createEffect(()=>{
    if(!activity().running || props.interactions.length>0) {setActivityTick(0);return;}
    const timer=setInterval(()=>{setActivityTick(t=>t+1);renderer.requestRender();},160);
    onCleanup(()=>clearInterval(timer));
  });
  const currentInteraction = createMemo(() => props.interactions[0] ?? null);
  const [helpOpen,setHelpOpen]=createSignal(false);
  const helpDialog=createMemo<AgentDialogRecord>(()=>{
    const rows=[["F2","Details"],["F3","Raw/cards"],["F4","Fold tools"],["F5","Sessions"],["F6","Agents"],["F7","Activity"],["F8","Next tab"],["Enter","Send"],["Shift+Enter","New line"],["Esc","Stop/close"],["PgUp/PgDn","Scroll"],["Ctrl+C","Copy"],["Ctrl+P/N","History"],["/","Commands"]];
    const lines=rows.map(([key,label])=>padRightCells(key??"",12)+"  "+t(label??""));
    // Two shortcut pairs on wide dialogs, one left-aligned pair on narrow dialogs.
    const column=Math.max(...lines.map(displayCellWidth))+3;
    const pairs=Array.from({length:Math.ceil(lines.length/2)},(_,i)=>padRightCells(lines[i*2]??"",column)+(lines[i*2+1]??""));
    const bodyWidth=Math.min(88,dimensions().width-4)-6;
    const body=(column+Math.max(...lines.map(displayCellWidth))<=bodyWidth?pairs:lines).join("\n");
    return {id:"workspace-help",title:t("Keyboard shortcuts"),kind:"info",size:"large",body,actions:[{id:"close",label:t("Close"),variant:"primary"}]};
  });
  const dialogs = createMemo(() => currentInteraction() ? (props.dialogs??[]) : helpOpen() ? [...(props.dialogs??[]),helpDialog()] : (props.dialogs??[]));
  const toggleHelp=()=>{if(!currentInteraction()&&!props.picker&&!props.dialogs?.length&&!inspectorOpen()&&dimensions().width>=42&&dimensions().height>=18)setHelpOpen(v=>!v);};
  createEffect(()=>{if(currentInteraction())setHelpOpen(false);});
  createEffect(on(()=>props.runId,()=>{setHelpOpen(false);setInspectorOpen(false);setInteractionSelection(0);},{defer:true}));
  createEffect(()=>{if(currentInteraction()||dialogs().length||props.picker)setInspectorOpen(false);});
  const toggleInspector=()=>{if(!currentInteraction()&&!dialogs().length&&!props.picker&&dimensions().width>=42&&dimensions().height>=15)setInspectorOpen(v=>!v);};
  const interactionPicker = createMemo(() => {
    const interaction = currentInteraction();
    return interaction && (interaction.method !== "item/tool/requestUserInput" || interaction.choices.length > 0) ? interactionPickerRecord(interaction,locale()) : null;
  });
  const [pickerQuery,setPickerQuery] = createSignal("");
  createEffect(()=>{props.picker?.id;setPickerQuery("");});
  const activePicker = createMemo(() => {
    // Only explicit workspace navigation may temporarily cover an approval.
    if(currentInteraction()&&props.picker?.id!=="resume-sessions")return null;
    const source=props.picker?localizePicker(props.picker,locale()):null;
    if(!source || !source.searchable)return source??null;
    const words=pickerQuery().trim().toLowerCase().split(/\s+/).filter(Boolean);
    const options=source.options.filter(option=>words.every(word=>[option.label,option.id,option.description,option.footer,option.searchText].filter(Boolean).join(" ").toLowerCase().includes(word)));
    return {...source,options,searchQuery:pickerQuery(),searchTotal:source.options.length,emptyMessage:pickerQuery()?t("No matching results. Clear the query to see all."):source.emptyMessage};
  });
  const keyboardPicker = createMemo(() => activePicker() ?? interactionPicker());
  createEffect(()=>{currentInteraction()?.id;setInteractionSelection(0);});
  // null = responsive default; an explicit choice survives terminal resize.
  const [sidebarPreference, setSidebarPreference] = createSignal<boolean | null>(null);
  const sidebarWidth = createMemo(() => workbenchSidebarWidth(dimensions().width, dimensions().height, sidebarPreference() ?? (hasNativeSidebarContent(props.status) ? null : false)));
  const transcriptWidth = createMemo(() => Math.max(1, dimensions().width - sidebarWidth() - 7));
  const toggleSidebar = () => {
    if (dimensions().width >= 58 && dimensions().height >= 18) setSidebarPreference(sidebarWidth() === 0);
  };
  const showNavigation=()=>Boolean(props.onNewSession&&props.onShowSessions)&&dimensions().width>=72;
  const titleRow = createMemo(() => {
    const right = currentInteraction() ? t("Waiting for input") : (activity().running ? activityGlyph(activityTick())+" " : "")+t(activity().label);
    const project = props.project.replaceAll("\\","/").replace(/\/+$/,"").split("/").at(-1) || "project";
    const title=typeof props.status.threadTitle==="string"&&props.status.threadTitle?" · "+props.status.threadTitle:"";
    const left = "SuperCodex v"+SUPERCODEX_VERSION+" · "+project+title+(props.mode==="attach"?" ("+t("attach")+")":"");
    const navigation=showNavigation()?displayCellWidth(t("New")+t("Sessions"))+9:0;
    const width=Math.max(1,dimensions().width-navigation);
    return fitWorkbenchPair(shortenByCellWidth(left,Math.max(1,width-displayCellWidth(right)-4)),right,width);
  });

  createEffect(() => {
    const picker = activePicker();
    picker?.id;
    const count = picker?.options.length ?? 0;
    const next = clampSelection(props.pickerSelection ?? pickerSelection(), count);
    if (next !== pickerSelection()) {
      setPickerSelection(next);
    }
  });

  useKeyboard((event) => {
    if(event.defaultPrevented)return;
    if (event.ctrl && event.name === "c") {
      void handleCtrlCCopyOnly(event, renderer, props.onSelectionCopied);
      return;
    }
    if (handleOverlayKey(event)) return;
    if (event.defaultPrevented) return;
    if (event.name === "f1") {consumeKey(event);toggleHelp();return;}
    if (event.name === "f2") {
      event.preventDefault();
      event.stopPropagation();
      toggleSidebar();
      return;
    }
    if (currentInteraction() && ["f3","f4","f5","f6","f7"].includes(event.name)) {consumeKey(event);return;}
    if (event.name === "f3") {consumeKey(event);setStructured(v=>!v);transcriptView?.scrollToBottom();return;}
    if (event.name === "f4") {consumeKey(event);setStructured(true);setExpandTools(v=>!v);return;}
    if (event.name === "f5" && props.onShowSessions) {consumeKey(event);void props.onShowSessions();return;}
    if (event.name === "f6" && props.onShowAgents) {consumeKey(event);void props.onShowAgents();return;}
    if (event.name === "f7") {consumeKey(event);toggleInspector();return;}
    if (event.ctrl && event.name === "y") {
      event.preventDefault();
      void copyRendererSelection(renderer).then((copied) => props.onSelectionCopied?.(copied));
      return;
    }
    if (event.name === "pageup"&&!paletteOpen()) {
      event.preventDefault();
      transcriptView?.scrollPage(-1);
      props.onScroll?.(-1);
      return;
    }
    if (event.name === "pagedown"&&!paletteOpen()) {
      event.preventDefault();
      transcriptView?.scrollPage(1);
      props.onScroll?.(1);
      return;
    }
  });

  return (
    <box width={dimensions().width} height={dimensions().height} backgroundColor={theme().background} flexDirection="column">
      <OpenTuiErrorBoundary theme={theme()}>
        <MaybeThrow message={props.forceError} />
        <box flexDirection="row" justifyContent="space-between" paddingLeft={1} paddingRight={1} height={1} flexShrink={0} backgroundColor={theme().panelRaised}>
          <text fg={theme().primary} wrapMode="none" flexShrink={0}><b>{titleRow().left}</b></text>
          <box flexDirection="row" gap={2} flexShrink={0}>
            {showNavigation()&&<><text fg={theme().primary} wrapMode="none" onMouseUp={()=>props.onNewSession?.()}>+ {t("New")}</text><text fg={theme().primary} wrapMode="none" onMouseUp={()=>void props.onShowSessions?.()}>{t("Sessions")}</text></>}
            <text fg={currentInteraction()?theme().warning:activityFg(activity().kind, theme())} wrapMode="none" flexShrink={0}>{titleRow().right}</text>
          </box>
        </box>
        {(props.sessionTabs?.length??0)>1&&<SessionTabs tabs={props.sessionTabs!} currentId={props.runId} theme={theme()} onSelect={id=>props.onSwitchTab?.(id)}/>}
        <box id="workspace-transcript-area" flexDirection="row" flexGrow={1} minHeight={1} overflow="hidden">
          <box flexGrow={1} minHeight={0} paddingLeft={2} paddingRight={2} paddingBottom={1}>
            {props.home&&!props.transcript.length&&!props.messages?.length ? <box flexGrow={1} justifyContent="center" alignItems="center">
              <text fg={theme().text}><b>{t("New session")}</b></text>
              <box height={1}/>
              <text fg={theme().primary} onMouseUp={()=>void props.onShowSessions?.()}>{t("Open saved session")} · F5</text>
            </box> : <SessionTranscript
              lines={props.transcript}
              messages={props.messages}
              structured={structured()}
              expandTools={expandTools()}
              theme={theme()}
              contentWidth={transcriptWidth()}
              ref={(handle) => {
                transcriptView = handle;
              }}
            />}
          </box>
          {sidebarWidth() > 0 && <StatusSidebar
            status={props.status}
            width={sidebarWidth()}
            onInspectAgent={currentInteraction()?undefined:props.onInspectAgent}
            onShowAgents={currentInteraction()?undefined:props.onShowAgents}
            theme={theme()}
          />}
        </box>
        <AgentPrompt
          mode={props.mode}
          project={props.project}
          runId={props.runId}
          headerRows={1+((props.sessionTabs?.length??0)>1?1:0)}
          footerRows={1}
          theme={theme()}
          initialValue={props.inputValue}
          inputId={props.promptInputId}
          onInputReady={props.promptInputReady}
          supervisorRunning={activity().running}
          commandContext={props.commandContext}
          onPaletteOpen={setPaletteOpen}
          onError={props.onError}
          interactionPending={Boolean(currentInteraction())}
          onSubmit={props.onSubmit}
          recordHistory={!currentInteraction()}
          suppressPalette={Boolean(interactionPicker() || activePicker() || inspectorOpen() || helpOpen())}
          onCommandChoice={props.onCommandChoice}
          picker={keyboardPicker()}
          pickerSelection={keyboardPickerSelection()}
          onPickerSelection={selectKeyboardPickerOption}
          onPickerChoice={chooseKeyboardPickerOption}
          onPickerClose={closeKeyboardPicker}
          onOverlayKeyDown={(event) => {
            handleOverlayKey(event);
          }}
          onOverlayPaste={text=>{
            if(inspectorOpen()||helpOpen())return true;
            if(keyboardPicker()&&!activePicker()?.searchable)return true;
            if(!activePicker()?.searchable)return false;
            setPickerQuery(q=>Array.from(q+text.replace(/[\x00-\x1f\x7f]+/g," ")).slice(0,120).join(""));
            selectPickerOption(0);return true;
          }}
          onSelectionCopied={props.onSelectionCopied}
          onStopRequest={props.onStopRequest}
          onExit={props.onExit}
        />
        <SessionFooter status={props.status} theme={theme()} onHelp={toggleHelp} onCommand={currentInteraction()?undefined:props.onSettingCommand} />
        {inspectorOpen()&&!currentInteraction()&&!dialogs().length&&!activePicker() && <ActivityInspector messages={props.messages??[]} width={dimensions().width} height={dimensions().height} theme={theme()} onClose={()=>setInspectorOpen(false)} ref={handle=>inspectorHandle=handle}/>}
      </OpenTuiErrorBoundary>
      <ToastStack toasts={keyboardPicker()||paletteOpen()?[]:props.toasts??[]} theme={theme()} />
      <DialogHost
        dialogs={dialogs()}
        theme={theme()}
        selection={dialogSelection()}
        onSelect={selectDialogAction}
        onClose={closeDialog}
        onAction={chooseDialogAction}
      />
    </box>
  );

  function handleOverlayKey(event: KeyEvent): boolean {
    if(event.defaultPrevented)return true;
    if(event.name==="f5"&&props.onShowSessions&&props.mode==="managed"&&activePicker()?.id!=="resume-sessions"){
      consumeKey(event);void props.onShowSessions();return true;
    }
    if(event.name==="f8"&&props.onSwitchTab&&(props.sessionTabs?.length??0)>1){
      consumeKey(event);const tabs=props.sessionTabs!;const index=tabs.findIndex(tab=>tab.id===props.runId);props.onSwitchTab(tabs[(index+1)%tabs.length]!.id);return true;
    }
    const dialog = dialogs().at(-1);
    if (dialog && handleDialogKey(event, dialog)) return true;
    if(dialog?.id==="workspace-help"){consumeKey(event);if(event.name==="f1")setHelpOpen(false);return true;}
    if(inspectorOpen()&&!currentInteraction()&&!activePicker()&&!dialog&&inspectorHandle)return inspectorHandle.handleKey(event);
    return handlePickerKey(event);
  }

  function handleDialogKey(event: KeyEvent, dialog: AgentDialogRecord): boolean {
    return handleSharedDialogKey({
      event,
      dialog,
      selection: dialogSelection(),
      onSelect: selectDialogAction,
      onClose: closeDialog,
      onAction: chooseDialogAction,
    });
  }

  function handlePickerKey(event: KeyEvent): boolean {
    const picker = keyboardPicker();
    if (!picker) return false;
    if (event.name === "escape") {
      consumeKey(event);
      closeKeyboardPicker();
      return true;
    }
    if (event.name === "up" || event.name === "left" || (event.ctrl && event.name === "p")) {
      consumeKey(event);
      moveKeyboardPickerSelection(-1);
      return true;
    }
    if (event.name === "down" || event.name === "right" || (event.ctrl && event.name === "n")) {
      consumeKey(event);
      moveKeyboardPickerSelection(1);
      return true;
    }
    if (event.name === "pageup") {
      consumeKey(event);
      moveKeyboardPickerSelection(-10);
      return true;
    }
    if (event.name === "pagedown") {
      consumeKey(event);
      moveKeyboardPickerSelection(10);
      return true;
    }
    if (event.name === "home") {
      consumeKey(event);
      selectKeyboardPickerOption(0);
      return true;
    }
    if (event.name === "end") {
      consumeKey(event);
      selectKeyboardPickerOption(Math.max(0, picker.options.length - 1));
      return true;
    }
    if (isEnterKey(event)) {
      consumeKey(event);
      const selected = picker.options[clampSelection(keyboardPickerSelection(), picker.options.length)];
      if (selected) {
        void chooseKeyboardPickerOption(selected.id);
      } else if(!picker.searchable) {
        closeKeyboardPicker();
      }
      return true;
    }
    if (picker.searchable) {
      if (event.name === "backspace" || event.name === "delete" || (event.ctrl && event.name === "u")) {
        consumeKey(event);
        setPickerQuery(value=>event.ctrl?"":Array.from(value).slice(0,-1).join(""));
        selectPickerOption(0);return true;
      }
      const sequence=event.sequence;
      const value=event.name==="space"?" ":typeof sequence==="string"&&sequence&&!/[\x00-\x1f\x7f]/.test(sequence)?sequence:Array.from(event.name).length===1?event.name:"";
      if (!event.ctrl && !event.meta && value && !/[\x00-\x1f\x7f]/.test(value)) {
        consumeKey(event);setPickerQuery(q=>Array.from(q+value).slice(0,120).join(""));selectPickerOption(0);return true;
      }
      consumeKey(event);return true;
    }
    if (/^[1-9]$/.test(event.name)) {
      const selected = picker.options[Number(event.name) - 1];
      if (selected) {
        consumeKey(event);
        void chooseKeyboardPickerOption(selected.id);
        return true;
      }
    }
    // A settings or approval picker owns focus; do not insert stray text.
    consumeKey(event);return true;
  }

  function selectInteractionChoice(next: number) {
    const count = currentInteraction()?.choices.length ?? 0;
    const bounded = clampSelection(next, count);
    setInteractionSelection(bounded);
    props.onInteractionSelection?.(bounded);
  }

  function movePickerSelection(delta: number) {
    const picker = activePicker();
    const count = picker?.options.length ?? 0;
    if (count === 0) {
      selectPickerOption(0);
      return;
    }
    const next = (pickerSelection() + delta + count) % count;
    selectPickerOption(next);
  }

  function selectPickerOption(next: number) {
    const count = activePicker()?.options.length ?? 0;
    const bounded = clampSelection(next, count);
    setPickerSelection(bounded);
    props.onPickerSelection?.(bounded);
  }

  function keyboardPickerSelection(): number {
    return isKeyboardInteractionPicker() ? interactionSelection() : pickerSelection();
  }


  function moveKeyboardPickerSelection(delta: number) {
    const picker = keyboardPicker();
    const count = picker?.options.length ?? 0;
    if (count === 0) {
      selectKeyboardPickerOption(0);
      return;
    }
    const next = ((keyboardPickerSelection() + delta) % count + count) % count;
    selectKeyboardPickerOption(next);
  }

  function selectKeyboardPickerOption(next: number) {
    if (isKeyboardInteractionPicker()) {
      selectInteractionChoice(next);
      return;
    }
    selectPickerOption(next);
  }


  function chooseKeyboardPickerOption(optionId: string) {
    if (isKeyboardInteractionPicker()) {
      void props.onInteractionChoice?.(optionId);
      return;
    }
    void props.onPickerChoice?.(optionId);
  }


  function closeKeyboardPicker() {
    if (isKeyboardInteractionPicker()) {
      cancelCurrentInteraction();
      return;
    }
    props.onPickerClose?.();
  }


  function cancelCurrentInteraction() {
    const interaction = currentInteraction();
    const cancel = interaction ? cancelActionForInteraction(interaction) : null;
    if (cancel) {
      void props.onInteractionChoice?.(cancel.id);
    }
  }

  function isKeyboardInteractionPicker(): boolean {
    return !activePicker() && Boolean(interactionPicker());
  }


  function selectDialogAction(next: number) {
    setDialogSelection(next);
  }

  function closeDialog(dialog: AgentDialogRecord) {
    if(dialog.id==="workspace-help"){setHelpOpen(false);return;}
    props.onDialogClose?.(dialog);
  }

  function chooseDialogAction(dialog: AgentDialogRecord, action: AgentDialogAction) {
    if(dialog.id==="workspace-help"){setHelpOpen(false);return;}
    void props.onDialogAction?.(dialog, action);
  }
}

function isEnterKey(event: KeyEvent): boolean {
  return event.name === "return" || event.name === "enter" || event.name === "kpenter";
}

function consumeKey(event: KeyEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

function clampSelection(index: number, length: number): number {
  if (length <= 0) return 0;
  if (!Number.isFinite(index) || index < 0) return 0;
  return Math.min(index, length - 1);
}

export function workbenchSidebarWidth(width: number, height: number, preference: boolean | null = null): number {
  if (width < 58 || height < 18 || preference === false) return 0;
  if (preference === null && (width < 72 || height < 23)) return 0;
  return stableSidebarWidth(width);
}

export function fitWorkbenchPair(left: string, right: string, terminalWidth: number, keepRightTail = false): {left: string; right: string} {
  const available = Math.max(0, Math.floor(terminalWidth) - 2);
  const leftWidth = Math.min(displayCellWidth(left), Math.max(0, available - 1));
  const rightWidth = Math.max(0, available - leftWidth - 1);
  return {
    left: shortenByCellWidth(left, leftWidth),
    right: keepRightTail && displayCellWidth(right) > rightWidth && rightWidth > 3
      ? "..." + sliceTextEndByCellWidth(right, rightWidth - 3)
      : shortenByCellWidth(right, rightWidth),
  };
}

export function stableSidebarWidth(terminalWidth: number): number {
  const width = Number.isFinite(terminalWidth) ? Math.floor(terminalWidth) : 100;
  return Math.min(38, Math.max(26, Math.floor(width * 0.26)));
}

function MaybeThrow(props: { message?: string }) {
  if (props.message) {
    throw new Error(props.message);
  }
  return null;
}

export async function runOpenTuiFromEnvironment(): Promise<void> {
  const project = resolve(process.env.SUPERCODEX_PROJECT ?? ".");
  const mode = process.env.SUPERCODEX_TUI_MODE === "attach" ? "attach" : "managed";
  const initialRunId = sanitizeRunId(process.env.SUPERCODEX_RUN_ID ?? "default");
  const appServerOptions = {
    ...defaultAppServerOptions,
    ...parseJsonObject(process.env.SUPERCODEX_APP_SERVER_OPTIONS),
    streamConsole: false,
  } as AppServerOptions;
  const authManager = new CodexAuthManager({
    root: process.env.SUPERCODEX_AUTH_ROOT,
    codexHome: process.env.SUPERCODEX_CODEX_HOME,
  });
  const tuiConfig = await readAgentTuiConfig(project, initialRunId);
  const config: CliRendererConfig = {
    externalOutputMode: "passthrough",
    targetFps: tuiConfig.targetFps ?? 60,
    exitOnCtrlC: false,
    useKittyKeyboard: {},
    autoFocus: true,
    useMouse: tuiConfig.mouse ?? true,
    openConsoleOnError: false,
    consoleOptions: consoleOptionsForSelectionCopy(),
  };
  const unguard = await win32InstallCtrlCGuard();
  await win32DisableProcessedInput();
  const renderer = await createCliRenderer(config);
  applyTerminalTitle(renderer, terminalTitleForRun({ project, runId: initialRunId, mode }));
  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    restoreTerminalTitle(renderer);
    renderer.destroy();
    unguard?.();
    await win32FlushInputBuffer();
  };
  try {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const onExit = async () => {
        await cleanup();
        resolvePromise();
      };
      void render(
        () => (
          <OpenTuiRuntime
            project={project}
            initialRunId={initialRunId}
            mode={mode}
            authManager={authManager}
            appServerOptions={appServerOptions}
            initialTuiConfig={tuiConfig}
            onExit={onExit}
          />
        ),
        renderer,
      ).catch(rejectPromise);
    });
  } finally {
    await cleanup();
  }
}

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
    return <AgentSupervisorOpenTuiView project="C:/work/studio" runId="activity-fixture" mode="managed"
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
  const setup=await testRender(()=><AgentSupervisorOpenTuiView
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
    return <AgentSupervisorOpenTuiView project="C:/work/locale" runId="locale-switch" mode="managed"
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
    return <AgentSupervisorOpenTuiView project="C:/work/selector-layout" runId="dock" mode="managed"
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
    <AgentSupervisorOpenTuiView project="C:/work/studio" runId="studio" mode="managed"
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
      <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
      project="C:\\repo"
      runId="smoke"
      mode="managed"
      transcript={["user: hello", "assistant: working"]}
      tuiConfig={{ theme: "opencode", themeMode: "dark", resolvedMode: "dark" }}
      status={{ mode: "execution", phase: "execution", settings: { model: "gpt-5.5" }, runtimeStatus: "running" }}
      interactions={[]}
      supervisorActive={true}
    />
  ), { width: 100, height: 30 });
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  setup.renderer.destroy();
  return frame;
}

export async function smokeRenderOpenTuiPanels(): Promise<string> {
  const setup = await testRender(() => (
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    supervisorTask: null,
    status: {},
    interactions: [],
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
    <AgentSupervisorOpenTuiView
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
    sessionId: threadId,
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
      <AgentSupervisorOpenTuiView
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
    <AgentSupervisorOpenTuiView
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
        supervisorActive: true,
      }}
      interactions={[]}
      supervisorActive={true}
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
    <AgentSupervisorOpenTuiView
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
        supervisorActive: true,
      }}
      interactions={[]}
      supervisorActive={true}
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
    <AgentSupervisorOpenTuiView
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
        supervisorActive: true,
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
      supervisorActive={true}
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
      <AgentSupervisorOpenTuiView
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
    await saveSupervisorSession(project,{thread_id:"saved-native-thread",nativeSessionPath:history,goal_status:"active"},"saved-run");
    await saveSupervisorRuntime(project,{status:"running",thread_id:"saved-native-thread",turn_id:"stale-turn"},"saved-run");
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
  const fixture=fileURLToPath(new URL("../tests/fixtures/native-app-server"+(import.meta.url.endsWith(".tsx")?".ts":".js"),import.meta.url));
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
  const fixture=fileURLToPath(new URL("../tests/fixtures/native-app-server"+(import.meta.url.endsWith(".tsx")?".ts":".js"),import.meta.url));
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
  const fixture=fileURLToPath(new URL("../tests/fixtures/native-app-server"+(import.meta.url.endsWith(".tsx")?".ts":".js"),import.meta.url));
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

function OpenTuiRuntime(props: {
  project: string;
  initialRunId: string;
  initialTuiConfig?: AgentTuiConfig;
  mode: Mode;
  authManager: CodexAuthManager;
  appServerOptions: AppServerOptions;
  onExit: () => void | Promise<void>;
  catalogLoader?:(signal?:AbortSignal)=>Promise<NativeModel[]>;
  onPromptReady?:(input:TextareaRenderable)=>void;
  sessionRunner?:(input:Parameters<typeof startSupervisor>[0])=>Promise<number>;
  metadataReader?:(method:string,params:JsonObject)=>Promise<JsonObject>;
}) {
  const renderer = useRenderer();
  let transcript = new TuiTranscriptSource();
  let nativeHistoryLoaded=false;
  let sessionChoices:RunSessionSummary[]=[];
  const [threadTitle,setThreadTitle]=createSignal<string|null>(null);
  const [runId, setRunId] = createSignal(props.mode === "managed" ? createFreshRunId() : props.initialRunId);
  const [activeRunStarted, setActiveRunStarted] = createSignal(props.mode !== "managed");
  const [activeRunIsResume, setActiveRunIsResume] = createSignal(false);
  const [transcriptLines, setTranscriptLines] = createSignal<string[]>([]);
  const [transcriptMessages, setTranscriptMessages] = createSignal<TuiMessage[]>([]);
  const [status, setStatus] = createSignal<JsonObject>({});
  const [tuiConfig, setTuiConfig] = createSignal<AgentTuiConfig>(props.initialTuiConfig??{});
  const [selectedLanguage,setSelectedLanguage]=createSignal<TuiLanguage|undefined>();
  let promptInput:TextareaRenderable|undefined;
  const locale=()=>selectedLanguage()?resolveTuiLocale(selectedLanguage()!):tuiConfig().locale??"en";
  const t=(source:string)=>tr(locale(),source);
  const [interactions, setInteractions] = createSignal<InteractionRecord[]>([]);
  const [catalogView,setCatalogView]=createSignal<CatalogView>(emptyCatalog());
  const nativeModels=()=>catalogView().models;
  const catalog=new WorkspaceModelCatalog(props.project,
    ()=>catalogScope(props.project,props.appServerOptions,props.authManager),
    signal=>props.catalogLoader?props.catalogLoader(signal):queryNativeModelCatalog(props.project,props.appServerOptions,props.authManager,signal),
    view=>{
      setCatalogView(view);
      setStatus(old=>({...old,catalogDefault:findNativeModel(view.models)?.model??null,catalogDefaultEffort:preferredEffort(findNativeModel(view.models,firstString(isObject(old.settings)?old.settings.model:null,isObject(old.effectiveCodexConfig)?old.effectiveCodexConfig.model:null))),catalogSource:view.source}));
      refreshCatalogPicker();
    });
  let disposed=false;
  let draftReady:Promise<void>=Promise.resolve();
  let observedAccount:string|null|undefined;
  const [nativeAgents,setNativeAgents]=createSignal<NativeAgentInfo[]>([]);
  const [questionDrafts,setQuestionDrafts]=createSignal<Record<string,QuestionDraft>>({});
  const presentedInteractions=createMemo(()=>interactions().map(record=>record.method==="item/tool/requestUserInput"?questionView(record,questionDrafts()[record.id]??{answers:{}},locale()):record));
  let answeringQuestion=false;
  const [sessionTasks,setSessionTasks]=createSignal<ReadonlyMap<string,Promise<number>>>(new Map());
  const supervisorTask=()=>sessionTasks().get(runId())??null;
  const [tabOrder,setTabOrder]=createSignal([runId()]);
  const [tabLabel,setTabLabel]=createSignal<string|null>(null);
  const parked=new Map<string,ParkedSession>();
  const [parkedRows,setParkedRows]=createSignal<SessionTabSummary[]>([]);
  const metadataRequests=new Set<string>();
  type ParkedSession={
    transcript:TuiTranscriptSource;nativeHistoryLoaded:boolean;title:string|null;label:string|null;started:boolean;resume:boolean;
    status:JsonObject;interactions:InteractionRecord[];questionDrafts:Record<string,QuestionDraft>;agents:NativeAgentInfo[];
    questions:Set<string>;rpcResults:Set<string>;
  };
  const tabRow=(id:string,data:JsonObject,label:string|null,title:string|null,started:boolean,pending:number):SessionTabSummary=>{
    const task=sessionTasks().has(id);
    const state=task?String(data.runtimeStatus??"starting"):started?"history":"idle";
    return {id,threadId:firstString(data.threadId),label:title??label??t("New session"),
      state:pending&&task?"waiting":task&&state!=="connected"?"running":state==="connected"?"connected":state==="history"?"history":"idle",
      pending:task?pending:0};
  };
  const syncParkedRows=()=>setParkedRows([...parked].map(([id,v])=>tabRow(id,v.status,v.label,v.title,v.started,v.interactions.length)));
  const tabs=createMemo(()=>{
    const background=parkedRows();
    return tabOrder().flatMap(id=>id===runId()?[tabRow(id,status(),tabLabel(),threadTitle(),activeRunStarted(),interactions().length)]:background.filter(row=>row.id===id));
  });
  // Keep the foreground view small; each open tab owns its own existing native
  // run and transcript. Switching is UI navigation, never a lifecycle command.
  const parkCurrent=()=>{
    const id=runId();
    if(!activeRunStarted()&&!supervisorTask()&&!promptInput?.plainText.trim()){
      parked.delete(id);setTabOrder(order=>order.filter(key=>key!==id));return;
    }
    parked.set(id,{transcript,nativeHistoryLoaded,title:threadTitle(),label:tabLabel(),started:activeRunStarted(),resume:activeRunIsResume(),
      status:status(),interactions:interactions(),questionDrafts:questionDrafts(),agents:nativeAgents(),questions:shownQuestions,rpcResults:shownRpcResults});
  };
  const showTab=(id:string,saved?:ParkedSession)=>{
    batch(()=>{
      closePicker();setDialogs([]);
      transcript=saved?.transcript??new TuiTranscriptSource();
      nativeHistoryLoaded=saved?.nativeHistoryLoaded??false;
      shownQuestions=saved?.questions??new Set();
      shownRpcResults=saved?.rpcResults??new Set();
      setRunId(id);setThreadTitle(saved?.title??null);setTabLabel(saved?.label??null);
      setActiveRunStarted(saved?.started??false);setActiveRunIsResume(saved?.resume??false);
      setStatus(saved?.status??{runtimeStatus:"idle"});setInteractions(saved?.interactions??[]);
      setQuestionDrafts(saved?.questionDrafts??{});setNativeAgents(saved?.agents??[]);
      if(!tabOrder().includes(id))setTabOrder(order=>[...order,id]);
      parked.delete(id);syncParkedRows();publishTranscript();
    });
  };
  const switchTab=async(id:string)=>{
    if(id===runId())return;
    const saved=parked.get(id);if(!saved)return;
    parkCurrent();showTab(id,saved);await refresh();
  };
  const newTab=async()=>{
    const previous=runId(),next=createFreshRunId();
    await copySupervisorSessionPreferences(props.project,previous,next);
    parkCurrent();showTab(next);
    await refresh();return next;
  };
  const rekeyCurrentTab=(next:string)=>{
    const previous=runId();
    batch(()=>{setTabOrder(order=>order.map(id=>id===previous?next:id));setRunId(next);});
  };
  const refreshBackgroundTabs=async()=>{
    const entries=[...parked];
    await Promise.all(entries.map(async([id,tab])=>{
      const owned=sessionTasks().has(id);
      if(!owned){tab.interactions=[];return;}
      const [runtime,pending]=await Promise.all([loadSupervisorRuntime(props.project,id),readPendingInteractions(props.project,id)]);
      if(parked.get(id)!==tab||!sessionTasks().has(id))return;
      tab.status={...tab.status,threadId:runtime.thread_id??tab.status.threadId,runtimeStatus:runtime.status??"starting"};
      tab.interactions=pending;
    }));
    if(!disposed)syncParkedRows();
  };
  const commandContext=():CommandContext=>({mode:props.mode,live:props.mode==="attach"?isActiveRuntimeStatus(status().runtimeStatus)||status().runtimeStatus==="connected":Boolean(supervisorTask())&&Boolean(status().threadId),thread:Boolean(status().threadId),running:isActiveRuntimeStatus(status().runtimeStatus)&&status().runtimeStatus!=="connected",goal:Boolean(status().nativeGoal)||Boolean(status().goalStatus),pending:interactions().length>0,events:Boolean(status().hasEventLog)});
  const launchSession=(input:Parameters<typeof startSupervisor>[0])=>{
    const owner=input.runId,source=input.transcript;
    const pending=catalog.suspend();
    const task=(async()=>{
      await pending;
      return (props.sessionRunner??startSupervisor)({...input,
        publishTranscript:()=>{if(!disposed&&runId()===owner&&transcript===source)publishTranscript();},
        clearTask:()=>{}});
    })().finally(()=>{
      setSessionTasks(old=>{if(old.get(owner)!==task)return old;const next=new Map(old);next.delete(owner);return next;});
      if(!sessionTasks().size)catalog.resume();
      if(!disposed)syncParkedRows();
    });
    setSessionTasks(old=>new Map(old).set(owner,task));
    return task;
  };
  const [dialogs, setDialogs] = createSignal<AgentDialogRecord[]>([]);
  const [picker, setPicker] = createSignal<AgentPickerRecord | null>(null);
  const [pickerSelection, setPickerSelection] = createSignal(0);
  const [toasts, setToasts] = createSignal<AgentToastRecord[]>([]);
  const [pollTimer, setPollTimer] = createSignal<ReturnType<typeof setInterval> | null>(null);
  const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pollMs = Number(process.env.SUPERCODEX_POLL_MS ?? "500");
  const publishTranscript = () => {
    const transcriptSnapshot = transcript.snapshot();
    setTranscriptLines(transcriptSnapshot.lines);
    setTranscriptMessages(transcriptSnapshot.messages);
  };
  const dismissToast = (toastId: string) => {
    const timer = toastTimers.get(toastId);
    if (timer) clearTimeout(timer);
    toastTimers.delete(toastId);
    setToasts((current) => removeToastById(current, toastId));
    renderer.requestRender();
  };
  const showToast = (message: string, variant: AgentToastRecord["variant"] = "info", ttlMs = DEFAULT_TOAST_TTL_MS) => {
    const toastId = pushToast(setToasts, message, variant);
    if (ttlMs > 0) {
      const timer = setTimeout(() => dismissToast(toastId), ttlMs);
      toastTimers.set(toastId, timer);
    }
    renderer.requestRender();
  };

  const closeConnection=async(id:string)=>{
    const task=sessionTasks().get(id);
    if(task){await requestCloseSession(props.project,id);await task;}
  };
  // The existing saved-account router owns a single writable Codex credential
  // store. Release an idle connection only when starting a different thread;
  // browsing and switching tabs never stops any turn.
  const prepareConnection=async()=>{
    if(supervisorTask()||!sessionTasks().size||!(await props.authManager.listAccounts()).length)return true;
    const others=[...sessionTasks().keys()].filter(id=>id!==runId());
    const runtimes=await Promise.all(others.map(id=>loadSupervisorRuntime(props.project,id)));
    if(runtimes.some(runtime=>runtime.status!=="connected")){
      showToast(t("Shared account connection is busy"),"warning");return false;
    }
    await Promise.all(others.map(closeConnection));return true;
  };
  const closeTab=async()=>{
    const id=runId();
    await closeConnection(id);
    parked.delete(id);
    const order=tabOrder().filter(key=>key!==id);
    const next=order.at(-1);
    setTabOrder(order);
    if(next)showTab(next,parked.get(next));
    else{
      const fresh=createFreshRunId();
      await copySupervisorSessionPreferences(props.project,id,fresh);
      showTab(fresh);
    }
    await refresh();
  };
  const exitSession = async () => {
    if(props.mode==="managed")await Promise.all([...sessionTasks().keys()].map(closeConnection));
    await props.onExit();
  };

  let shownQuestions = new Set<string>();
  let shownRpcResults = new Set<string>();
  let refreshQueue=Promise.resolve();
  const refresh=()=>{const job=refreshQueue.then(refreshNow);refreshQueue=job.catch(()=>{});return job;};
  const refreshNow = async () => {
    if(disposed)return;
    await refreshBackgroundTabs();
    if(disposed)return;
    const run=runId(),source=transcript;
    const owned=props.mode==="attach"||Boolean(supervisorTask());
    const snapshot = await loadNativeSessionState(props.project, run);
    const {runtime, session} = snapshot;
    const nativeSessionPath = firstString(session.nativeSessionPath, runtime.nativeSessionPath);
    const eventLogPath = firstString(runtime.eventLogPath, session.lastEventLog);
    const stderrPath = firstString(runtime.stderrPath, session.lastStderrLog);
    // A native history snapshot already contains the saved turns.
    if(!nativeHistoryLoaded)await source.sync({nativeSessionPath,eventLogPath,stderrPath});
    else if(!activeRunIsResume())await source.sync({eventLogPath:firstString(runtime.eventLogPath),stderrPath:firstString(runtime.stderrPath)});
    const pending = owned?await readPendingInteractions(props.project,run):[];
    const currentTuiConfig = await readAgentTuiConfig(props.project, run);
    const info = await readNativeSessionInfo(props.project,run);
    const [settings,effective,account,modelRecord,rpcResults]=await Promise.all([readSupervisorSettings(props.project,run),readEffectiveCodexConfig(props.authManager),props.authManager.activeAccount(),owned?readNativeModelRecord(props.project,run):Promise.resolve(null),owned?readNativeRpcResults(props.project,run):Promise.resolve([])]);
    if(disposed||run!==runId()||source!==transcript||owned!==(props.mode==="attach"||Boolean(supervisorTask())))return;
    if(!catalog.currentScope()||observedAccount!==account){
      const changed=observedAccount!==undefined&&observedAccount!==account;
      observedAccount=account;await catalog.syncScope();
      if(changed&&!owned&&props.mode==="managed")discoverCatalog(true);
    }
    if(disposed||run!==runId()||source!==transcript)return;
    if(owned){
      if(modelRecord&&modelRecord.scope!==catalog.currentScope()?.key)await catalog.syncScope();
      catalog.observe(modelRecord);
    }
    setNativeAgents(info.agents ?? []);
    setInteractions(pending);
    for (const question of pending) {
      if (question.method === "item/tool/requestUserInput" && !question.choices.length && !shownQuestions.has(question.id)) {
        shownQuestions.add(question.id);
        transcript.appendLocal("[Codex question] " + question.summary);
      }
    }
    for (const result of rpcResults) {
      if (shownRpcResults.has(result.id)||metadataRequests.has(result.id)) continue;
      shownRpcResults.add(result.id);
      transcript.appendLocal("[RPC " + result.method + "] " + (result.error ?? JSON.stringify(result.result, null, 2)));
    }
    setTuiConfig({...currentTuiConfig,...(selectedLanguage()?{language:selectedLanguage(),locale:locale()}: {})});
    publishTranscript();
    setStatus({
      runId: run,
      goalStatus: snapshot.goalStatus,
      hasEventLog:Boolean(eventLogPath),
      classification: runtime.classification ?? session.lastClassification ?? null,
      runtimeStatus: !owned?(activeRunIsResume()?"history":"idle"):runtime.status ?? (activeRunStarted() ? "starting" : "idle"),
      supervisorActive: Boolean(supervisorTask()),
      threadId: session.thread_id??runtime.thread_id??null,
      threadTitle:threadTitle(),
      turnId: owned?runtime.turn_id??null:null,
      settings,
      tuiConfig: currentTuiConfig,
      effectiveCodexConfig:effective,
      activeAuth:account,
      catalogSource:catalogView().source,
      catalogDefault:findNativeModel(nativeModels())?.model??null,
      catalogDefaultEffort:preferredEffort(findNativeModel(nativeModels(),firstString(settings.model,effective.model))),
      nativeAgentCount: info.agents?.length ?? 0,
      nativeAgents: info.agents ?? [],
      nativePlan: info.plan ?? [],
      nativeGoal: info.goal ?? null,
      nativeSettings: info.settings ?? null,
      nativeTokenUsage: info.tokenUsage ?? null,
    });
    renderer.requestRender();
  };

  createEffect(() => {
    applyTerminalTitle(renderer, terminalTitleForRun({
      project: props.project,
      runId: runId(),
      mode: props.mode,
    }));
  });

  onMount(() => {
    publishTranscript();
    draftReady=(async()=>{if(props.mode==="managed")await initializeWorkspaceDraft(props.project,runId());await refresh();if(props.mode==="managed")discoverCatalog(true);})().catch(error=>{showToast(formatError(error),"error");});
    let polling=false;
    const timer = setInterval(() => {
      if(polling)return;
      polling=true;
      void refresh().catch(error=>showToast(formatError(error),"error")).finally(()=>polling=false);
    }, Math.max(200,pollMs));
    setPollTimer(timer);
  });

  onCleanup(() => {
    disposed=true;
    // Normal /exit awaits every owned connection. Also request shutdown when
    // the renderer is destroyed by its host rather than the explicit command.
    if(props.mode==="managed")for(const id of sessionTasks().keys())void requestCloseSession(props.project,id).catch(()=>{});
    catalog.close();
    const timer = pollTimer();
    if (timer) clearInterval(timer);
    for (const toastTimer of toastTimers.values()) {
      clearTimeout(toastTimer);
    }
    toastTimers.clear();
    restoreTerminalTitle(renderer);
    void win32FlushInputBuffer();
  });

  const submitQuestion = async (record:InteractionRecord,value:string,selected=false) => {
    if(answeringQuestion)return;
    answeringQuestion=true;
    try{
      const draft=questionDrafts()[record.id]??{answers:{}};
      if(!selected&&value.trim().startsWith("{")){
        if(nativeQuestions(record).some(q=>q.secret))throw Error("Secret-input requests require the official client.");
        await answerInteraction(props.project,value,record.id,runId());
      }else{
        const next=advanceQuestion(record,draft,value,selected);
        const step=questionStep(record,next);
        if(step.question){
          setQuestionDrafts(current=>({...current,[record.id]:next}));
          const view=questionView(record,next,locale());
          if(!view.choices.length)appendLocal(transcript,publishTranscript,view.title+": "+view.summary);
          return;
        }
        await answerInteraction(props.project,JSON.stringify(next.answers),record.id,runId());
      }
      setQuestionDrafts(current=>Object.fromEntries(Object.entries(current).filter(([id])=>id!==record.id)));

      await refresh();
    }finally{answeringQuestion=false;}
  };

  // A viewed history is never a live control channel. When the user explicitly
  // continues, create a new local run bound to the same native thread, without
  // touching the old pending instructions or approvals.
  const bindHistoryForExecution=async()=>{
    if(!activeRunIsResume()||supervisorTask())return;
    const previous=runId();
    const {session,runtime}=await loadNativeSessionState(props.project,previous);
    const thread=firstString(session.thread_id,runtime.thread_id,session.session_id);
    if(!thread)throw Error(t("Open a saved session first."));
    const next=createFreshRunId();
    await copySupervisorSessionPreferences(props.project,previous,next);
    await saveSupervisorSession(props.project,{thread_id:thread,session_id:thread,
      nativeSessionPath:firstString(session.nativeSessionPath,runtime.nativeSessionPath),
      lastEventLog:nativeHistoryLoaded?null:firstString(runtime.eventLogPath,session.lastEventLog),
      lastStderrLog:nativeHistoryLoaded?null:firstString(runtime.stderrPath,session.lastStderrLog),
      title:threadTitle(),
      goal_status:session.goal_status??runtime.goal_status??null,goal_objective:session.goal_objective,
      importedFrom:"history"},next);
    rekeyCurrentTab(next);setActiveRunIsResume(false);setActiveRunStarted(true);
    setInteractions([]);setQuestionDrafts({});shownQuestions.clear();shownRpcResults.clear();
  };
  const submit = async (rawValue: string) => {
    const value = rawValue.trim();
    if (!value) return;
    await draftReady;
    const pending = interactions()[0];
    try {
      if (pending?.method === "item/tool/requestUserInput" && (!value.startsWith("/") || value.startsWith("/answer "))) {
        await submitQuestion(pending,value.startsWith("/answer ")?value.slice(8):value);
        return;
      }
      if (value.startsWith("/")) {
        await submitCommand(value);
        return;
      }
    } catch (error) {
      showToast(formatError(error),"error");
      return;
    }
    if(props.mode==="managed"){
      if(!await prepareConnection()){
        if(promptInput&&!promptInput.isDestroyed){promptInput.setText(value);promptInput.gotoBufferEnd();}
        return;
      }
      await bindHistoryForExecution();
    }
    if(!tabLabel()&&!threadTitle())setTabLabel(brief(value,48));
    appendUser(transcript,publishTranscript,value);
    if (props.mode === "managed") {
      const action = managedPlainTextAction({
        supervisorRunning: Boolean(supervisorTask()),
        activeRunStarted: activeRunStarted(),
        activeRunIsResume: activeRunIsResume(),
      });
      if (action === "initial_message") {
        setActiveRunStarted(true);
        launchSession({
          project: props.project,
          runId: runId(),
          goalOrInstruction: value,
          operatorIntervention: true,
          authManager: props.authManager,
          appServerOptions: props.appServerOptions,
          transcript,
          publishTranscript,
          clearTask: () => {},
        });
        return;
      }
      await requestSteer(props.project, value, runId());
      setActiveRunStarted(true);
      if (!supervisorTask()) {
        launchSession({
          project: props.project,
          runId: runId(),
          goalOrInstruction: "",
          operatorIntervention: true,
          authManager: props.authManager,
          appServerOptions: props.appServerOptions,
          transcript,
          publishTranscript,
          clearTask: () => {},
        });
      }
      return;
    }
    const request = await requestSteer(props.project, value, runId());
    // The submitted user message is already visible.
  };

  const choose = async (choiceId: string) => {
    const interaction = interactions()[0];
    if (!interaction) return;
    try {
      if(interaction.method==="item/tool/requestUserInput"){await submitQuestion(interaction,choiceId,true);return;}
      const response = await chooseInteraction(props.project, interaction.id, choiceId, runId());
      // Native request completion updates the interaction UI.
      await refresh();
    } catch (error) { appendLocal(transcript, publishTranscript, formatError(error)); }
  };

  let inputQueue:Promise<void>=Promise.resolve();
  const enqueueInput=(operation:()=>void|Promise<void>):Promise<void>=>{
    const job=inputQueue.then(async()=>{if(!disposed)await operation();});
    inputQueue=job.catch(()=>{});
    return job;
  };
  const chooseCommand = async (suggestion: SlashCommandSuggestion, textarea: TextareaRenderable, submit: boolean) => {
    const text = suggestion.insertText ?? `/${suggestion.name}`;
    if (!submit || suggestion.requiresArgument) {
      textarea.setText(text);
      textarea.gotoBufferEnd();
      textarea.getLayoutNode().markDirty();
      setTimeout(() => {
        if (!textarea.isDestroyed) {
          textarea.focus();
          textarea.gotoBufferEnd();
        }
      }, 0);
      return;
    }
    textarea.setText("");
    textarea.getLayoutNode().markDirty();
    await enqueueInput(()=>submitCommand(`/${suggestion.name}`));
  };

  // Reuse the current connection when running, or the same metadata-only
  // transport as model/list when browsing a saved thread.
  const requestMetadata=async(method:string,params:JsonObject):Promise<JsonObject>=>{
    if(props.metadataReader)return props.metadataReader(method,params);
    if(sessionTasks().size||props.mode==="attach"){
      const owner=supervisorTask()||props.mode==="attach"?runId():sessionTasks().keys().next().value!;
      const request=await requestNativeRpc(props.project,method,params,owner);
      metadataRequests.add(request.id);
      const deadline=Date.now()+16000;
      while(!disposed&&Date.now()<deadline){
        const result=(await readNativeRpcResults(props.project,owner)).find(r=>r.id===request.id);
        if(result){if(result.error)throw Error(result.error);if(!isObject(result.result))throw Error("Invalid native response");return result.result;}
        await new Promise(r=>setTimeout(r,50));
      }
      throw Error("Codex did not respond to "+method);
    }
    await catalog.cancel();
    return withNativeMetadata(props.project,props.appServerOptions,props.authManager,client=>client.request(method,params,15000));
  };
  const listSessions=async():Promise<RunSessionSummary[]>=>{
    try{
      if(!props.metadataReader&&!sessionTasks().size&&props.mode==="managed"){
        await catalog.cancel();
        sessionChoices=await withNativeMetadata(props.project,props.appServerOptions,props.authManager,
          client=>listNativeThreadSessions(props.project,(method,params)=>client.request(method,params,15000)));
      }else sessionChoices=await listNativeThreadSessions(props.project,requestMetadata);
    }catch{
      sessionChoices=await listRunSessions(props.project,props.authManager.codexHome);
    }
    return sessionChoices;
  };
  const resumeSavedRun = async (selectedRunId: string) => {
    closePicker();
    if (props.mode !== "managed") {
      appendLocal(transcript, publishTranscript, "Attach mode can inspect sessions, but only managed TUI can resume one.");
      return;
    }
    if(tabOrder().includes(selectedRunId)){await switchTab(selectedRunId);return;}
    const selected=resolveRunSessionSelector(sessionChoices,selectedRunId)??resolveRunSessionSelector(await listSessions(),selectedRunId);
    if(!selected||!selected.threadId){showToast(t("Session not found"),"warning");return;}
    const existing=tabs().find(row=>row.id===selected.runId||(row.threadId&&row.threadId===selected.threadId));
    if(existing){await switchTab(existing.id);return;}
    const prepared = await prepareRunSessionForResume(props.project, selected);
    let history:JsonObject|null=null;
    try{
      const response=await requestMetadata("thread/read",{threadId:selected.threadId,includeTurns:true});
      if(isObject(response.thread)&&response.thread.id===selected.threadId&&Array.isArray(response.thread.turns))history=response.thread;
    }catch{/* Use the saved local history if native reading fails. */}
    const nextRunId = prepared.runId;
    parkCurrent();showTab(nextRunId);
    setActiveRunStarted(true);setActiveRunIsResume(true);

    nativeHistoryLoaded=Boolean(history);
    setThreadTitle(firstString(history?.name,prepared.name,prepared.preview));
    setTabLabel(prepared.runId);
    if(history)transcript.loadThreadHistory(history);
    else await transcript.sync({nativeSessionPath:prepared.nativePath});
    publishTranscript();
    await refresh();
  };

  // Only an explicit /resume current or /goal resume reaches this path.
  const startSavedRun=async(selectedRunId:string)=>{
    if(props.mode!=="managed"||supervisorTask())return;
    if(selectedRunId!==runId())return;
    const saved=await loadNativeSessionState(props.project,runId());
    if(!saved.session.thread_id&&!saved.runtime.thread_id)throw Error(t("Open a saved session first."));
    if(!await prepareConnection())return;
    await bindHistoryForExecution();
    launchSession({project:props.project,runId:runId(),goalOrInstruction:"",operatorIntervention:false,
      authManager:props.authManager,appServerOptions:props.appServerOptions,transcript,publishTranscript,clearTask:()=>{}});
  };

  const startFreshSession = async (prompt = "") => {
    closePicker();
    if (props.mode !== "managed") {
      appendLocal(transcript, publishTranscript, "Attach mode cannot create a new session. Use managed TUI for /new.");
      return;
    }
    const value=prompt.trim();
    const nextRunId=await newTab();
    if(!value)return;
    if(!await prepareConnection()){if(promptInput){promptInput.setText(value);promptInput.gotoBufferEnd();}return;}
    setTabLabel(brief(value,48));
    appendUser(transcript, publishTranscript, value);
    setActiveRunStarted(true);
    launchSession({
      project: props.project,
      runId: nextRunId,
      goalOrInstruction: value,
      operatorIntervention: true,
      authManager: props.authManager,
      appServerOptions: props.appServerOptions,
      transcript,
      publishTranscript,
      clearTask: () => {},
    });
  };

  const startGoalSession = async (prompt = "") => {
    closePicker();
    if (props.mode !== "managed") {
      appendLocal(transcript, publishTranscript, "Attach mode cannot start goal mode. Use managed TUI for /goal.");
      return;
    }
    const value=prompt.trim();
    if(!value){showToast("Usage: /goal <objective>","info");return;}
    const nextRunId=await newTab();
    if(!await prepareConnection()){if(promptInput){promptInput.setText("/goal "+value);promptInput.gotoBufferEnd();}return;}
    setActiveRunStarted(true);setTabLabel(brief(value,48));
    appendUser(transcript, publishTranscript, value);
    launchSession({
      project: props.project,
      runId: nextRunId,
      goalOrInstruction: value,
      operatorIntervention: false,
      goalMode: true,
      authManager: props.authManager,
      appServerOptions: props.appServerOptions,
      transcript,
      publishTranscript,
      clearTask: () => {},
    });
  };

  const showResumePicker = (sessions: RunSessionSummary[]) => {
    openPicker(resumeSessionsPicker(sessions,runId(),tabs().filter(row=>row.id!==runId()),props.mode==="managed"));
  };

  const canRefreshCatalog=()=>props.mode==="managed"&&!sessionTasks().size;
  const modelRecord=()=>modelPicker(readModelFromStatus(status()),catalogView(),canRefreshCatalog());
  const effortRecord=()=>reasoningEffortPicker(readReasoningFromStatus(status()),findNativeModel(nativeModels(),readModelFromStatus(status())),catalogView(),canRefreshCatalog());
  function refreshCatalogPicker(){
    const current=picker();
    if(!current||!["codex-model","reasoning-effort"].includes(current.id))return;
    const selected=current.options[pickerSelection()]?.id;
    const next=current.id==="codex-model"?modelRecord():effortRecord();
    const index=next.options.findIndex(o=>o.id===selected);
    const currentIndex=next.options.findIndex(o=>o.id===next.currentId);
    setPicker(next);
    setPickerSelection(Math.max(0,index>=0?index:currentIndex));
  }
  const discoverCatalog=(force=false)=>{
    if(!canRefreshCatalog())return;
    void catalog.refresh(force).catch(()=>{});
  };
  const showModelPicker=()=>{
    openPicker(modelRecord());
    discoverCatalog();
  };
  const showReasoningPicker=()=>{
    openPicker(effortRecord());
    discoverCatalog();
  };

  const showAuthPicker = (accounts: string[], active: string | null) => {
    openPicker(authAccountPicker(accounts, active));
  };

  const showPermissionsPicker = () => {
    openPicker(permissionsPresetPicker(status()));
  };

  const showSandboxPicker = () => {
    openPicker(sandboxModePicker(readSandboxFromStatus(status())));
  };

  const showApprovalPicker = () => {
    openPicker(approvalPolicyPicker(readApprovalFromStatus(status())));
  };

  const openPicker = (record: AgentPickerRecord) => {
    const current=record.options.findIndex(option=>option.id===record.currentId);
    setPickerSelection(Math.max(0,current));
    setPicker(record);
    renderer.requestRender();
  };

  const closePicker = () => {
    setPicker(null);
    renderer.requestRender();
  };

  const choosePickerOption = async (optionId: string) => {
    const current = picker();
    if (!current) return;
    if(optionId==="__refresh_catalog__"){discoverCatalog(true);return;}
    closePicker();
    if (current.id === "stop-supervisor") {
      if (optionId !== "stop") {
        return;
      }
      const request = await requestTurnInterrupt(props.project, "", runId());

      showToast(t("Stop requested for the active Codex turn."), "warning");
      await refresh();
      return;
    }
    if(current.id==="tui-language") { await changeLanguage(optionId); return; }
    if(current.id==="persistent-mode"||current.id==="account-routing"){await submitCommand((current.id==="persistent-mode"?"/persistent ":"/route ")+optionId);return;}
    if(current.id==="workspace-settings"){await submitCommand("/"+optionId);return;}
    if(current.id==="command-help") {
      const command=slashCommandSuggestions("/",1,locale(),commandContext()).find(s=>s.name===optionId);
      if(command&&promptInput&&!promptInput.isDestroyed)await chooseCommand(command,promptInput,false);
      return;
    }
    if (current.id === "resume-sessions") {
      if(optionId==="__new_tab__"){await startFreshSession();return;}
      await resumeSavedRun(optionId);
      return;
    }
    if (current.id === "native-agents") {
      await submitCommand("/agent "+optionId);
      return;
    }
    if (current.id === "codex-model") {
      await submitCommand(`/model ${optionId}`);
      return;
    }
    if (current.id === "reasoning-effort") {
      await submitCommand(`/reasoning ${optionId}`);
      return;
    }
    if (current.id === "auth-account") {
      await submitCommand(`/auth ${optionId}`);
      return;
    }
    if (current.id === "permissions-preset") {
      await submitCommand(`/permissions ${optionId}`);
      return;
    }
    if (current.id === "sandbox-mode") {
      await submitCommand(`/sandbox ${optionId}`);
      return;
    }
    if (current.id === "approval-policy") {
      await submitCommand(`/approval ${optionId}`);
    }
  };

  const changeLanguage=async(value:string)=>{
    const language=normalizeTuiLanguage(value);
    if(!language)throw new Error(t("Unknown language. Use /language en, zh-CN, ja or auto."));
    await saveTuiLanguage(props.project,language);
    setSelectedLanguage(language);
    setTuiConfig(previous=>({...previous,language,locale:resolveTuiLocale(language)}));
    showToast(t("Language saved"),"success");
  };
  const submitCommand = async (commandLine: string) => {
    await draftReady;
    const parsed=parseSlashCommand(commandLine);
    const ctx=commandContext();
    if(parsed.command==="close"&&props.mode==="managed"){await closeTab();return;}
    if(parsed.command==="settings"){openPicker(settingsPicker(locale()));return;}
    if(parsed.command==="persistent"&&!parsed.arg){openPicker(toggleSettingPicker("persistent-mode",readReasoningFromStatus(status())==="persistent"));return;}
    if(parsed.command==="route"&&!parsed.arg){const settings=status().settings;openPicker(toggleSettingPicker("account-routing",!isObject(settings)||settings.autoRoute!==false));return;}
    if(parsed.command==="help"||parsed.command===""){
      openPicker(commandHelpPicker(locale(),ctx));return;
    }
    if(parsed.command==="language"){
      if(!parsed.arg){openPicker(languagePicker(selectedLanguage()??tuiConfig().language??"auto"));return;}
      await changeLanguage(parsed.arg);
      return;
    }
    if(!commandAvailable(parsed.command,ctx))throw Error(t("Command is not available in this session."));
    if(parsed.command==="rename"&&parsed.arg){
      const threadId=firstString(status().threadId);
      if(!threadId)throw Error(t("Open a saved session first."));
      await requestMetadata("thread/name/set",{threadId,name:parsed.arg});
      setThreadTitle(parsed.arg);
      setStatus(old=>({...old,threadTitle:parsed.arg}));
      sessionChoices=[];
      showToast(t("Session renamed"),"success");return;
    }
    if(parsed.command==="auth"&&parsed.arg){
      await catalog.cancel();
      if(!supervisorTask()&&sessionTasks().size){
        const owners=[...sessionTasks().keys()];
        const runtimes=await Promise.all(owners.map(id=>loadSupervisorRuntime(props.project,id)));
        if(runtimes.some(runtime=>runtime.status!=="connected"))throw Error(t("Shared account connection is busy"));
        await Promise.all(owners.map(closeConnection));
      }
    }
    const settingsRun=runId();
    await handleOpenTuiCommand({
      commandLine,
      locale:locale(),
      project: props.project,
      runId: runId(),
      mode: props.mode,
      authManager: props.authManager,
      transcript,
      publishTranscript,
      supervisorTask: supervisorTask(),
      status: status(),
      interactions: interactions(),
      startSavedRun,
      resumeSavedRun,
      startFreshSession,
      startGoalSession,
      showResumePicker,
      listSessions,
      showModelPicker,
      showReasoningPicker,
      showAuthPicker,
      showPermissionsPicker,
      showSandboxPicker,
      showApprovalPicker,
      showAgentPicker:()=>openPicker(agentTeamPicker(nativeAgents())),
      nativeModels:nativeModels(),
      notify:(message,variant)=>showToast(message,variant??"success"),
      exitSession,
    });
    if(!activeRunStarted()&&settingsRun===runId()&&parsed.arg&&["model","reasoning","persistent","permissions","sandbox","approval","route"].includes(parsed.command))await saveWorkspacePreferences(props.project,await readSupervisorSettings(props.project,runId()));
    await refresh();

  };

  const requestStop = () => {
    if (status().runtimeStatus === "connected" || (!isRuntimeActive(status()) && !supervisorTask())) {
      showToast(t("No active Codex turn is running."), "info");
      return;
    }
    openPicker(stopConfirmationPicker());
  };

  const closeDialog = (dialog: AgentDialogRecord) => {
    setDialogs((current) => current.filter((item) => item.id !== dialog.id));
  };

  const chooseDialogAction = async (dialog: AgentDialogRecord, action: AgentDialogAction) => {
    closeDialog(dialog);
    void action;
  };

  return (
    <AgentSupervisorOpenTuiView
      project={props.project}
      runId={runId()}
      mode={props.mode}
      transcript={transcriptLines()}
      messages={transcriptMessages()}
      tuiConfig={tuiConfig()}
      promptInputReady={input=>{promptInput=input;props.onPromptReady?.(input);}}
      status={status()}
      interactions={presentedInteractions()}
      dialogs={dialogs()}
      picker={picker()}
      pickerSelection={pickerSelection()}
      toasts={toasts()}
      supervisorActive={Boolean(supervisorTask())}
      structuredByDefault={true}
      home={props.mode==="managed"&&!activeRunStarted()}
      commandContext={commandContext()}
      sessionTabs={tabs()}
      onSwitchTab={id=>void enqueueInput(()=>switchTab(id)).catch(error=>showToast(formatError(error),"error"))}
      onSettingCommand={command=>void enqueueInput(()=>submitCommand(command)).catch(error=>showToast(formatError(error),"error"))}
      onError={error=>showToast(formatError(error),"error")}
      onShowSessions={()=>enqueueInput(()=>submitCommand("/sessions")).catch(error=>showToast(formatError(error),"error"))}
      onNewSession={props.mode==="managed"?()=>void enqueueInput(()=>submitCommand("/new")).catch(error=>showToast(formatError(error),"error")):undefined}
      onShowAgents={()=>enqueueInput(()=>submitCommand("/agents")).catch(error=>showToast(formatError(error),"error"))}
      onInspectAgent={id=>enqueueInput(()=>submitCommand("/agent "+id)).catch(error=>showToast(formatError(error),"error"))}
      onSubmit={value=>enqueueInput(()=>submit(value))}
      onCommandChoice={chooseCommand}
      onInteractionChoice={choice=>{const owner=runId(),requestId=interactions()[0]?.id;return enqueueInput(async()=>{if(runId()===owner&&interactions()[0]?.id===requestId)await choose(choice);});}}
      onDialogClose={closeDialog}
      onDialogAction={chooseDialogAction}
      onPickerSelection={setPickerSelection}
      onPickerChoice={id=>{const owner=runId(),record=picker()?.id;return enqueueInput(async()=>{if(runId()===owner&&picker()?.id===record)await choosePickerOption(id);}).catch(error=>showToast(formatError(error),"error"));}}
      onPickerClose={closePicker}
      onSelectionCopied={(copied)=>{if(copied)showToast(t("Copied"),"success");}}
      onStopRequest={requestStop}
      onExit={exitSession}
    />
  );
}

async function handleOpenTuiCommand(input: {
  commandLine: string;
  locale?:TuiLocale;
  project: string;
  runId: string;
  mode: Mode;
  authManager: CodexAuthManager;
  transcript: TuiTranscriptSource;
  publishTranscript: () => void;
  supervisorTask: Promise<number> | null;
  status: JsonObject;
  interactions: InteractionRecord[];
  resumeSavedRun: (runId: string) => void | Promise<void>;
  startSavedRun: (runId: string) => void | Promise<void>;
  startFreshSession: (prompt?: string) => void | Promise<void>;
  startGoalSession: (prompt?: string) => void | Promise<void>;
  showResumePicker?: (sessions: RunSessionSummary[]) => void;
  listSessions?:()=>Promise<RunSessionSummary[]>;
  showModelPicker?: () => void;
  showReasoningPicker?: () => void;
  showAuthPicker?: (accounts: string[], active: string | null) => void;
  showPermissionsPicker?: () => void;
  showSandboxPicker?: () => void;
  showApprovalPicker?: () => void;
  exitSession?: () => Promise<void>;
  showAgentPicker?: () => void;
  nativeModels?: NativeModel[];
  notify?:(message:string,variant?:AgentToastRecord["variant"])=>void;
}): Promise<void> {
  const readSessions=()=>input.listSessions?input.listSessions():listRunSessions(input.project,input.authManager.codexHome);
  const parsed = parseSlashCommand(input.commandLine);
  const t=(source:string)=>tr(input.locale??"en",source);
  const feedback=(message:string,variant:AgentToastRecord["variant"]="success")=>input.notify?input.notify(message,variant):appendLocal(input.transcript,input.publishTranscript,message);
  const live=Boolean(input.supervisorTask)&&Boolean(input.status.threadId)||input.mode==="attach"&&(isRuntimeActive(input.status)||input.status.runtimeStatus==="connected");
  const native = nativeSlashCall(parsed.command,parsed.arg,input.project);
  if(native){
    if(!live)throw Error(t("Command is not available in this session."));
    const queued=await requestNativeRpc(input.project,native.method,native.params,input.runId);
    appendLocal(input.transcript,input.publishTranscript,"[RPC queued] "+queued.id+" "+native.method);
    return;
  }
  switch (parsed.command) {
    case "":
    case "help":
      appendLocal(input.transcript, input.publishTranscript, slashHelpText(input.locale??"en",Math.min(80,process.stdout.columns??80)));
      return;
    case "status":
      appendLocal(input.transcript, input.publishTranscript, JSON.stringify(input.status, null, 2));
      return;
    case "runs":
      appendLocal(input.transcript,input.publishTranscript,formatRunSessions(await readSessions()));
      return;
    case "sessions": {
      const sessions=filterSavedSessions(await readSessions(),parsed.arg);
      if(input.showResumePicker)input.showResumePicker(sessions);
      else appendLocal(input.transcript,input.publishTranscript,formatRunSessions(sessions));
      return;
    }
    case "interactions":
      appendLocal(input.transcript, input.publishTranscript, JSON.stringify(input.interactions.map(summarizeOpenTuiInteraction), null, 2));
      return;
    case "events": {
      const runtime=await loadSupervisorRuntime(input.project,input.runId);
      if(typeof runtime.eventLogPath!=="string")throw Error(t("No native event log in this session."));
      appendLocal(input.transcript,input.publishTranscript,JSON.stringify(await recentNativeEvents(runtime.eventLogPath,parsed.arg),null,2));
      return;
    }
    case "exit":
    case "quit":
      if (input.exitSession) await input.exitSession();
      else process.exitCode = 0;
      return;
    case "start": {
      if (input.mode !== "managed") {
        appendLocal(input.transcript, input.publishTranscript, "Attach mode cannot start a SuperCodex run. Use supercodex tui for managed mode.");
        return;
      }
      if(!parsed.arg&&input.showResumePicker)input.showResumePicker(await readSessions());
      else await input.resumeSavedRun(parsed.arg||"default");
      return;
    }
    case "new":
      await input.startFreshSession(parsed.arg);
      return;
    case "agents":
      if (input.showAgentPicker) input.showAgentPicker();
      else appendLocal(input.transcript,input.publishTranscript,"Use /agents in the managed TUI to inspect the live team.");
      return;
    case "goal":
      if(parsed.arg==="pause"){if(!live)throw Error(t("Command is not available in this session."));await requestPause(input.project,input.runId);return;}
      if(parsed.arg==="resume"){if(live)await requestResume(input.project,input.runId);else await input.startSavedRun(input.runId);return;}
      await input.startGoalSession(parsed.arg);
      return;
    case "clarify":
      if (!parsed.arg.trim()) throw new Error("Usage: /clarify <request>");
      await input.startFreshSession("/clarify " + parsed.arg);
      return;
    case "rpc": {
      if(!live)throw Error(t("Command is not available in this session."));
      const rpc = parseNativeRpc(parsed.arg);
      const request = await requestNativeRpc(input.project, rpc.method, rpc.params, input.runId);
      appendLocal(input.transcript, input.publishTranscript, "[RPC queued] " + request.id + " " + rpc.method);
      return;
    }
    case "model":
      if (!parsed.arg && input.showModelPicker) {
        input.showModelPicker();
        return;
      }
      if (!parsed.arg) {
        appendLocal(input.transcript, input.publishTranscript, "Use /model <name> or select a model from the OpenTUI picker.");
        return;
      }
      const plan=modelPreference(parsed.arg,input.nativeModels??[],readReasoningFromStatus(input.status));
      await patchSupervisorSettings(input.project,plan.patch,input.runId);
      feedback((plan.patch.model===null?t("Model override cleared"):t("Model set for next turn")+": "+plan.patch.model)+(plan.adjustedEffort?" · "+t("Reasoning adjusted")+": "+(plan.patch.reasoningEffort??t("default")):""));
      return;
    case "reasoning":
      if (!parsed.arg && input.showReasoningPicker) {
        input.showReasoningPicker();
        return;
      }
      {
        const settings = await readSupervisorSettings(input.project, input.runId);
        const plan=effortPreference(parsed.arg,findNativeModel(input.nativeModels??[],readModelFromStatus(input.status)),settings,readReasoningFromStatus(input.status));
        await patchSupervisorSettings(input.project,plan.patch,input.runId);
        feedback((plan.patch.reasoningEffort===null?t("Reasoning override cleared"):t("Reasoning set for next turn")+": "+translateStatus(input.locale??"en",plan.patch.reasoningEffort??"default")));
      }
      return;
    case "persistent": {
      const settings = await readSupervisorSettings(input.project, input.runId);
      const current = settings.reasoningEffort ?? readReasoningFromStatus(input.status);
      if (!parsed.arg || parsed.arg === "status") {
        appendLocal(input.transcript, input.publishTranscript, "Native persistent mode for next turn: " + (current === "persistent" ? "on" : "off"));
        return;
      }
      if (parsed.arg !== "on" && parsed.arg !== "off") throw new Error("Usage: /persistent on|off|status");
      const model=findNativeModel(input.nativeModels??[],readModelFromStatus(input.status));
      if(parsed.arg==="on" && model&&!model.efforts.some(e=>e.id==="persistent"))throw Error("The selected model does not support persistent execution.");
      const patch=persistentEffortPatch(settings,parsed.arg==="on",current);
      if(parsed.arg==="off"&&model&&(!patch.reasoningEffort||!model.efforts.some(e=>e.id===patch.reasoningEffort))){
        patch.reasoningEffort=model.efforts.find(e=>e.id===model.defaultReasoningEffort&&e.id!=="persistent")?.id??model.efforts.find(e=>e.id!=="persistent")?.id??null;
      }
      const next=await patchSupervisorSettings(input.project,patch,input.runId);
      feedback(t("Reasoning set for next turn")+": "+translateStatus(input.locale??"en",next.reasoningEffort??"default"));
      return;
    }
    case "route": {
      const settings = await readSupervisorSettings(input.project, input.runId);
      if (!parsed.arg || parsed.arg === "status") {
        const eligible = await input.authManager.eligibleAccounts();
        const accounts = await input.authManager.listAccounts();
        appendLocal(input.transcript, input.publishTranscript, JSON.stringify({ autoRoute: settings.autoRoute !== false, active: await input.authManager.activeAccount(), available: eligible, usageLimited: accounts.filter(account => !eligible.includes(account)) }, null, 2));
        return;
      }
      if (parsed.arg !== "on" && parsed.arg !== "off") throw new Error("Usage: /route on|off|status");
      await patchSupervisorSettings(input.project, { autoRoute: parsed.arg === "on" }, input.runId);
      feedback(t("Account routing")+": "+t(parsed.arg));
      return;
    }
    case "auth": {
      if (!parsed.arg) {
        const [accounts, active] = await Promise.all([input.authManager.listAccounts(), input.authManager.activeAccount()]);
        if (input.showAuthPicker) {
          input.showAuthPicker(accounts, active);
          return;
        }
        appendLocal(input.transcript, input.publishTranscript, JSON.stringify({ accounts, active }, null, 2));
        return;
      }
      if (shouldApplyAuthImmediately(input.supervisorTask, input.status)) {
        await input.authManager.useAccount(parsed.arg);
        await patchSupervisorSettings(input.project, { pendingAuthName: null }, input.runId);
        feedback(t("Account switched")+": "+(await input.authManager.activeAccount()));
        return;
      }
      await patchSupervisorSettings(input.project, { pendingAuthName: parsed.arg }, input.runId);
      feedback(t("Account queued for next turn")+": "+parsed.arg);
      return;
    }
    case "permissions":
    case "permission":
    case "perms":
      if (!parsed.arg && input.showPermissionsPicker) {
        input.showPermissionsPicker();
        return;
      }
      if (!parsed.arg) {
        appendLocal(input.transcript, input.publishTranscript, formatPermissionsHelp(input.status));
        return;
      }
      {
        const next = await patchSupervisorSettings(input.project, parsePermissionSetting(parsed.arg), input.runId);
        feedback(t("Permissions saved for next turn"));
      }
      return;
    case "sandbox":
      if (!parsed.arg && input.showSandboxPicker) {
        input.showSandboxPicker();
        return;
      }
      if (!parsed.arg) {
        appendLocal(input.transcript, input.publishTranscript, formatPermissionsHelp(input.status));
        return;
      }
      {
        const next = await patchSupervisorSettings(input.project, { sandbox: parseSandboxMode(parsed.arg) }, input.runId);
        feedback(t("Sandbox saved for next turn")+": "+next.sandbox);
      }
      return;
    case "approval":
    case "ask-for-approval":
      if (!parsed.arg && input.showApprovalPicker) {
        input.showApprovalPicker();
        return;
      }
      if (!parsed.arg) {
        appendLocal(input.transcript, input.publishTranscript, formatPermissionsHelp(input.status));
        return;
      }
      {
        const next = await patchSupervisorSettings(input.project, { approvalPolicy: parseApprovalPolicy(parsed.arg) }, input.runId);
        feedback(t("Approval saved for next turn")+": "+next.approvalPolicy);
      }
      return;
    case "interrupt": {
      if(!live)throw Error(t("Command is not available in this session."));
      const request = await requestTurnInterrupt(input.project, parsed.arg, input.runId);
      appendLocal(input.transcript, input.publishTranscript, `[supercodex] interrupt queued ${request.id}`);
      return;
    }
    case "pause":
      if(!live)throw Error(t("Command is not available in this session."));
      await requestPause(input.project, input.runId);
      appendLocal(input.transcript, input.publishTranscript, "[supercodex] native pause requested.");
      return;
    case "resume": {
      if (parsed.arg === "current" || parsed.arg === "--current") {
        if (live) await requestResume(input.project, input.runId);
        else await input.startSavedRun(input.runId);
        appendLocal(input.transcript, input.publishTranscript, "[supercodex] native resume requested.");
        return;
      }
      const sessions = await readSessions();
      if (!parsed.arg) {
        if (input.showResumePicker) {
          input.showResumePicker(sessions);
          return;
        }
        appendLocal(input.transcript, input.publishTranscript, formatRunSessions(sessions));
        return;
      }
      const selected = resolveRunSessionSelector(sessions, parsed.arg);
      if (!selected) {
        appendLocal(input.transcript, input.publishTranscript, `No saved session matched "${parsed.arg}".\n${formatRunSessions(sessions)}`);
        return;
      }
      await input.resumeSavedRun(selected.runId);
      return;
    }
    case "approve":
    case "approve-session":
    case "deny":
    case "cancel": {
      const choice = parsed.command === "approve" ? "accept" : parsed.command === "approve-session" ? "accept-session" : parsed.command === "deny" ? "decline" : "cancel";
      const response = await chooseInteraction(input.project, parsed.arg || choice, parsed.arg ? choice : null, input.runId);
      appendLocal(input.transcript, input.publishTranscript, `[supercodex] answered interaction ${response.id} with ${response.choiceId ?? choice}`);
      return;
    }
    case "answer": {
      const response = await answerInteraction(input.project, parsed.arg, null, input.runId);
      appendLocal(input.transcript, input.publishTranscript, `[supercodex] answered interaction ${response.id} with freeform input`);
      return;
    }
    default:
      throw new Error(`Unknown command: /${parsed.command}`);
  }
}

function summarizeOpenTuiInteraction(interaction: InteractionRecord): JsonObject {
  return {
    id: interaction.id,
    method: interaction.method,
    title: interaction.title,
    summary: interaction.summary,
    choices: interaction.choices.map((choice) => choice.id),
  };
}

function commandHelpPicker(locale:TuiLocale,context?:CommandContext):AgentPickerRecord{
  const commands=slashCommandSuggestions("/",1,locale,context);
  const english=slashCommandSuggestions("/");
  return {id:"command-help",title:"Slash commands",searchable:true,commandColumns:true,
    options:commands.map(c=>({id:c.name,label:"/"+c.name,syntax:c.usage,description:c.description,searchText:[c.usage,...(c.aliases??[]),english.find(e=>e.name===c.name)?.description??""].join(" ")})),
    maxRows:14,footerText:"Type filter · ↑↓ Select · Enter insert · Esc close"};
}
function languagePicker(current:TuiLanguage):AgentPickerRecord{
  return {id:"tui-language",title:"Language",subtitle:"Select interface language",currentId:current,
    options:tuiLanguages.map(id=>({id,label:languageNames[id],description:id==="auto"?"Follow system language":id})),
    footerText:"Up/Down select | Enter apply | Esc close"};
}
function resumeSessionsPicker(sessions: RunSessionSummary[], currentRunId: string,open:SessionTabSummary[]=[],allowNew=false): AgentPickerRecord {
  return {
    id: "resume-sessions",
    title: "Sessions",
    subtitle: "Resume Sessions · select to load, type to search",
    searchable:true,
    currentId: currentRunId,
    options: [...open.map(tab=>({id:tab.id,label:tab.label,description:tab.pending?"Waiting for input":tab.state==="running"?"Running":"Open tab",searchText:tab.threadId??""})),...sessions.filter(session=>!open.some(tab=>tab.id===session.runId||(tab.threadId&&tab.threadId===session.threadId))).map((session) => ({
      id: session.runId,
      label: brief(session.name||session.preview||session.runId,48),
      preview: session.preview??session.runId,
      description:formatSessionUpdated(session.updatedAt,session.mtimeMs),
      searchText:[session.runId,session.threadId,session.sessionId,session.name,session.preview,session.cwd,session.originator,session.source,session.status,session.classification,session.updatedAt].filter(Boolean).join(" "),
    })),...(allowNew?[{id:"__new_tab__",label:"+ "+ "New session",description:"Open a blank tab"}]:[])],
    emptyMessage: "No saved Codex/SuperCodex sessions were found for this project.",
    footerText: "Type filter · Up/Down select · Enter load · Esc close",
    };
}

function settingsPicker(locale:TuiLocale):AgentPickerRecord{
  const commands=["model","reasoning","persistent","auth","route","permissions","sandbox","approval","language"];
  return {id:"workspace-settings",title:"Settings",currentId:null,options:commands.map(id=>({id,label:tr(locale,({model:"Model",reasoning:"Reasoning",persistent:"Persistent",auth:"Account",route:"Account routing",permissions:"Permissions",sandbox:"Sandbox",approval:"Approval",language:"Language"} as Record<string,string>)[id]??id),description:"/"+id}))};
}
function toggleSettingPicker(id:string,on:boolean):AgentPickerRecord{
  return {id,title:id==="persistent-mode"?"Persistent":"Account routing",currentId:on?"on":"off",
    options:[{id:"on",label:"on",description:"Enabled"},{id:"off",label:"off",description:"Disabled"}]};
}
function catalogSubtitle(view:CatalogView,effort=false):string{
  if(view.refreshing&&!view.models.length)return "Loading native model catalog…";
  if(view.failed)return view.models.length?"Could not refresh models · showing last list":"Could not load models";
  return effort?"Select thinking depth":"Select model";
}
function modelPicker(current:string|null,view:CatalogView,canRefresh=true):AgentPickerRecord {
  const options=view.models.map(model=>({id:model.model,label:model.displayName,description:model.description||model.model}));
  if(canRefresh&&view.failed)options.push({id:"__refresh_catalog__",label:"Refresh catalog",description:"Retry model list"});
  const selected=findNativeModel(view.models,current);
  return {id:"codex-model",title:"Slash commands > /model",subtitle:catalogSubtitle(view),
    currentId:selected?.model??null,options,emptyMessage:view.refreshing?"Loading native model catalog…":"No models returned",footerText:"Up/Down select | Enter apply | Esc close"};
}
function reasoningEffortPicker(current:string|null,model:NativeModel|undefined,view:CatalogView,canRefresh=true):AgentPickerRecord {
  const options=(model?.efforts??[]).map(e=>({id:e.id,label:e.id,description:e.description||"Native effort"}));
  if(canRefresh&&view.failed)options.push({id:"__refresh_catalog__",label:"Refresh catalog",description:"Retry model list"});
  return {id:"reasoning-effort",title:"Slash commands > /reasoning",subtitle:catalogSubtitle(view,true),
    currentId:preferredEffort(model,current),options,emptyMessage:view.refreshing?"Loading native model catalog…":!model?"Select a model first":"No thinking depths returned",footerText:"Up/Down select | Enter apply | Esc close"};
}
function agentTeamPicker(agents:NativeAgentInfo[]):AgentPickerRecord {
  return {id:"native-agents",title:"Codex Agents",subtitle:"Live native child threads · select to inspect",
    options:agents.map(a=>({id:a.id,label:a.name+" · "+a.status,description:[a.role,a.model,a.effort,a.id].filter(Boolean).join(" · ")})),
    emptyMessage:"No native subagent events have been observed for this thread.",footerText:"Up/Down · Enter inspect · Esc close"};
}

function authAccountPicker(accounts: string[], active: string | null): AgentPickerRecord {
  return {
    id: "auth-account",
    title: "Slash commands > /auth",
    subtitle: "Codex Auth Account - select the active or next-turn account.",
    currentId: active,
    options: accounts.map((account) => ({
      id: account,
      label: account,
      description: account === active ? "active" : "saved account",
    })),
    emptyMessage: "No saved Codex auth accounts were found.",
    footerText: "Up/Down select | Enter apply | Esc close",
    };
}

function permissionsPresetPicker(status: JsonObject): AgentPickerRecord {
  const current = `${readSandboxFromStatus(status)} ${readApprovalFromStatus(status)}`;
  const options = [
    { id: "default", label: "Default permissions", description: "Inherit Codex configuration" },
    { id: "auto-review", label: "Auto-review", description: "workspace-write, approval on-request" },
    { id: "full-access", label: "Full access", description: "danger-full-access, approval never" },
  ];
  return {
    id: "permissions-preset",
    title: "Slash commands > /permissions",
    subtitle: `Codex Permissions - ${permissionModeLabelFromStatus(status)} (${current})`,
    currentId: permissionModeIdFromStatus(status),
    options,
    footerText: "Up/Down select | Enter apply | Esc close",
    };
}

function sandboxModePicker(current: string): AgentPickerRecord {
  const modes = ["danger-full-access", "workspace-write", "read-only"];
  return {
    id: "sandbox-mode",
    title: "Slash commands > /sandbox",
    subtitle: "Codex Sandbox - select the next turn sandbox mode.",
    currentId: current,
    options: modes.map((mode) => ({
      id: mode,
      label: mode,
      description: mode === "danger-full-access" ? "no sandbox" : mode === "workspace-write" ? "workspace writes allowed" : "read-only filesystem",
    })),
    footerText: "Up/Down select | Enter apply | Esc close",
    };
}

function approvalPolicyPicker(current: string): AgentPickerRecord {
  const policies = ["never", "on-request", "on-failure", "untrusted"];
  return {
    id: "approval-policy",
    title: "Slash commands > /approval",
    subtitle: "Codex Approval - select when Codex asks before commands.",
    currentId: current,
    options: policies.map((policy) => ({
      id: policy,
      label: policy,
      description: policy === "never" ? "never ask" : policy === "on-request" ? "model may ask" : policy === "on-failure" ? "ask after failure" : "ask for untrusted commands",
    })),
    footerText: "Up/Down select | Enter apply | Esc close",
    };
}

function stopConfirmationPicker(): AgentPickerRecord {
  return {
    id: "stop-supervisor",
    title: "Stop current turn?",
    subtitle: "Stop interrupts the active Codex turn through the SuperCodex control channel.",
    options: [
      { id: "stop", label: "Stop", description: "interrupt the active Codex turn", variant: "danger" },
      { id: "cancel", label: "Keep Running", description: "dismiss this prompt", variant: "muted" },
    ],
    footerText: "Up/Down select | Enter choose | Esc keep running",
    };
}

function withCurrentOption(options: string[], current: string | null): string[] {
  if (!current || options.includes(current)) return options;
  return [current, ...options];
}

function readModelFromStatus(status: JsonObject): string | null {
  const settings = isObject(status.settings) ? status.settings : {};
  const effective = isObject(status.effectiveCodexConfig) ? status.effectiveCodexConfig : {};
  return firstString(settings.model, effective.model,status.catalogDefault);
}

function readReasoningFromStatus(status: JsonObject): string | null {
  const settings = isObject(status.settings) ? status.settings : {};
  const effective = isObject(status.effectiveCodexConfig) ? status.effectiveCodexConfig : {};
  return firstString(settings.reasoningEffort, effective.reasoningEffort,status.catalogDefaultEffort);
}

function readSandboxFromStatus(status: JsonObject): string {
  const settings = isObject(status.settings) ? status.settings : {};
  const effective = isObject(status.effectiveCodexConfig) ? status.effectiveCodexConfig : {};
  return firstString(settings.sandbox, effective.sandbox) ?? "default";
}

function readApprovalFromStatus(status: JsonObject): string {
  const settings = isObject(status.settings) ? status.settings : {};
  const effective = isObject(status.effectiveCodexConfig) ? status.effectiveCodexConfig : {};
  return firstString(settings.approvalPolicy, effective.approvalPolicy) ?? "default";
}

function permissionModeIdFromStatus(status: JsonObject): string | undefined {
  const settings = isObject(status.settings) ? status.settings : {};
  const sandbox = readSandboxFromStatus(status);
  const approval = readApprovalFromStatus(status);
  if (!firstString(settings.sandbox, settings.approvalPolicy)) {
    return "default";
  }
  if (sandbox === "workspace-write" && approval === "on-request") {
    return "auto-review";
  }
  if (sandbox === "danger-full-access" && approval === "never") {
    return "full-access";
  }
  return undefined;
}

function permissionModeLabelFromStatus(status: JsonObject): string {
  const mode = permissionModeIdFromStatus(status);
  if (mode === "default") return "Default permissions";
  if (mode === "auto-review") return "Auto-review";
  if (mode === "full-access") return "Full access";
  return "Custom";
}

function formatPermissionsHelp(status: JsonObject): string {
  return [
    `current permissions: ${permissionModeLabelFromStatus(status)}; sandbox=${readSandboxFromStatus(status)} approval=${readApprovalFromStatus(status)}`,
    "modes: /permissions default | auto-review | full-access",
    "labels: Default permissions | Auto-review | Full access",
    "advanced: /sandbox <mode> | /approval <policy>",
    "sandbox values: read-only, workspace-write, danger-full-access",
    "approval values: never, on-failure, on-request, untrusted",
  ].join("\n");
}

function formatSessionUpdated(updatedAt: string | null, mtimeMs: number): string {
  const raw = updatedAt ?? (mtimeMs > 0 ? new Date(mtimeMs).toISOString() : "unknown");
  if (raw === "unknown") return raw;
  return raw.replace("T", " ").replace(/\.\d{3}Z$/, "Z");
}

function shortId(value: string): string {
  return value.length <= 12 ? value : `${value.slice(0, 8)}...${value.slice(-4)}`;
}

function startSupervisor(input: {
  project: string;
  runId: string;
  goalOrInstruction: string;
  operatorIntervention: boolean;
  goalMode?: boolean;
  authManager: CodexAuthManager;
  appServerOptions: AppServerOptions;
  transcript: TuiTranscriptSource;
  publishTranscript: () => void;
  clearTask: () => void;
}): Promise<number> {
  const config = {
    ...defaultSupervisorConfig(input.project),
    goal: input.operatorIntervention ? "" : input.goalOrInstruction,
    goalMode: Boolean(input.goalMode),
    runId: input.runId,
    authManager: input.authManager,
    operatorIntervention: input.operatorIntervention,
    appServerOptions: { ...input.appServerOptions, streamConsole: false },
    supervisorConsole: false,
    keepAlive: true,
  };
  const task = (async () => {
    const instruction = input.goalOrInstruction.trim();
    if (input.operatorIntervention && instruction) {
      await requestSteer(input.project, instruction, input.runId);
    }
    return await new Supervisor(config).run();
  })()
    .then((code) => {
      if(code!==0&&code!==130)appendLocal(input.transcript,input.publishTranscript,`Codex exited (${code}).`);
      return code;
    })
    .catch((error) => {
      appendLocal(input.transcript, input.publishTranscript, `[supercodex] run failed: ${formatError(error)}`);
      return 1;
    })
    .finally(input.clearTask);
  return task;
}

function createFreshRunId(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return sanitizeRunId(`session-${stamp}-${randomUUID().slice(0, 8)}`);
}

function appendLocal(transcript: TuiTranscriptSource, publishTranscript: () => void, message: string): void {
  transcript.appendLocal(message);
  publishTranscript();
}

function appendUser(transcript: TuiTranscriptSource, publishTranscript: () => void, message: string): void {
  transcript.appendUser(message);
  publishTranscript();
}

function parseSlashCommand(line: string): { command: string; arg: string } {
  const trimmed = line.slice(1).trim();
  const space = trimmed.search(/\s/);
  if (space < 0) {
    return { command: canonicalSlashCommandName(trimmed), arg: "" };
  }
  return { command: canonicalSlashCommandName(trimmed.slice(0, space)), arg: trimmed.slice(space).trim() };
}

function shouldApplyAuthImmediately(supervisorTask: Promise<number> | null, status: JsonObject): boolean {
  if (supervisorTask) {
    return false;
  }
  return !isActiveRuntimeStatus(status.runtimeStatus);
}

function isActiveRuntimeStatus(value: unknown): boolean {
  return value === "starting" || value === "thread-started" || value === "running";
}

function isRuntimeActive(status: JsonObject): boolean {
  return Boolean(status.supervisorActive) || isActiveRuntimeStatus(status.runtimeStatus);
}

function activityStatus(status: JsonObject, supervisorActive: boolean): { label: string; kind: "running" | "starting" | "idle" | "error"; running: boolean } {
  const runtime = String(status.runtimeStatus ?? "idle");
  if (runtime === "connected") return { label: "Connected", kind: "idle", running: false };
  if(runtime==="history")return {label:"Saved session",kind:"idle",running:false};
  const running = supervisorActive || isActiveRuntimeStatus(runtime);
  if (running) {
    const starting=runtime==="starting"||runtime==="thread-started";
    return {label:starting?"Connecting": "Running",kind:starting?"starting":"running",running:true};
  }
  if (runtime === "failed" || runtime === "error") {
    return { label: "Error", kind: "error", running: false };
  }
  return { label: "Ready", kind: "idle", running: false };
}

function activityFg(kind: "running" | "starting" | "idle" | "error", theme: ReturnType<typeof themeForStatus>) {
  if (kind === "running") return theme.success;
  if (kind === "starting") return theme.warning;
  if (kind === "error") return theme.error;
  return theme.muted;
}

export const DEFAULT_TOAST_TTL_MS = 4500;

export function pushToast(setToasts: (fn: (current: AgentToastRecord[]) => AgentToastRecord[]) => void, message: string, variant: AgentToastRecord["variant"] = "info"): string {
  const id = randomUUID();
  setToasts((current) => [...current.slice(-3), { id, message, variant }]);
  return id;
}

export function removeToastById(current: AgentToastRecord[], toastId: string): AgentToastRecord[] {
  return current.filter((toast) => toast.id !== toastId);
}

function parseJsonObject(raw: string | undefined): JsonObject {
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return null;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isDirectEntry(): boolean {
  return process.argv[1] ? resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
}

if (isDirectEntry() && process.argv.includes("--smoke")) {
  // Exercise the same compiled frontend entry and preload as the installed CLI.
  // The fixtures use testRender only; no App Server, auth or model is started.
  const docked=await smokeDockedSelectors();
  if(docked.frames<100)throw Error("Docked selector coverage incomplete");
  const frame = await smokeRenderOpenTuiStudio(144);
  if (!frame.includes("SuperCodex") || !frame.includes("Native result") || !frame.includes("F1 Help") || !frame.includes("View diff")) {
    throw new Error("OpenTUI startup smoke render failed");
  }
  const inspector = await smokeOperateActivityInspector(144);
  if (!inspector.initial.includes("ACTIVITY INSPECTOR") ||
      !inspector.initial.includes("SIDE-BY-SIDE DIFF") ||
      !inspector.detail.includes("fatal fixture output") ||
      !inspector.approval.includes("Command Approval") ||
      inspector.approval.includes("ACTIVITY INSPECTOR") || inspector.submitted !== "") {
    throw new Error("OpenTUI compiled activity inspector smoke render failed");
  }
  for(const locale of ["zh-CN","ja"] as const){
    const menu=await smokeLocalizedCommands(120,locale,true);
    const commands=slashCommandSuggestions("/",1,locale);
    const rows=commands.slice(0,3).map(c=>{
      const line=menu.split(/\r?\n/).find(row=>row.includes("/"+c.name+" ")&&row.includes(c.description));
      return line?displayCellWidth(line.slice(0,line.indexOf(c.description))):-1;
    });
    if(!menu.includes(tr(locale,"Slash commands"))||rows.some(row=>row<0)||new Set(rows).size!==1)
      throw new Error("OpenTUI compiled localized command columns failed: "+locale+" "+JSON.stringify(rows));
  }
  const selectors=await smokeNativeModelSelectors();
  if(selectors.methods.join(",")!=="initialize,initialized,model/list"||selectors.launches!==0||selectors.saved.model!=="fixture-beta"||selectors.saved.reasoningEffort!=="max")throw Error("OpenTUI compiled native selector regression");
  const history=await smokeNativeThreadWorkspace();
  if(history.launches!==0||!history.history.includes("Native saved response"))throw Error("OpenTUI compiled native history regression");
  const parallel=await smokeParallelSessionTabs();
  if(!parallel.draft.includes("unsent alpha draft")||parallel.methods.filter(m=>m.response).length!==2)throw Error("OpenTUI compiled parallel workspace regression");
  const workspace=await smokeOperateNativeWorkspace();
  if(workspace.launches!==1||workspace.oldPending!==1||workspace.continuedThread!=="saved-native-thread"||workspace.newPending.join("")!=="Continue explicitly")throw new Error("OpenTUI compiled workspace regression");
  console.log("OpenTUI compiled startup, activity inspector, zh-CN/ja command columns, native model selectors, native history, parallel tabs, docked selectors and passive workspace: OK");
} else if (isDirectEntry()) {
  await runOpenTuiFromEnvironment();
}
