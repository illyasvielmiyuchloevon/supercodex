import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { displayCellWidth, shortenByCellWidth, wrapLinesByCellWidth } from "../display-width";
import { markdownRows, nativeDiff, observedToolState } from "./studio-layout.js";
import { NativeDiffView } from "./diff-view.js";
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

function MessageBlock(props: { message: TuiMessage; theme: AgentTuiTheme; contentWidth: number; expanded:boolean; onToggle:()=>void }) {
  const colors = () => roleColors(props.message.role, props.theme);
  const partWidth = () => Math.max(2, Math.floor(props.contentWidth) - 3);
  const tool = () => ["tool","command","file"].includes(props.message.role);
  const state = () => observedToolState(props.message);
  const stateColor = () => state()==="failed"?props.theme.error:state()==="success"?props.theme.success:state()==="waiting"?props.theme.warning:state()==="running"?props.theme.primary:props.theme.muted;
  const patch = createMemo(()=>nativeDiff(props.message));
  const visibleParts = createMemo(()=>{
    const parts=props.message.parts;
    if (!tool() || props.expanded) return parts;
    const primary=parts.filter(p=>p.type==="command" || p.type==="file-change");
    const statuses=parts.filter(p=>p.type==="status");
    if(primary.length)return [...primary.slice(0,2),...statuses.slice(-1)];
    return statuses.length?statuses.slice(-1):parts.slice(0,1);
  });
  const hiddenCount = () => props.message.parts.length-visibleParts().length;
  return (
    <box border={["left"]} borderColor={tool()?stateColor():colors().border} paddingLeft={1} paddingRight={1}
      backgroundColor={tool()?props.theme.panel:colors().background} flexShrink={0}>
      <box flexDirection="row" height={1} justifyContent="space-between"
        onMouseUp={()=>{if(tool())props.onToggle();}}>
        <text fg={colors().label} wrapMode="none" flexShrink={0}>
          <b>{tool()?(props.expanded?"v ":"› "):""}{roleLabel(props.message)}</b>
          <span style={{fg:props.theme.muted}}>{tool()&&props.message.title!==props.message.role?" · "+shortenByCellWidth(props.message.title, Math.max(0,partWidth()-31)):""}</span>
        </text>
        <Show when={tool() || props.message.status}>
          <text fg={tool()?stateColor():props.theme.muted} wrapMode="none" flexShrink={0}>
            {shortenByCellWidth(tool()?state():String(props.message.status??""),Math.max(1,Math.floor(partWidth()/3)))}
          </text>
        </Show>
      </box>
      <For each={visibleParts()}>{(part) => <MessagePart part={part} role={props.message.role} theme={props.theme} contentWidth={partWidth()} />}</For>
      <Show when={tool() && props.expanded && patch()}>
        <NativeDiffView diff={patch()} width={partWidth()} theme={props.theme}/>
      </Show>
      <Show when={tool() && !props.expanded && (hiddenCount()>0 || patch())}>
        <text fg={props.theme.muted} wrapMode="none" onMouseUp={props.onToggle}>
          {shortenByCellWidth("Expand · "+(patch()?"native patch":hiddenCount()+" hidden parts")+" · F4 all",partWidth())}
        </text>
      </Show>
    </box>
  );
}

function MessagePart(props: { part: TuiMessagePart; role: TuiMessage["role"]; theme: AgentTuiTheme; contentWidth: number }) {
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
      <For each={markdownRows(props.part.text,props.contentWidth)}>{row=>(
        <box backgroundColor={row.kind==="code"||row.kind==="fence"?props.theme.panelRaised:undefined} flexShrink={0}>
          <text fg={row.kind==="heading"||row.kind==="fence"?props.theme.primary:row.kind==="quote"||row.kind==="rule"?props.theme.muted:fg()} wrapMode="none">
            {row.kind==="heading"?<b>{row.text||" "}</b>:row.text||" "}
          </text>
        </box>
      )}</For>
    </Show>
  );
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
