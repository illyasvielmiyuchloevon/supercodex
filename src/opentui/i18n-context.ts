import { createContext, useContext, type Accessor } from "solid-js";
import type { TuiLocale } from "../tui-i18n.js";
/** Reactive UI-only locale. Default is deterministic English for standalone components. */
export const TuiLocaleContext=createContext<Accessor<TuiLocale>>(():TuiLocale=> "en");
export function useTuiLocale():Accessor<TuiLocale>{return useContext(TuiLocaleContext);}
