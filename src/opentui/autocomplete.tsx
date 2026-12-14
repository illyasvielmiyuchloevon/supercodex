import { Show } from "solid-js";
import { useTuiLocale } from "./i18n-context.js";
import { tr } from "../tui-i18n.js";
import type { SlashCommandSuggestion } from "../tui-commands.js";
import type { AgentTuiTheme } from "./theme";
import { PickerPanel, alignedPickerRow } from "./picker";

export function AutocompletePanel(props: {
  suggestions: SlashCommandSuggestion[];
  selection: number;
  width:number;
  availableRows:number;
  theme: AgentTuiTheme;
  onSelect?: (index: number) => void;
  onChoose?: (suggestion: SlashCommandSuggestion) => void | Promise<void>;
}) {
  const locale=useTuiLocale();
  return <Show when={props.suggestions.length>0}>
    <PickerPanel picker={{
      id:"slash-commands",title:tr(locale(),"Slash commands"),commandColumns:true,
      options:props.suggestions.map((suggestion,index)=>({id:String(index),label:"/"+suggestion.name,syntax:suggestion.usage,description:suggestion.description})),
      maxRows:10
    }} selection={props.selection} width={props.width} availableRows={props.availableRows}
    theme={props.theme} onSelect={props.onSelect} onChoose={option=>{
      const suggestion=props.suggestions[Number(option.id)];
      if(suggestion)void props.onChoose?.(suggestion);
    }}/>
  </Show>;
}

export function formatSuggestionRow(input: Pick<SlashCommandSuggestion, "usage" | "description">, width: number): string {
  const label=input.usage.split(" ")[0]??input.usage;
  return alignedPickerRow({id:label,label,description:input.description},Math.max(1,Math.min(20,Math.floor(width*0.44))),Math.max(1,Math.floor(width)));
}
