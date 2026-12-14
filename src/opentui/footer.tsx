import { useTerminalDimensions } from "@opentui/solid";
import { createMemo,For,Show } from "solid-js";
import { tr, type TuiLocale } from "../tui-i18n.js";
import { useTuiLocale } from "./i18n-context.js";
import { displayCellWidth, shortenByCellWidth } from "../display-width.js";
import type { JsonObject } from "../types.js";
import type { AgentTuiTheme } from "./theme";

function object(value:unknown):value is JsonObject {return !!value&&typeof value==="object"&&!Array.isArray(value);}
function known(value:unknown):string {return typeof value==="string"&&value.trim()&&!["unknown","unset"].includes(value)?value.trim():"";}

export function compactSessionFields(status:JsonObject,locale:TuiLocale="en"):{items:string[];warning:string} {
  const settings=object(status.settings)?status.settings:{};
  const effective=object(status.effectiveCodexConfig)?status.effectiveCodexConfig:{};
  const sandbox=known(settings.sandbox??effective.sandbox);
  const approval=known(settings.approvalPolicy??effective.approvalPolicy);
  const t=(source:string)=>tr(locale,source);
  const warnings=[sandbox==="danger-full-access"?t("Full access"):"",approval==="never"?t("No approval"):""].filter(Boolean);
  const permission=warnings.length?"":sandbox==="read-only"?t("Read only"):sandbox==="workspace-write"?t("Workspace"):"";
  return {items:[known(settings.model??effective.model??status.catalogDefault),t(known(settings.reasoningEffort??effective.reasoningEffort??status.catalogDefaultEffort)),known(status.activeAuth),permission].filter(Boolean),warning:warnings.join(" · ")};
}

type Control={command:string;label:string;warning?:boolean};
export function composerControls(status:JsonObject,locale:TuiLocale):Control[]{
  const settings=object(status.settings)?status.settings:{};
  const effective=object(status.effectiveCodexConfig)?status.effectiveCodexConfig:{};
  const t=(s:string)=>tr(locale,s);
  const fields=compactSessionFields(status,locale);
  const model=known(settings.model??effective.model??status.catalogDefault)||t("Model");
  const effort=t(known(settings.reasoningEffort??effective.reasoningEffort??status.catalogDefaultEffort))||t("Reasoning");
  const account=known(status.activeAuth)||t("Account");
  const permission=fields.warning|| (known(settings.sandbox??effective.sandbox)==="read-only"?t("Read only"):known(settings.sandbox??effective.sandbox)==="workspace-write"?t("Workspace"):t("Permissions"));
  return [{command:"/model",label:model},{command:"/reasoning",label:effort},{command:"/permissions",label:permission,warning:!!fields.warning},{command:"/auth",label:account},{command:"/settings",label:t("Settings")}];
}
export function SessionFooter(props:{status:JsonObject;theme:AgentTuiTheme;onHelp?:()=>void;onCommand?:(command:string)=>void}) {
  const dimensions=useTerminalDimensions();
  const locale=useTuiLocale();
  const fields=createMemo(()=>compactSessionFields(props.status,locale()));
  const available=()=>Math.max(1,dimensions().width-8);
  const help=()=>dimensions().width>=42&&dimensions().height>=18&&props.onHelp?"F1 "+tr(locale(),"Help"):"";
  const controls=createMemo(()=>composerControls(props.status,locale()));
  const visibleControls=createMemo(()=>{
    const rows=controls();
    const budget=available()-displayCellWidth(help())-2;
    if(budget<=0)return [];
    const fit:Control[]=[];let used=0;
    // Always retain model and settings; prioritize real security warnings.
    const settings=rows.at(-1)!;
    const reserve=displayCellWidth(settings.label)+4;
    for(const control of rows.slice(0,-1)){
      const max=control.command==="/model"?Math.min(26,Math.max(8,Math.floor(budget*0.38))):Math.min(26,Math.max(7,Math.floor(budget*0.34)));
      const label=shortenByCellWidth(control.label,max);
      const size=displayCellWidth(label)+4;
      if(used+size+reserve<=budget){fit.push({...control,label});used+=size;}
    }
    if(!fit.some(c=>c.command==="/permissions")&&rows[2]?.warning){
      // A narrow layout must not silently conceal elevated permissions.
      const warning=rows[2]!;
      const label=shortenByCellWidth(warning.label,Math.max(1,budget-reserve-4));
      return [{...warning,label},settings];
    }
    if(reserve<=budget)fit.push(settings);
    return fit;
  });
  const warning=()=>shortenByCellWidth(fields().warning,Math.max(0,available()-(help()?displayCellWidth(help())+2:0)));
  const left=()=>fitFooterItems(fields().items,Math.max(0,available()-displayCellWidth(help())-displayCellWidth(warning())-(help()?2:0)-(warning()?2:0)));
  return <box id="workspace-settings-bar" height={1} flexShrink={0} paddingLeft={4} paddingRight={4} flexDirection="row" justifyContent="space-between">
    <Show when={props.onCommand} fallback={
      <>
        <text fg={props.theme.muted} wrapMode="none" flexShrink={0}>{left()}</text>
        <text fg={props.theme.warning} wrapMode="none" flexShrink={0}>{warning()}</text>
      </>
    }>
      <box flexDirection="row" gap={2}>
        <For each={visibleControls()}>{control=><text fg={control.warning?props.theme.warning:props.theme.primary} wrapMode="none" flexShrink={0}
          onMouseUp={()=>props.onCommand?.(control.command)}>{control.label+" ▾"}</text>}</For>
      </box>
    </Show>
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
