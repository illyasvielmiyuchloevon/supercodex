import {workspaceInputLayout,pickerPanelLayout} from "../src/opentui/input-layout.js";
import assert from "node:assert/strict";
import test from "node:test";
import { displayCellWidth, sliceTextByCellWidth, shortenByCellWidth, wrapLinesByCellWidth } from "../src/display-width.js";

test("CJK, combining marks and emoji clusters fit terminal cell widths",()=>{
  assert.equal(displayCellWidth("中文"),4);
  assert.equal(displayCellWidth("e\u0301"),1);
  assert.equal(displayCellWidth("👩‍💻"),2);
  assert.equal(displayCellWidth("🇯🇵"),2);
  assert.equal(sliceTextByCellWidth("A👩‍💻B",2),"A");
  assert.equal(sliceTextByCellWidth("A👩‍💻B",3),"A👩‍💻");
  assert.ok(displayCellWidth(shortenByCellWidth("超长中文标题测试",9))<=9);
  assert.ok(wrapLinesByCellWidth(["中文👩‍💻abcdef"],4).every(line=>displayCellWidth(line)<=4));
});


test("vertical workspace budgets never allow menus to cover composer or footer",()=>{
  for(const width of [24,42,60,130,180])for(let height=8;height<=64;height++)for(const pending of [false,true])for(const text of ["/","short text","多行中文 日本語\n".repeat(40)]){
    const input=workspaceInputLayout({width,height,headerRows:2,footerRows:1,text,pickerOpen:true,interactionPending:pending});
    for(const searchable of [false,true]){
      const menu=pickerPanelLayout({width:input.composerWidth,availableRows:input.pickerRows,itemCount:50,hasDetails:true,subtitle:true,searchable,commandColumns:!searchable,preview:searchable});
      assert.ok(menu.optionRows>=1);
      assert.ok(menu.totalRows<=input.pickerRows);
      assert.ok(menu.optionRows%menu.rowHeight===0);
      assert.ok(3+input.composerRows+input.gap+menu.totalRows<=height,JSON.stringify({width,height,input,menu}));
    }
  }
});
