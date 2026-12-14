import { smokeDockedSelectors, smokeRenderOpenTuiStudio, smokeOperateActivityInspector, smokeLocalizedCommands, smokeNativeModelSelectors, smokeNativeThreadWorkspace, smokeParallelSessionTabs, smokeOperateNativeWorkspace, smokeFinishedInteractionCache } from "./opentui-fixtures";
import { slashCommandSuggestions } from "../src/tui-commands.js";
import { displayCellWidth } from "../src/display-width.js";
import { tr } from "../src/tui-i18n.js";

// Exercise the compiled production frontend with the installed Solid preload.
// Exercise the same compiled frontend entry and preload as the installed CLI.
  // Use local protocol fixtures rather than an authenticated Codex backend.
  const docked=await smokeDockedSelectors();
  if(docked.frames<100)throw Error("Docked selector coverage incomplete");
  const frame = await smokeRenderOpenTuiStudio(144);
  if (!frame.includes("SuperCodex") || !frame.includes("Native result") || !frame.includes("F1 Help") || !frame.includes("View diff")) {
    throw new Error("OpenTUI startup smoke render failed");
  }
  const inspector = await smokeOperateActivityInspector(144);
  if (!inspector.initial.includes("ACTIVITY INSPECTOR") ||
      !inspector.initial.includes("SIDE-BY-SIDE DIFF") ||
      !inspector.detail.includes("fatal fixture output") ||
      !inspector.approval.includes("Command Approval") ||
      inspector.approval.includes("ACTIVITY INSPECTOR") || inspector.submitted !== "") {
    throw new Error("OpenTUI compiled activity inspector smoke render failed");
  }
  for(const locale of ["zh-CN","ja"] as const){
    const menu=await smokeLocalizedCommands(120,locale,true);
    const commands=slashCommandSuggestions("/",1,locale);
    const rows=commands.slice(0,3).map(c=>{
      const line=menu.split(/\r?\n/).find(row=>row.includes("/"+c.name+" ")&&row.includes(c.description));
      return line?displayCellWidth(line.slice(0,line.indexOf(c.description))):-1;
    });
    if(!menu.includes(tr(locale,"Slash commands"))||rows.some(row=>row<0)||new Set(rows).size!==1)
      throw new Error("OpenTUI compiled localized command columns failed: "+locale+" "+JSON.stringify(rows));
  }
  const selectors=await smokeNativeModelSelectors();
  if(selectors.methods.join(",")!=="initialize,initialized,model/list"||selectors.launches!==0||selectors.saved.model!=="fixture-beta"||selectors.saved.reasoningEffort!=="max")throw Error("OpenTUI compiled native selector regression");
  const history=await smokeNativeThreadWorkspace();
  if(history.launches!==0||!history.history.includes("Native saved response"))throw Error("OpenTUI compiled native history regression");
  const parallel=await smokeParallelSessionTabs();
  if(!parallel.draft.includes("unsent alpha draft")||parallel.methods.filter(m=>m.response).length!==2)throw Error("OpenTUI compiled parallel workspace regression");
  const workspace=await smokeOperateNativeWorkspace();
  if(workspace.launches!==1||workspace.oldPending!==1||workspace.continuedThread!=="saved-native-thread"||workspace.newPending.join("")!=="Continue explicitly")throw new Error("OpenTUI compiled workspace regression");
  const finished=await smokeFinishedInteractionCache();
  if(!finished.restored.includes("Select second stage")||finished.ended.includes("Select second stage")||finished.attached.includes("Command Approval"))throw Error("OpenTUI compiled finished interaction cache regression");
  console.log("OpenTUI compiled startup, activity inspector, zh-CN/ja command columns, native model selectors, native history, parallel tabs, docked selectors, passive workspace and finished interaction cache: OK");
