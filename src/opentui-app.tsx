import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCliRenderer, type CliRendererConfig, type KeyEvent, type TextareaRenderable } from "@opentui/core";
import { render, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { batch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { CodexAuthManager, readEffectiveCodexConfig } from "./auth.js";
import { defaultAppServerOptions, queryNativeModelCatalog, withNativeMetadata, type AppServerOptions } from "./app-server.js";
import { requestSteer, requestTurnInterrupt, requestNativeRpc, requestPause, requestResume, requestCloseSession } from "./control.js";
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
  chooseInteraction,
  readPendingInteractions,
  type InteractionRecord,
} from "./interactions.js";
import {
  copySessionPreferences,
  initializeWorkspaceDraft,
  saveWorkspacePreferences,
  parseApprovalPolicy,
  parsePermissionSetting,
  persistentEffortPatch,
  parseSandboxMode,
  patchSessionSettings,
  readSessionSettings,
  sanitizeRunId,
} from "./settings.js";
import { defaultNativeSessionConfig, NativeSession } from "./native-session.js";
import { formatRunSessions, listRunSessions, listNativeThreadSessions, prepareRunSessionForResume, resolveRunSessionSelector, type RunSessionSummary } from "./run-sessions.js";
import { canonicalSlashCommandName, slashHelpText, slashCommandSuggestions, commandAvailable, type CommandContext, type SlashCommandSuggestion } from "./tui-commands.js";
import { TuiTranscriptSource } from "./tui-transcript.js";
import { loadNativeSessionState, loadRuntimeRecord, saveSessionRecord } from "./workspace.js";
import { SUPERCODEX_VERSION } from "./version.js";
import { displayCellWidth, shortenByCellWidth, sliceTextEndByCellWidth, padRightCells } from "./display-width.js";
import type { JsonObject } from "./types.js";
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
  sessionActive?: boolean;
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

export function NativeWorkspaceView(props: OpenTuiViewProps) {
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
  const activity = createMemo(() => activityStatus(props.status, Boolean(props.sessionActive)));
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
          sessionRunning={activity().running}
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

export function OpenTuiRuntime(props: {
  project: string;
  initialRunId: string;
  initialTuiConfig?: AgentTuiConfig;
  mode: Mode;
  authManager: CodexAuthManager;
  appServerOptions: AppServerOptions;
  onExit: () => void | Promise<void>;
  catalogLoader?:(signal?:AbortSignal)=>Promise<NativeModel[]>;
  onPromptReady?:(input:TextareaRenderable)=>void;
  sessionRunner?:(input:Parameters<typeof startNativeSession>[0])=>Promise<number>;
  metadataReader?:(method:string,params:JsonObject)=>Promise<JsonObject>;
}) {
  const renderer = useRenderer();
  let transcript = new TuiTranscriptSource();
  let nativeHistoryLoaded=false;
  let sessionChoices:RunSessionSummary[]=[];
  const [threadTitle,setThreadTitle]=createSignal<string|null>(null);
  const [runId, setRunId] = createSignal(props.mode === "managed" ? createFreshRunId() : props.initialRunId);
  type TabKind = "draft" | "history" | "session";
  const [tabKind, setTabKind] = createSignal<TabKind>(props.mode === "managed" ? "draft" : "session");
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
  const currentSessionTask=()=>sessionTasks().get(runId())??null;
  const [tabOrder,setTabOrder]=createSignal([runId()]);
  const [tabLabel,setTabLabel]=createSignal<string|null>(null);
  const parked=new Map<string,ParkedSession>();
  const [parkedRows,setParkedRows]=createSignal<SessionTabSummary[]>([]);
  const metadataRequests=new Set<string>();
  type ParkedSession={
    transcript:TuiTranscriptSource;nativeHistoryLoaded:boolean;title:string|null;label:string|null;kind:TabKind;
    status:JsonObject;interactions:InteractionRecord[];questionDrafts:Record<string,QuestionDraft>;agents:NativeAgentInfo[];
    questions:Set<string>;rpcResults:Set<string>;
  };
  const tabRow=(id:string,data:JsonObject,label:string|null,title:string|null,kind:TabKind,pending:number):SessionTabSummary=>{
    const task=sessionTasks().has(id);
    const state=task?String(data.runtimeStatus??"starting"):kind!=="draft"?"history":"idle";
    return {id,threadId:firstString(data.threadId),label:title??label??t("New session"),
      state:pending&&task?"waiting":task&&state!=="connected"?"running":state==="connected"?"connected":state==="history"?"history":"idle",
      pending:task?pending:0};
  };
  const syncParkedRows=()=>setParkedRows([...parked].map(([id,v])=>tabRow(id,v.status,v.label,v.title,v.kind,v.interactions.length)));
  const tabs=createMemo(()=>{
    const background=parkedRows();
    return tabOrder().flatMap(id=>id===runId()?[tabRow(id,status(),tabLabel(),threadTitle(),tabKind(),interactions().length)]:background.filter(row=>row.id===id));
  });
  // Keep the foreground view small; each open tab owns its own existing native
  // run and transcript. Switching is UI navigation, never a lifecycle command.
  const parkCurrent=()=>{
    const id=runId();
    if(tabKind()==="draft"&&!currentSessionTask()&&!promptInput?.plainText.trim()){
      parked.delete(id);setTabOrder(order=>order.filter(key=>key!==id));return;
    }
    parked.set(id,{transcript,nativeHistoryLoaded,title:threadTitle(),label:tabLabel(),kind:tabKind(),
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
      setTabKind(saved?.kind??"draft");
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
    await copySessionPreferences(props.project,previous,next);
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
      const [runtime,pending]=await Promise.all([loadRuntimeRecord(props.project,id),readPendingInteractions(props.project,id)]);
      if(parked.get(id)!==tab||!sessionTasks().has(id))return;
      tab.status={...tab.status,threadId:runtime.thread_id??tab.status.threadId,runtimeStatus:runtime.status??"starting"};
      tab.interactions=pending;
    }));
    if(!disposed)syncParkedRows();
  };
  const commandContext=():CommandContext=>({mode:props.mode,live:props.mode==="attach"?isActiveRuntimeStatus(status().runtimeStatus)||status().runtimeStatus==="connected":Boolean(currentSessionTask())&&Boolean(status().threadId),thread:Boolean(status().threadId),running:isActiveRuntimeStatus(status().runtimeStatus)&&status().runtimeStatus!=="connected",goal:Boolean(status().nativeGoal)||Boolean(status().goalStatus),pending:interactions().length>0,events:Boolean(status().hasEventLog)});
  const launchSession=(input:Parameters<typeof startNativeSession>[0])=>{
    const owner=input.runId,source=input.transcript;
    const pending=catalog.suspend();
    const task=(async()=>{
      await pending;
      return (props.sessionRunner??startNativeSession)({...input,
        publishTranscript:()=>{if(!disposed&&runId()===owner&&transcript===source)publishTranscript();}});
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
    if(currentSessionTask()||!sessionTasks().size||!(await props.authManager.listAccounts()).length)return true;
    const others=[...sessionTasks().keys()].filter(id=>id!==runId());
    const runtimes=await Promise.all(others.map(id=>loadRuntimeRecord(props.project,id)));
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
      await copySessionPreferences(props.project,id,fresh);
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
    const owned=props.mode==="attach"||Boolean(currentSessionTask());
    const snapshot = await loadNativeSessionState(props.project, run);
    const {runtime, session} = snapshot;
    const nativeSessionPath = firstString(session.nativeSessionPath, runtime.nativeSessionPath);
    const eventLogPath = firstString(runtime.eventLogPath, session.lastEventLog);
    const stderrPath = firstString(runtime.stderrPath, session.lastStderrLog);
    // A native history snapshot already contains the saved turns.
    if(!nativeHistoryLoaded)await source.sync({nativeSessionPath,eventLogPath,stderrPath});
    else if(tabKind()!=="history")await source.sync({eventLogPath:firstString(runtime.eventLogPath),stderrPath:firstString(runtime.stderrPath)});
    const pending = owned?await readPendingInteractions(props.project,run):[];
    const currentTuiConfig = await readAgentTuiConfig(props.project, run);
    const info = await readNativeSessionInfo(props.project,run);
    const [settings,effective,account,modelRecord,rpcResults]=await Promise.all([readSessionSettings(props.project,run),readEffectiveCodexConfig(props.authManager),props.authManager.activeAccount(),owned?readNativeModelRecord(props.project,run):Promise.resolve(null),owned?readNativeRpcResults(props.project,run):Promise.resolve([])]);
    if(disposed||run!==runId()||source!==transcript||owned!==(props.mode==="attach"||Boolean(currentSessionTask())))return;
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
      runtimeStatus: !owned?((tabKind()==="history")?"history":"idle"):runtime.status ?? ((tabKind()!=="draft") ? "starting" : "idle"),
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
    if(tabKind()!=="history"||currentSessionTask())return;
    const previous=runId();
    const {session,runtime}=await loadNativeSessionState(props.project,previous);
    const thread=firstString(session.thread_id,runtime.thread_id);
    if(!thread)throw Error(t("Open a saved session first."));
    const next=createFreshRunId();
    await copySessionPreferences(props.project,previous,next);
    await saveSessionRecord(props.project,{thread_id:thread,
      nativeSessionPath:firstString(session.nativeSessionPath,runtime.nativeSessionPath),
      lastEventLog:nativeHistoryLoaded?null:firstString(runtime.eventLogPath,session.lastEventLog),
      lastStderrLog:nativeHistoryLoaded?null:firstString(runtime.stderrPath,session.lastStderrLog),
      title:threadTitle(),
      goal_status:session.goal_status??runtime.goal_status??null,goal_objective:session.goal_objective,
      importedFrom:"history"},next);
    rekeyCurrentTab(next);setTabKind("session");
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
      await requestSteer(props.project, value, runId());
      setTabKind("session");
      if (!currentSessionTask()) {
        launchSession({
          project: props.project,
          runId: runId(),
          authManager: props.authManager,
          appServerOptions: props.appServerOptions,
          transcript,
          publishTranscript,
        });
      }
      return;
    }
    await requestSteer(props.project, value, runId());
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
      const owner=currentSessionTask()||props.mode==="attach"?runId():sessionTasks().keys().next().value!;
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
    setTabKind("history");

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
    if(props.mode!=="managed"||currentSessionTask())return;
    if(selectedRunId!==runId())return;
    const saved=await loadNativeSessionState(props.project,runId());
    if(!saved.session.thread_id&&!saved.runtime.thread_id)throw Error(t("Open a saved session first."));
    if(!await prepareConnection())return;
    await bindHistoryForExecution();
    launchSession({project:props.project,runId:runId(),
      authManager:props.authManager,appServerOptions:props.appServerOptions,transcript,publishTranscript});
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
    await requestSteer(props.project, value, nextRunId);
    setTabKind("session");
    launchSession({
      project: props.project,
      runId: nextRunId,
      authManager: props.authManager,
      appServerOptions: props.appServerOptions,
      transcript,
      publishTranscript,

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
    setTabKind("session");setTabLabel(brief(value,48));
    appendUser(transcript, publishTranscript, value);
    launchSession({
      project: props.project,
      runId: nextRunId,
      goal: value,
      authManager: props.authManager,
      appServerOptions: props.appServerOptions,
      transcript,
      publishTranscript,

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
    if (current.id === "stop-native-turn") {
      if (optionId !== "stop") {
        return;
      }
      const request = await requestTurnInterrupt(props.project, runId());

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
      if(!currentSessionTask()&&sessionTasks().size){
        const owners=[...sessionTasks().keys()];
        const runtimes=await Promise.all(owners.map(id=>loadRuntimeRecord(props.project,id)));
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
      currentSessionTask: currentSessionTask(),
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
    if(tabKind()==="draft"&&settingsRun===runId()&&parsed.arg&&["model","reasoning","persistent","permissions","sandbox","approval","route"].includes(parsed.command))await saveWorkspacePreferences(props.project,await readSessionSettings(props.project,runId()));
    await refresh();

  };

  const requestStop = () => {
    if (status().runtimeStatus === "connected" || (!isActiveRuntimeStatus(status().runtimeStatus) && !currentSessionTask())) {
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
    <NativeWorkspaceView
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
      sessionActive={Boolean(currentSessionTask())}
      structuredByDefault={true}
      home={props.mode==="managed"&&tabKind()==="draft"}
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

export async function handleOpenTuiCommand(input: {
  commandLine: string;
  locale?:TuiLocale;
  project: string;
  runId: string;
  mode: Mode;
  authManager: CodexAuthManager;
  transcript: TuiTranscriptSource;
  publishTranscript: () => void;
  currentSessionTask: Promise<number> | null;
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
  const live=Boolean(input.currentSessionTask)&&Boolean(input.status.threadId)||input.mode==="attach"&&(isActiveRuntimeStatus(input.status.runtimeStatus)||input.status.runtimeStatus==="connected");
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
      const runtime=await loadRuntimeRecord(input.project,input.runId);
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
      await patchSessionSettings(input.project,plan.patch,input.runId);
      feedback((plan.patch.model===null?t("Model override cleared"):t("Model set for next turn")+": "+plan.patch.model)+(plan.adjustedEffort?" · "+t("Reasoning adjusted")+": "+(plan.patch.reasoningEffort??t("default")):""));
      return;
    case "reasoning":
      if (!parsed.arg && input.showReasoningPicker) {
        input.showReasoningPicker();
        return;
      }
      {
        const settings = await readSessionSettings(input.project, input.runId);
        const plan=effortPreference(parsed.arg,findNativeModel(input.nativeModels??[],readModelFromStatus(input.status)),settings,readReasoningFromStatus(input.status));
        await patchSessionSettings(input.project,plan.patch,input.runId);
        feedback((plan.patch.reasoningEffort===null?t("Reasoning override cleared"):t("Reasoning set for next turn")+": "+translateStatus(input.locale??"en",plan.patch.reasoningEffort??"default")));
      }
      return;
    case "persistent": {
      const settings = await readSessionSettings(input.project, input.runId);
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
      const next=await patchSessionSettings(input.project,patch,input.runId);
      feedback(t("Reasoning set for next turn")+": "+translateStatus(input.locale??"en",next.reasoningEffort??"default"));
      return;
    }
    case "route": {
      const settings = await readSessionSettings(input.project, input.runId);
      if (!parsed.arg || parsed.arg === "status") {
        const eligible = await input.authManager.eligibleAccounts();
        const accounts = await input.authManager.listAccounts();
        appendLocal(input.transcript, input.publishTranscript, JSON.stringify({ autoRoute: settings.autoRoute !== false, active: await input.authManager.activeAccount(), available: eligible, usageLimited: accounts.filter(account => !eligible.includes(account)) }, null, 2));
        return;
      }
      if (parsed.arg !== "on" && parsed.arg !== "off") throw new Error("Usage: /route on|off|status");
      await patchSessionSettings(input.project, { autoRoute: parsed.arg === "on" }, input.runId);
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
      if (shouldApplyAuthImmediately(input.currentSessionTask, input.status)) {
        await input.authManager.useAccount(parsed.arg);
        await patchSessionSettings(input.project, { pendingAuthName: null }, input.runId);
        feedback(t("Account switched")+": "+(await input.authManager.activeAccount()));
        return;
      }
      await patchSessionSettings(input.project, { pendingAuthName: parsed.arg }, input.runId);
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
        const next = await patchSessionSettings(input.project, parsePermissionSetting(parsed.arg), input.runId);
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
        const next = await patchSessionSettings(input.project, { sandbox: parseSandboxMode(parsed.arg) }, input.runId);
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
        const next = await patchSessionSettings(input.project, { approvalPolicy: parseApprovalPolicy(parsed.arg) }, input.runId);
        feedback(t("Approval saved for next turn")+": "+next.approvalPolicy);
      }
      return;
    case "interrupt": {
      if(!live)throw Error(t("Command is not available in this session."));
      if (parsed.arg) throw Error("Usage: /interrupt — send a separate message to continue.");
      const request = await requestTurnInterrupt(input.project, input.runId);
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

export function commandHelpPicker(locale:TuiLocale,context?:CommandContext):AgentPickerRecord{
  const commands=slashCommandSuggestions("/",1,locale,context);
  const english=slashCommandSuggestions("/");
  return {id:"command-help",title:"Slash commands",searchable:true,commandColumns:true,
    options:commands.map(c=>({id:c.name,label:"/"+c.name,syntax:c.usage,description:c.description,searchText:[c.usage,...(c.aliases??[]),english.find(e=>e.name===c.name)?.description??""].join(" ")})),
    maxRows:14,footerText:"Type filter · ↑↓ Select · Enter insert · Esc close"};
}
export function languagePicker(current:TuiLanguage):AgentPickerRecord{
  return {id:"tui-language",title:"Language",subtitle:"Select interface language",currentId:current,
    options:tuiLanguages.map(id=>({id,label:languageNames[id],description:id==="auto"?"Follow system language":id})),
    footerText:"Up/Down select | Enter apply | Esc close"};
}
export function resumeSessionsPicker(sessions: RunSessionSummary[], currentRunId: string,open:SessionTabSummary[]=[],allowNew=false): AgentPickerRecord {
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
      searchText:[session.runId,session.threadId,session.name,session.preview,session.cwd,session.originator,session.source,session.status,session.classification,session.updatedAt].filter(Boolean).join(" "),
    })),...(allowNew?[{id:"__new_tab__",label:"+ "+ "New session",description:"Open a blank tab"}]:[])],
    emptyMessage: "No saved Codex/SuperCodex sessions were found for this project.",
    footerText: "Type filter · Up/Down select · Enter load · Esc close",
    };
}

export function settingsPicker(locale:TuiLocale):AgentPickerRecord{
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
export function modelPicker(current:string|null,view:CatalogView,canRefresh=true):AgentPickerRecord {
  const options=view.models.map(model=>({id:model.model,label:model.displayName,description:model.description||model.model}));
  if(canRefresh&&view.failed)options.push({id:"__refresh_catalog__",label:"Refresh catalog",description:"Retry model list"});
  const selected=findNativeModel(view.models,current);
  return {id:"codex-model",title:"Slash commands > /model",subtitle:catalogSubtitle(view),
    currentId:selected?.model??null,options,emptyMessage:view.refreshing?"Loading native model catalog…":"No models returned",footerText:"Up/Down select | Enter apply | Esc close"};
}
export function reasoningEffortPicker(current:string|null,model:NativeModel|undefined,view:CatalogView,canRefresh=true):AgentPickerRecord {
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

export function permissionsPresetPicker(status: JsonObject): AgentPickerRecord {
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

export function sandboxModePicker(current: string): AgentPickerRecord {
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

export function approvalPolicyPicker(current: string): AgentPickerRecord {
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

export function stopConfirmationPicker(): AgentPickerRecord {
  return {
    id: "stop-native-turn",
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

function startNativeSession(input: {
  project: string;
  runId: string;
  goal?: string;
  authManager: CodexAuthManager;
  appServerOptions: AppServerOptions;
  transcript: TuiTranscriptSource;
  publishTranscript: () => void;
}): Promise<number> {
  const config = {
    ...defaultNativeSessionConfig(input.project),
    initialPrompt: input.goal ?? "",
    goalMode: Boolean(input.goal),
    runId: input.runId,
    authManager: input.authManager,
    appServerOptions: { ...input.appServerOptions, streamConsole: false },
    sessionConsole: false,
    keepAlive: true,
  };
  return new NativeSession(config).run()
    .then((code) => {
      if(code!==0&&code!==130)appendLocal(input.transcript,input.publishTranscript,`Codex exited (${code}).`);
      return code;
    })
    .catch((error) => {
      appendLocal(input.transcript, input.publishTranscript, `[supercodex] run failed: ${formatError(error)}`);
      return 1;
    });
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

function shouldApplyAuthImmediately(currentSessionTask: Promise<number> | null, status: JsonObject): boolean {
  if (currentSessionTask) {
    return false;
  }
  return !isActiveRuntimeStatus(status.runtimeStatus);
}

function isActiveRuntimeStatus(value: unknown): boolean {
  return value === "starting" || value === "thread-started" || value === "running";
}

function activityStatus(status: JsonObject, sessionActive: boolean): { label: string; kind: "running" | "starting" | "idle" | "error"; running: boolean } {
  const runtime = String(status.runtimeStatus ?? "idle");
  if (runtime === "connected") return { label: "Connected", kind: "idle", running: false };
  if(runtime==="history")return {label:"Saved session",kind:"idle",running:false};
  const running = sessionActive || isActiveRuntimeStatus(runtime);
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

if (isDirectEntry()) {
  await runOpenTuiFromEnvironment();
}
