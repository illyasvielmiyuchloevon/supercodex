import { tr } from "../tui-i18n.js";
import { useTuiLocale } from "./i18n-context.js";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { displayCellWidth, shortenByCellWidth, wrapLinesByCellWidth } from "../display-width";
import { nativeDiff, observedToolState } from "./studio-layout.js";
import { richMarkdownRows, type RichTone } from "./rich-content.js";
import { NativeDiffView } from "./diff-view";
import type { TuiMessage, TuiMessagePart } from "./message-projection";
import type { AgentTuiTheme } from "./theme";

export function MessageList(props: { messages: TuiMessage[]; theme: AgentTuiTheme; contentWidth?: number; expandTools?: boolean }) {
  const [overrides, setOverrides] = createSignal<Record<string, boolean>>({});
  const byId = createMemo(()=>new Map(props.messages.map(message=>[message.id,message])));
  const ids = createMemo(()=>props.messages.map(message=>message.id));
  // Keep each card's expansion state across streaming snapshots; F4 resets overrides.
  createEffect(()=>{void props.expandTools; setOverrides({});});
  return (
    <For each={ids()}>
      {(id, index) => (
        <box marginTop={index() === 0 ? 0 : 1} flexShrink={0}>
          <MessageBlock message={byId().get(id)!} theme={props.theme} contentWidth={props.contentWidth ?? 80}
            expanded={overrides()[id] ?? Boolean(props.expandTools)}
            onToggle={()=>setOverrides(prev=>({...prev,[id]:!(prev[id]??Boolean(props.expandTools))}))}/>
        </box>
      )}
    </For>
  );
}

export function MessageBlock(props: { message: TuiMessage; theme: AgentTuiTheme; contentWidth: number; expanded:boolean; onToggle:()=>void; diffMode?:"auto"|"inline"|"side-by-side"; hideDiffContext?:boolean; onDiffModeChange?:(mode:"auto"|"inline"|"side-by-side")=>void; onDiffContextChange?:(hidden:boolean)=>void }) {
  const locale=useTuiLocale();
  const t=(source:string)=>tr(locale(),source);
  const colors = () => roleColors(props.message.role, props.theme);
  const partWidth = () => Math.max(2, Math.floor(props.contentWidth) - 3);
  const tool = () => ["tool","command","file"].includes(props.message.role);
  const state = () => observedToolState(props.message);
  const stateLabel = () => state()==="success"?"[ok] "+t("Completed"):state()==="failed"?"[!] "+t("Failed"):state()==="waiting"?"[?] "+t("Waiting"):state()==="running"?"[>] "+t("Running"):state()==="completed"?"[-] "+t("Completed"):"[-] "+t("Unknown");
  const stateColor = () => state()==="failed"?props.theme.error:state()==="success"?props.theme.success:state()==="waiting"?props.theme.warning:state()==="running"?props.theme.primary:props.theme.muted;
  const patch = createMemo(()=>nativeDiff(props.message));
  const visibleParts = createMemo(()=>{
    const parts=props.message.parts;
    if (!tool() || props.expanded) return parts;
    const primary=parts.filter(p=>p.type==="command" || p.type==="file-change");
    if(primary.length)return primary.slice(0,1);
    const statuses=parts.filter(p=>p.type==="status");
    return statuses.length?statuses.slice(-1):parts.slice(0,1);
  });
  const hiddenCount = () => props.message.parts.length-visibleParts().length;
  const caption = () => {
    const m=props.message.metadata??{};
    const fields:string[]=[];
    if(typeof m.exitCode==="number")fields.push(t("exit")+" "+m.exitCode);
    if(typeof m.durationMs==="number"&&Number.isFinite(m.durationMs)&&m.durationMs>=0)fields.push(m.durationMs<1000?Math.round(m.durationMs)+" ms":(m.durationMs/1000).toFixed(1)+" s");
    if(typeof m.cwd==="string")fields.push(m.cwd);
    return fields.join(" · ");
  };
  return (
    <box border={props.message.role==="system"?undefined:["left"]} borderColor={tool()?stateColor():colors().border} paddingLeft={1} paddingRight={1}
      backgroundColor={tool()?props.theme.panel:colors().background} flexShrink={0}>
      <Show when={props.message.role!=="system"}>
      <box flexDirection="row" height={1} justifyContent="space-between"
        onMouseUp={()=>{if(tool())props.onToggle();}}>
        <text fg={colors().label} wrapMode="none" flexShrink={0}>
          <b>{tool()?(props.expanded?"v ":"› "):""}{t(roleLabel(props.message))}</b>
          <span style={{fg:props.theme.muted}}>{tool()&&props.message.title!==props.message.role&&props.message.title!=="file change"?" · "+shortenByCellWidth(props.message.title, Math.max(0,partWidth()-31)):""}</span>
        </text>
        <Show when={tool()}>
          <text fg={tool()?stateColor():props.theme.muted} wrapMode="none" flexShrink={0}>
            {shortenByCellWidth(tool()?stateLabel():String(props.message.status??""),Math.max(1,Math.floor(partWidth()/3)))}
          </text>
        </Show>
      </box>
      </Show>
      <Show when={tool()&&caption()&&(props.expanded||state()==="failed")}><text fg={props.theme.muted} wrapMode="none">{shortenByCellWidth(caption(),partWidth())}</text></Show>
      <For each={visibleParts()}>{(part) => <MessagePart part={part} role={props.message.role} theme={props.theme} contentWidth={partWidth()} />}</For>
      <Show when={tool() && props.expanded && patch()}>
        <NativeDiffView diff={patch()} width={partWidth()} theme={props.theme} preferredMode={props.diffMode} hideContext={props.hideDiffContext} onModeChange={props.onDiffModeChange} onContextChange={props.onDiffContextChange}/>
      </Show>
      <Show when={tool() && !props.expanded && (hiddenCount()>0 || patch())}>
        <text fg={props.theme.muted} wrapMode="none" onMouseUp={props.onToggle}>
          {shortenByCellWidth(patch()?t("View diff"):t("Details"),partWidth())}
        </text>
      </Show>
    </box>
  );
}

function MessagePart(props: { part: TuiMessagePart; role: TuiMessage["role"]; theme: AgentTuiTheme; contentWidth: number }) {
  const locale=useTuiLocale();
  const fg = () => partColor(props.part, props.role, props.theme);
  const prefix = () => partPrefix(props.part);
  const lines = () => messagePartDisplayLines(props.part, props.contentWidth);
  return (
    <Show when={props.role==="assistant" && props.part.type==="text"} fallback={
      <For each={lines()}>
        {(line) => (
          <box flexDirection="row" paddingLeft={prefix() ? 1 : 0}>
            <Show when={prefix()}>
              <text fg={props.theme.muted} wrapMode="none" flexShrink={0}>{prefix()}</text>
            </Show>
            <text fg={fg()} wrapMode="none">{line || " "}</text>
          </box>
        )}
      </For>
    }>
      <For each={richMarkdownRows(props.part.text,props.contentWidth,locale())}>{row=>(
        <box backgroundColor={row.kind==="code"?props.theme.panel:row.kind==="fence"||row.kind==="tableHead"?props.theme.panelRaised:undefined}
          flexDirection="row" flexShrink={0}>
          <Show when={row.kind==="code"&&props.contentWidth>=16}>
            <text width={6} flexShrink={0} fg={props.theme.muted} wrapMode="none">{row.number===undefined?"      ":String(row.number).padStart(4," ")+"  "}</text>
          </Show>
          <text fg={row.kind==="heading"||row.kind==="fence"?props.theme.primary:row.kind==="quote"||row.kind==="rule"?props.theme.muted:fg()} wrapMode="none">
            <For each={row.runs}>{run=>(
              <span style={{fg:richColor(run.tone,props.theme,row.kind==="heading"?props.theme.primary:fg())}}>
                {run.tone==="strong"||run.tone==="keyword"||row.kind==="heading"?<b>{run.text}</b>:run.text}
              </span>
            )}</For>
            {row.runs.length===0?" ":""}
          </text>
        </box>
      )}</For>
    </Show>
  );
}

function richColor(tone:RichTone,theme:AgentTuiTheme,base:AgentTuiTheme["text"]){
  switch(tone){
    case "keyword":case "link":return theme.primary;
    case "code":case "number":return theme.warning;
    case "string":return theme.success;
    case "comment":case "muted":return theme.muted;
    case "emphasis":return theme.primary;
    case "strong":return theme.text;
    default:return base;
  }
}

export function messagePartDisplayLines(part: Pick<TuiMessagePart, "text" | "type">, contentWidth: number): string[] {
  const lines = messagePartLines(part.text);
  const prefix = partPrefix(part);
  const prefixCells = prefix ? displayCellWidth(prefix) + 1 : 0;
  return wrapLinesByCellWidth(lines, Math.max(1, Math.floor(contentWidth) - prefixCells));
}

function roleLabel(message: TuiMessage): string {
  switch (message.role) {
    case "user":
      return "USER";
    case "assistant":
      return "ASSISTANT";
    case "reasoning":
      return "REASONING";
    case "command":
      return "COMMAND";
    case "file":
      return "FILE CHANGE";
    case "error":
      return "ERROR";
    case "tool":
      return "TOOL";
    default:
      return "SYSTEM";
  }
}

function partPrefix(part: Pick<TuiMessagePart, "type">): string {
  switch (part.type) {
    case "command":
      return "$ ";
    case "command-output":
      return "> ";
    case "file-change":
      return "~ ";
    case "stderr":
    case "error":
      return "! ";
    case "reasoning":
      return "? ";
    default:
      return "";
  }
}

function roleColors(role: TuiMessage["role"], theme: AgentTuiTheme) {
  switch (role) {
    case "user":
      return { label: theme.primary, border: theme.primary, background: theme.panelRaised };
    case "assistant":
      return { label: theme.success, border: theme.borderActive, background: undefined };
    case "reasoning":
      return { label: theme.muted, border: theme.border, background: undefined };
    case "command":
    case "tool":
      return { label: theme.warning, border: theme.warning, background: undefined };
    case "file":
      return { label: theme.primary, border: theme.borderActive, background: undefined };
    case "error":
      return { label: theme.error, border: theme.error, background: undefined };
    default:
      return { label: theme.muted, border: theme.border, background: undefined };
  }
}

function partColor(part: TuiMessagePart, role: TuiMessage["role"], theme: AgentTuiTheme) {
  if (part.type === "stderr" || part.type === "error" || role === "error") return theme.error;
  if (part.type === "status" || part.type === "reasoning") return theme.muted;
  if (part.type === "command" || part.type === "file-change") return theme.warning;
  if (role === "user") return theme.text;
  return theme.text;
}

function messagePartLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.length > 0 ? lines : [""];
}
