/** Model and effort choices follow model/list, not an independent entitlement policy. */
import {findNativeModel,type NativeModel} from "./native-models.js";
import {parseReasoningEffort,persistentEffortPatch,type SupervisorRuntimeSettings,type SupervisorSettingsPatch} from "./settings.js";
export interface PreferencePlan {patch:SupervisorSettingsPatch;adjustedEffort?:boolean}
export function preferredEffort(model:NativeModel|undefined,effort?:string|null):string|null{
  if(!model)return effort??null;
  if(effort&&model.efforts.some(e=>e.id===effort))return effort;
  return model.efforts.find(e=>e.id===model.defaultReasoningEffort)?.id??model.efforts[0]?.id??null;
}
export function modelPreference(raw:string,models:NativeModel[],effort:string|null):PreferencePlan{
  const id=raw.trim();
  if(id==="--default")return {patch:{model:null,reasoningEffort:null,nonPersistentEffort:null}};
  if(!id||id.length>256||/[\x00-\x1f\x7f\s]/.test(id))throw Error("Invalid model ID.");
  const model=findNativeModel(models,id);
  const next=preferredEffort(model,effort);
  return {patch:{model:model?.model??id,...(model?{reasoningEffort:next,...(next!==effort?{nonPersistentEffort:null}:{})}:{})},adjustedEffort:Boolean(model&&next!==effort)};
}
export function effortPreference(raw:string,model:NativeModel|undefined,settings:SupervisorRuntimeSettings,inherited:string|null):PreferencePlan{
  if(raw.trim()==="--default")return {patch:{reasoningEffort:null,nonPersistentEffort:null}};
  const effort=parseReasoningEffort(raw);
  if(model&&!model.efforts.some(e=>e.id===effort))throw Error("The selected Codex model does not support effort "+effort);
  return {patch:effort==="persistent"?persistentEffortPatch(settings,true,inherited):{reasoningEffort:effort,nonPersistentEffort:null}};
}
