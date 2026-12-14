import { tr, translateStatus, type TuiLocale } from "../tui-i18n.js";
import type { AgentPickerRecord } from "./picker";
/** Translate only frontend-owned labels; keep all option ids and native data intact. */
export function localizePicker(record:AgentPickerRecord,locale:TuiLocale):AgentPickerRecord{
  if(locale==="en")return record;
  const t=(s:string)=>tr(locale,s);
  const builtInOptions=new Set(["reasoning-effort","permissions-preset","sandbox-mode","approval-policy","stop-supervisor","tui-language","persistent-mode","account-routing"]);
  const title=record.title.startsWith("Slash commands > ")?t("Slash commands")+record.title.slice("Slash commands".length):t(record.title);
  let subtitle=record.subtitle?t(record.subtitle):undefined;
  if(record.id==="permissions-preset"&&record.subtitle){
    const rest=record.subtitle.slice("Codex Permissions - ".length);
    const match=/^(.*?) \((.*)\)$/.exec(rest);
    if(match)subtitle=t("Codex Permissions")+" · "+t(match[1]??"")+" ("+match[2]+")";
  }
  return {...record,title,subtitle,emptyMessage:record.emptyMessage?t(record.emptyMessage):undefined,footerText:record.footerText?t(record.footerText):undefined,
    options:record.options.map(option=>{
      if(record.id==="resume-sessions")return {...option,label:option.id==="__new_tab__"?"+ "+t("New session"):option.label,description:option.description?t(option.description):undefined};
      if(record.id==="native-agents"||record.id==="codex-model"&&!option.id.startsWith("__")&&option.description!=="Current configured model")return option;
      return {...option,
        label:["permissions-preset","stop-supervisor","persistent-mode","account-routing"].includes(record.id)||option.id.startsWith("__")?t(option.label):option.label,
        description:option.description&&(builtInOptions.has(record.id)||record.id==="auth-account"||record.id==="codex-model")?t(option.description):option.description
      };
    })};
}
