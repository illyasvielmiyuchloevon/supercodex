import type { InteractionChoice, InteractionRecord } from "../interactions.js";
import { tr, type TuiLocale } from "../tui-i18n.js";
import { interactionContextLabel } from "./interaction-dialog.js";
import type { AgentPickerOption, AgentPickerRecord } from "./picker";

export function interactionPickerRecord(interaction: InteractionRecord,locale:TuiLocale="en"): AgentPickerRecord {
  const t=(source:string)=>tr(locale,source);
  const nativeQuestion=interaction.method==="item/tool/requestUserInput";
  return {
    id: `interaction:${interaction.id}`,
    title: nativeQuestion?interaction.title:t(interaction.title),
    subtitle: interaction.summary || interactionContextLabel(interaction),
    options: interaction.choices.map(choice=>choiceToOption(choice,locale,nativeQuestion)),
    emptyMessage: t("No choices are available for this Codex interaction."),
    footerText: t("↑↓ Select · Enter choose · Esc cancel"),
    placement: "bottom",
    minWidth: 56,
    zIndex: 2850,
  };
}

function choiceToOption(choice: InteractionChoice,locale:TuiLocale,nativeQuestion:boolean): AgentPickerOption {
  const id = choice.id;
  return {
    id,
    label: nativeQuestion?choice.label:tr(locale,choice.label),
    description: nativeQuestion||!choice.description?choice.description:tr(locale,choice.description),
    variant: id.includes("decline") || id.includes("deny") ? "danger" : id.includes("cancel") ? "muted" : "primary",
  };
}
