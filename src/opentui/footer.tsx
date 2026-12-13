import { useTerminalDimensions } from "@opentui/solid";
import { shortenByCellWidth } from "../display-width.js";
import type { InteractionRecord } from "../interactions.js";
import type { JsonObject } from "../types.js";
import type { AgentTuiConfig } from "./config";
import type { TuiMessage } from "./message-projection";
import type { AgentTuiTheme } from "./theme";

export function SessionFooter(props: {
  status: JsonObject;
  interactions: InteractionRecord[];
  messages: TuiMessage[];
  lineCount: number;
  tuiConfig?: AgentTuiConfig;
  theme: AgentTuiTheme;
}) {
  const dimensions = useTerminalDimensions();
  const settings = isObject(props.status.settings) ? props.status.settings : {};
  const effectiveConfig = isObject(props.status.effectiveCodexConfig) ? props.status.effectiveCodexConfig : {};
  const model = String(settings.model ?? effectiveConfig.model ?? "unset");
  const reasoning = String(settings.reasoningEffort ?? effectiveConfig.reasoningEffort ?? "unset");
  const sandbox = String(settings.sandbox ?? effectiveConfig.sandbox ?? "danger-full-access");
  const approval = String(settings.approvalPolicy ?? effectiveConfig.approvalPolicy ?? "never");
  const runtime = String(props.status.runtimeStatus ?? "idle");
  const tuiTheme = `${props.tuiConfig?.theme ?? "opencode"}/${props.tuiConfig?.resolvedMode ?? props.tuiConfig?.themeMode ?? "auto"}`;
  const mouse = props.tuiConfig?.mouse === false ? "off" : "on";
  const thread = shorten(String(props.status.threadId ?? "none"), 18);
  const turn = shorten(String(props.status.turnId ?? "none"), 18);
  return (
    <box height={2} flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panel}>
      <text fg={props.theme.muted} wrapMode="none">
        {shortenByCellWidth(["msgs " + props.messages.length, "req " + props.interactions.length, "model " + model, "effort " + reasoning, "auth " + String(props.status.activeAuth ?? "none")].join(" · "), Math.max(1, dimensions().width - 2))}
      </text>
      <text fg={props.theme.muted} wrapMode="none">
        {shortenByCellWidth(["theme " + tuiTheme, "mouse " + mouse, "status " + runtime, "route " + (settings.autoRoute === false ? "off" : "on"), "perm " + sandbox + "/" + approval, "thread " + thread, "turn " + turn, "lines " + props.lineCount].join(" · "), Math.max(1, dimensions().width - 2))}
      </text>
    </box>
  );
}

function shorten(value: string, width: number): string {
  return shortenByCellWidth(value, width);
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
