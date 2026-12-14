import { join } from "node:path";
import { readJson, writeJsonAtomic } from "./fs-utils.js";
import { supercodexDataRoot } from "./settings.js";
import type { JsonObject } from "./types.js";

export interface NativeModel {
  id: string;
  model: string;
  displayName: string;
  description: string;
  defaultReasoningEffort: string | null;
  efforts: Array<{id:string;description:string}>;
  isDefault: boolean;
}
const object = (value:unknown): value is JsonObject => typeof value==="object" && value!==null && !Array.isArray(value);

/** Bound and validate server/cache data before it reaches UI or persistent storage. */
export function normalizeNativeModels(value:unknown):NativeModel[]{
  if(!Array.isArray(value))return [];
  const models=new Map<string,NativeModel>();
  const id=(value:unknown)=>typeof value==="string"&&value.length>0&&value.length<=256&&!/[\x00-\x1f\x7f\s]/.test(value)?value:null;
  const text=(value:unknown,fallback="")=>typeof value==="string"?value.replace(/[\x00-\x1f\x7f]/g," ").slice(0,2048):fallback;
  for(const entry of value.slice(0,512)){
    if(!object(entry))continue;
    const model=id(entry.model),key=id(entry.id);
    if(!model||!key)continue;
    const efforts=new Map<string,{id:string;description:string}>();
    if(Array.isArray(entry.efforts))for(const effort of entry.efforts.slice(0,64)){
      if(!object(effort))continue;
      const name=id(effort.id);
      if(name&&/^[a-z][a-z0-9_-]{0,63}$/.test(name))efforts.set(name,{id:name,description:text(effort.description)});
    }
    const preferred=id(entry.defaultReasoningEffort);
    models.set(model,{id:key,model,displayName:text(entry.displayName,model)||model,description:text(entry.description),
      efforts:[...efforts.values()],defaultReasoningEffort:preferred&&/^[a-z][a-z0-9_-]{0,63}$/.test(preferred)?preferred:null,isDefault:entry.isDefault===true});
  }
  return [...models.values()];
}

export function decodeModels(response:JsonObject): NativeModel[] {
  return normalizeNativeModels((Array.isArray(response.data)?response.data:[]).filter(object).flatMap(value=>{
    if(typeof value.id!=="string" || typeof value.model!=="string" || value.hidden===true) return [];
    const efforts=(Array.isArray(value.supportedReasoningEfforts)?value.supportedReasoningEfforts:[]).filter(object).flatMap(e=>
      typeof e.reasoningEffort==="string"?[{id:e.reasoningEffort,description:typeof e.description==="string"?e.description:""}]:[]);
    return [{id:value.id,model:value.model,displayName:typeof value.displayName==="string"?value.displayName:value.model,description:typeof value.description==="string"?value.description:"",defaultReasoningEffort:typeof value.defaultReasoningEffort==="string"?value.defaultReasoningEffort:null,efforts,isDefault:value.isDefault===true}];
  }));
}
export async function loadNativeModels(client:{request(method:string,params?:unknown,timeoutMs?:number):Promise<JsonObject>}):Promise<NativeModel[]> {
  const models=new Map<string,NativeModel>();
  const cursors=new Set<string>();
  let cursor:string|undefined;
  for(let i=0;i<20;i++){
    const page=await client.request("model/list",{includeHidden:false,...(cursor?{cursor}:{})},10_000);
    for(const model of decodeModels(page)) models.set(model.id,model);
    if(typeof page.nextCursor!=="string" || !page.nextCursor || cursors.has(page.nextCursor))break;
    cursor=page.nextCursor;cursors.add(cursor);
  }
  return normalizeNativeModels([...models.values()]);
}
function path(project:string,runId?:string|null){return join(supercodexDataRoot(project,runId),"native-models.json");}
export interface NativeModelRecord {scope:string;fetchedAt:number;models:NativeModel[]}
export async function readNativeModelRecord(project:string,runId?:string|null):Promise<NativeModelRecord|null>{
  const value=await readJson<unknown>(path(project,runId),null);
  if(!object(value)||typeof value.scope!=="string"||typeof value.fetchedAt!=="number"||!Number.isFinite(value.fetchedAt))return null;
  const models=normalizeNativeModels(value.models);
  return {scope:value.scope,fetchedAt:value.fetchedAt,models};
}
export async function readNativeModels(project:string,runId?:string|null):Promise<NativeModel[]>{
  const value=await readJson<unknown>(path(project,runId),null);
  return normalizeNativeModels(object(value)?value.models:value);
}
export async function saveNativeModels(project:string,runId:string|null|undefined,models:NativeModel[],scope?:string):Promise<void>{
  await writeJsonAtomic(path(project,runId),scope?{scope,fetchedAt:Date.now(),models:normalizeNativeModels(models)}:normalizeNativeModels(models));
}
export function findNativeModel(models:NativeModel[],selected?:string|null):NativeModel|undefined {
  return models.find(m=>m.id===selected||m.model===selected) ?? (selected?undefined:models.find(m=>m.isDefault)??models[0]);
}
