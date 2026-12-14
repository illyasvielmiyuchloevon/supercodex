import { createMemo, For, Show } from "solid-js";
import { padRightCells, wrapLinesByCellWidth } from "../display-width.js";
import { diffMode, parseUnifiedDiff, type DiffCell, type DiffRow } from "./studio-layout.js";
import type { AgentTuiTheme } from "./theme";

export function NativeDiffView(props:{diff:string;width:number;theme:AgentTuiTheme}) {
  const rows=createMemo(()=>parseUnifiedDiff(props.diff.slice(0,120000)));
  const displayRows=()=>rows().slice(0,800);
  const truncated=()=>props.diff.length>120000||rows().length>800;
  const mode=()=>diffMode(props.width);
  const sideWidth=()=>Math.max(1,Math.floor((props.width-3)/2));
  const inlineWidth=()=>Math.max(1,props.width);
  const additions=()=>rows().filter(r=>r.kind==="line"&&r.right?.kind==="add").length;
  const deletions=()=>rows().filter(r=>r.kind==="line"&&r.left?.kind==="delete").length;
  return (
    <box flexShrink={0} backgroundColor={props.theme.panelRaised} paddingTop={1} paddingBottom={1}>
      <text fg={props.theme.primary} wrapMode="none"><b>{mode()==="side-by-side"?"SIDE-BY-SIDE DIFF":"INLINE DIFF"}</b></text>
      <text fg={props.theme.muted} wrapMode="none">{"+"+additions()+" / -"+deletions()+" · native patch"}</text>
      <Show when={mode()==="side-by-side"}>
        <box flexDirection="row" height={1}>
          <text width={sideWidth()} fg={props.theme.muted} wrapMode="none">BEFORE</text>
          <text width={3} fg={props.theme.border} wrapMode="none"> | </text>
          <text width={sideWidth()} fg={props.theme.muted} wrapMode="none">AFTER</text>
        </box>
      </Show>
      <For each={displayRows()}>{(row)=>(
        <Show when={row.kind==="line"} fallback={
          <For each={wrapLinesByCellWidth([(row as Extract<DiffRow,{kind:"meta"}>).text],inlineWidth())}>
            {line=><text fg={props.theme.muted} wrapMode="none">{line||" "}</text>}
          </For>
        }>
          <Show when={mode()==="side-by-side"} fallback={<InlineRow row={row as Extract<DiffRow,{kind:"line"}>} width={inlineWidth()} theme={props.theme}/>}>
            <SideRow row={row as Extract<DiffRow,{kind:"line"}>} width={sideWidth()} theme={props.theme}/>
          </Show>
        </Show>
      )}</For>
      <Show when={truncated()}><text fg={props.theme.warning}>Preview limited; full native patch is in the event log.</text></Show>
    </box>
  );
}
function tone(cell:DiffCell|undefined,theme:AgentTuiTheme){
  return cell?.kind==="add"?theme.success:cell?.kind==="delete"?theme.error:theme.text;
}
function cellLines(cell:DiffCell|undefined,width:number):string[]{
  if(!cell)return [""];
  const prefix=(cell.kind==="add"?"+":cell.kind==="delete"?"-":" ")+String(cell.number).padStart(4," ")+" ";
  const safe=Math.max(2,width-prefix.length);
  return wrapLinesByCellWidth([cell.text],safe).map((line,index)=>(index===0?prefix:" ".repeat(prefix.length))+line);
}
function InlineRow(props:{row:Extract<DiffRow,{kind:"line"}>;width:number;theme:AgentTuiTheme}){
  const cells=()=>props.row.left?.kind==="context"?[props.row.right??props.row.left]:[props.row.left,props.row.right].filter((c):c is DiffCell=>Boolean(c));
  return <For each={cells()}>{cell=><For each={cellLines(cell,props.width)}>{line=><text fg={tone(cell,props.theme)} wrapMode="none">{line||" "}</text>}</For>}</For>;
}
function SideRow(props:{row:Extract<DiffRow,{kind:"line"}>;width:number;theme:AgentTuiTheme}){
  const left=()=>cellLines(props.row.left,props.width);
  const right=()=>cellLines(props.row.right,props.width);
  return <For each={Array.from({length:Math.max(left().length,right().length)},(_,i)=>i)}>{index=>(
    <box flexDirection="row" height={1} flexShrink={0}>
      <text width={props.width} fg={tone(props.row.left,props.theme)} wrapMode="none" flexShrink={0}>{padRightCells(left()[index]??"",props.width)}</text>
      <text width={3} fg={props.theme.border} wrapMode="none" flexShrink={0}> | </text>
      <text width={props.width} fg={tone(props.row.right,props.theme)} wrapMode="none" flexShrink={0}>{padRightCells(right()[index]??"",props.width)}</text>
    </box>
  )}</For>;
}
