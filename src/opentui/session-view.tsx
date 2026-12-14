import type { ScrollBoxRenderable } from "@opentui/core";
import { createEffect, For, Show } from "solid-js";
import { wrapLinesByCellWidth } from "../display-width";
import type { TuiMessage } from "./message-projection";
import { MessageList } from "./message-list";
import { createTranscriptScrollAcceleration, transcriptPageRows } from "./session-scroll";
import type { AgentTuiTheme } from "./theme";

export interface SessionTranscriptHandle {
  scrollPage(delta: number): void;
  scrollToBottom(): void;
}

export function SessionTranscript(props: {
  lines: string[];
  messages?: TuiMessage[];
  theme: AgentTuiTheme;
  contentWidth?: number;
  structured?: boolean;
  expandTools?: boolean;
  ref?: (handle: SessionTranscriptHandle | undefined) => void;
}) {
  let scroll: ScrollBoxRenderable | undefined;
  const scrollAcceleration = createTranscriptScrollAcceleration();

  const toBottom = () => {
    setTimeout(() => {
      if (!scroll || scroll.isDestroyed) return;
      scroll.scrollTo(scroll.scrollHeight);
    }, 0);
  };

  const page = (delta: number) => {
    if (!scroll || scroll.isDestroyed) return;
    const amount = transcriptPageRows(scroll.height);
    scroll.scrollBy(delta * amount);
  };

  createEffect(() => {
    props.ref?.({
      scrollPage: page,
      scrollToBottom: toBottom,
    });
  });

  return (
    <scrollbox
      ref={(ref: ScrollBoxRenderable) => {
        scroll = ref;
      }}
      flexGrow={1}
      stickyScroll={true}
      stickyStart="bottom"
      scrollAcceleration={scrollAcceleration}
      viewportOptions={{ paddingRight: 1 }}
      verticalScrollbarOptions={{
        paddingLeft: 1,
        visible: true,
        trackOptions: {
          backgroundColor: props.theme.background,
          foregroundColor: props.theme.border,
        },
      }}
    >
      <box height={1} />
      <ShowStructuredMessages messages={props.messages ?? []} lines={props.lines} theme={props.theme} contentWidth={props.contentWidth ?? 80} structured={props.structured} expandTools={props.expandTools} />
    </scrollbox>
  );
}

function ShowStructuredMessages(props: { messages: TuiMessage[]; lines: string[]; theme: AgentTuiTheme; contentWidth: number; structured?: boolean; expandTools?: boolean }) {
  return (
    <Show
      when={props.messages.length > 0 && (props.structured || props.lines.length === 0)}
      fallback={
        <For each={props.lines.length > 0 ? props.lines : ["Waiting for Codex app-server events..."]}>
          {(line, index) => <TranscriptLine line={line} previousLine={props.lines[index() - 1]} index={index()} theme={props.theme} contentWidth={props.contentWidth} />}
        </For>
      }
    >
      <MessageList messages={props.messages} theme={props.theme} contentWidth={props.contentWidth} expandTools={props.expandTools} />
    </Show>
  );
}

function TranscriptLine(props: { line: string; previousLine?: string; index: number; theme: AgentTuiTheme; contentWidth: number }) {
  const role = () => transcriptRole(props.line);
  const fg = () => role() === "error" ? props.theme.error : role() === "operator" ? props.theme.primary : role() === "tool" ? props.theme.warning : role() === "system" || role() === "reasoning" ? props.theme.muted : props.theme.text;
  const bg = () => role() === "operator" ? props.theme.panelRaised : undefined;
  const lineWidth = () => Math.max(1, Math.floor(props.contentWidth) - (role() === "operator" ? 2 : 1));
  const lines = () => wrapTranscriptLineForDisplay(props.line, lineWidth());
  return (
    <For each={lines()}>
      {(line, lineIndex) => (
        <box
          id={`transcript-line-${props.index}-${lineIndex()}`}
          marginTop={lineIndex() > 0 ? 0 : transcriptBlockGap(props.previousLine, props.line)}
          paddingLeft={role() === "operator" ? 1 : 0}
          paddingRight={1}
          backgroundColor={bg()}
          flexShrink={0}
        >
          <text fg={fg()} wrapMode="none">
            {line || " "}
          </text>
        </box>
      )}
    </For>
  );
}

export function wrapTranscriptLineForDisplay(line: string, contentWidth: number): string[] {
  return wrapLinesByCellWidth([line], Math.max(1, Math.floor(contentWidth)));
}

export type TranscriptRole = "error" | "operator" | "assistant" | "tool" | "reasoning" | "system" | "plain";

// Recognize protocol prefixes, not ordinary words such as "failed" in prose.
export function transcriptRole(line: string): TranscriptRole {
  if (/^\[(?:error|ui error|codex error)\]/i.test(line)) return "error";
  if (/^\[(?:operator|user)\]/i.test(line)) return "operator";
  if (/^\[assistant\]/i.test(line)) return "assistant";
  if (/^\[(?:codex command|codex tool|codex file|rpc [^\]]+)\]/i.test(line)) return "tool";
  if (/^\[reasoning\]/i.test(line)) return "reasoning";
  if (/^\[(?:supercodex|codex[^\]]*)\]/i.test(line)) return "system";
  return "plain";
}

export function transcriptBlockGap(previous: string | undefined, current: string): number {
  if (!previous?.trim() || !current.trim()) return 0;
  const role = transcriptRole(current);
  const prior = transcriptRole(previous);
  // Only separate actual message boundaries, not every physical output line.
  return (role === "operator" || role === "assistant" || role === "error" || role === "tool") && role !== prior ? 1 : 0;
}
