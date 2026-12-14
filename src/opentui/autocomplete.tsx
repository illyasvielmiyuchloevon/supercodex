import { tr, type TuiLocale } from "../tui-i18n.js";
import type { SlashCommandSuggestion } from "../tui-commands.js";
import { alignedPickerRow, type AgentPickerRecord } from "./picker";

/** Autocomplete uses exactly the same panel instance as native/settings choices. */
export function autocompletePickerRecord(suggestions:SlashCommandSuggestion[],locale:TuiLocale):AgentPickerRecord{
  return {
    id:"slash-commands",title:tr(locale,"Slash commands"),commandColumns:true,
    options:suggestions.map((suggestion,index)=>({id:String(index),label:"/"+suggestion.name,syntax:suggestion.usage,description:suggestion.description})),
    maxRows:10,
  };
}

export function formatSuggestionRow(input: Pick<SlashCommandSuggestion, "usage" | "description">, width: number): string {
  const label=input.usage.split(" ")[0]??input.usage;
  return alignedPickerRow({id:label,label,description:input.description},Math.max(1,Math.min(20,Math.floor(width*0.44))),Math.max(1,Math.floor(width)));
}
