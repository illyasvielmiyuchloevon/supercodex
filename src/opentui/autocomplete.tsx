import type { BoxRenderable } from "@opentui/core";
import { Show } from "solid-js";
import { useTuiLocale } from "./i18n-context.js";
import { tr } from "../tui-i18n.js";
import type { SlashCommandSuggestion } from "../tui-commands.js";
import type { AgentTuiTheme } from "./theme";
import { PickerOverlay, pickerOverlayLayout, truncateAscii, alignedPickerRow, type PickerFrame, type PickerLayout } from "./picker";

export type AutocompleteFrame = PickerFrame;
export type AutocompleteLayout = PickerLayout;

export function AutocompleteOverlay(props: {
  suggestions: SlashCommandSuggestion[];
  selection: number;
  anchor?: BoxRenderable;
  theme: AgentTuiTheme;
  onSelect?: (index: number) => void;
  onChoose?: (suggestion: SlashCommandSuggestion) => void | Promise<void>;
}) {
  const locale=useTuiLocale();
  return (
    <Show when={props.suggestions.length > 0 && props.anchor}>
      <PickerOverlay
        picker={{
          id: "slash-commands",
          title: tr(locale(),"Slash commands"),
          commandColumns: true,
          options: props.suggestions.map((suggestion, index) => ({
            id: String(index),
            label: "/"+suggestion.name,
            syntax: suggestion.usage,
            description: suggestion.description,
          })),
          emptyMessage: "",
          placement: "anchor",
          maxRows: 10,
          minWidth: 40,
          zIndex: 3500,
        }}
        selection={props.selection}
        anchor={props.anchor}
        theme={props.theme}
        onSelect={props.onSelect}
        onChoose={(option) => {
          const suggestion = props.suggestions[Number(option.id)];
          if (suggestion) void props.onChoose?.(suggestion);
        }}
      />
    </Show>
  );
}

export function autocompleteOverlayLayout(input: {
  anchor?: AutocompleteFrame;
  parent?: AutocompleteFrame;
  terminal: { width: number; height: number };
  suggestionCount: number;
  maxRows?: number;
  minWidth?: number;
}): AutocompleteLayout {
  return pickerOverlayLayout({
    anchor: input.anchor,
    parent: input.parent,
    terminal: input.terminal,
    itemCount: input.suggestionCount,
    maxRows: input.maxRows,
    minWidth: input.minWidth,
    placement: "anchor",
  });
}

export function formatSuggestionRow(input: Pick<SlashCommandSuggestion, "usage" | "description">, width: number): string {
  const label=input.usage.split(" ")[0]??input.usage;
  return alignedPickerRow({id:label,label,description:input.description},Math.max(1,Math.min(20,Math.floor(width*0.44))),Math.max(1,Math.floor(width)));
}
