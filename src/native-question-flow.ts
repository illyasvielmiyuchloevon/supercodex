import type { InteractionRecord } from "./interactions.js";
import type { JsonObject } from "./types.js";
import { tr, type TuiLocale } from "./tui-i18n.js";
export interface QuestionDraft {answers:Record<string,string[]>;freeform?:boolean}

/** Keep partial answers only while their native request is pending. */
export function retainQuestionDrafts(drafts:Record<string,QuestionDraft>,pending:InteractionRecord[]):Record<string,QuestionDraft>{
  const live=new Set(pending.filter(record=>record.method==="item/tool/requestUserInput").map(record=>record.id));
  const entries=Object.entries(drafts);
  const retained=entries.filter(([id])=>live.has(id));
  return retained.length===entries.length?drafts:Object.fromEntries(retained);
}
export interface NativeQuestion {id:string;text:string;header:string;allowOther:boolean;secret:boolean;options:Array<{label:string;description:string}>}
const object=(v:unknown):v is JsonObject=>!!v&&typeof v==="object"&&!Array.isArray(v);
export function nativeQuestions(record:InteractionRecord):NativeQuestion[]{
  return (Array.isArray(record.params.questions)?record.params.questions:[]).filter(object).flatMap(q=>{
    if(typeof q.id!=="string")return [];
    return [{id:q.id,text:String(q.question??q.header??q.id),header:String(q.header??""),allowOther:q.isOther===true,secret:q.isSecret===true,
      options:(Array.isArray(q.options)?q.options:[]).filter(object).flatMap(o=>typeof o.label==="string"?[{label:o.label,description:String(o.description??"")}]:[])}];
  });
}
export function questionStep(record:InteractionRecord,draft:QuestionDraft){
  const all=nativeQuestions(record);
  const index=all.findIndex(q=>!Object.hasOwn(draft.answers,q.id));
  const question=index<0?undefined:all[index];
  return {all,index,question};
}
export function questionView(record:InteractionRecord,draft:QuestionDraft,locale:TuiLocale="en"):InteractionRecord{
  const {all,index,question:q}=questionStep(record,draft);
  if(!q)return {...record,choices:[]};
  const choices=draft.freeform||q.secret?[]:q.options.map((o,i)=>({id:"option-"+i,label:o.label,description:o.description,response:{}}));
  if(choices.length&&q.allowOther)choices.push({id:"other",label:tr(locale,"Other — type an answer"),description:tr(locale,"Enter a free-form answer"),response:{}});
  return {...record,id:record.id+":"+q.id,title:tr(locale,"Codex question")+" "+(index+1)+"/"+all.length+(q.header?" · "+q.header:""),summary:q.text,choices};
}
export function advanceQuestion(record:InteractionRecord,draft:QuestionDraft,value:string,selected=false):QuestionDraft{
  const {question:q}=questionStep(record,draft);
  if(!q)throw Error("This question request is already answered.");
  if(q.secret)throw Error("Secret-input requests require the official Codex client; this frontend cannot safely mask and persist them.");
  if(selected&&value==="other"&&q.allowOther)return {...draft,freeform:true};
  let answer=value.trim();
  if(selected){
    const index=Number(value.replace(/^option-/,""));
    const option=q.options[index];
    if(!option)throw Error("Invalid native question option.");
    answer=option.label;
  }else if(!draft.freeform&&/^\d+$/.test(answer)&&q.options[Number(answer)-1]){
    answer=q.options[Number(answer)-1]!.label;
  }
  if(!answer)throw Error("Answer must not be empty.");
  if(q.options.length&&!q.allowOther&&!q.options.some(o=>o.label===answer))throw Error("Choose a displayed option.");
  return {answers:{...draft.answers,[q.id]:[answer]},freeform:false};
}
