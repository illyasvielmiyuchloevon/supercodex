import { RGBA } from "@opentui/core";
import type { AgentTuiColorName, AgentTuiConfig, AgentTuiResolvedMode } from "./config";
import type { JsonObject } from "../types.js";

export interface AgentTuiTheme {
  background: RGBA;
  panel: RGBA;
  panelRaised: RGBA;
  panelSelected: RGBA;
  border: RGBA;
  borderActive: RGBA;
  primary: RGBA;
  success: RGBA;
  warning: RGBA;
  error: RGBA;
  text: RGBA;
  muted: RGBA;
  selectedText: RGBA;
  diffAdded?: RGBA;
  diffRemoved?: RGBA;
}

type Palette = Record<AgentTuiColorName, string>;

const opencodeDark: Palette = {
  background: "#0a0a0a",
  panel: "#141414",
  panelRaised: "#1e1e1e",
  panelSelected: "#282828",
  border: "#484848",
  borderActive: "#606060",
  primary: "#fab283",
  success: "#7fd88f",
  warning: "#f5a742",
  error: "#e06c75",
  text: "#eeeeee",
  muted: "#808080",
  selectedText: "#0a0a0a",
};

const opencodeLight: Palette = {
  background: "#ffffff",
  panel: "#fafafa",
  panelRaised: "#f5f5f5",
  panelSelected: "#ebebeb",
  border: "#b8b8b8",
  borderActive: "#a0a0a0",
  primary: "#3b7dd8",
  success: "#3d9a57",
  warning: "#d68c27",
  error: "#d1383d",
  text: "#1a1a1a",
  muted: "#8a8a8a",
  selectedText: "#ffffff",
};

const supercodexDark: Palette = {
  background: "#0a0c10",
  panel: "#14171d",
  panelRaised: "#1a1e26",
  panelSelected: "#252e3a",
  border: "#4c5666",
  borderActive: "#60a5fa",
  primary: "#60a5fa",
  success: "#4ade80",
  warning: "#eab308",
  error: "#f87171",
  text: "#e2e8f0",
  muted: "#94a3b8",
  selectedText: "#111827",
};

// A neutral, high-contrast workspace palette, with restrained blue accents.
const studioDark: Palette = {
  background:"#101318", panel:"#171c23", panelRaised:"#202730", panelSelected:"#2a3544",
  border:"#414c5b", borderActive:"#8eb7f5", primary:"#a0c5ff", success:"#82d6a2",
  warning:"#edc180", error:"#f195a2", text:"#e6ebf2", muted:"#a1acba", selectedText:"#101318",
};
const studioLight: Palette = {
  background:"#fcfcfd", panel:"#f2f4f7", panelRaised:"#e8edf4", panelSelected:"#dbe8f9",
  border:"#a9b5c4", borderActive:"#245fa8", primary:"#245fa8", success:"#22683f",
  warning:"#8a500d", error:"#ae263a", text:"#202c3c", muted:"#526174", selectedText:"#fcfcfd",
};

const builtinThemes: Record<string, Record<AgentTuiResolvedMode, Palette>> = {
  studio: {dark:studioDark,light:studioLight},
  opencode: {
    dark: opencodeDark,
    light: opencodeLight,
  },
  supercodex: {
    dark: supercodexDark,
    light: opencodeLight,
  },
};

export function themeForStatus(status: JsonObject, config: AgentTuiConfig = {}): AgentTuiTheme {
  const running = status.runtimeStatus === "running";
  const mode = config.resolvedMode ?? (config.themeMode === "light" ? "light" : "dark");
  // Historical theme names are aliases, not separate palettes.
  const name = config.theme === "supervisor" || config.theme === "agent" ? "supercodex" : config.theme ?? "opencode";
  const selected = builtinThemes[name] ?? builtinThemes.opencode!;
  const palette = {
    ...(selected[mode] ?? selected.dark),
    ...(config.colors ?? {}),
  };
  if (!config.colors?.borderActive) {
    palette.borderActive = running ? palette.success : palette.primary;
  }
  return {
    background: rgba(palette.background),
    panel: rgba(palette.panel),
    panelRaised: rgba(palette.panelRaised),
    panelSelected: rgba(palette.panelSelected),
    border: rgba(palette.border),
    borderActive: rgba(palette.borderActive),
    primary: rgba(palette.primary),
    success: rgba(palette.success),
    warning: rgba(palette.warning),
    error: rgba(palette.error),
    text: rgba(palette.text),
    muted: rgba(palette.muted),
    selectedText: rgba(palette.selectedText),
    diffAdded: rgba(mode==="light"?"#e6f4e9":"#15291f"),
    diffRemoved: rgba(mode==="light"?"#fbe7e9":"#301e25"),
  };
}

function rgba(hex: string): RGBA {
  const value = hex.startsWith("#") ? hex.slice(1) : hex;
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return RGBA.fromInts(r, g, b);
}
