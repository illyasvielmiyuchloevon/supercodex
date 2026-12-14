import type { JsonObject } from "../types.js";
import { fileChangeCount, summarizeFileChanges } from "../file-change-summary.js";

export type TuiMessageRole = "system" | "user" | "assistant" | "reasoning" | "tool" | "command" | "file" | "error";

export type TuiMessagePartType =
  | "text"
  | "reasoning"
  | "command"
  | "command-output"
  | "file-change"
  | "tool"
  | "status"
  | "stderr"
  | "error";

export interface TuiMessagePart {
  id: string;
  type: TuiMessagePartType;
  text: string;
  title?: string;
  status?: string;
  metadata?: JsonObject;
}

export interface TuiMessage {
  id: string;
  role: TuiMessageRole;
  title: string;
  status?: string;
  parts: TuiMessagePart[];
  metadata?: JsonObject;
}

export interface TuiMessageProjectionSnapshot {
  messages: TuiMessage[];
  totalMessages: number;
  truncatedMessages: number;
}

export class TuiMessageProjection {
  private readonly maxMessages: number;
  private readonly messages: TuiMessage[] = [];
  private readonly byId = new Map<string, TuiMessage>();
  private sequence = 0;
  private truncatedMessages = 0;
  private readonly anonymous = new Map<string, TuiMessage>();
  private readonly outputCounters = new Map<string, { chars: number; lines: number; kind: "command" | "file" }>();
  private previewChars = 0;

  constructor(options: { maxMessages?: number } = {}) {
    this.maxMessages = Math.max(100, Math.floor(options.maxMessages ?? 20_000));
  }

  reset(): void {
    this.messages.splice(0, this.messages.length);
    this.byId.clear();
    this.sequence = 0;
    this.truncatedMessages = 0;
    this.anonymous.clear();
    this.outputCounters.clear();
    this.previewChars = 0;
  }

  snapshot(): TuiMessageProjectionSnapshot {
    return {
      messages: this.messages.map(cloneMessage),
      totalMessages: this.messages.length + this.truncatedMessages,
      truncatedMessages: this.truncatedMessages,
    };
  }

  appendLocal(message: string): void {
    const item = this.createMessage("system", "supercodex");
    this.appendPart(item, "text", message);
  }

  appendUser(message: string): void {
    const item = this.createMessage("user", "operator");
    this.appendPart(item, "text", message);
  }

  appendStderr(line: string): void {
    if (!line.trim()) return;
    const item = this.createMessage("error", "codex app-server");
    this.appendPart(item, "stderr", line, { status: "stderr" });
  }

  appendExternalPart(input: {
    id?: string | null;
    source?: string;
    role: TuiMessageRole;
    title: string;
    partType?: TuiMessagePartType;
    text: string;
    status?: string;
    metadata?: JsonObject;
  }): void {
    if (!input.text) return;
    const id = input.id ? JSON.stringify(["history",input.source??null,input.id]) : null;
    const message = id ? this.byId.get(id) ?? this.createMessage(input.role,input.title,id) : this.createMessage(input.role,input.title);
    if (input.status) message.status = input.status;
    if (input.metadata && !message.metadata) message.metadata = input.metadata;
    const partType = input.partType ?? "text";
    if (partType === "text") {
      this.appendOrMergeText(message, input.text, {
        status: input.status,
        metadata: input.metadata,
      });
      return;
    }
    this.appendPart(message, partType, input.text, {
      status: input.status,
      metadata: input.metadata,
    });
  }

  /** Return the canonical assistant item for the compact transcript. */
  consumeEvent(message: JsonObject): TuiMessage | undefined {
    const method = typeof message.method === "string" ? message.method : "";
    const params = asObject(message.params);
    // The header reflects normal turn lifecycle; preserve exceptional outcomes.
    // The canonical transcript and native event log retain every notification.
    if (method === "turn/started" || method === "turn/completed") {
      const turn = asObject(params.turn);
      const scope = eventScope({...params,turnId:params.turnId??turn.id});
      for(const key of this.anonymous.keys()){
        if(key.startsWith(scope+"|"))this.anonymous.delete(key);
      }
      if(method==="turn/started")return;
      if (turn.status === "failed" || turn.status === "interrupted") {
        const error=asObject(turn.error);
        const detail=typeof error.message==="string"?error.message:"";
        this.appendSystem("Codex",turn.status==="failed"?(detail||"Turn failed"):"Turn interrupted",params);
      }
      return;
    }
    if (method === "warning" || method === "error" || method === "configWarning" || method === "guardianWarning") {
      const item = this.createMessage("error", `codex ${method}`);
      this.appendPart(item, "error", compactJson(params), { status: method, metadata: params });
      return;
    }
    // Native Goal/Plan have their own conditional sidebar; don't duplicate JSON here.
    if(method==="thread/goal/updated" || method==="thread/goal/cleared" || method==="turn/plan/updated") return;
    if (method === "turn/diff/updated" && typeof params.diff === "string") {
      const id = JSON.stringify(["diff",params.threadId??null,params.turnId??null]);
      const item = this.byId.get(id) ?? this.createMessage("file", "Native turn diff", id);
      item.metadata = {...params, diff: params.diff};
      item.status = "updated";
      if (!item.parts.length) this.appendPart(item, "status", "Native patch");
      return;
    }
    if (method === "thread/compacted") {
      this.appendSystem("codex thread", "compacted", params);
      return;
    }
    if (method === "model/rerouted") {
      const target=typeof params.toModel==="string"?params.toModel:typeof params.model==="string"?params.model:"";
      this.appendSystem("Codex",target?"Model switched to "+target:"Model rerouted",params);
      return;
    }
    if (method === "item/agentMessage/delta") {
      return this.appendAssistantDelta(params);
    }
    if (method === "item/commandExecution/outputDelta" || method === "command/exec/outputDelta") {
      this.appendToolDelta(params, "command", method==="command/exec/outputDelta"?"exec":"item");
      return;
    }
    if (method === "item/fileChange/outputDelta") {
      this.appendToolDelta(params, "file");
      return;
    }
    if (method === "item/mcpToolCall/progress") {
      const item=this.streamMessage(params,"tool","MCP","item",nativeString(params.itemId));
      if(item.status==="completed")return;
      item.status="started";
      const text=typeof params.message==="string"?params.message:"Working";
      this.upsertStatus(item,text,"mcp-progress");
      return;
    }
    if (method === "item/started" || method === "item/completed") {
      const item = asObject(params.item);
      return this.consumeItem(params,item, method === "item/started" ? "started" : "completed");
    }
  }

  private consumeItem(params: JsonObject, item: JsonObject, phase: "started" | "completed"): TuiMessage | undefined {
    const type = typeof item.type === "string" ? item.type : "item";
    const role: TuiMessageRole = type==="userMessage"?"user":type==="agentMessage"?"assistant":
      type==="reasoning"||type==="plan"?"reasoning":type==="commandExecution"?"command":type==="fileChange"?"file":"tool";
    const title = type==="agentMessage"?agentTitle(item):type==="userMessage"?"user":type==="commandExecution"?"command":type==="fileChange"?"file change":type;
    const nativeId=nativeString(item.id);
    const message=this.streamMessage(params,role,title,"item",nativeId,phase==="started");
    // A late start must not overwrite a completed item's metadata or state.
    if(phase==="started"&&message.status==="completed")return;
    message.metadata={...message.metadata,...item};
    message.status=phase;
    message.title=title;
    if (type === "userMessage") {
      const text = userMessageText(item);
      if (text && !message.parts.some(part=>part.type==="text"&&part.text===text))this.appendPart(message,"text",text);
      return;
    }
    if (type === "agentMessage") {
      // A final snapshot replaces the stream rather than being appended to it.
      // A missing text field is not a replacement.
      if(typeof item.text==="string"){
        if(phase==="completed")this.replaceTextParts(message,item.text);
        else if(!messageText(message)&&item.text)this.appendPart(message,"text",item.text);
      }
      return message;
    }
    if (type === "reasoning" || type === "plan") {
      const text = reasoningText(item);
      if (text && !message.parts.some(part=>part.text===text))this.appendPart(message,"reasoning",text);
      return;
    }
    if (type === "commandExecution") {
      const command = typeof item.command === "string" ? item.command : "(unknown command)";
      const previous=message.parts.find(part=>part.type==="command");
      if(!previous)this.appendPart(message,"command",command,{title:"command"});
      else if(typeof item.command==="string")previous.text=command;
      if (phase === "completed") {
        const exit = item.exitCode === null || item.exitCode === undefined ? "unknown" : String(item.exitCode);
        this.upsertStatus(message, `completed exit=${exit}`, "command-completion");
      }
      return;
    }
    if (type === "fileChange") {
      const count = fileChangeCount(item.changes);
      this.upsertStatus(message, `${phase} changes=${count}`, "file-change-summary");
      const summary = summarizeFileChanges(item.changes);
      if (!message.parts.some(part=>part.type==="file-change"&&part.text===summary))this.appendPart(message,"file-change",summary);
      return;
    }
    const text=type==="mcpToolCall"||type==="dynamicToolCall"||type==="webSearch"?toolStatusText(item,phase):
      type==="collabAgentToolCall"||type==="subAgentActivity"?compactJson(item):`${phase} type=${type}`;
    this.upsertStatus(message,text,"item-lifecycle");
  }

  private appendAssistantDelta(params: JsonObject): TuiMessage | undefined {
    const delta = typeof params.delta === "string" ? params.delta : "";
    if (!delta) return;
    const message=this.streamMessage(params,"assistant","assistant","item",nativeString(params.itemId));
    if(message.status==="completed")return;
    this.appendPart(message,"text",delta,{inline:true});
    return message;
  }

  private appendToolDelta(params: JsonObject, kind: "command" | "file", namespace="item"): void {
    const delta = typeof params.delta === "string" ? params.delta : "";
    if (!delta) return;
    // Standalone command/exec uses a process ID, not a thread item ID.
    // Missing IDs stay in their own anonymous stream, never a named item.
    const nativeId=namespace==="exec"?nativeString(params.processId):nativeString(params.itemId);
    const message=this.streamMessage(params,kind,kind==="command"?"command":"file change",namespace,nativeId);
    const counter = this.outputCounters.get(message.id) ?? { chars: 0, lines: 0, kind };
    counter.chars += delta.length;
    counter.lines += countVisibleLines(delta);
    counter.kind = kind;
    this.outputCounters.set(message.id, counter);
    this.upsertStatus(message, compactOutputStatus(counter), "output-summary");
    if (kind === "command") {
      const existing = message.parts.find(part=>part.type === "command-output" && part.status === "preview");
      const limit = Math.min(16000 - (existing?.text.length ?? 0), 512000 - this.previewChars);
      if (limit > 0) {
        const preview = delta.slice(0,limit);
        if (existing) existing.text += preview;
        else this.appendPart(message,"command-output",preview,{status:"preview"});
        this.previewChars += preview.length;
      }
    }
  }

  private appendSystem(title: string, text: string, metadata?: JsonObject): void {
    const message = this.createMessage("system", title);
    this.appendPart(message, "status", text, { metadata });
  }

  private upsertStatus(message: TuiMessage, text: string, status: string): void {
    const last = message.parts.find(part=>part.type === "status" && part.status === status);
    if (last) {
      last.text = text;
      return;
    }
    this.appendPart(message, "status", text, { status });
  }

  private streamMessage(params:JsonObject,role:TuiMessageRole,title:string,namespace:string,nativeId:string|null,newStart=false):TuiMessage {
    const scope=eventScope(params);
    if(nativeId!==null){
      // Lossless tuple identity prevents collisions between threads, turns,
      // item roles, standalone processes and local transcript messages.
      const id=JSON.stringify([namespace,nativeString(params.threadId),nativeString(params.turnId),role,nativeId]);
      return this.byId.get(id)??this.createMessage(role,title,id);
    }
    const key=scope+"|"+namespace+"|"+role;
    const previous=this.anonymous.get(key);
    if(previous&&previous.status!=="completed"&&(!newStart||!previous.metadata))return previous;
    const message=this.createMessage(role,title);
    this.anonymous.set(key,message);
    return message;
  }

  private createMessage(role: TuiMessageRole, title: string, id = "local:"+ ++this.sequence): TuiMessage {
    const message: TuiMessage = { id, role, title, parts: [] };
    this.messages.push(message);
    this.byId.set(id, message);
    this.trim();
    return message;
  }

  private appendPart(
    message: TuiMessage,
    type: TuiMessagePartType,
    text: string,
    options: { inline?: boolean; title?: string; status?: string; metadata?: JsonObject } = {},
  ): void {
    if (!text) return;
    const last = message.parts.at(-1);
    if (options.inline && last?.type === type && !last.metadata) {
      last.text += text;
      return;
    }
    message.parts.push({
      id: `${message.id}-part-${message.parts.length + 1}`,
      type,
      text,
      title: options.title,
      status: options.status,
      metadata: options.metadata,
    });
  }

  private appendOrMergeText(
    message: TuiMessage,
    text: string,
    options: { status?: string; metadata?: JsonObject } = {},
  ): void {
    const current = messageText(message);
    if (!current) {
      this.appendPart(message, "text", text, options);
      return;
    }
    if (current === text || current.includes(text)) {
      return;
    }
    if (text.includes(current) || text.length > current.length) {
      this.replaceTextParts(message, text, options);
      return;
    }
    this.appendPart(message, "text", text, options);
  }

  private replaceTextParts(
    message: TuiMessage,
    text: string,
    options: { status?: string; metadata?: JsonObject } = {},
  ): void {
    if(!text){
      message.parts=message.parts.filter(part=>part.type!=="text");
      return;
    }
    const firstTextIndex = message.parts.findIndex((part) => part.type === "text");
    if (firstTextIndex < 0) {
      this.appendPart(message, "text", text, options);
      return;
    }
    const firstTextPart = message.parts[firstTextIndex]!;
    firstTextPart.text = text;
    firstTextPart.status = options.status ?? firstTextPart.status;
    firstTextPart.metadata = options.metadata ?? firstTextPart.metadata;
    for (let index = message.parts.length - 1; index > firstTextIndex; index--) {
      if (message.parts[index]?.type === "text") {
        message.parts.splice(index, 1);
      }
    }
  }

  private trim(): void {
    if (this.messages.length <= this.maxMessages) return;
    const overflow = this.messages.length - this.maxMessages;
    const removed = this.messages.splice(0, overflow);
    for (const message of removed) {
      this.byId.delete(message.id);
      for(const [key,value] of this.anonymous)if(value===message)this.anonymous.delete(key);
      this.outputCounters.delete(message.id);
      this.previewChars -= message.parts.filter(p=>p.type==="command-output"&&p.status==="preview").reduce((sum,p)=>sum+p.text.length,0);
    }
    this.truncatedMessages += overflow;
  }
}

export function messagesToTranscriptLines(messages: TuiMessage[]): string[] {
  return messages.flatMap((message) => {
    const prefix = messagePrefix(message);
    return message.parts.flatMap((part) => splitLines(part.text).map((line) => `${prefix} ${line}`.trimEnd()));
  });
}

function messagePrefix(message: TuiMessage): string {
  switch (message.role) {
    case "user":
      return "[user]";
    case "assistant":
      return "[assistant]";
    case "reasoning":
      return "[reasoning]";
    case "command":
      return "[codex command]";
    case "file":
      return "[codex fileChange]";
    case "error":
      return "[codex error]";
    case "tool":
      return "[codex tool]";
    default:
      return "[codex]";
  }
}

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.length > 0 ? lines : [""];
}

function userMessageText(item: JsonObject): string {
  const content = item.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (!asObject(part)) return "";
      if (typeof part.text === "string") return part.text;
      if (Array.isArray(part.text_elements)) {
        return (part.text_elements as unknown[]).filter((entry): entry is string => typeof entry === "string").join("");
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function reasoningText(item: JsonObject): string {
  const blocks = [item.summary, item.content].flatMap((value) => (Array.isArray(value) ? value : []));
  return blocks
    .map((part) => {
      if (typeof part === "string") return part;
      if (asObject(part) && typeof part.text === "string") return part.text;
      if (asObject(part) && typeof part.summary === "string") return part.summary;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function agentTitle(item: JsonObject): string {
  const phase = typeof item.phase === "string" ? item.phase : "assistant";
  return phase === "final" ? "assistant final" : phase === "commentary" ? "assistant commentary" : "assistant";
}

function toolStatusText(item: JsonObject, phase: "started" | "completed"): string {
  const type = typeof item.type === "string" ? item.type : "tool";
  const name =
    typeof item.tool === "string"
      ? item.tool
      : typeof item.query === "string"
        ? item.query
        : typeof item.server === "string"
          ? item.server
          : type;
  const status = typeof item.status === "string" ? ` status=${item.status}` : "";
  return `${phase} ${name}${status}`;
}

function nativeString(value:unknown):string|null {
  return typeof value==="string"&&value.length>0?value:null;
}

function eventScope(params:JsonObject):string {
  return JSON.stringify([nativeString(params.threadId),nativeString(params.turnId)]);
}

function messageText(message: TuiMessage): string {
  return message.parts.filter((part) => part.type === "text").map((part) => part.text).join("");
}

function countVisibleLines(text: string): number {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized) return 0;
  const split = normalized.split("\n");
  if (split.at(-1) === "") split.pop();
  return Math.max(1, split.length);
}

function compactOutputStatus(counter: { chars: number; lines: number; kind: "command" | "file" }): string {
  const label = counter.kind === "command" ? "output" : "file output";
  return `${label} hidden (${counter.lines} line${counter.lines === 1 ? "" : "s"}, ${counter.chars} chars; expand for bounded preview, see Codex logs for full text)`;
}

function cloneMessage(message: TuiMessage): TuiMessage {
  return {
    ...message,
    metadata: message.metadata ? { ...message.metadata } : undefined,
    parts: message.parts.map((part) => ({
      ...part,
      metadata: part.metadata ? { ...part.metadata } : undefined,
    })),
  };
}

function compactJson(value: JsonObject): string {
  const text = JSON.stringify(value);
  return text.length > 500 ? `${text.slice(0, 497)}...` : text;
}

function asObject(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : {};
}
