import { commandDescription, tr, type TuiLocale } from "./tui-i18n.js";
import { displayCellWidth, padRightCells, wrapLinesByCellWidth } from "./display-width.js";

export interface SlashCommandSpec {
  name: string;
  usage: string;
  description: string;
  aliases?: string[];
  insertText?: string;
  requiresArgument?: boolean;
}

export interface SlashCommandSuggestion extends SlashCommandSpec {
  score: number;
  index?: number;
}

export const slashCommandSpecs: SlashCommandSpec[] = [
  {
    name: "start",
    usage: "/start [run-id]",
    description: "Open a saved session without executing it.",
    aliases: ["run", "resume-run"],
    insertText: "/start ",
  },
  {
    name: "new",
    usage: "/new [prompt]",
    description: "Start a new session with a fresh thread.",
    aliases: ["clear"],
    insertText: "/new ",
  },
  {
    name: "goal",
    usage: "/goal <prompt>",
    description: "Start app-server goal mode with the provided objective.",
    insertText: "/goal ",
    requiresArgument: true,
  },
  {
    name: "clarify",
    usage: "/clarify <request>",
    description: "Clarify requirements only; do not implement or create a plan.",
    insertText: "/clarify ",
    requiresArgument: true,
  },
  {
    name: "rpc",
    usage: "/rpc <method> [JSON object]",
    description: "Call an app-server method on the live connection; use $thread for the current thread ID.",
    insertText: "/rpc ",
    requiresArgument: true,
  },
  {
    name: "status",
    usage: "/status",
    description: "Show current native run, thread, turn, goal, settings and auth.",
    aliases: ["state"],
  },
  {
    name: "runs",
    usage: "/runs",
    description: "List saved Codex/SuperCodex sessions for this project.",
  },
  { name: "sessions", usage: "/sessions [query]", description: "Switch open tabs or browse saved sessions (F5)." },
  { name:"close",usage:"/close",description:"Close the current tab and its connection." },
  {
    name: "model",
    usage: "/model [id|--default]",
    description: "Queue model for the next turn.",
  },
  {
    name: "reasoning",
    usage: "/reasoning [effort|--default]",
    description: "Queue reasoning effort for the next turn.",
    aliases: ["think", "effort", "thinking"],
  },
  {
    name: "persistent",
    usage: "/persistent [on|off|status]",
    aliases: ["continuous"],
    description: "Enable or disable native persistent reasoning for subsequent turns.",
    insertText: "/persistent ",
  },
  {
    name: "route",
    usage: "/route [on|off|status]",
    description: "Configure automatic routing among authorized saved accounts.",
    insertText: "/route ",
  },
  {name:"compact",usage:"/compact",description:"Run native context compaction."},
  {name:"review",usage:"/review [instructions]",description:"Start a native code review."},
  {name:"rename",usage:"/rename <name>",description:"Rename the native thread.",requiresArgument:true,insertText:"/rename "},
  {name:"skills",usage:"/skills [reload]",description:"List native skills."},
  {name:"mcp",usage:"/mcp",description:"List native MCP servers and tools."},
  {name:"apps",usage:"/apps",description:"List native apps."},
  {name:"plugins",usage:"/plugins",description:"List native plugins."},
  {name:"usage",usage:"/usage [thread]",description:"Read native usage."},
  {name:"limits",usage:"/limits",description:"Read native rate limits."},
  {name:"config",usage:"/config",description:"Read effective native config."},
  {name:"events",usage:"/events [method-prefix]",description:"Inspect recent structured native protocol events."},
  {name:"agents",usage:"/agents",aliases:["subagents"],description:"Inspect this native agent team."},
  {name:"agent",usage:"/agent <thread-id>",description:"Read a native agent thread.",requiresArgument:true,insertText:"/agent "},
  {
    name: "auth",
    usage: "/auth <name>",
    description: "Switch saved Codex auth immediately when idle, or queue it for the next turn.",
  },
  {
    name: "permissions",
    usage: "/permissions [default|auto-review|full-access]",
    description: "Show or set the next-turn Codex permission mode.",
    aliases: ["permission", "perms"],
  },
  {
    name: "sandbox",
    usage: "/sandbox <read-only|workspace-write|danger-full-access>",
    description: "Set the Codex sandbox mode for the next turn.",
  },
  {
    name: "approval",
    usage: "/approval <never|on-failure|on-request|untrusted>",
    description: "Set when Codex asks for approval before commands.",
    aliases: ["ask-for-approval"],
  },
  {
    name: "interrupt",
    usage: "/interrupt",
    description: "Interrupt the current native Codex turn.",
    aliases: ["stop"],
    insertText: "/interrupt ",
  },
  {
    name: "interactions",
    usage: "/interactions",
    description: "List pending Codex approval, permission, and input requests.",
    aliases: ["requests", "approvals"],
  },
  {
    name: "approve",
    usage: "/approve [interaction-id]",
    description: "Approve the first pending Codex interaction, or the specified one.",
    aliases: ["allow", "yes"],
  },
  {
    name: "approve-session",
    usage: "/approve-session [interaction-id]",
    description: "Approve a pending Codex interaction for the session when supported.",
    aliases: ["allow-session"],
  },
  {
    name: "deny",
    usage: "/deny [interaction-id]",
    description: "Decline the first pending Codex interaction, or the specified one.",
    aliases: ["decline", "no"],
  },
  {
    name: "cancel",
    usage: "/cancel [interaction-id]",
    description: "Cancel the first pending Codex interaction, or the specified one.",
  },
  {
    name: "answer",
    usage: "/answer <text-or-json>",
    description: "Answer a Codex user-input or MCP elicitation request.",
    insertText: "/answer ",
    requiresArgument: true,
  },
  {
    name: "pause",
    usage: "/pause",
    description: "Pause the active native goal.",
  },
  {
    name: "resume",
    usage: "/resume [number|run-id|current]",
    description: "Open a saved session; current explicitly resumes its native goal.",
  },
  { name:"settings",usage:"/settings",description:"Open workspace settings." },
  { name: "language", usage: "/language [en|zh-CN|ja|auto]", aliases: ["lang","locale"], description: "Change the interface language." },
  {
    name: "help",
    usage: "/help",
    description: "Show available commands.",
    aliases: ["?"],
  },
  {
    name: "exit",
    usage: "/exit",
    description: "Leave the TUI.",
    aliases: ["quit"],
  },
];

const slashCommandAliases = new Map<string, string>(
  slashCommandSpecs.flatMap((command) => [
    [command.name.toLowerCase(), command.name.toLowerCase()],
    ...(command.aliases ?? []).map((alias): [string, string] => [alias.toLowerCase(), command.name.toLowerCase()]),
  ]),
);

export function canonicalSlashCommandName(value: string): string {
  const normalized = value.trim().toLowerCase();
  return slashCommandAliases.get(normalized) ?? normalized;
}

/** Shared command parser for both terminal frontends. Plain text is not a command. */
export function parseSlashCommand(line: string): { command: string; arg: string } | null {
  const value = line.trim();
  if (!value.startsWith("/")) return null;
  const trimmed = value.slice(1).trim();
  const space = trimmed.search(/\s/);
  return space < 0
    ? { command: canonicalSlashCommandName(trimmed), arg: "" }
    : { command: canonicalSlashCommandName(trimmed.slice(0, space)), arg: trimmed.slice(space).trim() };
}

export function shouldShowSlashPalette(input: string, cursor = input.length): boolean {
  const beforeCursor = input.slice(0, Math.max(0, Math.min(cursor, input.length)));
  return beforeCursor.startsWith("/") && !/\s/.test(input.slice(1));
}

export interface CommandContext {
  mode:"managed"|"attach";live:boolean;thread:boolean;running?:boolean;goal:boolean;pending:boolean;events:boolean;
}
const threadCommands=new Set(["compact","review","mcp","apps","agent","rpc","usage","skills","plugins","limits","config"]);
const requestCommands=new Set(["approve","approve-session","deny","cancel","answer","interactions"]);
export function commandAvailable(name:string,context:CommandContext):boolean {
  if(context.mode==="attach"&&["start","new","sessions","close","goal","clarify"].includes(name))return false;
  if(name==="rename")return context.thread;
  if(threadCommands.has(name))return context.live&&context.thread;
  if(requestCommands.has(name))return context.live&&context.pending;
  if(name==="interrupt")return context.live&&context.running===true;
  if(name==="pause")return context.live&&context.goal;
  if(name==="agents")return context.live&&context.thread;
  if(name==="events")return context.events;
  return true;
}
export function slashCommandSuggestions(input: string, cursor = input.length, locale:TuiLocale="en", context?:CommandContext): SlashCommandSuggestion[] {
  if (!shouldShowSlashPalette(input, cursor)) {
    return [];
  }
  const query = input.slice(1, Math.max(0, Math.min(cursor, input.length))).toLowerCase();
  const scored: Array<SlashCommandSuggestion & { index: number }> = slashCommandSpecs
    .flatMap((command, index) => {
      if(context&&!commandAvailable(command.name,context))return [];
      const description=commandDescription(locale,command.name,command.description);
      const candidates = [command.name, command.usage, command.description, description, ...(command.aliases ?? [])].map((item) => item.toLowerCase());
      const exactPrefix = command.name.toLowerCase().startsWith(query);
      const aliasPrefix = (command.aliases ?? []).some((alias) => alias.toLowerCase().startsWith(query));
      const contains = candidates.some((candidate) => candidate.includes(query));
      if (query && !exactPrefix && !aliasPrefix && !contains) {
        return [];
      }
      const score = query
        ? command.name===query?4:exactPrefix
          ? 3
          : aliasPrefix
            ? 2
            : contains
              ? 1
              : 0
        : 1;
      return [{ ...command, description, score, index }];
    });
  return scored.sort((a, b) => b.score - a.score || (a.index ?? 0) - (b.index ?? 0));
}

export function slashHelpText(locale:TuiLocale="en",width=80): string {
  const commands=slashCommandSpecs;
  const col=Math.min(26,Math.max(...commands.map(c=>displayCellWidth("/"+c.name))));
  const lines=[tr(locale,"Commands")+":"];
  for(const c of commands){
    const desc=commandDescription(locale,c.name,c.description);
    const prefix="  "+padRightCells("/"+c.name,col)+"  ";
    if(width-col-4>=18){
      const wrapped=wrapLinesByCellWidth([desc],width-col-4);
      lines.push(...wrapped.map((line,i)=>(i?" ".repeat(col+4):prefix)+line));
      if(c.usage!=="/"+c.name)lines.push(...wrapLinesByCellWidth([c.usage],Math.max(2,width-col-4)).map(line=>" ".repeat(col+4)+line));
    }else{
      lines.push("  /"+c.name,...wrapLinesByCellWidth([desc],Math.max(2,width-4)).map(line=>"    "+line));
      if(c.usage!=="/"+c.name)lines.push(...wrapLinesByCellWidth([c.usage],Math.max(2,width-4)).map(line=>"    "+line));
    }
  }
  return lines.join("\n");
}
