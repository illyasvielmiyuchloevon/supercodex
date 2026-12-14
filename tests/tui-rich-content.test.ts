import assert from "node:assert/strict";
import test from "node:test";
import { displayCellWidth, padRightCells } from "../src/display-width.js";
import { cleanContent,inlineRuns,richMarkdownRows,codeRuns,wrapRuns } from "../src/opentui/rich-content.js";
import { parseUnifiedDiff,inlineReviewRows,diffChangeCounts,observedToolState } from "../src/opentui/studio-layout.js";

test("inline formatting conceals delimiters, retains targets and respects grapheme cells",()=>{
  const source="**重要** and _note_ "+String.fromCharCode(96)+"file.ts"+String.fromCharCode(96)+" [docs](https://example.com) 🚀";
  const runs=inlineRuns(source);
  assert.ok(runs.some(r=>r.tone==="strong"&&r.text==="重要"));
  assert.ok(runs.some(r=>r.tone==="emphasis"&&r.text==="note"));
  assert.ok(runs.some(r=>r.tone==="code"&&r.text==="file.ts"));
  assert.ok(runs.some(r=>r.tone==="link"&&r.text==="docs"));
  const lines=wrapRuns(runs,16);
  assert.ok(lines.every(row=>displayCellWidth(row.map(r=>r.text).join(""))<=16));
  assert.equal(lines.flat().map(r=>r.text).join(""),runs.map(r=>r.text).join(""));
  assert.equal(cleanContent("\x1b[31mhello\x1b[0m\x1b]0;title\x07"),"hello");
});

test("Markdown layout balances wrapped tables and preserves fenced indentation and source line numbers",()=>{
  const md="# Heading\n- **Check**\n~~~ts\n  const x = 1;\n  const y = \"value\";\n~~~\n| Name | Description |\n| --- | --- |\n| 中文 | a very long description that wraps to multiple lines |";
  for(const width of [20,36,60,96]){
    const rows=richMarkdownRows(md,width);
    assert.ok(rows.every(row=>displayCellWidth(row.text)+(row.kind==="code"&&width>=16?6:0)<=width));
    assert.equal(rows.find(row=>row.kind==="heading")?.text,"Heading");
    const code=rows.filter(row=>row.kind==="code"&&row.number!==undefined);
    assert.deepEqual(code.map(row=>row.number),[1,2]);
    assert.ok(code[0]?.text.startsWith("  const"));
    assert.ok(rows.some(row=>row.runs.some(run=>run.tone==="keyword"&&run.text==="const")));
    assert.ok(rows.some(row=>row.kind==="table"&&row.text.includes("中文")));
    assert.ok(rows.filter(row=>row.kind==="table").map(row=>row.text).join("").replace(/[\s|]/g,"").toLowerCase().includes("description"));
  }
  assert.ok(codeRuns("let x = \"abc\";","ts").some(r=>r.tone==="string"));
  assert.equal(codeRuns("plain code","unknown-language")[0]?.text,"plain code");
});

test("multi-file unified patches preserve hunk boundaries and inline deletion-before-addition order",()=>{
  const patch="diff --git a/one b/one\n--- a/one\n+++ b/one\n@@ -1,2 +1,2 @@\n-old 1\n-old 2\n+new 1\n+new 2\nFile: two\n--- a/two\n+++ b/two\n@@ -0,0 +1 @@\n+new file";
  const rows=parseUnifiedDiff(patch);
  assert.deepEqual(diffChangeCounts(rows),{added:3,removed:2,files:2});
  assert.ok(rows.some(row=>row.kind==="meta"&&row.text==="--- a/two"));
  const lines=inlineReviewRows(rows).flatMap(row=>row.kind==="line"?[row.left?.text??row.right?.text]:[]);
  assert.deepEqual(lines,["old 1","old 2","new 1","new 2","new file"]);
  const unusual=parseUnifiedDiff("@@ -1,2 +1,2 @@\n--- literal code\n-foo\n+++ literal code\n+bar");
  assert.equal(diffChangeCounts(unusual).removed,2);
  assert.equal(diffChangeCounts(unusual).added,2);
});

test("tool lifecycle completion without an exit result is neutral",()=>{
  const m={id:"c",role:"command" as const,title:"command",parts:[],status:"completed"};
  assert.equal(observedToolState(m),"completed");
  assert.equal(observedToolState({...m,metadata:{exitCode:0}}),"success");
  assert.equal(observedToolState({...m,metadata:{exitCode:1}}),"failed");
});


test("cell-width padding preserves ANSI resets and mixed CJK text", () => {
  const styled = "\x1b[36m\x1b[7m SuperCodex \x1b[27m\x1b[39m";
  const clipped = padRightCells(styled, 10);
  assert.match(clipped, /\x1b\[0m$/);
  assert.equal(displayCellWidth(clipped), 10);
  const mixed = padRightCells("会话 日本語 / English / 中文", 16);
  assert.ok(displayCellWidth(mixed) <= 16);
  assert.ok(mixed.startsWith("会话"));
});
