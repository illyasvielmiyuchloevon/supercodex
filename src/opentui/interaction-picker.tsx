import { useTuiLocale } from "./i18n-context.js";
import type { InteractionRecord } from "../interactions.js";
import { interactionPickerRecord } from "./interaction-picker-record.js";
import type { AgentTuiTheme } from "./theme";
import { PickerPanel } from "./picker";
import { useTerminalDimensions } from "@opentui/solid";

export { interactionPickerRecord } from "./interaction-picker-record.js";

export function InteractionChoicePicker(props: {
  interaction: InteractionRecord;
  selection: number;
  theme: AgentTuiTheme;
  onSelect?: (index: number) => void;
  onChoose?: (choiceId: string) => void | Promise<void>;
}) {
  const locale=useTuiLocale();
  const dimensions=useTerminalDimensions();
  const record = () => interactionPickerRecord(props.interaction,locale());
  return (
    <PickerPanel width={dimensions().width} availableRows={dimensions().height}
      picker={record()}
      selection={props.selection}
      theme={props.theme}
      onSelect={props.onSelect}
      onChoose={(option) => void props.onChoose?.(option.id)}
    />
  );
}
