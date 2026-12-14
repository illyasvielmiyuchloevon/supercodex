/** Local preference selection; no transport or inference side effects. */
import {findNativeModel,type NativeModel} from "./native-models.js";
import {parseReasoningEffort,persistentEffortPatch,type SupervisorRuntimeSettings,type SupervisorSettingsPatch} from "./settings.js";
import type {CatalogView} from "./model-catalog.js";
type Source=CatalogView["source"];
export interface PreferencePlan {patch:SupervisorSettingsPatch;unverified:boolean;adjustedEffort?:boolean}
export function modelPreference(raw:string,models:NativeModel[],source:Source,effort:string|null):PreferencePlan{
  const id=raw.trim();
  if(id==="--default")return {patch:{model:null},unverified:false};
  if(!id||id.length>256||/[\x00-\x1f\x7f\s]/.test(id))throw Error("Invalid model ID.");
  const model=findNativeModel(models,id);
  const incompatible=Boolean(model&&effort&&model.efforts.length&&!model.efforts.some(e=>e.id===effort));
  // Prefer a known compatible default when changing models, never invent effort IDs.
  const fallback=model?.defaultReasoningEffort??null;
  const adjusted=incompatible?(model?.efforts.some(e=>e.id===fallback)?fallback:null):undefined;
  return {patch:{model:model?.model??id,...(incompatible?{reasoningEffort:adjusted??null,nonPersistentEffort:null}:{})},
    unverified:source!=="native"||!model,adjustedEffort:incompatible};
}
export function effortPreference(raw:string,model:NativeModel|undefined,source:Source,settings:SupervisorRuntimeSettings,inherited:string|null):PreferencePlan{
  if(raw.trim()==="--default")return {patch:{reasoningEffort:null,nonPersistentEffort:null},unverified:false};
  const effort=parseReasoningEffort(raw);
  const supported=Boolean(model?.efforts.some(e=>e.id===effort));
  if(source==="native"&&model?.efforts.length&&!supported)throw Error("The selected Codex model does not advertise effort "+effort);
  return {patch:effort==="persistent"?persistentEffortPatch(settings,true,inherited):{reasoningEffort:effort,nonPersistentEffort:null},
    unverified:source!=="native"||!supported};
}
