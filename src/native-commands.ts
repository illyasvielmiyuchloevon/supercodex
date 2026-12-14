import type { JsonObject } from "./types.js";
export type NativeSlashCall = {method:string;params?:JsonObject};
/** Map only commands with verified native 0.177.4 protocol counterparts.
 * TUI-specific commands remain available through the original Codex CLI. */
export function nativeSlashCall(command:string,arg:string,cwd:string):NativeSlashCall|null {
  const threadId="$thread";
  switch(command){
    case "compact": return {method:"thread/compact/start",params:{threadId}};
    case "review": return {method:"review/start",params:{threadId,delivery:"inline",target:arg?{type:"custom",instructions:arg}:{type:"uncommittedChanges"}}};
    case "rename": if(!arg.trim())throw Error("Usage: /rename <name>");return {method:"thread/name/set",params:{threadId,name:arg}};
    case "skills": return {method:"skills/list",params:{cwds:[cwd],forceReload:arg==="reload"}};
    case "mcp": return {method:"mcpServerStatus/list",params:{threadId}};
    case "apps": return {method:"app/list",params:{threadId}};
    case "plugins": return {method:"plugin/list",params:{cwds:[cwd]}};
    case "usage": return {method:"account/usage/read",params:arg==="thread"?{threadId}:{}};
    case "limits": return {method:"account/rateLimits/read"};
    case "config": return {method:"config/read",params:{cwd,includeLayers:true}};
    case "agent": if(!arg.trim())throw Error("Usage: /agent <thread-id>");return {method:"thread/read",params:{threadId:arg,includeTurns:false}};
    case "goal": return !arg || arg==="status"?{method:"thread/goal/get",params:{threadId}}:null;
    default: return null;
  }
}

/** A goal command is a native objective, not a separate frontend execution mode. */
export function nativeGoalObjective(prompt: string): string | null {
  const match = prompt.trim().match(/^\/goal(?:\s+([\s\S]*))?$/);
  return match ? (match[1] ?? "").trim() : null;
}
