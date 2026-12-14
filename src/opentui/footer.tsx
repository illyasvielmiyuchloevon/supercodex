import { useTerminalDimensions } from "@opentui/solid";
import { createMemo } from "solid-js";
import { displayCellWidth, shortenByCellWidth } from "../display-width.js";
import type { JsonObject } from "../types.js";
import type { AgentTuiTheme } from "./theme";

function object(value:unknown):value is JsonObject {return !!value&&typeof value==="object"&&!Array.isArray(value);}
function known(value:unknown):string {return typeof value==="string"&&value.trim()&&!["unknown","unset","none"].includes(value)?value.trim():"";}

export function compactSessionFields(status:JsonObject):{items:string[];warning:string} {
  const settings=object(status.settings)?status.settings:{};
  const effective=object(status.effectiveCodexConfig)?status.effectiveCodexConfig:{};
  const sandbox=known(settings.sandbox??effective.sandbox);
  const approval=known(settings.approvalPolicy??effective.approvalPolicy);
  const warnings=[sandbox==="danger-full-access"?"Full access":"",approval==="never"?"No approval":""].filter(Boolean);
  const permission=warnings.length?"":sandbox==="read-only"?"Read only":sandbox==="workspace-write"?"Workspace":"";
  return {items:[known(settings.model??effective.model),known(settings.reasoningEffort??effective.reasoningEffort),known(status.activeAuth),permission].filter(Boolean),warning:warnings.join(" · ")};
}

export function SessionFooter(props:{status:JsonObject;theme:AgentTuiTheme;onHelp?:()=>void}) {
  const dimensions=useTerminalDimensions();
  const fields=createMemo(()=>compactSessionFields(props.status));
  const available=()=>Math.max(1,dimensions().width-2);
  const help=()=>dimensions().width>=42&&dimensions().height>=18&&props.onHelp?"F1 Help":"";
  const warning=()=>shortenByCellWidth(fields().warning,Math.max(0,available()-(help()?displayCellWidth(help())+2:0)));
  const left=()=>fitFooterItems(fields().items,Math.max(0,available()-displayCellWidth(help())-displayCellWidth(warning())-(help()?2:0)-(warning()?2:0)));
  return <box height={1} flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panel} flexDirection="row" justifyContent="space-between">
    <text fg={props.theme.muted} wrapMode="none" flexShrink={0}>{left()}</text>
    <text fg={props.theme.warning} wrapMode="none" flexShrink={0}>{warning()}</text>
    <text fg={props.theme.muted} wrapMode="none" flexShrink={0} onMouseUp={()=>props.onHelp?.()}>{help()}</text>
  </box>;
}
export function fitFooterItems(items:string[],width:number):string{
  if(width<=0)return "";
  let result="";
  for(const item of items){
    if(!item)continue;
    const next=result?result+" · "+item:item;
    if(displayCellWidth(next)<=width)result=next;
    else if(!result)return shortenByCellWidth(item,width);
    else break;
  }
  return result;
}
