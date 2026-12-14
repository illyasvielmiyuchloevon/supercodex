import { open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { isBulkOutputMethod, summarizeAppServerNotification } from "./app-server-events.js";
import { shouldSuppressCodexStderr } from "./codex-stderr.js";
import { TuiMessageProjection, type TuiMessage, type TuiMessagePartType, type TuiMessageRole } from "./opentui/message-projection.js";
import type { JsonObject } from "./types.js";

interface TuiTranscriptPaths {
  nativeSessionPath?: string | null;
  eventLogPath?: string | null;
  stderrPath?: string | null;
}

interface TuiTranscriptOptions {
  maxLines?: number;
}

interface TuiTranscriptSnapshot {
  lines: string[];
  messages: TuiMessage[];
  totalLines: number;
  truncatedLines: number;
  sources: string[];
}

interface LogCursor {
  offset: number;
  dev: number;
  ino: number;
  decoder: StringDecoder;
  fragment: string;
}

type TranscriptEntry = string | TuiMessage;

export class TuiTranscriptSource {
  private readonly maxLines: number;
  private readonly cursors = new Map<string, LogCursor>();
  private syncQueue: Promise<unknown> = Promise.resolve();
  private readonly sources: string[] = [];
  private readonly entries: TranscriptEntry[] = [];
  private assistantEntries = new WeakSet<TuiMessage>();
  private readonly projection: TuiMessageProjection;
  private readonly nativeCallRoles = new Map<string, TuiMessageRole>();
  private currentLineOpen = false;
  private truncatedLines = 0;

  constructor(options: TuiTranscriptOptions = {}) {
    this.maxLines = Math.max(100, Math.floor(options.maxLines ?? defaultMaxTranscriptLines()));
    this.projection = new TuiMessageProjection({ maxMessages: this.maxLines });
  }

  snapshot(): TuiTranscriptSnapshot {
    const projection = this.projection.snapshot();
    const lines = this.entries.flatMap(entryLines);
    const overflow = Math.max(0,lines.length-this.maxLines);
    const truncatedLines = this.truncatedLines+overflow;
    const prefix = truncatedLines > 0 ? [`[supercodex] transcript truncated ${truncatedLines} earlier lines`] : [];
    return {
      lines: [...prefix, ...lines.slice(overflow)],
      messages: projection.messages,
      totalLines: lines.length + this.truncatedLines,
      truncatedLines,
      sources: [...this.sources],
    };
  }

  reset(): void {
    this.cursors.clear();
    this.assistantEntries=new WeakSet();
    this.sources.splice(0, this.sources.length);
    this.entries.splice(0, this.entries.length);
    this.projection.reset();
    this.nativeCallRoles.clear();
    this.currentLineOpen = false;
    this.truncatedLines = 0;
  }

  appendLocal(message: string): void {
    this.projection.appendLocal(message);
    this.closeOpenLine();
    this.appendText(`${message}\n`, { inline: false });
  }

  appendUser(message: string): void {
    this.projection.appendUser(message);
    this.closeOpenLine();
    this.appendText(`[operator] ${message}\n`, { inline: false });
  }

  /** Render saved thread items without resuming the thread or starting a turn. */
  loadThreadHistory(thread:JsonObject):void{
    if(typeof thread.id!=="string"||!Array.isArray(thread.turns))throw Error("Codex did not return thread history.");
    this.reset();
    for(const turn of thread.turns){
      if(!isPlainObject(turn)||!Array.isArray(turn.items))continue;
      for(const item of turn.items){
        if(!isPlainObject(item))continue;
        this.appendEventLine(JSON.stringify({method:"item/completed",params:{threadId:thread.id,turnId:turn.id,item}}));
        if(item.type==="userMessage"){
          const text=nativeContentText(item.content);
          if(text)this.appendText("[user] "+text+"\n",{inline:false});
        }
      }
      if(turn.status==="failed"||turn.status==="interrupted")this.appendEventLine(JSON.stringify({method:"turn/completed",params:{threadId:thread.id,turn}}));
    }
  }

  sync(paths: TuiTranscriptPaths): Promise<boolean> {
    const job=this.syncQueue.then(()=>this.syncPaths(paths));
    this.syncQueue=job.catch(()=>{});
    return job;
  }

  private async syncPaths(paths:TuiTranscriptPaths):Promise<boolean>{
    let changed = false;
    // A live event log is the authoritative incremental source. Native
    // session JSONL is a history fallback, not a second live event stream.
    if (paths.eventLogPath) {
      changed = (await this.pollPath(paths.eventLogPath, "event")) || changed;
    }
    if (paths.nativeSessionPath&&(!paths.eventLogPath||!this.cursors.has(paths.eventLogPath))) {
      changed = (await this.pollPath(paths.nativeSessionPath, "native")) || changed;
    }
    if (paths.stderrPath) {
      changed = (await this.pollPath(paths.stderrPath, "stderr")) || changed;
    }
    return changed;
  }

  private async pollPath(path: string, kind: "event" | "native" | "stderr"): Promise<boolean> {
    const handle = await open(path,"r").catch(error=>{
      if((error as NodeJS.ErrnoException).code==="ENOENT")return null;
      throw error;
    });
    if(!handle)return false;
    try{
      // Stat and read the same open file. A path may be replaced between polls.
      const {size,dev,ino}=await handle.stat();
      let cursor=this.cursors.get(path);
      if(!cursor||cursor.dev!==dev||cursor.ino!==ino||size<cursor.offset){
        cursor={offset:0,dev,ino,decoder:new StringDecoder("utf8"),fragment:""};
        this.cursors.set(path,cursor);
      }
      this.addSource(path);
      if(size<=cursor.offset)return false;
      const buffer=Buffer.alloc(Math.min(64*1024,size-cursor.offset));
      let changed=false;
      while(cursor.offset<size){
        const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,size-cursor.offset),cursor.offset);
        if(bytesRead===0)break;
        // Advance by bytes actually returned, never by the earlier stat size.
        cursor.offset+=bytesRead;
        changed=true;
        const text=cursor.decoder.write(buffer.subarray(0,bytesRead));
        this.consumeLogText(path,cursor,text,kind);
      }
      return changed;
    }finally{
      await handle.close();
    }
  }

  private consumeLogText(path:string,cursor:LogCursor,text:string,kind:"event"|"native"|"stderr"):void{
    const lines=(cursor.fragment+text).split("\n");
    cursor.fragment=lines.pop()??"";
    for(const raw of lines){
      const line=raw.endsWith("\r")?raw.slice(0,-1):raw;
      if(kind==="event")this.appendEventLine(line,path);
      else if(kind==="native")this.appendNativeSessionLine(path,line);
      else if(line&&!shouldSuppressCodexStderr(line)){
        this.projection.appendStderr(line);
        this.appendText(`[codex app-server] ${line}\n`,{inline:false});
      }
    }
  }

  private appendNativeSessionLine(source:string,line: string): void {
    if (!line.trim()) {
      return;
    }
    let event: JsonObject;
    try {
      event = JSON.parse(line) as JsonObject;
    } catch {
      this.projection.appendStderr(line);
      this.appendText(`[codex session] ${line}\n`, { inline: false });
      return;
    }

    if (event.type !== "response_item" || !isPlainObject(event.payload)) {
      return;
    }

    const item = event.payload;
    const itemType = typeof item.type === "string" ? item.type : "";
    if (itemType === "message") {
      this.appendNativeMessageItem(source,item);
      return;
    }
    if (itemType === "function_call") {
      this.appendNativeFunctionCall(source,item);
      return;
    }
    if (itemType === "function_call_output") {
      this.appendNativeFunctionOutput(source,item);
      return;
    }
    if (itemType === "reasoning") {
      const text = nativeContentText(item.summary) || nativeContentText(item.content);
      if (text) {
        this.appendNativeProjection({
          id: firstString(item.id),
          source,
          role: "reasoning",
          title: "reasoning",
          partType: "reasoning",
          text,
          metadata: item,
        });
      }
    }
  }

  private appendNativeMessageItem(source:string,item: JsonObject): void {
    const role = nativeMessageRole(item.role);
    if (!role) {
      return;
    }
    const text = nativeContentText(item.content);
    if (!text) {
      return;
    }
    const phase = typeof item.phase === "string" ? item.phase : "";
    this.appendNativeProjection({
      id: firstString(item.id),
      source,
      role,
      title: nativeMessageTitle(role, phase),
      partType: "text",
      text,
      metadata: item,
    });
  }

  private appendNativeFunctionCall(source:string,item: JsonObject): void {
    const name = firstString(item.name) ?? "tool";
    const callId = firstString(item.call_id, item.id);
    const args = parseNativeArguments(item.arguments);
    const isShell = /(^|[._-])shell_command$/.test(name) || name === "functions.shell_command";
    const command = isPlainObject(args) ? firstString(args.command) : null;
    const text = command ?? `${name} ${nativeContentText(args) || compactNativeValue(item.arguments)}`.trim();
    const role = isShell ? "command" : "tool";
    if (callId) {
      this.nativeCallRoles.set(JSON.stringify([source,callId]), role);
    }
    this.appendNativeProjection({
      id: callId,
      source,
      role,
      title: isShell ? "command" : name,
      partType: isShell ? "command" : "tool",
      text,
      metadata: item,
    });
  }

  private appendNativeFunctionOutput(source:string,item: JsonObject): void {
    const callId = firstString(item.call_id, item.id);
    const text = nativeContentText(item.output) || nativeContentText(item.content);
    if (!text) {
      return;
    }
    const role = callId ? this.nativeCallRoles.get(JSON.stringify([source,callId])) ?? "tool" : "tool";
    const visibleText = role === "command" || role === "tool" ? compactNativeToolOutput(text) : text;
    this.appendNativeProjection({
      id: callId,
      source,
      role,
      title: "tool output",
      partType: role === "command" ? "command-output" : "tool",
      text: visibleText,
      metadata: item,
    });
  }

  private appendNativeProjection(input: {
    id?: string | null;
    source?: string;
    role: TuiMessageRole;
    title: string;
    partType: TuiMessagePartType;
    text: string;
    status?: string;
    metadata?: JsonObject;
  }): void {
    const message=this.projection.appendExternalPart(input);
    if(input.role==="assistant"&&message){
      this.appendAssistantEntry(message);
      return;
    }
    this.closeOpenLine();
    for (const line of splitTextLines(input.text)) {
      this.appendText(`${nativeTranscriptPrefix(input.role)}${line ? ` ${line}` : ""}\n`, { inline: false });
    }
  }

  private appendEventLine(line: string,source?:string): void {
    if (!line.trim()) {
      return;
    }
    let message: JsonObject;
    try {
      message = JSON.parse(line) as JsonObject;
    } catch {
      this.projection.appendStderr(line);
      this.appendText(`[codex app-server] ${line}\n`, { inline: false });
      return;
    }

    const assistant=this.projection.consumeEvent(message,source);
    if(assistant)this.appendAssistantEntry(assistant);
    const method = typeof message.method === "string" ? message.method : "";
    if (isBulkOutputMethod(method)||method==="item/agentMessage/delta") {
      return;
    }

    const summary = summarizeAppServerNotification(message);
    if (summary) {
      this.appendText(summary.text, { inline: Boolean(summary.inline) });
    }
  }

  // Both live deltas and the final snapshot refer to one mutable item. The
  // compact view anchors it once and renders its current text at snapshot.
  private appendAssistantEntry(message:TuiMessage):void{
    if(this.assistantEntries.has(message))return;
    this.assistantEntries.add(message);
    this.closeOpenLine();
    this.pushEntry(message);
  }

  private appendText(text: string, options: { inline: boolean }): void {
    const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (!options.inline) {
      this.closeOpenLine();
    }
    const parts = normalized.split("\n");
    for (const [index, part] of parts.entries()) {
      if (part) {
        this.appendFragment(part);
      }
      if (index < parts.length - 1) {
        if (!part && !this.currentLineOpen) {
          this.pushLine("");
        }
        this.currentLineOpen = false;
      }
    }
    if (!options.inline || normalized.endsWith("\n")) {
      this.currentLineOpen = false;
    }
  }

  private appendFragment(fragment: string): void {
    const last=this.entries.at(-1);
    if (this.currentLineOpen && typeof last==="string") {
      this.entries[this.entries.length - 1] = last+fragment;
      return;
    }
    this.pushLine(fragment);
    this.currentLineOpen = true;
  }

  private closeOpenLine(): void {
    this.currentLineOpen = false;
  }

  private pushLine(line: string): void {
    this.pushEntry(line);
  }

  private pushEntry(entry:TranscriptEntry):void{
    this.entries.push(entry);
    if(this.entries.length>this.maxLines){
      const removed=this.entries.splice(0,this.entries.length-this.maxLines);
      this.truncatedLines+=removed.reduce((sum,value)=>sum+entryLines(value).length,0);
    }
  }

  private addSource(path: string): void {
    if (!this.sources.includes(path)) {
      this.sources.push(path);
    }
  }
}

function nativeMessageRole(value: unknown): TuiMessageRole | null {
  if (value === "user" || value === "assistant") {
    return value;
  }
  return null;
}

function nativeMessageTitle(role: TuiMessageRole, phase: string): string {
  if (role === "assistant" && phase) {
    return phase === "final" ? "assistant final" : `assistant ${phase}`;
  }
  return role;
}

function nativeTranscriptPrefix(role: TuiMessageRole): string {
  switch (role) {
    case "user":
      return "[user]";
    case "assistant":
      return "[assistant]";
    case "reasoning":
      return "[reasoning]";
    case "command":
      return "[codex command]";
    case "error":
      return "[codex error]";
    case "tool":
      return "[codex tool]";
    default:
      return "[codex]";
  }
}

function nativeContentText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(nativeContentText).filter(Boolean).join("\n");
  }
  if (!isPlainObject(value)) {
    return "";
  }

  if (typeof value.text === "string") {
    return value.text;
  }
  if (typeof value.output === "string") {
    return value.output;
  }
  if (typeof value.summary === "string") {
    return value.summary;
  }
  if (Array.isArray(value.text_elements)) {
    return value.text_elements.filter((entry): entry is string => typeof entry === "string").join("");
  }
  if (value.content !== undefined) {
    return nativeContentText(value.content);
  }
  if (value.summary !== undefined) {
    return nativeContentText(value.summary);
  }
  return "";
}

function parseNativeArguments(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function compactNativeValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  try {
    const text = JSON.stringify(value);
    if (typeof text !== "string") {
      return String(value);
    }
    return text.length > 1000 ? `${text.slice(0, 997)}...` : text;
  } catch {
    return String(value);
  }
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }
  return null;
}

function splitTextLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return lines.length > 0 ? lines : [""];
}

function compactNativeToolOutput(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = splitTextLines(normalized);
  if (normalized.length <= 800 && lines.length <= 8) {
    return text;
  }
  return `[output hidden: ${lines.length} line${lines.length === 1 ? "" : "s"}, ${normalized.length} chars; see Codex session log for full text]`;
}

function defaultMaxTranscriptLines(): number {
  const raw = process.env.SUPERCODEX_TUI_TRANSCRIPT_MAX_LINES;
  const parsed = raw ? Number(raw) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 20_000;
}

function entryLines(entry:TranscriptEntry):string[]{
  if(typeof entry==="string")return [entry];
  const text=entry.parts.filter(part=>part.type==="text").map(part=>part.text).join("");
  return text?splitTextLines(text).map(line=>line?"[assistant] "+line:""):[];
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
