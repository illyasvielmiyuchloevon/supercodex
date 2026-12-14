import { For } from "solid-js";
import { useTerminalDimensions } from "@opentui/solid";
import {displayCellWidth,shortenByCellWidth} from "../display-width.js";
import type {AgentTuiTheme} from "./theme";
export interface SessionTabSummary {
  id:string;threadId:string|null;label:string;state:"waiting"|"running"|"connected"|"history"|"idle";pending:number;
}
/** Always keep the active tab visible. F8 and the Sessions picker reach hidden tabs. */
export function fitSessionTabs(tabs:SessionTabSummary[],currentId:string,width:number):{tab:SessionTabSummary;text:string}[]{
  if(width<6||!tabs.length)return [];
  const active=Math.max(0,tabs.findIndex(t=>t.id===currentId));
  const count=Math.max(1,Math.min(tabs.length,Math.floor(width/12)));
  const start=Math.max(0,Math.min(active-Math.floor(count/2),tabs.length-count));
  const visible=tabs.slice(start,start+count);
  const overflow=tabs.length-visible.length;
  const budget=width-(overflow?displayCellWidth("+"+overflow)+2:0)-Math.max(0,visible.length-1);
  const each=Math.max(3,Math.floor(budget/visible.length));
  return visible.map(tab=>{
    const marker=tab.pending?"! ":tab.state==="running"?"> ":tab.id===currentId?"* ":"  ";
    return {tab,text:shortenByCellWidth(marker+tab.label,Math.max(1,each-2))};
  });
}
export function SessionTabs(props:{tabs:SessionTabSummary[];currentId:string;theme:AgentTuiTheme;onSelect:(id:string)=>void}){
  const dimensions=useTerminalDimensions();
  const visible=()=>fitSessionTabs(props.tabs,props.currentId,Math.max(1,dimensions().width-2));
  return <box height={1} flexShrink={0} paddingLeft={1} paddingRight={1} flexDirection="row" gap={1} backgroundColor={props.theme.panel}>
    <For each={visible()}>{entry=><box backgroundColor={entry.tab.id===props.currentId?props.theme.panelSelected:props.theme.panel} paddingLeft={1} paddingRight={1} flexShrink={0}
      onMouseUp={()=>props.onSelect(entry.tab.id)}>
      <text fg={entry.tab.pending?props.theme.warning:entry.tab.state==="running"?props.theme.success:entry.tab.id===props.currentId?props.theme.primary:props.theme.muted} wrapMode="none">{entry.text}</text>
    </box>}</For>
    {props.tabs.length>visible().length&&<text fg={props.theme.muted} wrapMode="none">+{props.tabs.length-visible().length}</text>}
  </box>;
}
