import { join } from "node:path";
import { readJson, writeJsonAtomic } from "./fs-utils.js";
import { supercodexDataRoot } from "./settings.js";
import type { JsonObject } from "./types.js";
const obj=(v:unknown):v is JsonObject=>typeof v==="object"&&v!==null&&!Array.isArray(v);
export interface NativeAgentInfo {id:string;parent:string|null;name:string;role:string|null;model:string|null;effort:string|null;status:string;message?:string}
export interface NativeSessionInfo {threadId:string|null;agents:NativeAgentInfo[];goal?:JsonObject|null;settings?:JsonObject;tokenUsage?:JsonObject;plan?:unknown[]}
export class NativeSessionProjection {
  private root:string|null=null;
  private agents=new Map<string,NativeAgentInfo>();
  private info:Omit<NativeSessionInfo,"agents"|"threadId">={};
  setRoot(threadId:string):void{
    if(this.root!==threadId){this.info={};if(this.root!==null)this.agents.clear();}
    this.root=threadId;
  }
  snapshot():NativeSessionInfo {
    const known=new Set<string>(this.root?[this.root]:[]);
    for(let i=0;i<this.agents.size;i++)for(const a of this.agents.values())if(a.parent&&known.has(a.parent))known.add(a.id);
    return {threadId:this.root,...this.info,agents:[...this.agents.values()].filter(a=>a.id!==this.root&&known.has(a.id)).map(a=>({...a}))};
  }
  private agent(id:string,parent?:string|null):NativeAgentInfo{
    let a=this.agents.get(id);
    if(!a){a={id,parent:parent??null,name:id.slice(0,8),role:null,model:null,effort:null,status:"unknown"};this.agents.set(id,a);}
    if(parent)a.parent=parent;
    return a;
  }
  consume(message:JsonObject):boolean{
    const p=obj(message.params)?message.params:{};
    const threadId=typeof p.threadId==="string"?p.threadId:null;
    if(message.method==="thread/started"&&obj(p.thread)&&typeof p.thread.id==="string"){
      const t=p.thread;
      const a=this.agent(String(t.id),typeof t.parentThreadId==="string"?t.parentThreadId:null);
      a.name=String(t.agentNickname??t.name??a.name);
      a.role=typeof t.agentRole==="string"?t.agentRole:a.role;
      a.model=typeof t.model==="string"?t.model:a.model;
      a.effort=typeof t.reasoningEffort==="string"?t.reasoningEffort:a.effort;
      a.status=obj(t.status)?String(t.status.type??a.status):a.status;
      return true;
    }
    if(message.method==="thread/status/changed"&&threadId&&obj(p.status)){
      this.agent(threadId).status=String(p.status.type??"unknown");return true;
    }
    if((message.method==="item/started"||message.method==="item/completed")&&obj(p.item)){
      const item=p.item;
      if(item.type==="collabAgentToolCall"){
        const parent=typeof item.senderThreadId==="string"?item.senderThreadId:threadId;
        const states=obj(item.agentsStates)?item.agentsStates:{};
        const ids=new Set([...(Array.isArray(item.receiverThreadIds)?item.receiverThreadIds:[]),...Object.keys(states)]);
        for(const id of ids){
          if(typeof id!=="string")continue;
          const a=this.agent(id,parent);
          const s=states[id];
          if(obj(s)){a.status=String(s.status??a.status);if(typeof s.message==="string")a.message=s.message;}
          if(typeof item.model==="string")a.model=item.model;
          if(typeof item.reasoningEffort==="string")a.effort=item.reasoningEffort;
        }return true;
      }
      if(item.type==="subAgentActivity"&&typeof item.agentThreadId==="string"){
        const a=this.agent(item.agentThreadId,threadId);
        a.name=String(item.agentPath??a.name);a.status=String(item.kind??a.status);
        if(typeof item.model==="string")a.model=item.model;
        if(typeof item.reasoningEffort==="string")a.effort=item.reasoningEffort;
        return true;
      }
    }
    if(!this.root||threadId!==this.root)return false;
    if(message.method==="thread/goal/updated"&&obj(p.goal)){this.info.goal=p.goal;return true;}
    if(message.method==="thread/goal/cleared"){this.info.goal=null;return true;}
    if(message.method==="thread/settings/updated"&&obj(p.threadSettings)){this.info.settings=p.threadSettings;return true;}
    if(message.method==="thread/tokenUsage/updated"&&obj(p.tokenUsage)){this.info.tokenUsage=p.tokenUsage;return true;}
    if(message.method==="turn/plan/updated"&&Array.isArray(p.plan)){this.info.plan=p.plan;return true;}
    return false;
  }
}
const path=(project:string,runId?:string|null)=>join(supercodexDataRoot(project,runId),"native-session-info.json");
/** A local projection is usable only for the native thread that produced it. */
export async function readNativeSessionInfo(project:string,runId:string|null|undefined,threadId:unknown):Promise<NativeSessionInfo>{
  const data=await readJson<NativeSessionInfo|null>(path(project,runId),null);
  if(typeof threadId!=="string"||!threadId||!data||data.threadId!==threadId)return {threadId:null,agents:[]};
  return {
    threadId,
    agents:Array.isArray(data.agents)?data.agents.filter(agent=>obj(agent)&&typeof agent.id==="string"&&typeof agent.name==="string"&&typeof agent.status==="string"):[],
    ...(obj(data.goal)||data.goal===null?{goal:data.goal}:{}),
    ...(obj(data.settings)?{settings:data.settings}:{}),
    ...(obj(data.tokenUsage)?{tokenUsage:data.tokenUsage}:{}),
    ...(Array.isArray(data.plan)?{plan:data.plan.filter(obj)}:{}),
  };
}
export async function saveNativeSessionInfo(project:string,runId:string|null|undefined,info:NativeSessionInfo):Promise<void>{await writeJsonAtomic(path(project,runId),info);}
