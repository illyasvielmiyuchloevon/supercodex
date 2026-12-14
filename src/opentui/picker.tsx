import { displayCellWidth, padRightCells, shortenByCellWidth, wrapLinesByCellWidth } from "../display-width.js";
import { tr } from "../tui-i18n.js";
import { useTuiLocale } from "./i18n-context.js";
import { createEffect, createMemo, createSignal, For, Index, Show } from "solid-js";
import { pickerPanelLayout } from "./input-layout.js";
import type { AgentTuiTheme } from "./theme";

export interface AgentPickerOption {
  id: string;
  label: string;
  description?: string;
  footer?: string;
  marker?: string;
  variant?: "primary" | "danger" | "muted";
  searchText?: string;
  preview?: string;
  syntax?: string;
}

export interface AgentPickerRecord {
  id: string;
  title: string;
  subtitle?: string;
  options: AgentPickerOption[];
  searchable?: boolean;
  commandColumns?: boolean;
  searchQuery?: string;
  searchTotal?: number;
  currentId?: string | null;
  emptyMessage?: string;
  footerText?: string;
  maxRows?: number;
}

export function PickerPanel(props: {
  picker: AgentPickerRecord;
  selection: number;
  width:number;
  availableRows:number;
  theme: AgentTuiTheme;
  onSelect?: (index: number) => void;
  onChoose?: (option: AgentPickerOption) => void | Promise<void>;
  onClose?: () => void;
  formatOption?: (option: AgentPickerOption, index: number, width: number, current: boolean) => string;
}) {
  const [viewportStart, setViewportStart] = createSignal(0);
  const [mouseActive, setMouseActive] = createSignal(false);
  const locale=useTuiLocale();
  const layout=createMemo(()=>pickerPanelLayout({
    width:props.width,availableRows:props.availableRows,itemCount:props.picker.options.length,
    maxRows:props.picker.maxRows,hasDetails:props.picker.options.some(o=>o.description||o.footer),
    subtitle:Boolean(props.picker.subtitle),searchable:props.picker.searchable,
    commandColumns:props.picker.commandColumns,
    preview:props.picker.searchable&&!props.picker.commandColumns&&props.picker.options.some(o=>o.preview&&o.preview!==o.label),
  }));
  const capacity=()=>Math.max(1,Math.floor(layout().optionRows/layout().rowHeight));
  const visibleOptions=createMemo(()=>props.picker.options.slice(viewportStart(),viewportStart()+capacity()));
  // A single bounded list owns the visible rows. Avoid moving rendered Yoga
  // children between a scrollbox and a second fallback tree during resize.
  createEffect(()=>{
    const count=props.picker.options.length, size=capacity();
    const selected=clamp(props.selection,0,Math.max(0,count-1));
    setViewportStart(previous=>{
      const start=clamp(previous,0,Math.max(0,count-size));
      if(selected<start)return selected;
      if(selected>=start+size)return selected-size+1;
      return start;
    });
  });
  const syntaxHeight=()=>layout().syntaxRows;

  const prefixWidth=()=>props.picker.commandColumns||props.picker.searchable?2:Math.max(6,String(props.picker.options.length).length+4);
  const labelWidth=()=>pickerLabelWidth(props.picker.options,Math.max(1,layout().rowWidth-prefixWidth()));
  const descriptionWidth=()=>Math.max(0,layout().rowWidth-prefixWidth()-labelWidth()-2);
  const description=(option:AgentPickerOption)=>[option.description,option.footer].filter(Boolean).join(" · ");
  const optionPrefix=(index:number,selected:boolean,current:boolean)=> (selected?"> ":current?"* ":"  ")+(props.picker.commandColumns||props.picker.searchable?"":String(index+1).padStart(prefixWidth()-4," ")+". ");
  function optionLines(option:AgentPickerOption,index:number,selected:boolean,current:boolean):string {
    const prefix=optionPrefix(index,selected,current);
    if(layout().rowHeight===2){
      return truncateAscii(prefix+option.label,layout().rowWidth)+"\n"+
        truncateAscii(" ".repeat(prefixWidth())+description(option),layout().rowWidth);
    }
    if(props.formatOption)return (selected?"> ":"  ")+props.formatOption(option,index,Math.max(1,layout().rowWidth-2),current);
    const label=padRightCells(truncateAscii(option.label,labelWidth()),labelWidth());
    return prefix+label+(descriptionWidth()>0?"  "+truncateAscii(description(option),descriptionWidth()):"");
  }

  return (
    <Show when={layout().totalRows>0}>
    <box id="workspace-picker-panel" flexDirection="column" flexShrink={0}
      width={layout().width} height={layout().totalRows} paddingLeft={1} paddingRight={1}
      backgroundColor={props.theme.panel}>
      <Show when={layout().titleRows>0}>
      <box height={1} flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panelRaised} flexDirection="row" justifyContent="space-between">
        <text fg={props.theme.primary} wrapMode="none">
          <b>{truncateAscii(props.picker.title, Math.max(1, layout().rowWidth - 4))}</b>
        </text>
        <Show when={props.onClose}>
          <text fg={props.theme.muted} wrapMode="none" onMouseUp={() => props.onClose?.()}>
            esc
          </text>
        </Show>
      </box>
      </Show>
      <Show when={layout().subtitleRows>0&&props.picker.subtitle}>
        {(subtitle) => (
          <box height={1} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panelRaised}>
            <text fg={props.theme.muted} wrapMode="none">
              {truncateAscii(subtitle(), layout().rowWidth)}
            </text>
          </box>
        )}
      </Show>
      <Show when={layout().searchRows>0}>
        <box height={1} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panelSelected}>
          <text fg={props.theme.primary} wrapMode="none">{truncateAscii(tr(locale(),"Search")+": "+(props.picker.searchQuery||tr(locale(),"type to filter")) + "  ·  "+props.picker.options.length+"/"+(props.picker.searchTotal??props.picker.options.length),layout().rowWidth)}</text>
        </box>
      </Show>
      <Show
        when={props.picker.options.length > 0}
        fallback={
          <box height={1} paddingLeft={1} paddingRight={1}>
            <text fg={props.theme.muted} wrapMode="none">
              {truncateAscii(props.picker.emptyMessage ?? tr(locale(),"No options available."), layout().rowWidth)}
            </text>
          </box>
        }
      >
        <box id="workspace-picker-options" height={layout().optionRows} flexShrink={0}
          overflow="hidden" backgroundColor={props.theme.panel}
          onMouseScroll={event=>{
            const direction=event.scroll?.direction;
            if(direction!=="up"&&direction!=="down")return;
            const step=Math.max(1,Math.round(Math.abs(event.scroll?.delta??1)));
            props.onSelect?.(clamp(props.selection+(direction==="up"?-step:step),0,Math.max(0,props.picker.options.length-1)));
          }}>
          <Index each={visibleOptions()}>{(option,slot)=>{
            const index=()=>viewportStart()+slot;
            const selected=()=>index()===props.selection;
            const current=()=>option().id===props.picker.currentId;
            return <box height={layout().rowHeight} flexShrink={0} paddingLeft={1} paddingRight={1}
              backgroundColor={selected()?optionBackground(option(),props.theme):props.theme.panel}
              onMouseMove={()=>setMouseActive(true)}
              onMouseOver={()=>{if(mouseActive())props.onSelect?.(index());}}
              onMouseDown={()=>{setMouseActive(true);props.onSelect?.(index());}}
              onMouseUp={()=>void props.onChoose?.(option())}>
              <text fg={optionText(option(),props.theme,selected(),current())} wrapMode="none">
                {optionLines(option(),index(),selected(),current())}
              </text>
            </box>;
          }}</Index>
        </box>
      </Show>
      <Show when={layout().previewRows>0}>
        <box height={1} flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panelRaised}>
          <text fg={props.theme.muted} wrapMode="none">{truncateAscii(props.picker.options[props.selection]?.preview??"",layout().rowWidth)}</text>
        </box>
      </Show>
      <Show when={syntaxHeight()>0}>
        <box height={syntaxHeight()} flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panelRaised}>
          <For each={wrapLinesByCellWidth([tr(locale(),"Usage")+": "+(props.picker.options[props.selection]?.syntax??"")],Math.max(2,layout().rowWidth)).slice(0,syntaxHeight())}>
            {line=><text fg={props.theme.text} wrapMode="none">{line}</text>}
          </For>
        </box>
      </Show>
      <Show when={layout().footerRows>0}>
      <box height={1} flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panelRaised}>
        <text fg={props.theme.muted} wrapMode="none">
          {truncateAscii(props.picker.footerText ?? tr(locale(),"Up/Down select · Enter apply · Esc close"), layout().rowWidth)}
        </text>
      </box>
      </Show>
    </box>
    </Show>
  );
}

export function truncateAscii(text: string, width: number): string {
  return shortenByCellWidth(text.replace(/[\r\n\t]/g, " "), width);
}

function optionBackground(option: AgentPickerOption, theme: AgentTuiTheme) {
  if (option.variant === "danger") return theme.error;
  if (option.variant === "muted") return theme.panelSelected;
  return theme.panelSelected;
}

function optionText(option: AgentPickerOption, theme: AgentTuiTheme, selected: boolean, current: boolean) {
  if (selected && option.variant === "danger") return theme.selectedText;
  if (selected) return theme.primary;
  if (current) return theme.primary;
  if (option.variant === "danger") return theme.error;
  if (option.variant === "muted") return theme.muted;
  return theme.text;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** One shared label column per list, never a per-row string length. */
export function pickerLabelWidth(options:readonly AgentPickerOption[],width:number):number{
  const max=options.reduce((n,o)=>Math.max(n,displayCellWidth(o.label)),0);
  if(!options.some(o=>o.description||o.footer))return Math.max(1,width);
  if(width<32)return Math.max(1,Math.min(max,width));
  return Math.max(1,Math.min(max,Math.floor(width*0.47),Math.max(1,width-16)));
}
export function alignedPickerRow(option:AgentPickerOption,labelWidth:number,width:number):string {
  const label=padRightCells(shortenByCellWidth(option.label,labelWidth),labelWidth);
  const detail=[option.description,option.footer].filter(Boolean).join(" · ");
  return shortenByCellWidth(label+(detail?"  "+detail:""),width);
}
