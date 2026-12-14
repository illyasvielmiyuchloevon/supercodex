import { For, Show } from "solid-js";
import {useTerminalDimensions} from "@opentui/solid";
import {wrapLinesByCellWidth} from "../display-width.js";
import type { AgentTuiTheme } from "./theme";

export type AgentToastVariant = "info" | "success" | "warning" | "error";

export interface AgentToastRecord {
  id: string;
  message: string;
  variant?: AgentToastVariant;
}

export function ToastStack(props: { toasts: AgentToastRecord[]; theme: AgentTuiTheme }) {
  const dimensions=useTerminalDimensions();
  const width=()=>Math.max(8,Math.min(60,dimensions().width-4));
  return (
    <Show when={props.toasts.length > 0}>
      <box position="absolute" zIndex={2500} top={2} right={2} width={width()} gap={1}>
        <For each={props.toasts.slice(-4)}>
          {(toast) => (
            <box
              backgroundColor={props.theme.panelRaised}
              paddingLeft={2}
              paddingRight={1}
            >
              <For each={wrapLinesByCellWidth(toast.message.split(/\r?\n/),Math.max(2,width()-3))}>{line=>
                <text fg={toastColor(toast.variant,props.theme)} wrapMode="none">{line||" "}</text>
              }</For>
            </box>
          )}
        </For>
      </box>
    </Show>
  );
}

function toastColor(variant: AgentToastVariant | undefined, theme: AgentTuiTheme) {
  if (variant === "success") return theme.success;
  if (variant === "warning") return theme.warning;
  if (variant === "error") return theme.error;
  return theme.primary;
}
