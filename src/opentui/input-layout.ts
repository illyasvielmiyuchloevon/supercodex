import {wrapLinesByCellWidth} from "../display-width.js";

/** A single vertical budget for the transcript, picker, composer and settings.
 * The picker is a sibling of the composer, never an absolute-positioned overlay. */
export function workspaceInputLayout(input:{
  width:number;height:number;headerRows:number;footerRows:number;
  text:string;pickerOpen:boolean;interactionPending:boolean;
}){
  const height=Math.max(1,Math.floor(input.height));
  const width=Math.max(1,Math.floor(input.width));
  // OpenTUI renderables occupy at least one row even when flex space is exhausted.
  // Reserve that row for the transcript before allocating the docked panel.
  const available=Math.max(1,height-input.headerRows-input.footerRows-1);
  const padding=available>=12?1:0;
  const titleRows=input.interactionPending&&available>=9?1:0;
  const actionRows=available>=3?1:0;
  const minInput=available>=9?2:1;
  const reservedPicker=input.pickerOpen?Math.min(6,Math.max(0,available-2*padding-titleRows-actionRows-minInput)):0;
  const maxInput=Math.max(minInput,Math.min(8,available-2*padding-titleRows-actionRows-reservedPicker));
  const horizontalPadding=width>=20?2:1;
  const composerWidth=Math.max(1,width-2*horizontalPadding);
  const textWidth=Math.max(1,composerWidth-2*horizontalPadding);
  const rows=wrapLinesByCellWidth(input.text.split(/\r?\n/),textWidth).length;
  const textareaRows=Math.max(minInput,Math.min(maxInput,rows));
  const composerRows=textareaRows+2*padding+titleRows+actionRows;
  const remaining=Math.max(0,available-composerRows);
  const gap=input.pickerOpen&&remaining>=8?1:0;
  const transcriptReserve=remaining>=16?1:0;
  const pickerRows=input.pickerOpen?Math.max(0,remaining-gap-transcriptReserve):0;
  return {horizontalPadding,composerWidth,textareaRows,padding,titleRows,actionRows,composerRows,pickerRows,gap};
}

export interface PickerPanelLayout {
  width:number;rowWidth:number;rowHeight:1|2;optionRows:number;
  titleRows:number;subtitleRows:number;searchRows:number;previewRows:number;syntaxRows:number;footerRows:number;
  totalRows:number;
}
/** Compress decoration before removing visible choices. Lists scroll independently. */
export function pickerPanelLayout(input:{
  width:number;availableRows:number;itemCount:number;maxRows?:number;
  hasDetails?:boolean;subtitle?:boolean;searchable?:boolean;commandColumns?:boolean;preview?:boolean;
}):PickerPanelLayout{
  const width=Math.max(1,Math.floor(input.width)),budget=Math.max(0,Math.floor(input.availableRows));
  const rowWidth=Math.max(1,width-5);
  if(!budget)return {width,rowWidth,rowHeight:1,optionRows:0,titleRows:0,subtitleRows:0,searchRows:0,previewRows:0,syntaxRows:0,footerRows:0,totalRows:0};
  // For short terminals, keep at least one selectable row even if the title and
  // footer must disappear. A wide list uses shared columns; narrow lists stack.
  const titleRows=budget>=2?1:0;
  const rowHeight:1|2=input.hasDetails&&rowWidth<54&&budget>=9?2:1;
  const minOptions=Math.min(Math.max(1,input.itemCount)*rowHeight,rowHeight);
  let remaining=Math.max(0,budget-titleRows-minOptions);
  const take=(count:number)=>{const n=Math.min(remaining,count);remaining-=n;return n;};
  const searchRows=input.searchable?take(1):0;
  const subtitleRows=input.subtitle?take(1):0;
  const syntaxRows=input.commandColumns?take(rowWidth<64?2:1):0;
  const footerRows=take(1);
  const previewRows=input.preview&&remaining>=5?take(1):0;
  const chrome=titleRows+subtitleRows+searchRows+syntaxRows+footerRows+previewRows;
  const requested=Math.max(1,Math.min(input.maxRows??10,Math.max(1,input.itemCount)))*rowHeight;
  const capacity=Math.max(0,budget-chrome);
  const optionRows=Math.min(requested,Math.floor(capacity/rowHeight)*rowHeight);
  return {width,rowWidth,rowHeight,optionRows,titleRows,subtitleRows,searchRows,previewRows,syntaxRows,footerRows,totalRows:chrome+optionRows};
}
