import { shortenByCellWidth, wrapLinesByCellWidth } from "../display-width.js";
import { createMemo, For, Show } from "solid-js";
import { tr, translateStatus } from "../tui-i18n.js";
import { useTuiLocale } from "./i18n-context.js";
import type { JsonObject } from "../types.js";
import type { AgentTuiTheme } from "./theme";

function object(value:unknown):value is JsonObject {
  return !!value&&typeof value==="object"&&!Array.isArray(value);
}
function nativeRows(value:unknown):JsonObject[]{
  return Array.isArray(value)?value.filter(object):[];
}
export function hasNativeSidebarContent(status:JsonObject):boolean{
  return object(status.nativeGoal)||nativeRows(status.nativePlan).length>0||nativeRows(status.nativeAgents).length>0;
}
export function StatusSidebar(props:{
  status:JsonObject;width?:number;theme:AgentTuiTheme;
  onInspectAgent?:(id:string)=>void|Promise<void>;onShowAgents?:()=>void|Promise<void>;
}){
  const locale=useTuiLocale();
  const t=(source:string)=>tr(locale(),source);
  const width=()=>Math.max(2,(props.width??34)-4);
  const goal=createMemo(()=>object(props.status.nativeGoal)?props.status.nativeGoal:null);
  const plan=createMemo(()=>nativeRows(props.status.nativePlan));
  const agents=createMemo(()=>nativeRows(props.status.nativeAgents));
  const tone=(status:unknown)=>{
    const state=String(status??"");
    if(["complete","completed","succeeded","connected"].includes(state))return props.theme.success;
    if(["running","active","inProgress"].includes(state))return props.theme.primary;
    if(["paused","blocked","usageLimited","budgetLimited","waiting"].includes(state))return props.theme.warning;
    if(["failed","error"].includes(state))return props.theme.error;
    return props.theme.muted;
  };
  const symbol=(status:unknown)=>["complete","completed","succeeded"].includes(String(status))?"[x] ":["active","running","inProgress"].includes(String(status))?"[>] ":"[ ] ";
  return <box width={props.width??34} flexShrink={0} backgroundColor={props.theme.panel} padding={1}>
    <scrollbox flexGrow={1} verticalScrollbarOptions={{trackOptions:{backgroundColor:props.theme.panel,foregroundColor:props.theme.border}}}>
      <box flexShrink={0} paddingRight={1}>
        <Show when={goal()}>
          <text fg={props.theme.primary} wrapMode="none"><b>{t("GOAL")}</b></text>
          <For each={wrapLinesByCellWidth([String(goal()?.objective??"")],width())}>{line=><text fg={props.theme.text} wrapMode="none">{line||" "}</text>}</For>
          <Show when={goal()?.status}><text fg={tone(goal()?.status)} wrapMode="none">{shortenByCellWidth(translateStatus(locale(),goal()?.status),width())}</text></Show>
        </Show>
        <Show when={plan().length>0}>
          <box paddingTop={goal()?1:0}>
            <text fg={props.theme.primary} wrapMode="none"><b>{t("PLAN")}</b></text>
            <For each={plan()}>{step=><For each={wrapLinesByCellWidth([symbol(step.status)+String(step.step??step.title??"")],width())}>{line=><text fg={tone(step.status)} wrapMode="none">{line}</text>}</For>}</For>
          </box>
        </Show>
        <Show when={agents().length>0}>
          <box paddingTop={goal()||plan().length?1:0}>
            <text fg={props.theme.primary} wrapMode="none" onMouseUp={()=>void props.onShowAgents?.()}><b>{t("AGENTS")}</b></text>
            <For each={agents()}>{agent=><box flexShrink={0} onMouseUp={()=>{if(typeof agent.id==="string")void props.onInspectAgent?.(agent.id);}}>
              <text fg={tone(agent.status)} wrapMode="none">{shortenByCellWidth(symbol(agent.status)+String(agent.name??agent.id??t("Agent")),width())}</text>
              <Show when={agent.status}><text fg={props.theme.muted} wrapMode="none">{shortenByCellWidth("    "+translateStatus(locale(),agent.status),width())}</text></Show>
            </box>}</For>
          </box>
        </Show>
        <Show when={!hasNativeSidebarContent(props.status)}><text fg={props.theme.muted} wrapMode="word">{t("No active goal, plan or agents.")}</text></Show>
      </box>
    </scrollbox>
  </box>;
}
