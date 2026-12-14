import { tr, type TuiLocale } from "../tui-i18n.js";
import { displayCellWidth, padRightCells, wrapLinesByCellWidth } from "../display-width.js";

export type RichTone = "plain" | "strong" | "emphasis" | "code" | "link" | "keyword" | "string" | "number" | "comment" | "muted";
export interface RichRun {text:string;tone:RichTone}
export interface RichRow {text:string;runs:RichRun[];kind:"text"|"heading"|"list"|"quote"|"rule"|"code"|"fence"|"table"|"tableHead";number?:number}

// Do not let embedded terminal escape sequences affect the renderer.
export function cleanContent(value:string):string {
  return value.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,"").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,"").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,"").replace(/\t/g,"  ");
}
const token=(text:string,tone:RichTone="plain"):RichRun=>({text,tone});
export function inlineRuns(source:string):RichRun[] {
  const text=cleanContent(source);
  const result:RichRun[]=[];
  // Explicit link targets remain visible; no implicit URL execution.
  const pattern=/\\([\\*_~\x60[\]])|(\x60+)([^\x60]+?)\2|\*\*([^*\n]+)\*\*|__([^_\n]+)__|(?<!\w)\*([^*\n]+)\*(?!\*)|(?<!\w)_([^_\n]+)_(?!\w)|\[([^\]\n]+)\]\(([^)\s]+)\)/g;
  let offset=0;
  for(const m of text.matchAll(pattern)){
    const index=m.index??0;
    if(index>offset)result.push(token(text.slice(offset,index)));
    if(m[1])result.push(token(m[1]));
    else if(m[3])result.push(token(m[3],"code"));
    else if(m[4]||m[5])result.push(token((m[4]??m[5])!,"strong"));
    else if(m[6]||m[7])result.push(token((m[6]??m[7])!,"emphasis"));
    else if(m[8]&&m[9])result.push(token(m[8],"link"),token(" ("+m[9]+")","muted"));
    else result.push(token(m[0]));
    offset=index+m[0].length;
  }
  if(offset<text.length)result.push(token(text.slice(offset)));
  return result;
}

// Conservative lexical coloring, not a language parser. Unknown languages stay literal.
export function codeRuns(source:string,language:string):RichRun[]{
  const text=cleanContent(source);
  const lang=language.toLowerCase();
  const known=/^(?:ts|tsx|typescript|js|jsx|javascript|json|cpp|c\+\+|c|cs|csharp|rust|rs|go|python|py|gdscript|gd|sh|bash|powershell|ps1|sql|java|toml|yaml|yml)$/;
  if(!known.test(lang))return [token(text)];
  const pattern=/(?:\/\/|#).*?$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?)\b|\b(?:const|let|var|function|class|struct|enum|interface|type|return|import|export|from|async|await|if|else|for|while|switch|case|break|continue|new|throw|try|catch|finally|public|private|protected|static|void|int|float|double|bool|true|false|null|undefined|def|self|lambda|None|True|False|fn|mut|impl|use|pub|func|package|extends|signal|func|select|SELECT|where|WHERE|FROM|as|in)\b/g;
  const result:RichRun[]=[];let offset=0;
  for(const m of text.matchAll(pattern)){
    const index=m.index??0;
    if(index>offset)result.push(token(text.slice(offset,index)));
    const t=m[0];
    result.push(token(t,/^(?:\/\/|#)/.test(t)?"comment":/^["']/.test(t)?"string":/^\d/.test(t)?"number":"keyword"));
    offset=index+t.length;
  }
  if(offset<text.length)result.push(token(text.slice(offset)));
  return result;
}

// Wrap the combined text first so styling cannot cause token splitting or width drift.
export function wrapRuns(runs:RichRun[],width:number):RichRun[][]{
  const text=runs.map(r=>r.text).join("");
  const lines=wrapLinesByCellWidth([text],Math.max(2,Math.floor(width)));
  let runIndex=0,runOffset=0;
  return lines.map(line=>{
    let remaining=line.length;const out:RichRun[]=[];
    while(remaining>0&&runIndex<runs.length){
      const run=runs[runIndex]!;
      const take=Math.min(remaining,run.text.length-runOffset);
      if(take>0){out.push(token(run.text.slice(runOffset,runOffset+take),run.tone));remaining-=take;}
      runOffset+=take;
      if(runOffset>=run.text.length){runIndex++;runOffset=0;}
    }
    return out;
  });
}
function splitCells(line:string):string[]{
  return line.trim().replace(/^\|/,"").replace(/\|$/,"").split(/(?<!\\)\|/).map(s=>s.trim().replace(/\\\|/g,"|"));
}
function isDivider(line:string):boolean{
  return line.includes("|")&&splitCells(line).every(s=>/^:?-{3,}:?$/.test(s));
}

export function richMarkdownRows(source:string,width:number,locale:TuiLocale="en"):RichRow[]{
  const w=Math.max(2,Math.floor(width));
  const rows:RichRow[]=[];
  const lines=cleanContent(source.replace(/\r\n?/g,"\n")).split("\n");
  let fence:{char:string;length:number;language:string;line:number}|null=null;
  const emit=(kind:RichRow["kind"],runs:RichRun[],number?:number)=>{
    const gutter=kind==="code"&&w>=16?6:0;
    for(const [i,line] of wrapRuns(runs,w-gutter).entries()){
      const text=line.map(r=>r.text).join("");
      rows.push({kind,text,runs:line,number:i===0?number:undefined});
    }
  };
  for(let i=0;i<lines.length;i++){
    const line=lines[i]!;
    const marker=/^\s{0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if(fence){
      if(marker&&marker[1]![0]===fence.char&&marker[1]!.length>=fence.length&&!marker[2]!.trim()){
        emit("fence",[token("  "+tr(locale,"end code"),"muted")]);fence=null;
      }else{
        fence.line++;
        emit("code",codeRuns(line,fence.language),fence.line);
      }
      continue;
    }
    if(marker){
      fence={char:marker[1]![0]!,length:marker[1]!.length,language:marker[2]!.trim().split(/\s+/)[0]??"",line:0};
      emit("fence",[token("  "+(fence.language||tr(locale,"code")),"strong"),token("  ·  "+tr(locale,"SOURCE"),"muted")]);continue;
    }
    if(line.includes("|")&&i+1<lines.length&&isDivider(lines[i+1]!)){
      const cells=[splitCells(line)];let end=i+2;
      while(end<lines.length&&lines[end]!.includes("|")&&lines[end]!.trim())cells.push(splitCells(lines[end++]!));
      const n=cells[0]!.length;
      const available=w-3*(n-1);
      if(n>0&&available>=8*n&&cells.every(row=>row.length===n)){
        const clean=cells.map(row=>row.map(cell=>inlineRuns(cell).map(r=>r.text).join("")));
        const widths=Array.from({length:n},(_,c)=>Math.min(available,clean.reduce((max,row)=>Math.max(max,displayCellWidth(row[c]??"")),8)));
        // Balanced shrink: reduce the largest column first, preserving a readable minimum.
        while(widths.reduce((a,b)=>a+b,0)>available){
          const largest=widths.indexOf(Math.max(...widths));widths[largest]=widths[largest]!-1;
        }
        clean.forEach((row,r)=>{
          const wrapped=row.map((cell,c)=>wrapLinesByCellWidth([cell],widths[c]!));
          const count=Math.max(...wrapped.map(lines=>lines.length));
          for(let k=0;k<count;k++){
            const text=wrapped.map((part,c)=>padRightCells(part[k]??"",widths[c]!)).join(" | ");
            emit(r===0?"tableHead":"table",[token(text,r===0?"strong":"plain")]);
          }
          if(r===0)emit("table",[token(widths.map(c=>"-".repeat(c)).join("-+-"),"muted")]);
        });
      }else if(n>0&&cells.every(row=>row.length===n)&&w>=16){
        // Vertical key/value cards for very narrow terminals.
        for(const row of cells.slice(1)){
          row.forEach((cell,c)=>emit("table",[token(cells[0]![c]+": ","strong"),...inlineRuns(cell)]));
          emit("table",[token("-".repeat(Math.min(w,16)),"muted")]);
        }
        if(cells.length===1)emit("table",inlineRuns(line));
      }else for(let j=i;j<end;j++)emit("table",[token(lines[j]!)]);
      i=end-1;continue;
    }
    const heading=/^\s{0,3}#{1,6}\s+(.*?)\s*#*$/.exec(line);
    if(heading){emit("heading",inlineRuns(heading[1]!));continue;}
    if(/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)){emit("rule",[token("-".repeat(Math.min(w,32)),"muted")]);continue;}
    if(/^\s{0,3}>/.test(line)){emit("quote",inlineRuns(line));continue;}
    if(/^\s*(?:[-+*]|\d+[.)])\s+/.test(line)){emit("list",inlineRuns(line.replace(/^(\s*)[-+*]\s+/,"$1• ")));continue;}
    emit("text",inlineRuns(line));
  }
  return rows;
}
