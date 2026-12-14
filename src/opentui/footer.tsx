import { useTerminalDimensions } from "@opentui/solid";
import { createMemo } from "solid-js";
import { displayCellWidth, shortenByCellWidth } from "../display-width.js";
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
  sidebarVisible?: boolean;
  onToggleSidebar?: () => void;
  structured?: boolean;
  expanded?: boolean;
  onToggleStructured?: () => void;
  onToggleTools?: () => void;
  onShowSessions?: () => void | Promise<void>;
  onShowAgents?: () => void | Promise<void>;
  onShowActivity?: () => void;
}) {
  const dimensions = useTerminalDimensions();
  const width = () => Math.max(1, dimensions().width - 2);
  const settings = createMemo(() => isObject(props.status.settings) ? props.status.settings : {});
  const effective = createMemo(() => isObject(props.status.effectiveCodexConfig) ? props.status.effectiveCodexConfig : {});
  const sandbox = () => String(settings().sandbox ?? effective().sandbox ?? "unknown");
  const approval = () => String(settings().approvalPolicy ?? effective().approvalPolicy ?? "unknown");
  const detailsKey = () => dimensions().width >= 58 && dimensions().height >= 18 ? (props.sidebarVisible ? "F2 hide details" : "F2 details") : "";
  const first = () => fitFooterItems([
    "model " + String(settings().model ?? effective().model ?? "unset"),
    "effort " + String(settings().reasoningEffort ?? effective().reasoningEffort ?? "unset"),
    "msgs " + props.messages.length,
    "req " + props.interactions.length,
    "auth " + String(props.status.activeAuth ?? "none"),
    "route " + (settings().autoRoute === false ? "off" : "on"),
  ], width());
  const second = () => fitFooterItems([
    "perm " + sandbox() + "/" + approval(),
    "theme " + (props.tuiConfig?.theme ?? "opencode") + "/" + (props.tuiConfig?.resolvedMode ?? props.tuiConfig?.themeMode ?? "auto"),
    "mouse " + (props.tuiConfig?.mouse === false ? "off" : "on"),
    "lines " + props.lineCount,
  ], Math.max(0, width() - displayCellWidth(detailsKey()) - (detailsKey() ? 3 : 0)));
  return (
    <box height={props.structured===undefined?2:3} flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={props.theme.panel}>
      <text fg={props.interactions.length ? props.theme.warning : props.theme.muted} wrapMode="none">{first()}</text>
      <box flexDirection="row" justifyContent="space-between" height={1}>
        <text fg={sandbox() === "danger-full-access" || approval() === "never" ? props.theme.warning : props.theme.muted} wrapMode="none" flexShrink={0}>{second()}</text>
        <text fg={props.theme.primary} wrapMode="none" flexShrink={0} onMouseUp={() => props.onToggleSidebar?.()}>{detailsKey()}</text>
      </box>
      {props.structured!==undefined && <box height={1} flexDirection="row" backgroundColor={props.theme.panel}>
        <text fg={props.theme.primary} wrapMode="none" onMouseUp={props.onToggleStructured}>{props.structured?"F3 Raw":"F3 Cards"}</text>
        <text fg={props.theme.muted}>  </text>
        <text fg={props.theme.primary} wrapMode="none" onMouseUp={props.onToggleTools}>{props.expanded?"F4 Fold":"F4 Tools"}</text>
        {props.onShowSessions && dimensions().width>=48 && <><text fg={props.theme.muted}>  </text><text fg={props.theme.primary} wrapMode="none" onMouseUp={()=>void props.onShowSessions?.()}>F5 Sessions</text></>}
        {props.onShowAgents && dimensions().width>=60 && <><text fg={props.theme.muted}>  </text><text fg={props.theme.primary} wrapMode="none" onMouseUp={()=>void props.onShowAgents?.()}>F6 Agents</text></>}
        {props.onShowActivity && dimensions().width>=42 && dimensions().height>=15 && <><text fg={props.theme.muted}>  </text><text fg={props.theme.primary} wrapMode="none" onMouseUp={props.onShowActivity}>F7 Activity</text></>}
      </box>}
    </box>
  );
}

// Do not cut a following field in half. Only the leading field may need elision.
export function fitFooterItems(items: string[], width: number): string {
  if (width <= 0) return "";
  let result = "";
  for (const item of items) {
    if (!item) continue;
    const next = result ? result + " · " + item : item;
    if (displayCellWidth(next) <= width) result = next;
    else if (!result) return shortenByCellWidth(item, width);
    else break;
  }
  return result;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
