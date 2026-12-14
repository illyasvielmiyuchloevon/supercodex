import { tr, translateStatus } from "../tui-i18n.js";
import { useTuiLocale } from "./i18n-context.js";
import type { KeyEvent,ScrollBoxRenderable } from "@opentui/core";
import { createEffect,createMemo,createSignal,For,Show } from "solid-js";
import { shortenByCellWidth } from "../display-width.js";
import { MessageBlock } from "./message-list";
import type { TuiMessage } from "./message-projection.js";
import { observedToolState,brief } from "./studio-layout.js";
import type { AgentTuiTheme } from "./theme";

export type ActivityFilter="all"|"failed"|"running"|"waiting";
export interface ActivityInspectorHandle{handleKey(event:KeyEvent):boolean}
export function activityItems(messages:TuiMessage[],filter:ActivityFilter):TuiMessage[]{
  return messages.filter(m=>["command","tool","file"].includes(m.role))
    .filter(m=>filter==="all"||observedToolState(m)===filter).reverse();
}
export function activityTitle(message:TuiMessage):string{
  const primary=message.parts.find(p=>p.type==="command"||p.type==="file-change");
  const title=primary?.text||message.title||message.role;
  return title.replace(/[\r\n\t]+/g," ");
}
const filters:ActivityFilter[]=["all","failed","running","waiting"];
export function ActivityInspector(props:{
  messages:TuiMessage[];width:number;height:number;theme:AgentTuiTheme;
  onClose:()=>void;ref?:(handle:ActivityInspectorHandle)=>void;
}){
  const locale=useTuiLocale();
  const t=(source:string)=>tr(locale(),source);
  const [filter,setFilter]=createSignal<ActivityFilter>("all");
  const [selected,setSelected]=createSignal<string|null>(null);
  const [detail,setDetail]=createSignal(false);
  const [mode,setMode]=createSignal<"auto"|"inline"|"side-by-side">("auto");
  const [hideContext,setHideContext]=createSignal(false);
  const [expanded,setExpanded]=createSignal(true);
  let listScroll:ScrollBoxRenderable|undefined,detailScroll:ScrollBoxRenderable|undefined;
  const items=createMemo(()=>activityItems(props.messages,filter()));
  const wide=()=>props.width>=94;
  const leftWidth=()=>wide()?Math.min(42,Math.max(29,Math.floor((props.width-4)*0.31))):props.width-4;
  const detailWidth=()=>Math.max(12,(wide()?props.width-6-leftWidth():props.width-4)-4);
  const current=createMemo(()=>items().find(m=>m.id===selected())??items()[0]);
  const index=()=>Math.max(0,items().findIndex(m=>m.id===current()?.id));
  const choose=(id:string)=>{
    if(selected()!==id){setSelected(id);setExpanded(true);detailScroll?.scrollTo(0);}
  };
  const step=(delta:number)=>{
    const next=items()[Math.max(0,Math.min(items().length-1,index()+delta))];
    if(next)choose(next.id);
    const row=index()*2;
    if(listScroll&&!listScroll.isDestroyed){
      if(row<listScroll.scrollTop)listScroll.scrollTo(row);
      else if(row+2>listScroll.scrollTop+listScroll.height)listScroll.scrollTo(Math.max(0,row+2-listScroll.height));
    }
  };
  const cycleFilter=()=>{
    setFilter(f=>filters[(filters.indexOf(f)+1)%filters.length]!);
    setSelected(null);setDetail(false);setExpanded(true);
    listScroll?.scrollTo(0);
  };
  const key=(e:KeyEvent):boolean=>{
    if(e.defaultPrevented)return true;
    const consume=()=>{e.preventDefault();e.stopPropagation();return true;};
    if(e.name==="escape"||e.name==="f7"){props.onClose();return consume();}
    if(e.name==="tab"){if(!wide())setDetail(v=>!v);return consume();}
    if(e.name==="up"||e.name==="down"){
      if(!wide()&&detail())detailScroll?.scrollBy(e.name==="up"?-1:1);
      else step(e.name==="up"?-1:1);
      return consume();
    }
    if(e.name==="pageup"||e.name==="pagedown"){
      if(wide()||detail())detailScroll?.scrollBy((e.name==="pageup"?-1:1)*Math.max(1,(detailScroll?.height??8)-2));
      else step(e.name==="pageup"?-5:5);
      return consume();
    }
    if(e.name==="return"||e.name==="enter"||e.name==="kpenter"){if(!wide())setDetail(true);else setExpanded(v=>!v);return consume();}
    if(e.name==="f"){cycleFilter();return consume();}
    if(e.name==="d"){setMode(v=>v==="inline"?"auto":"inline");return consume();}
    if(e.name==="c"&&!e.ctrl){setHideContext(v=>!v);return consume();}
    return consume(); // never leak typed commands into the underlying composer
  };
  createEffect(()=>{props.ref?.({handleKey:key});});
  const color=(message:TuiMessage)=>{
    const state=observedToolState(message);
    return state==="failed"?props.theme.error:state==="success"?props.theme.success:state==="waiting"?props.theme.warning:state==="running"?props.theme.primary:props.theme.muted;
  };
  return (
    <box position="absolute" top={1} left={1} width={Math.max(1,props.width-2)} height={Math.max(1,props.height-2)}
      zIndex={4000} backgroundColor={props.theme.background} border={["top","bottom","left","right"]} borderColor={props.theme.borderActive}>
      <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between" backgroundColor={props.theme.panelRaised} paddingLeft={1} paddingRight={1}>
        <text fg={props.theme.primary} wrapMode="none"><b>{t("ACTIVITY INSPECTOR")}</b></text>
        <text fg={props.theme.muted} wrapMode="none" onMouseUp={props.onClose}>{t("Esc close")}</text>
      </box>
      <box height={1} flexShrink={0} paddingLeft={1} flexDirection="row" backgroundColor={props.theme.panel}>
        <text fg={props.theme.primary} wrapMode="none" onMouseUp={cycleFilter}>{"[F] "+t(filter().toUpperCase())}</text>
        <text fg={props.theme.muted} wrapMode="none">{"  "+items().length+" "+t("events · newest first")}</text>
      </box>
      <box flexDirection="row" flexGrow={1} minHeight={1}>
        <Show when={wide()||!detail()}>
          <box width={leftWidth()} flexShrink={0} backgroundColor={props.theme.panel} paddingLeft={1} paddingRight={1}>
            <scrollbox flexGrow={1} ref={r=>listScroll=r}>
              <Show when={items().length>0} fallback={<text fg={props.theme.muted}>{t("No matching native activity.")}</text>}>
                <For each={items()}>{m=>(
                  <box height={2} flexShrink={0} backgroundColor={current()?.id===m.id?props.theme.panelSelected:props.theme.panel}
                    onMouseUp={()=>{choose(m.id);if(!wide())setDetail(true);}}>
                    <text fg={color(m)} wrapMode="none"><b>{shortenByCellWidth((current()?.id===m.id?"> ":"  ")+t(m.role==="file"?"FILE CHANGE":m.role.toUpperCase())+" · "+translateStatus(locale(),observedToolState(m)),Math.max(2,leftWidth()-4))}</b></text>
                    <text fg={props.theme.text} wrapMode="none">{shortenByCellWidth("  "+activityTitle(m),Math.max(2,leftWidth()-4))}</text>
                  </box>
                )}</For>
              </Show>
            </scrollbox>
          </box>
        </Show>
        <Show when={wide()||detail()}>
          <box flexGrow={1} paddingLeft={1} paddingRight={1} border={wide()?["left"]:undefined} borderColor={props.theme.border}>
            <box height={1} flexShrink={0} backgroundColor={props.theme.panelRaised}>
              <text fg={props.theme.primary} wrapMode="none"><b>{wide()?t("DETAILS"):t("DETAILS · Tab back")}</b></text>
            </box>
            <scrollbox flexGrow={1} ref={r=>detailScroll=r}>
              <Show when={current()} fallback={<text fg={props.theme.muted}>{t("Select a native activity to inspect its details.")}</text>}>
                <MessageBlock message={current()!} theme={props.theme} contentWidth={detailWidth()} expanded={expanded()}
                  onToggle={()=>setExpanded(v=>!v)} diffMode={mode()} hideDiffContext={hideContext()}
                  onDiffModeChange={setMode} onDiffContextChange={setHideContext}/>
              </Show>
            </scrollbox>
          </box>
        </Show>
      </box>
      <box height={1} flexShrink={0} backgroundColor={props.theme.panelRaised} paddingLeft={1}>
        <text fg={props.theme.muted} wrapMode="none">{shortenByCellWidth(t(wide()?"↑↓ Select · PgUp/PgDn Detail · D Diff mode · C Context · Enter Fold · Esc Close":"↑↓ Select/scroll · Enter Detail · Tab Back · F Filter · Esc Close"),Math.max(1,props.width-5))}</text>
      </box>
    </box>
  );
}
