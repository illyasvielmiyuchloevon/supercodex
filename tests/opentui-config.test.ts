import { normalizeTuiLanguage,resolveTuiLocale,commandDescription } from "../src/tui-i18n.js";
import { slashCommandSuggestions,slashCommandSpecs,slashHelpText } from "../src/tui-commands.js";
import { displayCellWidth } from "../src/display-width.js";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import {
  agentTuiConfigPaths,
  inferTerminalThemeMode,
  normalizeAgentTuiConfig,
  readAgentTuiConfig,
  saveTuiLanguage,
  resolveAgentTuiThemeMode,
} from "../src/opentui/config.js";

test("readAgentTuiConfig merges project, runtime, run, and explicit custom config", async () => {
  const project = await mkdtemp(join(tmpdir(), "agent-tui-config-"));
  await mkdir(join(project, ".supercodex", "runtime", "runs", "custom"), { recursive: true });
  await writeFile(join(project, ".supercodex", "tui.json"), JSON.stringify({ tui: { theme: "supercodex", themeMode: "dark", colors: { primary: "#123456" } } }));
  await writeFile(join(project, ".supercodex", "runtime", "tui.json"), JSON.stringify({ mouse: false, targetFps: 144, colors: { textMuted: "#abcdef" } }));
  await writeFile(join(project, ".supercodex", "runtime", "runs", "custom", "tui.json"), JSON.stringify({ themeMode: "light", targetFps: 30 }));
  await writeFile(join(project, "custom-tui.json"), JSON.stringify({ colors: { borderActive: "#fedcba" } }));

  const config = await readAgentTuiConfig(project, "custom", {
    env: {
      SUPERCODEX_TUI_CONFIG: "custom-tui.json",
      SUPERCODEX_TUI_THEME: "opencode",
      COLORFGBG: "15;0",
    },
  });

  assert.equal(config.theme, "opencode");
  assert.equal(config.themeMode, "light");
  assert.equal(config.resolvedMode, "light");
  assert.equal(config.mouse, false);
  assert.equal(config.targetFps, 30);
  assert.equal(config.colors?.primary, "#123456");
  assert.equal(config.colors?.muted, "#abcdef");
  assert.equal(config.colors?.borderActive, "#fedcba");
  assert.equal(config.sourceFiles?.length, 4);
});

test("normalizeAgentTuiConfig accepts nested tui values and ignores invalid fields", () => {
  const config = normalizeAgentTuiConfig({
    tui: {
      theme: "agent",
      theme_mode: "auto",
      mouse: "off",
      target_fps: 4,
      themeObjectShouldNotWin: true,
      colors: {
        backgroundPanel: "#fff",
        primary: "blue",
        selectedListItemText: "#010203",
      },
    },
  });

  assert.equal(config.theme, "agent");
  assert.equal(config.themeMode, "auto");
  assert.equal(config.mouse, false);
  assert.equal(config.targetFps, 10);
  assert.equal(config.colors?.panel, "#ffffff");
  assert.equal(config.colors?.primary, undefined);
  assert.equal(config.colors?.selectedText, "#010203");
});

test("agentTuiConfigPaths includes run-scoped config only for named runs", () => {
  const project = "C:\\repo";
  assert.equal(agentTuiConfigPaths(project, "default", {}).some((path) => path.includes("runs")), false);
  assert.equal(agentTuiConfigPaths(project, "nightly", {}).some((path) => path.includes("runs")), true);
});

test("inferTerminalThemeMode uses COLORFGBG background when available", () => {
  assert.equal(inferTerminalThemeMode({ COLORFGBG: "15;0" }), "dark");
  assert.equal(inferTerminalThemeMode({ COLORFGBG: "0;15" }), "light");
  assert.equal(resolveAgentTuiThemeMode("auto", { COLORFGBG: "0;7" }), "light");
});


test("language auto-detection, aliases, persistence and all command translations",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-language-"));
  assert.equal(normalizeTuiLanguage("日本語"),"ja");
  assert.equal(normalizeTuiLanguage("zh_CN.UTF-8"),"zh-CN");
  assert.equal(normalizeTuiLanguage("de"),undefined);
  assert.equal(resolveTuiLocale("auto",{LANG:"ja_JP.UTF-8"},"en-US"),"ja");
  assert.equal(resolveTuiLocale("auto",{LC_ALL:"zh_CN.UTF-8"},"en-US"),"zh-CN");
  const before=await readAgentTuiConfig(project,"default",{env:{SUPERCODEX_TUI_LANGUAGE:"ja"}});
  assert.equal(before.locale,"ja");
  await saveTuiLanguage(project,"zh-CN");
  const restored=await readAgentTuiConfig(project,"other-run",{env:{SUPERCODEX_TUI_LANGUAGE:"ja"}});
  assert.equal(restored.locale,"zh-CN");
  assert.equal(restored.language,"zh-CN");
  await saveTuiLanguage(project,"auto");
  assert.equal((await readAgentTuiConfig(project,"default",{env:{LANG:"ja_JP.UTF-8"}})).locale,"ja");
  for(const locale of ["zh-CN","ja"] as const){
    const translated=slashCommandSuggestions("/",1,locale);
    assert.equal(translated.length,slashCommandSpecs.length);
    for(const spec of slashCommandSpecs){
      const actual=translated.find(c=>c.name===spec.name);
      assert.ok(actual);
      assert.equal(actual.usage,spec.usage);
      assert.notEqual(actual.description,spec.description);
      assert.equal(actual.description,commandDescription(locale,spec.name,spec.description));
    }
    assert.ok(slashCommandSuggestions(locale==="ja"?"/言語":"/语言",locale==="ja"?3:3,locale).some(c=>c.name==="language"));
    for(const width of [48,100])assert.ok(slashHelpText(locale,width).split("\n").every(line=>displayCellWidth(line)<=width));
  }
});


test("repeated TUI config paths are read once at their highest precedence",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-tui-config-repeat-"));
  const projectConfig=join(project,".supercodex","tui.json");
  await mkdir(join(project,".supercodex","runtime"),{recursive:true});
  await writeFile(projectConfig,JSON.stringify({theme:"studio",colors:{primary:"#111111"}}));
  await writeFile(join(project,".supercodex","runtime","tui.json"),JSON.stringify({theme:"supercodex",colors:{primary:"#222222",muted:"#333333"}}));
  const env={SUPERCODEX_TUI_CONFIG:projectConfig};
  const paths=agentTuiConfigPaths(project,"default",env);
  assert.equal(paths.length,2);
  assert.equal(paths.at(-1),projectConfig);
  const result=await readAgentTuiConfig(project,"default",{env});
  assert.equal(result.theme,"studio");
  assert.equal(result.colors?.primary,"#111111");
  assert.equal(result.colors?.muted,"#333333");
  assert.deepEqual(result.sourceFiles,paths);
});

test("non-object TUI config sources are ignored without replacing inherited preferences",async()=>{
  const project=await mkdtemp(join(tmpdir(),"supercodex-tui-config-invalid-"));
  await mkdir(join(project,".supercodex","runtime","runs","named"),{recursive:true});
  const projectConfig=join(project,".supercodex","tui.json");
  await writeFile(projectConfig,JSON.stringify({theme:"studio",language:"ja",colors:{primary:"#123456"}}));
  await writeFile(join(project,".supercodex","runtime","tui.json"),"null");
  await writeFile(join(project,".supercodex","runtime","runs","named","tui.json"),"[]");
  const config=await readAgentTuiConfig(project,"named",{env:{}});
  assert.equal(config.theme,"studio");
  assert.equal(config.language,"ja");
  assert.equal(config.colors?.primary,"#123456");
  assert.deepEqual(config.sourceFiles,[projectConfig]);
});
