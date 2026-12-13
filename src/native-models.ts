import { join } from "node:path";
import { readJson, writeJsonAtomic } from "./fs-utils.js";
import { supervisorDataRoot } from "./settings.js";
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

export function decodeModels(response:JsonObject): NativeModel[] {
  return (Array.isArray(response.data)?response.data:[]).filter(object).flatMap(value=>{
    if(typeof value.id!=="string" || typeof value.model!=="string" || value.hidden===true) return [];
    const efforts=(Array.isArray(value.supportedReasoningEfforts)?value.supportedReasoningEfforts:[]).filter(object).flatMap(e=>
      typeof e.reasoningEffort==="string"?[{id:e.reasoningEffort,description:typeof e.description==="string"?e.description:""}]:[]);
    return [{id:value.id,model:value.model,displayName:typeof value.displayName==="string"?value.displayName:value.model,description:typeof value.description==="string"?value.description:"",defaultReasoningEffort:typeof value.defaultReasoningEffort==="string"?value.defaultReasoningEffort:null,efforts,isDefault:value.isDefault===true}];
  });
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
  return [...models.values()];
}
function path(project:string,runId?:string|null){return join(supervisorDataRoot(project,runId),"native-models.json");}
export async function readNativeModels(project:string,runId?:string|null):Promise<NativeModel[]>{return readJson(path(project,runId),[] as NativeModel[]);}
export async function saveNativeModels(project:string,runId:string|null|undefined,models:NativeModel[]):Promise<void>{await writeJsonAtomic(path(project,runId),models);}
export function findNativeModel(models:NativeModel[],selected?:string|null):NativeModel|undefined {
  return models.find(m=>m.id===selected||m.model===selected) ?? (selected?undefined:models.find(m=>m.isDefault));
}
