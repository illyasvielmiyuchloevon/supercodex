import { displayCellWidth, padRightCells, shortenByCellWidth, wrapLinesByCellWidth } from "../display-width.js";
import type { JsonObject } from "../types.js";
import type { RunSessionSummary } from "../run-sessions.js";
import type { TuiMessage } from "./message-projection.js";

export type DiffCell = { kind: "context" | "add" | "delete"; number: number; text: string };
export type DiffRow = { kind: "meta"; text: string } | { kind: "line"; left?: DiffCell; right?: DiffCell };
export function diffMode(width: number): "inline" | "side-by-side" {
  return width >= 88 ? "side-by-side" : "inline";
}

// Interpret unified patches, preserving headers, hunk boundaries and binary notices.
export function parseUnifiedDiff(diff: string): DiffRow[] {
  const result: DiffRow[] = [];
  let oldLine=0,newLine=0,oldRemaining=0,newRemaining=0,inHunk=false;
  let removed:DiffCell[]=[],added:DiffCell[]=[];
  const flush=()=>{
    for(let i=0;i<Math.max(removed.length,added.length);i++)result.push({kind:"line",left:removed[i],right:added[i]});
    removed=[];added=[];
  };
  const lines=diff.replace(/\r\n/g,"\n").split("\n");
  if(lines.at(-1)==="")lines.pop();
  for(const line of lines){
    const hunk=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if(hunk){
      flush();oldLine=Number(hunk[1]);newLine=Number(hunk[3]);
      oldRemaining=Number(hunk[2]??1);newRemaining=Number(hunk[4]??1);
      inHunk=oldRemaining>0||newRemaining>0;
      result.push({kind:"meta",text:line});continue;
    }
    if(line.startsWith("diff --git ")||line.startsWith("Index: ")||line.startsWith("File: ")){inHunk=false;}
    if(inHunk&&line.startsWith("-")&&oldRemaining>0){removed.push({kind:"delete",number:oldLine++,text:line.slice(1)});oldRemaining--;inHunk=oldRemaining>0||newRemaining>0;continue;}
    if(inHunk&&line.startsWith("+")&&newRemaining>0){added.push({kind:"add",number:newLine++,text:line.slice(1)});newRemaining--;inHunk=oldRemaining>0||newRemaining>0;continue;}
    flush();
    if(inHunk&&line.startsWith(" ")&&oldRemaining>0&&newRemaining>0){
      const text=line.slice(1);result.push({kind:"line",left:{kind:"context",number:oldLine++,text},right:{kind:"context",number:newLine++,text}});
      oldRemaining--;newRemaining--;inHunk=oldRemaining>0||newRemaining>0;
    }else{
      result.push({kind:"meta",text:line});
      if(!line.startsWith("\\"))inHunk=false;
    }
  }
  flush();return result;
}

// Inline view keeps patch order: deleted lines first, then inserted lines.
// Side-by-side view instead pairs adjacent deletion/addition blocks.
export function inlineReviewRows(rows:DiffRow[]):DiffRow[]{
  const output:DiffRow[]=[];let old:DiffRow[]=[],next:DiffRow[]=[];
  const flush=()=>{output.push(...old,...next);old=[];next=[];};
  for(const row of rows){
    if(row.kind==="line"&&(row.left?.kind==="delete"||row.right?.kind==="add")){
      if(row.left)old.push({kind:"line",left:row.left});
      if(row.right)next.push({kind:"line",right:row.right});
    }else{flush();output.push(row);}
  }
  flush();return output;
}

export function diffFileLabel(line:string):string|null{
  if(line.startsWith("File: "))return line.slice(6);
  if(line.startsWith("diff --git ")){
    const match=/ b\/(.+)$/.exec(line);
    return match?.[1]??line.slice(11);
  }
  if(line.startsWith("Index: "))return line.slice(7);
  return null;
}
export function diffChangeCounts(rows:DiffRow[]):{added:number;removed:number;files:number}{
  return {added:rows.filter(r=>r.kind==="line"&&r.right?.kind==="add").length,
    removed:rows.filter(r=>r.kind==="line"&&r.left?.kind==="delete").length,
    files:new Set(rows.flatMap(r=>r.kind==="meta"&&diffFileLabel(r.text)?[diffFileLabel(r.text)!]:[])).size};
}

export type MarkdownRow = {kind:"heading"|"text"|"code"|"fence"|"list"|"quote"|"table"|"rule";text:string};
function splitCells(line:string):string[] {
  return line.trim().replace(/^\|/,"").replace(/\|$/,"").split(/(?<!\\)\|/).map(x=>x.trim().replace(/\\\|/g,"|"));
}
function tableDivider(line:string):boolean {
  return line.includes("|") && splitCells(line).every(cell=>/^:?-{3,}:?$/.test(cell));
}
// A conservative line-oriented renderer. Raw transcript remains available (F3).
export function markdownRows(text:string,width:number):MarkdownRow[] {
  const rows:MarkdownRow[] = [];
  const w=Math.max(2,Math.floor(width));
  const lines=text.replace(/\r\n/g,"\n").split("\n");
  let fence:{char:string;length:number}|null=null;
  const push=(kind:MarkdownRow["kind"],value:string)=>{
    for(const line of wrapLinesByCellWidth([value],w)) rows.push({kind,text:line});
  };
  for(let i=0;i<lines.length;i++){
    const line=lines[i]!;
    const marker=/^\s{0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if(fence){
      if(marker && marker[1]![0]===fence.char && marker[1]!.length>=fence.length && !marker[2]!.trim()){
        push("fence","  end code"); fence=null;
      } else push("code",line);
      continue;
    }
    if(marker){
      fence={char:marker[1]![0]!,length:marker[1]!.length};
      push("fence","  code"+(marker[2]!.trim()?" · "+marker[2]!.trim():"")); continue;
    }
    if(line.includes("|") && i+1<lines.length && tableDivider(lines[i+1]!)){
      const cells=[splitCells(line)];
      let end=i+2;
      while(end<lines.length && lines[end]!.includes("|") && lines[end]!.trim()) cells.push(splitCells(lines[end++]!));
      const n=cells[0]!.length;
      const widths=Array.from({length:n},(_,c)=>Math.max(3,...cells.map(row=>displayCellWidth(row[c]??""))));
      if(cells.every(row=>row.length===n) && widths.reduce((a,b)=>a+b,0)+3*(n-1)<=w){
        cells.forEach((row,index)=>{
          push("table",row.map((cell,c)=>padRightCells(cell,widths[c]!)).join(" | "));
          if(index===0)push("table",widths.map(c=>"-".repeat(c)).join("-+-"));
        });
      }else{
        // Narrow or malformed tables use the original lines, never truncate a cell.
        for(let j=i;j<end;j++)push("table",lines[j]!);
      }
      i=end-1; continue;
    }
    const heading=/^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if(heading){push("heading",heading[1]!);continue;}
    if(/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)){push("rule","-".repeat(Math.min(w,24)));continue;}
    if(/^\s{0,3}>/.test(line)){push("quote",line);continue;}
    if(/^\s*(?:[-+*]|\d+[.)])\s+/.test(line)){push("list",line.replace(/^(\s*)[-+*]\s+/,"$1• "));continue;}
    push("text",line);
  }
  return rows;
}

export function nativeDiff(message:TuiMessage):string {
  if(message.role!=="file")return "";
  const meta=message.metadata??{};
  if(typeof meta.diff==="string" && meta.diff)return meta.diff;
  const changes=Array.isArray(meta.changes)?meta.changes:[];
  return changes.flatMap(value=>{
    if(!value || typeof value!=="object" || Array.isArray(value))return [];
    const c=value as JsonObject;
    return typeof c.diff==="string" && c.diff ? ["File: "+String(c.path??"unknown")+"\n"+c.diff] : [];
  }).join("\n");
}

export function observedToolState(message:TuiMessage):"running"|"success"|"failed"|"waiting"|"completed"|"unknown" {
  const status=String(message.metadata?.status??message.status??"").toLowerCase();
  const exit=message.metadata?.exitCode;
  if(typeof exit==="number" && exit!==0)return "failed";
  if(["failed","error","declined","interrupted","cancelled","canceled"].includes(status))return "failed";
  if(["awaitingapproval","pendingapproval","waitingforapproval","waiting"].includes(status.replace(/[_-]/g,"")))return "waiting";
  if(["started","inprogress","running"].includes(status.replace(/[_-]/g,"")))return "running";
  if(exit===0||["success","succeeded"].includes(status))return "success";
  if(status==="completed")return message.role!=="command"&&message.metadata?.status==="completed"?"success":"completed";
  return "unknown";
}

export function filterSavedSessions(sessions:RunSessionSummary[],query:string):RunSessionSummary[] {
  const words=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return sessions.filter(s=>{
    const hay=[s.runId,s.threadId,s.sessionId,s.classification,s.status,s.updatedAt,s.source,s.cwd,s.originator,s.name,s.preview].filter(Boolean).join(" ").toLowerCase();
    return words.every(word=>hay.includes(word));
  });
}

export function activityGlyph(tick:number):string {
  // ASCII glyphs retain a single cell in Windows and CJK terminal fonts.
  return ["|","/","-","\\"][Math.max(0,Math.floor(tick))%4]??"|";
}
export function brief(value:string,width:number):string {
  return shortenByCellWidth(value.replace(/[\r\n\t]+/g," "),width);
}
