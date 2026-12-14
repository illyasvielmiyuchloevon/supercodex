import { tr } from "../tui-i18n.js";
import { useTuiLocale } from "./i18n-context.js";
import { createMemo, createSignal, For, Show } from "solid-js";
import { displayCellWidth,padRightCells,shortenByCellWidth,wrapLinesByCellWidth } from "../display-width.js";
import { diffMode,parseUnifiedDiff,inlineReviewRows,diffFileLabel,diffChangeCounts,type DiffCell,type DiffRow } from "./studio-layout.js";
import { cleanContent } from "./rich-content.js";
import type { AgentTuiTheme } from "./theme";

export function NativeDiffView(props:{diff:string;width:number;theme:AgentTuiTheme;preferredMode?:"auto"|"inline"|"side-by-side";hideContext?:boolean;onModeChange?:(mode:"auto"|"inline"|"side-by-side")=>void;onContextChange?:(hidden:boolean)=>void}) {
  const locale=useTuiLocale();
  const t=(source:string)=>tr(locale(),source);
  const [localMode,setLocalMode]=createSignal<"auto"|"inline"|"side-by-side">("auto");
  const [localContext,setLocalContext]=createSignal(false);
  const rows=createMemo(()=>parseUnifiedDiff(cleanContent(props.diff.slice(0,120000))));
  const mode=()=>((props.preferredMode??localMode())==="inline" || props.width<88)?"inline":"side-by-side";
  const hidden=()=>props.hideContext??localContext();
  const toggleMode=()=>{const next=mode()==="inline"?"auto":"inline";if(props.onModeChange)props.onModeChange(next);else setLocalMode(next);};
  const toggleContext=()=>{const next=!hidden();if(props.onContextChange)props.onContextChange(next);else setLocalContext(next);};
  const visible=createMemo(()=>{
    const base=mode()==="inline"?inlineReviewRows(rows()):rows();
    if(!hidden())return base;
    const out:DiffRow[]=[];let skipped=0;
    const flush=()=>{if(skipped){out.push({kind:"meta",text:"... "+skipped+" "+t("unchanged lines hidden")+" ..."});skipped=0;}};
    for(const row of base){if(row.kind==="line"&&row.left?.kind==="context"&&row.right?.kind==="context")skipped++;else{flush();out.push(row);}}
    flush();return out;
  });
  const displayRows=()=>visible().slice(0,800);
  const truncated=()=>props.diff.length>120000||visible().length>800;
  const sideWidth=()=>Math.max(1,Math.floor((props.width-3)/2));
  const inlineWidth=()=>Math.max(1,props.width);
  const counts=createMemo(()=>diffChangeCounts(rows()));
  const digits=createMemo(()=>Math.min(9,rows().reduce((n,r)=>r.kind==="line"?Math.max(n,String(r.left?.number??0).length,String(r.right?.number??0).length):n,3)));
  const title=()=>t(mode()==="side-by-side"?"SIDE-BY-SIDE DIFF":"INLINE DIFF");
  return (
    <box flexShrink={0} backgroundColor={props.theme.panelRaised}>
      <box flexDirection="row" justifyContent="space-between" height={1} backgroundColor={props.theme.panelSelected}>
        <text fg={props.theme.primary} wrapMode="none"><b>{shortenByCellWidth(title(),Math.max(1,props.width-30))}</b></text>
        <text fg={props.theme.muted} wrapMode="none" flexShrink={0}>
          <span style={{fg:props.theme.success}}>+{counts().added}</span>{"  "}<span style={{fg:props.theme.error}}>-{counts().removed}</span>{" · "+counts().files+" "+t("file(s)")}
        </text>
      </box>
      <box height={1} flexDirection="row">
        <text fg={props.theme.primary} wrapMode="none" onMouseUp={toggleMode}>{t(props.width>=88?(mode()==="inline"?"[ Split view ]":"[ Inline view ]"):"Inline")}</text>
        <text fg={props.theme.muted}>  </text>
        <text fg={props.theme.primary} wrapMode="none" onMouseUp={toggleContext}>{t(hidden()?"[ Show context ]":"[ Hide context ]")}</text>
      </box>
      <Show when={mode()==="side-by-side"}>
        <box flexDirection="row" height={1} backgroundColor={props.theme.panel}>
          <text width={sideWidth()} fg={props.theme.muted} wrapMode="none">{t(" OLD · BEFORE")}</text>
          <text width={3} fg={props.theme.border} wrapMode="none"> | </text>
          <text width={sideWidth()} fg={props.theme.muted} wrapMode="none">{t(" NEW · AFTER")}</text>
        </box>
      </Show>
      <For each={displayRows()}>{row=>(
        <Show when={row.kind==="line"} fallback={<DiffMeta text={(row as Extract<DiffRow,{kind:"meta"}>).text} width={inlineWidth()} theme={props.theme}/>}>
          <Show when={mode()==="side-by-side"} fallback={<InlineRow row={row as Extract<DiffRow,{kind:"line"}>} width={inlineWidth()} digits={digits()} theme={props.theme}/>}>
            <SideRow row={row as Extract<DiffRow,{kind:"line"}>} width={sideWidth()} digits={digits()} theme={props.theme}/>
          </Show>
        </Show>
      )}</For>
      <Show when={truncated()}><text fg={props.theme.warning} wrapMode="word">{t("Preview limited; full native patch is in the event log.")}</text></Show>
    </box>
  );
}
function DiffMeta(props:{text:string;width:number;theme:AgentTuiTheme}){
  const locale=useTuiLocale();
  const file=()=>diffFileLabel(props.text);
  const hunk=()=>props.text.startsWith("@@");
  return <box flexShrink={0} backgroundColor={file()?props.theme.panelSelected:hunk()?props.theme.panel:undefined}>
    <For each={wrapLinesByCellWidth([file()?"  "+tr(locale(),"FILE")+" · "+file():props.text],props.width)}>{line=>
      <text fg={file()||hunk()?props.theme.primary:props.theme.muted} wrapMode="none">{file()?<b>{line||" "}</b>:line||" "}</text>
    }</For>
  </box>;
}
function tone(cell:DiffCell|undefined,theme:AgentTuiTheme){return cell?.kind==="add"?theme.success:cell?.kind==="delete"?theme.error:theme.text;}
function surface(cell:DiffCell|undefined,theme:AgentTuiTheme){return cell?.kind==="add"?(theme.diffAdded??theme.panel):cell?.kind==="delete"?(theme.diffRemoved??theme.panel):undefined;}
function sign(cell:DiffCell|undefined){return cell?.kind==="add"?"+":cell?.kind==="delete"?"-":" ";}
function digitsText(cell:DiffCell|undefined,digits:number){return cell?String(cell.number).padStart(digits," "):" ".repeat(digits);}
function cellLines(cell:DiffCell|undefined,width:number):string[]{return cell?wrapLinesByCellWidth([cell.text],Math.max(2,width)):[""];}
function InlineRow(props:{row:Extract<DiffRow,{kind:"line"}>;width:number;digits:number;theme:AgentTuiTheme}){
  const cell=()=>props.row.right??props.row.left;
  const gutter=()=>props.digits*2+4;
  const lines=()=>cellLines(cell(),props.width-gutter());
  return <For each={lines()}>{(line,i)=>(
    <box height={1} flexShrink={0} flexDirection="row" backgroundColor={surface(cell(),props.theme)}>
      <text fg={props.theme.muted} width={gutter()-2} flexShrink={0} wrapMode="none">{i()===0?digitsText(props.row.left,props.digits)+" "+digitsText(props.row.right,props.digits)+" ":" ".repeat(gutter()-2)}</text>
      <text fg={tone(cell(),props.theme)} width={2} flexShrink={0} wrapMode="none">{i()===0?sign(cell())+" ":"  "}</text>
      <text fg={tone(cell(),props.theme)} wrapMode="none">{line||" "}</text>
    </box>
  )}</For>;
}
function SideRow(props:{row:Extract<DiffRow,{kind:"line"}>;width:number;digits:number;theme:AgentTuiTheme}){
  const gutter=()=>props.digits+3;
  const left=()=>cellLines(props.row.left,props.width-gutter());
  const right=()=>cellLines(props.row.right,props.width-gutter());
  return <For each={Array.from({length:Math.max(left().length,right().length)},(_,i)=>i)}>{index=>(
    <box flexDirection="row" height={1} flexShrink={0}>
      <SideCell cell={props.row.left} line={left()[index]??""} first={index===0} width={props.width} digits={props.digits} theme={props.theme}/>
      <text width={3} fg={props.theme.border} wrapMode="none" flexShrink={0}> | </text>
      <SideCell cell={props.row.right} line={right()[index]??""} first={index===0} width={props.width} digits={props.digits} theme={props.theme}/>
    </box>
  )}</For>;
}
function SideCell(props:{cell?:DiffCell;line:string;first:boolean;width:number;digits:number;theme:AgentTuiTheme}){
  const gutter=()=>props.digits+3;
  return <box flexDirection="row" width={props.width} height={1} flexShrink={0} backgroundColor={surface(props.cell,props.theme)}>
    <text width={props.digits+1} fg={props.theme.muted} wrapMode="none" flexShrink={0}>{props.first?digitsText(props.cell,props.digits)+" ":" ".repeat(props.digits+1)}</text>
    <text width={2} fg={tone(props.cell,props.theme)} wrapMode="none" flexShrink={0}>{props.first?sign(props.cell)+" ":"  "}</text>
    <text fg={tone(props.cell,props.theme)} wrapMode="none" flexShrink={0}>{padRightCells(props.line,Math.max(1,props.width-gutter()))}</text>
  </box>;
}
