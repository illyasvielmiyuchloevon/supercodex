import { displayCellWidth, padRightCells, shortenByCellWidth, wrapLinesByCellWidth } from "../display-width.js";
import { tr } from "../tui-i18n.js";
import { useTuiLocale } from "./i18n-context.js";
import type { BoxRenderable, ScrollBoxRenderable } from "@opentui/core";
import { useTerminalDimensions } from "@opentui/solid";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { AgentTuiTheme } from "./theme";

export interface PickerFrame {
  x: number;
  y: number;
  width: number;
}

export interface PickerLayout {
  top: number;
  left: number;
  width: number;
  height: number;
  rowWidth: number;
}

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
  placement?: "anchor" | "bottom";
  maxRows?: number;
  minWidth?: number;
  zIndex?: number;
}

export function PickerOverlay(props: {
  picker: AgentPickerRecord;
  selection: number;
  anchor?: BoxRenderable;
  theme: AgentTuiTheme;
  onSelect?: (index: number) => void;
  onChoose?: (option: AgentPickerOption) => void | Promise<void>;
  onClose?: () => void;
  formatOption?: (option: AgentPickerOption, index: number, width: number, current: boolean) => string;
}) {
  const [scrollRef,setScrollRef]=createSignal<ScrollBoxRenderable>();
  const dimensions = useTerminalDimensions();
  const [positionTick, setPositionTick] = createSignal(0);
  const [mouseActive, setMouseActive] = createSignal(false);
  const locale=useTuiLocale();
  const geometry=()=>{
    positionTick();
    const placement=props.picker.placement??"bottom";
    const parent=props.anchor?.parent;
    return {anchor:placement==="anchor"&&props.anchor&&!props.anchor.isDestroyed?pickerAnchorFrame(props.anchor):undefined,
      parent:parent?{x:parent.x,y:parent.y,width:parent.width}:undefined,terminal:dimensions(),minWidth:props.picker.minWidth,placement};
  };
  const baseWidth=createMemo(()=>pickerOverlayLayout({...geometry(),itemCount:1}).rowWidth);
  const rowMode=()=>pickerRowMode(props.picker.options,baseWidth(),dimensions().height,Boolean(props.picker.searchable&&!props.picker.commandColumns));
  const optionHeight=()=>rowMode()==="stacked"?2:1;
  const syntaxHeight=()=>props.picker.commandColumns?(baseWidth()<64?2:1):0;
  const showPreview=()=>Boolean(props.picker.searchable&&!props.picker.commandColumns);

  createEffect(() => {
    if (props.picker.placement !== "anchor" || !props.anchor) return;
    let last = pickerAnchorFrame(props.anchor);
    const interval = setInterval(() => {
      if (!props.anchor || props.anchor.isDestroyed) return;
      const next = pickerAnchorFrame(props.anchor);
      if (next.x !== last.x || next.y !== last.y || next.width !== last.width) {
        last = next;
        setPositionTick((tick) => tick + 1);
      }
    }, 50);
    onCleanup(() => clearInterval(interval));
  });

  const layout = createMemo(() => pickerOverlayLayout({
    ...geometry(),
    itemCount:props.picker.options.length*optionHeight(),
    maxRows:(props.picker.maxRows??10)*optionHeight(),
    chromeRows:4+(props.picker.subtitle?1:0)+(props.picker.searchable?1:0)+(showPreview()?3:0)+syntaxHeight(),
  }));

  createEffect(() => {
    const selected = clamp(props.selection, 0, Math.max(0, props.picker.options.length - 1));
    const scroll=scrollRef();
    const viewport=layout().height;
    if (!scroll || scroll.isDestroyed) return;
    const row=selected*optionHeight();
    if (row < scroll.scrollTop) {
      scroll.scrollTo(row);
      return;
    }
    const viewportHeight = Math.max(1, scroll.height || viewport);
    if (row+optionHeight() > scroll.scrollTop + viewportHeight) {
      scroll.scrollTo(row - viewportHeight + optionHeight());
    }
  });

  const prefixWidth=()=>props.picker.commandColumns||props.picker.searchable?2:6;
  const labelWidth=()=>pickerLabelWidth(props.picker.options,Math.max(1,layout().rowWidth-prefixWidth()));
  const descriptionWidth=()=>Math.max(0,layout().rowWidth-prefixWidth()-labelWidth()-2);
  const description=(option:AgentPickerOption)=>[option.description,option.footer].filter(Boolean).join(" · ");
  const optionPrefix=(index:number,selected:boolean,current:boolean)=> (selected?"> ":current?"* ":"  ")+(prefixWidth()===6?String(index+1).padStart(2," ")+". ":"");
  const optionRows = () => (
    <For each={props.picker.options}>
      {(option, index) => {
        const selected = () => index() === props.selection;
        const current = () => option.id === props.picker.currentId;
        return (
          <box
            height={optionHeight()}
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            backgroundColor={selected() ? optionBackground(option, props.theme) : props.theme.panel}
            onMouseMove={() => setMouseActive(true)}
            onMouseOver={() => {
              if (mouseActive()) props.onSelect?.(index());
            }}
            onMouseDown={() => {
              setMouseActive(true);
              props.onSelect?.(index());
            }}
            onMouseUp={() => void props.onChoose?.(option)}
          >
            <Show when={rowMode()==="stacked"} fallback={
              <Show when={!props.formatOption} fallback={
                <text fg={optionText(option,props.theme,selected(),current())} wrapMode="none">
                  {selected()?"> ":"  "}{props.formatOption!(option,index(),Math.max(1,layout().rowWidth-2),current())}
                </text>
              }>
                <box flexDirection="row" height={1}>
                  <text width={prefixWidth()} flexShrink={0} fg={optionText(option,props.theme,selected(),current())} wrapMode="none">{optionPrefix(index(),selected(),current())}</text>
                  <text width={labelWidth()} flexShrink={0} fg={optionText(option,props.theme,selected(),current())} wrapMode="none">{truncateAscii(option.label,labelWidth())}</text>
                  <Show when={descriptionWidth()>0}>
                    <text width={2} flexShrink={0}>  </text>
                    <text width={descriptionWidth()} flexShrink={0} fg={selected()&&option.variant==="danger"?props.theme.selectedText:props.theme.muted} wrapMode="none">{truncateAscii(description(option),descriptionWidth())}</text>
                  </Show>
                </box>
              </Show>
            }>
              <text fg={optionText(option,props.theme,selected(),current())} wrapMode="none"><b>{truncateAscii(optionPrefix(index(),selected(),current())+option.label,layout().rowWidth)}</b></text>
              <text fg={selected()&&option.variant==="danger"?props.theme.selectedText:props.theme.muted} wrapMode="none">{truncateAscii(" ".repeat(prefixWidth())+description(option),layout().rowWidth)}</text>
            </Show>
          </box>
        );
      }}
    </For>
  );

  return (
    <box
      position="absolute"
      zIndex={props.picker.zIndex ?? (props.picker.placement === "anchor" ? 3500 : 2800)}
      top={layout().top}
      left={layout().left}
      width={layout().width}
      border={["top", "right", "bottom", "left"]}
      borderColor={props.theme.borderActive}
      backgroundColor={props.theme.panel}
    >
      <box height={1} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panelRaised} flexDirection="row" justifyContent="space-between">
        <text fg={props.theme.primary} wrapMode="none">
          <b>{truncateAscii(props.picker.title, Math.max(1, layout().rowWidth - 4))}</b>
        </text>
        <Show when={props.onClose}>
          <text fg={props.theme.muted} wrapMode="none" onMouseUp={() => props.onClose?.()}>
            esc
          </text>
        </Show>
      </box>
      <Show when={props.picker.subtitle}>
        {(subtitle) => (
          <box height={1} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panelRaised}>
            <text fg={props.theme.muted} wrapMode="none">
              {truncateAscii(subtitle(), layout().rowWidth)}
            </text>
          </box>
        )}
      </Show>
      <Show when={props.picker.searchable}>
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
        <Show
          when={props.picker.options.length*optionHeight() > layout().height}
          fallback={optionRows()}
        >
          <scrollbox
            ref={(ref: ScrollBoxRenderable) => setScrollRef(ref)}
            height={layout().height}
            backgroundColor={props.theme.panel}
            verticalScrollbarOptions={{
              visible: true,
              trackOptions: {
                backgroundColor: props.theme.panel,
                foregroundColor: props.theme.border,
              },
            }}
          >
            {optionRows()}
          </scrollbox>
        </Show>
      </Show>
      <Show when={showPreview() && props.picker.options[props.selection]}>
        <box height={3} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panelRaised}>
          <text fg={props.theme.primary} wrapMode="none"><b>{tr(locale(),"SELECTED")}</b></text>
          <text fg={props.theme.text} wrapMode="none">{truncateAscii(props.picker.options[props.selection]?.preview??props.picker.options[props.selection]?.label??"",layout().rowWidth)}</text>
          <text fg={props.theme.muted} wrapMode="none">{truncateAscii((props.picker.options[props.selection]?.description??"")+" · "+(props.picker.options[props.selection]?.footer??""),layout().rowWidth)}</text>
        </box>
      </Show>
      <Show when={props.picker.commandColumns}>
        <box height={syntaxHeight()} flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panelRaised}>
          <For each={wrapLinesByCellWidth([tr(locale(),"Usage")+": "+(props.picker.options[props.selection]?.syntax??"")],Math.max(2,layout().rowWidth)).slice(0,syntaxHeight())}>
            {line=><text fg={props.theme.text} wrapMode="none">{line}</text>}
          </For>
        </box>
      </Show>
      <box height={1} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panelRaised}>
        <text fg={props.theme.muted} wrapMode="none">
          {truncateAscii(props.picker.footerText ?? tr(locale(),"Up/Down select · Enter apply · Esc close"), layout().rowWidth)}
        </text>
      </box>
    </box>
  );
}

export function pickerOverlayLayout(input: {
  anchor?: PickerFrame;
  parent?: PickerFrame;
  terminal: { width: number; height: number };
  itemCount: number;
  maxRows?: number;
  minWidth?: number;
  placement?: "anchor" | "bottom";
  chromeRows?: number;
}): PickerLayout {
  const terminalWidth = finiteFloor(input.terminal.width, 80);
  const terminalHeight = finiteFloor(input.terminal.height, 24);
  const placement = input.placement ?? (input.anchor ? "anchor" : "bottom");
  const maxRows = Math.max(1, Math.min(input.maxRows ?? 10, input.itemCount || 1));
  const chromeRows = Math.max(3, finiteFloor(input.chromeRows ?? 4, 4));
  const bottomHeight = Math.max(1, Math.min(maxRows, terminalHeight - chromeRows - 5));

  if (placement === "anchor") {
    const anchor = input.anchor ?? { x: 0, y: terminalHeight - 3, width: terminalWidth };
    const parent = input.parent ?? { x: 0, y: 0, width: terminalWidth };
    const anchorY = clamp(finiteFloor(anchor.y, terminalHeight - 3), 0, terminalHeight);
    // During initial render the anchor can still report y=0. Preserve a negative
    // offset relative to the composer instead of placing the popup over its footer.
    const availableAbove = anchorY > chromeRows ? anchorY - chromeRows : terminalHeight - chromeRows - 5;
    const height = Math.max(1, Math.min(maxRows, availableAbove));
    const minWidth = Math.max(1, Math.min(input.minWidth ?? 40, terminalWidth));
    const maxWidth = Math.max(1, terminalWidth - 2);
    const desiredWidth = Math.max(minWidth, finiteFloor(anchor.width, minWidth));
    const width = Math.max(1, Math.min(desiredWidth, maxWidth));
    const maxGlobalLeft = Math.max(0, terminalWidth - width - 1);
    const globalLeft = clamp(finiteFloor(anchor.x, 0), 0, maxGlobalLeft);
    return {
      top: anchorY > chromeRows ? anchorY - finiteFloor(parent.y, 0) - height - chromeRows : -height - chromeRows,
      left: globalLeft - finiteFloor(parent.x, 0),
      width,
      height,
      rowWidth: Math.max(1, width - 5),
    };
  }

  const maxWidth = Math.max(1, Math.min(112, terminalWidth - 2));
  const minWidth = Math.max(1, Math.min(input.minWidth ?? 56, maxWidth));
  const width = clamp(terminalWidth - 4, minWidth, maxWidth);
  return {
    top: Math.max(0, terminalHeight - bottomHeight - chromeRows - 3),
    left: Math.max(1, Math.floor((terminalWidth - width) / 2)),
    width,
    height: bottomHeight,
    rowWidth: Math.max(1, width - 5),
  };
}

export function formatPickerOption(option: AgentPickerOption, index: number, width: number, current = false): string {
  const ordinal = String(index + 1).padStart(2, " ");
  const marker = current ? "*" : option.marker ?? " ";
  const description = option.description ? `  ${option.description}` : "";
  const footer = option.footer ? `  ${option.footer}` : "";
  return truncateAscii(`${ordinal}. ${marker} ${option.label}${description}${footer}`, Math.max(1, Math.floor(width)));
}

export function pickerAnchorFrame(anchor: BoxRenderable): PickerFrame {
  return {
    x: anchor.x,
    y: anchor.y,
    width: anchor.width,
  };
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

function finiteFloor(value: number, fallback: number): number {
  return Number.isFinite(value) ? Math.floor(value) : fallback;
}

/** One shared label column per list, never a per-row string length. */
export function pickerLabelWidth(options:readonly AgentPickerOption[],width:number):number{
  const max=options.reduce((n,o)=>Math.max(n,displayCellWidth(o.label)),0);
  if(!options.some(o=>o.description||o.footer))return Math.max(1,width);
  return Math.max(1,Math.min(max,Math.floor(width*0.47),Math.max(1,width-16)));
}
export function pickerRowMode(options:readonly AgentPickerOption[],width:number,height:number,searchable=false):"columns"|"stacked"{
  const hasDetails=options.some(o=>o.description||o.footer);
  return hasDetails&&height>=18&&(searchable||width<54)?"stacked":"columns";
}
export function alignedPickerRow(option:AgentPickerOption,labelWidth:number,width:number):string {
  const label=padRightCells(shortenByCellWidth(option.label,labelWidth),labelWidth);
  const detail=[option.description,option.footer].filter(Boolean).join(" · ");
  return shortenByCellWidth(label+(detail?"  "+detail:""),width);
}
