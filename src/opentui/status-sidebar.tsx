import { padRightCells, shortenByCellWidth, wrapLinesByCellWidth } from "../display-width.js";
import { createMemo, For, Show } from "solid-js";
import type { InteractionRecord } from "../interactions.js";
import type { JsonObject } from "../types.js";
import type { AgentTuiConfig } from "./config";
import type { AgentTuiTheme } from "./theme";

type Tone = "text" | "primary" | "success" | "warning" | "error" | "muted";
type Row = [label: string, value: string, tone?: Tone];
type Section = { title: string; rows: Row[] };

export function StatusSidebar(props: {
  status: JsonObject;
  interactions: InteractionRecord[];
  width?: number;
  messageCount?: number;
  lineCount?: number;
  tuiConfig?: AgentTuiConfig;
  theme: AgentTuiTheme;
  onInspectAgent?: (id:string)=>void|Promise<void>;
  onShowAgents?: ()=>void|Promise<void>;
}) {
  const contentWidth = createMemo(() => Math.max(1, (props.width ?? 40) - 4));
  const labelWidth = createMemo(() => Math.min(10, Math.max(9, Math.floor(contentWidth() * 0.45))));
  const valueWidth = createMemo(() => Math.max(1, contentWidth() - labelWidth() - 1));
  const goal = createMemo(() => isObject(props.status.nativeGoal) ? props.status.nativeGoal : null);
  const goalPreview = createMemo(() => {
    const objective = goal()?.objective;
    if (typeof objective !== "string" || !objective.trim()) return [];
    const lines = wrapLinesByCellWidth(objective.split(/\r?\n/), contentWidth());
    return lines.length <= 2 ? lines : [lines[0]!, shortenByCellWidth(lines[1]! + "...", contentWidth())];
  });
  const agents = createMemo(() => Array.isArray(props.status.nativeAgents) ? props.status.nativeAgents.filter(isObject) : []);
  const plan = createMemo(() => Array.isArray(props.status.nativePlan) ? props.status.nativePlan.filter(isObject) : []);
  const sections = createMemo<Section[]>(() => {
    const settings = isObject(props.status.settings) ? props.status.settings : {};
    const effective = isObject(props.status.effectiveCodexConfig) ? props.status.effectiveCodexConfig : {};
    const runtime = String(props.status.runtimeStatus ?? "idle");
    const effort = String(settings.reasoningEffort ?? effective.reasoningEffort ?? "unset");
    const sandbox = String(settings.sandbox ?? effective.sandbox ?? "unknown");
    const approval = String(settings.approvalPolicy ?? effective.approvalPolicy ?? "unknown");
    const session: Row[] = [
      ["runtime", runtime, statusTone(runtime)],
      ["goal", String(goal()?.status ?? "none"), statusTone(String(goal()?.status ?? "none"))],
      ["requests", String(props.interactions.length), props.interactions.length ? "warning" : "muted"],
      ["agents", String(props.status.nativeAgentCount ?? agents().length)],
    ];
    if (props.status.stage) session.push(["stage", String(props.status.stage)]);
    if (props.status.task) session.push(["task", String(props.status.task)]);
    return [
      { title: "SESSION", rows: session },
      { title: "MODEL & ACCOUNT", rows: [
        ["model", String(settings.model ?? effective.model ?? "unset"), "primary"],
        ["reasoning", effort],
        ["persist", effort === "persistent" ? "on" : "off", effort === "persistent" ? "success" : "muted"],
        ["auth", String(props.status.activeAuth ?? "none")],
        ["routing", settings.autoRoute === false ? "off" : "on"],
      ] },
      { title: "PERMISSIONS", rows: [
        ["sandbox", sandbox, sandbox === "danger-full-access" ? "warning" : "text"],
        ["approval", approval, approval === "never" ? "warning" : "text"],
      ] },
      { title: "DETAILS", rows: [
        ["thread", String(props.status.threadId ?? "none")],
        ["turn", String(props.status.turnId ?? "none")],
        ["mode", String(props.status.mode ?? "idle")],
        ["phase", String(props.status.phase ?? "idle")],
        ["messages", String(props.messageCount ?? 0)],
        ["lines", String(props.lineCount ?? 0)],
        ["theme", themeLabel(props.tuiConfig)],
        ["mouse", props.tuiConfig?.mouse === false ? "off" : "on"],
        ["next", String(props.status.nextWork ?? "none")],
      ] },
    ];
  });

  const renderRow = (row: Row) => (
    <text fg={props.theme[row[2] ?? "text"]} wrapMode="none">
      <span style={{ fg: props.theme.muted }}>{padRightCells(row[0], labelWidth())} </span>
      {shortenByCellWidth(row[1], valueWidth())}
    </text>
  );

  return (
    <box width={props.width ?? 40} flexShrink={0} backgroundColor={props.theme.panel} paddingTop={1} paddingBottom={1} paddingLeft={1} paddingRight={1}>
      <scrollbox flexGrow={1} verticalScrollbarOptions={{ trackOptions: { backgroundColor: props.theme.panel, foregroundColor: props.theme.border } }}>
        <box flexShrink={0} gap={0} paddingRight={1}>
          <For each={sections()}>
            {(section, index) => (
              <box flexShrink={0} paddingTop={index() === 0 ? 0 : 1}>
                <text fg={props.theme.primary} wrapMode="none"><b>{shortenByCellWidth(section.title, contentWidth())}</b></text>
                <For each={section.rows}>{renderRow}</For>
                <Show when={index() === 0 && goalPreview().length}>
                  <For each={goalPreview()}>{(line) => <text fg={props.theme.muted} wrapMode="none">{line}</text>}</For>
                </Show>
                <Show when={index() === 0 && agents().length}>
                  <box paddingTop={1}>
                    <text fg={props.theme.primary} wrapMode="none" onMouseUp={()=>void props.onShowAgents?.()}><b>AGENT TEAM</b> · F6</text>
                    <For each={agents()}>{(agent) => (
                      <box flexShrink={0} paddingBottom={1} onMouseUp={()=>{if(typeof agent.id==="string")void props.onInspectAgent?.(agent.id);}}>
                        <text fg={props.theme[statusTone(String(agent.status ?? "unknown"))]} wrapMode="none">
                          {shortenByCellWidth((agent.status==="running"||agent.status==="active"?"[>] ":agent.status==="completed"||agent.status==="complete"?"[x] ":"[-] ")+String(agent.name??agent.id??"agent"),contentWidth())}
                        </text>
                        <text fg={props.theme.muted} wrapMode="none">{shortenByCellWidth([agent.status,agent.role,agent.model,agent.effort].filter(Boolean).join(" · "),contentWidth())}</text>
                      </box>
                    )}</For>
                  </box>
                </Show>
                <Show when={index() === 0 && plan().length}>
                  <text fg={props.theme.muted} wrapMode="none">Native plan</text>
                  <For each={plan()}>{(step) => (
                    <text fg={props.theme[statusTone(String(step.status ?? "unknown"))]} wrapMode="none">
                      {shortenByCellWidth((step.status === "completed" ? "[x] " : step.status === "inProgress" ? "[>] " : "[ ] ") + String(step.step ?? step.title ?? ""), contentWidth())}
                    </text>
                  )}</For>
                </Show>
              </box>
            )}
          </For>
        </box>
      </scrollbox>
    </box>
  );
}

function statusTone(status: string): Tone {
  switch (status) {
    case "complete": case "completed": case "connected": return "success";
    case "running": case "active": case "inProgress": return "primary";
    case "starting": case "paused": case "blocked": case "usageLimited": case "budgetLimited": return "warning";
    case "failed": case "error": return "error";
    default: return "muted";
  }
}

function themeLabel(config?: AgentTuiConfig): string {
  return (config?.theme ?? "opencode") + "/" + (config?.resolvedMode ?? config?.themeMode ?? "auto");
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
