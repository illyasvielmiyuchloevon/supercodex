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
