import { decodePasteBytes, type KeyEvent, type PasteEvent, type TextareaRenderable } from "@opentui/core";
import { useRenderer, useTerminalDimensions } from "@opentui/solid";
import { createEffect, createMemo, createSignal, on, onMount, Show } from "solid-js";
import type { SlashCommandSuggestion, CommandContext } from "../tui-commands.js";
import { slashCommandSuggestions } from "../tui-commands.js";
import { tr } from "../tui-i18n.js";
import { useTuiLocale } from "./i18n-context.js";
import { handleCtrlCCopyOnly } from "./terminal-lifecycle";
import {
  appendPromptHistory,
  popPromptStash,
  pushPromptStash,
  readPromptHistory,
  readPromptStash,
  selectPromptHistory,
  type PromptHistoryEntry,
  type PromptStashEntry,
} from "../opentui-prompt-history.js";
import { autocompletePickerRecord } from "./autocomplete";
import { PickerPanel, type AgentPickerRecord } from "./picker";
import { workspaceInputLayout } from "./input-layout.js";
import {
  createPasteSummary,
  expandPasteSummaries,
  normalizePasteText,
  resolvePastedFile,
  shouldSummarizePaste,
  type PasteSummary,
} from "./paste";
import { agentTextareaKeyBindings, isTextareaNewlineKey } from "./textarea-keybindings";
import type { AgentTuiTheme } from "./theme";

export function AgentPrompt(props: {
  mode: "managed" | "attach";
  project: string;
  runId: string;
  headerRows?:number;
  footerRows?:number;
  theme: AgentTuiTheme;
  initialValue?: string;
  inputId?: string;
  onInputReady?: (textarea: TextareaRenderable) => void;
  supervisorRunning?: boolean;
  interactionPending?: boolean;
  onSubmit?: (value: string, textarea: TextareaRenderable) => void | Promise<void>;
  recordHistory?: boolean;
  suppressPalette?: boolean;
  onCommandChoice?: (suggestion: SlashCommandSuggestion, textarea: TextareaRenderable, submit: boolean) => void | Promise<void>;
  picker?: AgentPickerRecord | null;
  pickerSelection?: number;
  onPickerSelection?: (next: number) => void;
  onPickerChoice?: (optionId: string) => void | Promise<void>;
  onPickerClose?: () => void;
  onOverlayKeyDown?: (event: KeyEvent) => void;
  commandContext?:CommandContext;
  onPaletteOpen?:(open:boolean)=>void;
  onError?:(error:unknown)=>void;
  onOverlayPaste?: (text:string)=>boolean;
  onSelectionCopied?: (copied: boolean) => void;
  onStopRequest?: () => void | Promise<void>;
  onExit?: () => void | Promise<void>;
}) {
  let input: TextareaRenderable | undefined;
  const renderer = useRenderer();
  const locale=useTuiLocale();
  const t=(source:string)=>tr(locale(),source);
  const composerTitle = () => props.interactionPending ? t("Reply to Codex") : "";
  const [value, setValue] = createSignal(props.initialValue ?? "");
  const [selection, setSelection] = createSignal(0);
  const dimensions=useTerminalDimensions();
  const [history, setHistory] = createSignal<PromptHistoryEntry[]>([]);
  const [historyIndex, setHistoryIndex] = createSignal(0);
  const [stash, setStash] = createSignal<PromptStashEntry[]>([]);
  const [pasteSummaries, setPasteSummaries] = createSignal<PasteSummary[]>([]);
  const suggestions = createMemo(() => props.suppressPalette || props.picker ? [] : slashCommandSuggestions(value(),value().length,locale(),props.commandContext));
  createEffect(()=>props.onPaletteOpen?.(suggestions().length>0));
  const displayedPicker=createMemo(()=>props.picker??autocompletePickerRecord(suggestions(),locale()));
  const pickerOpen=()=>Boolean(props.picker||suggestions().length);
  const layout=createMemo(()=>workspaceInputLayout({width:dimensions().width,height:dimensions().height,headerRows:props.headerRows??1,footerRows:props.footerRows??1,text:value(),pickerOpen:pickerOpen(),interactionPending:Boolean(props.interactionPending)}));
  // Suppress duplicate dispatch from one physical key event only. The runtime
  // serializes asynchronous operations; a subsequent user Enter must not vanish.
  let dispatching=false;
  const beginDispatch=()=>{if(dispatching)return false;dispatching=true;queueMicrotask(()=>{dispatching=false;});return true;};

  const drafts=new Map<string,{text:string;summaries:PasteSummary[]}>();
  let previousRun=props.runId;
  createEffect(on(()=>props.runId,next=>{
    if(next!==previousRun&&input&&!input.isDestroyed){
      drafts.set(previousRun,{text:input.plainText,summaries:pasteSummaries()});
      const draft=drafts.get(next);
      input.setText(draft?.text??"");input.gotoBufferEnd();
      setPasteSummaries(draft?.summaries??[]);setSelection(0);syncInputValue();
    }
    previousRun=next;
    void refreshPromptState();
  }));

  const submit = async () => {
    if (!input||props.picker||!beginDispatch()) return;
    try{
    const palette = suggestions();
    if (palette.length > 0) {
      await chooseCommand(palette[selection()] ?? palette[0]!, true);
      return;
    }
    const raw = expandPrompt(input.plainText);
    if(!raw)return;
    const submittedRun=props.runId;
    input.clear();
    setValue("");
    setSelection(0);
    setPasteSummaries([]);
    const historyUpdate = props.recordHistory === false ? Promise.resolve(null) : appendPromptHistory(props.project, raw, props.runId).catch(() => null);
    await props.onSubmit?.(raw, input);
    const nextHistory = await historyUpdate;
    if (nextHistory&&submittedRun===props.runId) {
      setHistory(nextHistory);
      setHistoryIndex(nextHistory.length);
    }
    }catch(error){props.onError?.(error);}
  };

  const chooseCommand = async (suggestion: SlashCommandSuggestion, shouldSubmit: boolean) => {
    if (!input) return;
    try{await props.onCommandChoice?.(suggestion, input, shouldSubmit);}catch(error){props.onError?.(error);}
    syncInputValue();
    setSelection(0);
  };

  const keyDown = async (event: KeyEvent) => {
    if (event.defaultPrevented) return;
    if (event.ctrl && event.name === "c") {
      await handleCtrlCCopyOnly(event, renderer, props.onSelectionCopied);
      return;
    }
    // Consume key events before any asynchronous work; the renderer may
    // otherwise dispatch the same Enter to its default submit binding.
    props.onOverlayKeyDown?.(event);
    if (event.defaultPrevented) return;

    const palette = suggestions();
    if (input && isTextareaNewlineKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      insertPromptNewline();
      return;
    }
    if (palette.length > 0 && (event.name === "up" || (event.ctrl && event.name === "p"))) {
      event.preventDefault();event.stopPropagation();
      setSelection((selection() + palette.length - 1) % palette.length);
      return;
    }
    if (palette.length > 0 && (event.name === "down" || (event.ctrl && event.name === "n"))) {
      event.preventDefault();
      setSelection((selection() + 1) % palette.length);
      return;
    }
    if (palette.length > 0 && event.name === "pageup") {
      event.preventDefault();
      setSelection((selection() + palette.length - Math.min(10, palette.length)) % palette.length);
      return;
    }
    if (palette.length > 0 && event.name === "pagedown") {
      event.preventDefault();
      setSelection((selection() + Math.min(10, palette.length)) % palette.length);
      return;
    }
    if (palette.length > 0 && event.name === "home") {
      event.preventDefault();
      setSelection(0);
      return;
    }
    if (palette.length > 0 && event.name === "end") {
      event.preventDefault();
      setSelection(palette.length - 1);
      return;
    }
    if (palette.length > 0 && /^[1-9]$/.test(event.name)) {
      const suggestion = palette[Number(event.name) - 1];
      if (suggestion) {
        event.preventDefault();event.stopPropagation();
        if(beginDispatch())await chooseCommand(suggestion,true);
      }
      return;
    }
    if (event.name === "return" || event.name === "enter" || event.name === "kpenter") {
      event.preventDefault();event.stopPropagation();
      await submit();
      return;
    }
    if(palette.length>0&&event.name==="tab"){
      event.preventDefault();event.stopPropagation();
      await chooseCommand(palette[selection()]??palette[0]!,false);
      return;
    }
    if (palette.length > 0 && event.name === "escape") {
      event.preventDefault();
      input?.setText("");
      syncInputValue();
      setSelection(0);
      setPasteSummaries([]);
      return;
    }
    if (event.name === "escape" && props.supervisorRunning) {
      event.preventDefault();
      event.stopPropagation();
      await props.onStopRequest?.();
      return;
    }
    if (!input || palette.length > 0) return;
    if ((event.ctrl && event.name === "p") || (event.name === "up" && input.visualCursor.visualRow === 0)) {
      event.preventDefault();
      applyHistorySelection(-1);
      return;
    }
    if ((event.ctrl && event.name === "n") || (event.name === "down" && input.visualCursor.visualRow >= Math.max(0, input.height - 1))) {
      event.preventDefault();
      applyHistorySelection(1);
      return;
    }
    if (event.ctrl && event.name === "s" && value().trim()) {
      event.preventDefault();
      setStash(await pushPromptStash(props.project, expandPrompt(input.plainText), props.runId));
      input.clear();
      syncInputValue();
      setPasteSummaries([]);
      return;
    }
    if (event.ctrl && event.name === "r") {
      event.preventDefault();
      const entry = await popPromptStash(props.project, props.runId);
      setStash(await readPromptStash(props.project, props.runId));
      if (entry) {
        input.setText(entry.input);
        input.gotoBufferEnd();
        syncInputValue();
        setPasteSummaries([]);
      }
    }
  };

  async function refreshPromptState() {
    const requestedRun=props.runId;
    const [nextHistory, nextStash] = await Promise.all([
      readPromptHistory(props.project, props.runId),
      readPromptStash(props.project, props.runId),
    ]);
    if(requestedRun!==props.runId)return;
    setHistory(nextHistory);
    setHistoryIndex(nextHistory.length);
    setStash(nextStash);
  }

  function applyHistorySelection(direction: 1 | -1) {
    if (!input) return;
    const selected = selectPromptHistory(history(), historyIndex(), direction);
    setHistoryIndex(selected.index);
    input.setText(selected.input);
    input.gotoBufferEnd();
    syncInputValue();
    setPasteSummaries([]);
  }

  async function handlePaste(event: PasteEvent) {
    if (!input) return;
    event.preventDefault();
    const normalizedText = normalizePasteText(decodePasteBytes(event.bytes));
    if(props.onOverlayPaste?.(normalizedText))return;
    const pastedContent = normalizedText.trim();
    if (!pastedContent) return;

    const owner=props.runId;
    const file = await resolvePastedFile(props.project,pastedContent);
    if(owner!==props.runId){
      const draft=drafts.get(owner)??{text:"",summaries:[]};
      drafts.set(owner,{...draft,text:draft.text+(file?.text??file?.displayPath??normalizedText)});return;
    }
    if (file?.text) {
      insertPasteSummary(file.text, "file", file.displayPath);
      return;
    }
    if (file?.path) {
      insertPromptText(file.displayPath);
      return;
    }
    if (shouldSummarizePaste(normalizedText)) {
      insertPasteSummary(normalizedText, "text");
      return;
    }
    insertPromptText(normalizedText);
  }

  function insertPasteSummary(text: string, kind: "text" | "file", source?: string) {
    if (!input) return;
    const summary = createPasteSummary({
      text,
      kind,
      source,
      sequence: pasteSummaries().length + 1,
    });
    setPasteSummaries((current) => [...current, summary]);
    insertPromptText(`${summary.marker} `);
  }

  function insertPromptText(text: string) {
    if (!input) return;
    const parts = text.split(/\r\n|\r|\n/);
    parts.forEach((part, index) => {
      if (index > 0) {
        input?.newLine();
      }
      if (part) {
        input?.insertText(part);
      }
    });
    input.getLayoutNode().markDirty();
    setValue(input.plainText);
  }

  function insertPromptNewline() {
    if (!input) return;
    input.newLine();
    input.getLayoutNode().markDirty();
    setValue(input.plainText);
  }

  function syncInputValue() {
    if (!input) return;
    input.getLayoutNode().markDirty();
    setValue(input.plainText);
    renderer.requestRender();
  }

  function expandPrompt(text: string): string {
    return expandPasteSummaries(text, pasteSummaries()).trim();
  }

  return (
    <box flexShrink={0} flexDirection="column" paddingLeft={layout().horizontalPadding} paddingRight={layout().horizontalPadding}>
      <PickerPanel picker={displayedPicker()} selection={props.picker?props.pickerSelection??0:selection()}
        width={layout().composerWidth} availableRows={layout().pickerRows} theme={props.theme}
        onSelect={index=>props.picker?props.onPickerSelection?.(index):setSelection(index)}
        onChoose={option=>{
          if(props.picker){void props.onPickerChoice?.(option.id);return;}
          const suggestion=suggestions()[Number(option.id)];
          if(suggestion)void chooseCommand(suggestion,true);
        }}
        onClose={props.picker?props.onPickerClose:undefined}/>
      <Show when={pickerOpen()&&layout().gap>0}><box height={layout().gap} flexShrink={0}/></Show>
      <box id="workspace-composer" flexShrink={0} flexDirection="column" height={layout().composerRows}
        paddingLeft={layout().horizontalPadding} paddingRight={layout().horizontalPadding}
        paddingTop={layout().padding} paddingBottom={layout().padding} backgroundColor={props.theme.panelRaised}>
        <Show when={layout().titleRows>0&&composerTitle()}><text fg={props.interactionPending?props.theme.warning:props.theme.muted} wrapMode="none">{composerTitle()}</text></Show>
        <textarea
          id={props.inputId ?? "agent-prompt-input"}
          ref={(ref: TextareaRenderable) => {
            input = ref;
            props.onInputReady?.(ref);
            if (!ref.isDestroyed) {
              ref.focus();
              ref.cursorColor = props.theme.text;
            }
            setTimeout(() => {
              if (!ref.isDestroyed) {
                if (props.initialValue && !ref.plainText) {
                  ref.setText(props.initialValue);
                  ref.gotoBufferEnd();
                }
                ref.focus();
                ref.cursorColor = props.theme.text;
              }
            }, 0);
          }}
          height={layout().textareaRows}
          flexShrink={0}
          initialValue={props.initialValue}
          wrapMode="word"
          scrollMargin={2}
          placeholder={props.interactionPending ? t("Your answer") : t("Message Codex · / commands")}
          placeholderColor={props.theme.muted}
          textColor={props.theme.text}
          focusedTextColor={props.theme.text}
          focusedBackgroundColor={props.theme.panelRaised}
          backgroundColor={props.theme.panelRaised}
          cursorColor={props.theme.text}
          keyBindings={agentTextareaKeyBindings()}
          onKeyDown={(event: KeyEvent) => void keyDown(event)}
          onContentChange={() => {
            setValue(input?.plainText ?? "");
            setSelection(0);
          }}
          onPaste={(event: PasteEvent) => void handlePaste(event)}
          onSubmit={() => void submit()}
          onMouseDown={(event) => event.target?.focus()}
        />
        <Show when={layout().actionRows>0}>
        <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between">
          <text fg={props.theme.muted} wrapMode="none">{props.supervisorRunning&&!props.interactionPending&&!props.picker?t("Esc stop"):" "}</text>
          <text fg={props.picker?props.theme.muted:props.theme.primary} wrapMode="none" onMouseUp={()=>void submit()}>{t("Send")} ↵</text>
        </box>
        </Show>
      </box>
    </box>
  );
}
