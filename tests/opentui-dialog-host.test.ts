import { test } from "node:test";
import assert from "node:assert/strict";
import type { KeyEvent } from "@opentui/core";
import { clampDialogSelection, dialogActions, handleDialogKey, type AgentDialogRecord } from "../src/opentui/dialog-stack.js";

test("dialog defaults and selection bounds match the live keyboard handler",()=>{
  const dialog:AgentDialogRecord={id:"help",title:"Help",body:"Shortcuts"};
  assert.deepEqual(dialogActions(dialog),[{id:"close",label:"Close",variant:"primary"}]);
  assert.deepEqual(dialogActions({...dialog,actions:[]}),[]);
  assert.equal(clampDialogSelection(-1,2),0);
  assert.equal(clampDialogSelection(7,2),1);
  assert.equal(clampDialogSelection(7,0),0);
});

test("dialog navigation consumes keys and dispatches only the selected action",()=>{
  const dialog:AgentDialogRecord={id:"help",title:"Help",body:"Shortcuts",actions:[{id:"one",label:"One"},{id:"two",label:"Two"}]};
  let selection=0, consumed=0, closed=false;
  const chosen:string[]=[];
  const dispatch=(name:string)=>handleDialogKey({
    event:{name,preventDefault(){consumed++;},stopPropagation(){}} as unknown as KeyEvent,
    dialog,selection,onSelect:index=>{selection=index;},onClose:()=>{closed=true;},onAction:(_dialog,action)=>{chosen.push(action.id);}
  });
  assert.equal(dispatch("up"),true);
  assert.equal(selection,1);
  assert.equal(dispatch("enter"),true);
  assert.deepEqual(chosen,["two"]);
  assert.equal(dispatch("escape"),true);
  assert.equal(closed,true);
  assert.equal(dispatch("x"),false);
  assert.equal(consumed,3);
});
