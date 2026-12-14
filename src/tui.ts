import { readAgentTuiConfig, saveTuiLanguage } from "./opentui/config.js";
import { normalizeTuiLanguage, tr, resolveTuiLocale, languageNames, type TuiLocale } from "./tui-i18n.js";
import { randomUUID } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { resolve } from "node:path";
import { CodexAuthManager, readEffectiveCodexConfig } from "./auth.js";
import { requestSteer, requestTurnInterrupt, requestResume, requestPause } from "./control.js";
import { defaultAppServerOptions, type AppServerOptions } from "./app-server.js";
import { summarizeAppServerNotification } from "./app-server-events.js";
import { shouldSuppressCodexStderr } from "./codex-stderr.js";
import { defaultNativeSessionConfig, NativeSession } from "./native-session.js";
import {
  answerInteraction,
  chooseInteraction,
  readPendingInteractions,
  type InteractionRecord,
} from "./interactions.js";
import {
  copySessionPreferences,
  parseApprovalPolicy,
  parsePermissionSetting,
  parseReasoningEffort,
  parseSandboxMode,
  patchSessionSettings,
  readSessionSettings,
  sanitizeRunId,
} from "./settings.js";
import { formatRunSessions, listRunSessions, prepareRunSessionForResume, resolveRunSessionSelector, runSessionsPayload } from "./run-sessions.js";
import { loadNativeSessionState, loadRuntimeRecord } from "./workspace.js";
import { canonicalSlashCommandName, slashHelpText } from "./tui-commands.js";
import { TuiTranscriptSource } from "./tui-transcript.js";
import { runOpenTuiFrontend } from "./opentui-launcher.js";
import type { JsonObject } from "./types.js";

export interface AttachOptions {
  project: string;
  runId?: string | null;
  authManager: CodexAuthManager;
  appServerOptions?: AppServerOptions;
  managed?: boolean;
  pollMs?: number;
}

export async function runAttach(options: AttachOptions): Promise<number> {
  if (input.isTTY && output.isTTY) {
    return await runOpenTuiFrontend(options);
  }
  return await runLineAttach(options);
}

async function runLineAttach(options: AttachOptions): Promise<number> {
  const project = resolve(options.project);
  const resumeRunId = sanitizeRunId(options.runId);
  let activeRunId = options.managed ? createFreshRunId() : resumeRunId;
  let tail = new LogTail();
  let currentEventLog: string | null = null;
  let currentStderrLog: string | null = null;
  let sessionTask: Promise<number> | null = null;
  const launchSession = (goal?: string) => {
    const task = startLineSession({
      project,
      runId: activeRunId,
      goal,
      authManager: options.authManager,
      appServerOptions: options.appServerOptions ?? defaultAppServerOptions,
    });
    sessionTask = task;
    void task.finally(() => { if (sessionTask === task) sessionTask = null; });
  };

  console.log(`SuperCodex · ${project} · /help`);

  const interval = setInterval(() => {
    void (async () => {
      const runtime = await loadRuntimeRecord(project, activeRunId);
      currentEventLog = typeof runtime.eventLogPath === "string" ? runtime.eventLogPath : currentEventLog;
      currentStderrLog = typeof runtime.stderrPath === "string" ? runtime.stderrPath : currentStderrLog;
      if (currentEventLog) {
        await tail.poll(currentEventLog, renderEventLogLine);
      }
      if (currentStderrLog) {
        await tail.poll(currentStderrLog, (line) => {
          if (line.trim() && !shouldSuppressCodexStderr(line)) {
            output.write(`\n[codex app-server] ${line}\n`);
          }
        });
      }
    })().catch((error) => {
      output.write(`\n[supercodex attach] ${error instanceof Error ? error.message : String(error)}\n`);
    });
  }, options.pollMs ?? 1000);

  const rl = createInterface({ input, output });
  try {
    while (true) {
      const line = await rl.question(`\nsupercodex:${activeRunId} (/help)> `);
      if (options.managed) {
        const goalRequest = parseGoalRequest(line);
        if (goalRequest !== null) {
          if (sessionTask) {
            console.log("[supercodex] run is already active; interrupt or wait before starting a new goal.");
            continue;
          }
          if (!goalRequest.trim()) {
            console.log("Usage: /goal <objective>");
            continue;
          }
          activeRunId = createFreshRunId();
          currentEventLog = null;
          currentStderrLog = null;
          tail = new LogTail();
          launchSession(goalRequest);
          continue;
        }
        const newRequest = parseNewRequest(line);
        if (newRequest !== null) {
          if (sessionTask) {
            console.log("[supercodex] run is already active; interrupt or wait before starting a new session.");
            continue;
          }
          const previousRunId = activeRunId;
          activeRunId = createFreshRunId();
          currentEventLog = null;
          currentStderrLog = null;
          tail = new LogTail();
          await copySessionPreferences(project, previousRunId, activeRunId);
          console.log(`[supercodex] new session ${activeRunId}.`);
          if (!newRequest.trim()) {
            continue;
          }

          await requestSteer(project, newRequest.trim(), activeRunId);
          launchSession();
          continue;
        }
        const resumeRequest = parseResumeRequest(line) ?? parseStartRequest(line);
        if (resumeRequest !== null) {
          const selector = resumeRequest.trim();
          if (selector === "current" || selector === "--current") {
            if(!sessionTask){console.log("No live native session. Send a message to continue.");continue;}
            await requestResume(project,activeRunId);
            console.log("[supercodex] Native goal resume requested.");
            continue;
          }
          const sessions = await listRunSessions(project,options.authManager.codexHome);
          if (!selector) {
            console.log(formatRunSessions(sessions));
            continue;
          }
          const selected = resolveRunSessionSelector(sessions, selector);
          if (!selected) {
            console.log(`No saved session matched "${selector}".`);
            console.log(formatRunSessions(sessions));
            continue;
          }
          if (sessionTask) {
            console.log("[supercodex] run is already active; wait for it to stop or interrupt it before switching sessions.");
            continue;
          }
          const prepared = await prepareRunSessionForResume(project, selected);
          activeRunId = prepared.runId;
          currentEventLog = null;
          currentStderrLog = null;
          tail = new LogTail();
          await printNativeSessionTranscript(prepared.nativePath);
          console.log(resumeSelectionMessage(activeRunId));
          continue;
        }
        if (line.trim() && !line.trim().startsWith("/")) {
          const request = await requestSteer(project, line.trim(), activeRunId);
          console.log(`[supercodex] queued user message ${request.id}`);
          if (!sessionTask) launchSession();
          continue;
        }
      }
      const shouldExit = await handleAttachInput(project, activeRunId, line, options.authManager, { sessionRunning: Boolean(sessionTask) });
      if (shouldExit) {
        return 0;
      }
    }
  } finally {
    clearInterval(interval);
    rl.close();
  }
}

async function startLineSession(input: {
  project: string;
  runId: string;
  goal?: string;
  authManager: CodexAuthManager;
  appServerOptions: AppServerOptions;
}): Promise<number> {
  const config = {
    ...defaultNativeSessionConfig(input.project),
    initialPrompt: input.goal ?? "",
    goalMode: Boolean(input.goal),
    runId: input.runId,
    authManager: input.authManager,
    appServerOptions: { ...input.appServerOptions, streamConsole: false },
    sessionConsole: false,
  };
  console.log(`[supercodex] starting/resuming native session ${input.runId}.`);
  try {
    const code = await new NativeSession(config).run();
    console.log(`[supercodex] session stopped with code=${code}`);
    return code;
  } catch (error) {
    console.log(`[supercodex] session failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

export function parseStartRequest(rawLine: string): string | null {
  const line = rawLine.trim();
  if (!line) {
    return null;
  }
  if (!line.startsWith("/")) {
    return null;
  }
  const parsed = parseSlashCommand(line);
  if (parsed.command === "start") {
    return parsed.arg;
  }
  return null;
}

export function parseNewRequest(rawLine: string): string | null {
  const line = rawLine.trim();
  if (!line) {
    return null;
  }
  if (!line.startsWith("/")) {
    return null;
  }
  const parsed = parseSlashCommand(line);
  if (parsed.command === "new") {
    return parsed.arg;
  }
  return null;
}

export function parseGoalRequest(rawLine: string): string | null {
  const line = rawLine.trim();
  if (!line) {
    return null;
  }
  if (!line.startsWith("/")) {
    return null;
  }
  const parsed = parseSlashCommand(line);
  if (parsed.command === "goal") {
    return parsed.arg;
  }
  return null;
}

export function parseResumeRequest(rawLine: string): string | null {
  const line = rawLine.trim();
  if (!line) {
    return null;
  }
  if (!line.startsWith("/")) {
    return null;
  }
  const parsed = parseSlashCommand(line);
  if (parsed.command === "resume") {
    return parsed.arg;
  }
  return null;
}

export function createFreshRunId(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return sanitizeRunId(`session-${stamp}-${randomUUID().slice(0, 8)}`);
}


export async function handleAttachInput(
  projectInput: string,
  runIdInput: string | null | undefined,
  rawLine: string,
  authManager: CodexAuthManager,
  options: { sessionRunning?: boolean } = {},
): Promise<boolean> {
  const project = resolve(projectInput);
  const runId = sanitizeRunId(runIdInput);
  const line = rawLine.trim();
  if (!line) {
    return false;
  }
  if (!line.startsWith("/")) {
    const request = await requestSteer(project, line, runId);
    console.log(`[supercodex] queued steering message ${request.id}`);
    return false;
  }

  const { command, arg } = parseSlashCommand(line);
  switch (command) {
    case "":
    case "help":
      printSlashHelp((await readAgentTuiConfig(project,runId)).locale);
      return false;
    case "language": {
      const locale=(await readAgentTuiConfig(project,runId)).locale??"en";
      if(!arg){console.log(" /language en | zh-CN | ja | auto");return false;}
      const language=normalizeTuiLanguage(arg);
      if(!language){console.error(tr(locale,"Unknown language. Use /language en, zh-CN, ja or auto."));return false;}
      await saveTuiLanguage(project,language);
      console.log(tr(resolveTuiLocale(language),"Language saved")+": "+languageNames[language]);
      return false;
    }
    case "exit":
    case "quit":
      return true;
    case "status":
      await printAttachStatus(project, runId, authManager);
      return false;
    case "runs":
      await printRuns(project);
      return false;
    case "interactions":
      console.log(JSON.stringify(await readPendingInteractions(project, runId), null, 2));
      return false;
    case "approve":
    case "approve-session":
    case "deny":
    case "cancel": {
      const choice = command === "approve" ? "accept" : command === "approve-session" ? "accept-session" : command === "deny" ? "decline" : "cancel";
      const response = await chooseInteraction(project, arg || choice, arg ? choice : null, runId);
      console.log(`[supercodex] answered interaction ${response.id} with ${response.choiceId ?? choice}`);
      return false;
    }
    case "answer": {
      if (!arg) {
        console.log("Usage: /answer <text-or-json>");
        return false;
      }
      const response = await answerInteraction(project, arg, null, runId);
      console.log(`[supercodex] answered interaction ${response.id} with freeform input`);
      return false;
    }
    case "start":
      console.log("This TUI is attach-only. Use `supercodex` or `supercodex tui` to start a managed run from the TUI.");
      return false;
    case "new":
      console.log("This TUI is attach-only. Use `supercodex` or `supercodex tui` to create a new managed session with /new.");
      return false;
    case "goal":
      console.log("This TUI is attach-only. Use `supercodex` or `supercodex tui` to start goal mode with /goal.");
      return false;
    case "model":
      if (!arg) {
        console.log(JSON.stringify(await readSessionSettings(project, runId), null, 2));
        return false;
      }
      await patchSessionSettings(project, { model: arg }, runId);
      console.log(`[supercodex] model set for next turn: ${arg}`);
      return false;
    case "reasoning":
      if (!arg) {
        console.log(JSON.stringify(await readSessionSettings(project, runId), null, 2));
        return false;
      }
      await patchSessionSettings(project, { reasoningEffort: parseReasoningEffort(arg) }, runId);
      console.log(`[supercodex] reasoning set for next turn: ${arg}`);
      return false;
    case "auth":
      if (!arg) {
        console.log(JSON.stringify({ accounts: await authManager.listAccounts(), active: await authManager.activeAccount() }, null, 2));
        return false;
      }
      if (await shouldApplyAuthImmediately(project, runId, Boolean(options.sessionRunning))) {
        await authManager.useAccount(arg);
        await patchSessionSettings(project, { pendingAuthName: null }, runId);
        console.log(`[supercodex] auth switched immediately: ${await authManager.activeAccount()}`);
        return false;
      }
      await patchSessionSettings(project, { pendingAuthName: arg }, runId);
      console.log(`[supercodex] auth set for next turn: ${arg}`);
      return false;
    case "permissions":
    case "permission":
    case "perms":
      if (!arg) {
        console.log(formatPermissionsHelp(await readSessionSettings(project, runId)));
        return false;
      }
      {
        const next = await patchSessionSettings(project, parsePermissionSetting(arg), runId);
        console.log(`[supercodex] permissions set for next turn: sandbox=${next.sandbox ?? "native default"} approval=${next.approvalPolicy ?? "native default"}`);
      }
      return false;
    case "sandbox":
      if (!arg) {
        console.log(formatPermissionsHelp(await readSessionSettings(project, runId)));
        return false;
      }
      {
        const next = await patchSessionSettings(project, { sandbox: parseSandboxMode(arg) }, runId);
        console.log(`[supercodex] sandbox set for next turn: ${next.sandbox}`);
      }
      return false;
    case "approval":
    case "ask-for-approval":
      if (!arg) {
        console.log(formatPermissionsHelp(await readSessionSettings(project, runId)));
        return false;
      }
      {
        const next = await patchSessionSettings(project, { approvalPolicy: parseApprovalPolicy(arg) }, runId);
        console.log(`[supercodex] approval set for next turn: ${next.approvalPolicy}`);
      }
      return false;
    case "interrupt": {
      if (arg) {
        console.log("Usage: /interrupt — send a separate message to continue.");
        return false;
      }
      const request = await requestTurnInterrupt(project, runId);
      console.log(`[supercodex] interrupt queued ${request.id}`);
      return false;
    }
    case "pause":
      if(!options.sessionRunning) {console.log("No live native session.");return false;}
      await requestPause(project,runId);
      console.log("[supercodex] Native goal pause requested.");
      return false;
    case "resume":
      if (arg === "current" || arg === "--current") {
        if(!options.sessionRunning){console.log("No live native session. Send a message to continue.");return false;}
        await requestResume(project,runId);
        console.log("[supercodex] Native goal resume requested.");
        return false;
      }
      {
        const sessions = await listRunSessions(project,authManager.codexHome);
        if (!arg) {
          console.log(formatRunSessions(sessions));
          return false;
        }
        const selected = resolveRunSessionSelector(sessions, arg);
        if (!selected) {
          console.log(`No saved session matched "${arg}".`);
          console.log(formatRunSessions(sessions));
          return false;
        }
        console.log(`Selected session ${selected.runId}. Launch managed TUI and run /resume ${selected.runId} to restore it.`);
      }
      return false;
    default:
      console.log(`Unknown command: /${command}`);
      printSlashHelp();
      return false;
  }
}

function renderEventLogLine(line: string): void {
  if (!line.trim()) {
    return;
  }
  let message: JsonObject;
  try {
    message = JSON.parse(line) as JsonObject;
  } catch {
    output.write(`\n[codex app-server] ${line}\n`);
    return;
  }
  const method = typeof message.method === "string" ? message.method : "";
  const params = typeof message.params === "object" && message.params !== null && !Array.isArray(message.params) ? (message.params as JsonObject) : {};
  if (method === "item/agentMessage/delta") {
    const delta = typeof params.delta === "string" ? params.delta : "";
    if (delta) {
      output.write(delta);
    }
    return;
  }
  if (isBulkOutputMethod(method)) {
    return;
  }
  const summary = summarizeAppServerNotification(message);
  if (summary) {
    output.write(summary.text);
  }
}

async function printAttachStatus(project: string, runId: string, authManager: CodexAuthManager): Promise<void> {
  const snapshot = await loadNativeSessionState(project, runId);
  const runtime = snapshot.runtime;
  const settings = await readSessionSettings(project, runId);
  const effectiveCodexConfig = await readEffectiveCodexConfig(authManager);
  console.log(
    JSON.stringify(
      {
        runId,
        goalStatus: snapshot.goalStatus,
        runtime: {
          status: runtime.status ?? null,
          threadId: runtime.thread_id ?? null,
          turnId: runtime.turn_id ?? null,
        },
        settings,
        effectiveCodexConfig,
        auth: {
          active: await authManager.activeAccount(),
          accounts: await authManager.listAccounts(),
        },
        interactions: summarizeInteractions(await readPendingInteractions(project, runId)),
      },
      null,
      2,
    ),
  );
}

function formatPermissionsHelp(settings: { sandbox?: string | null; approvalPolicy?: string | null }): string {
  const sandbox = settings.sandbox ?? "native default";
  const approval = settings.approvalPolicy ?? "native default";
  return [
    `current permissions: ${formatPermissionModeLabel(settings)}; sandbox=${sandbox} approval=${approval}`,
    "modes: /permissions default | auto-review | full-access",
    "labels: Default permissions | Auto-review | Full access",
    "advanced: /sandbox <mode> | /approval <policy>",
    "sandbox values: read-only, workspace-write, danger-full-access",
    "approval values: never, on-failure, on-request, untrusted",
  ].join("\n");
}

function formatPermissionModeLabel(settings: { sandbox?: string | null; approvalPolicy?: string | null }): string {
  const sandbox = settings.sandbox ?? "native default";
  const approval = settings.approvalPolicy ?? "native default";
  if (!settings.sandbox && !settings.approvalPolicy) {
    return "Default permissions";
  }
  if (sandbox === "danger-full-access" && approval === "never") {
    return "Full access";
  }
  if (sandbox === "workspace-write" && approval === "on-request") {
    return "Auto-review";
  }
  return "Custom";
}

function summarizeInteractions(interactions: InteractionRecord[]): JsonObject[] {
  return interactions.map((interaction) => ({
    id: interaction.id,
    title: interaction.title,
    summary: interaction.summary,
    choices: interaction.choices.map((choice) => choice.id),
  }));
}

async function printRuns(project: string): Promise<void> {
  console.log(JSON.stringify(await runSessionsPayload(project), null, 2));
}

function printSlashHelp(locale:TuiLocale="en"): void {
  console.log(slashHelpText(locale,output.columns??80));
}

function parseSlashCommand(line: string): { command: string; arg: string } {
  const trimmed = line.slice(1).trim();
  const space = trimmed.search(/\s/);
  if (space < 0) {
    return { command: canonicalSlashCommandName(trimmed), arg: "" };
  }
  return { command: canonicalSlashCommandName(trimmed.slice(0, space)), arg: trimmed.slice(space).trim() };
}

async function shouldApplyAuthImmediately(project: string, runId: string, sessionRunning: boolean): Promise<boolean> {
  if (sessionRunning) {
    return false;
  }
  const runtime = await loadRuntimeRecord(project, runId);
  return !isActiveRuntimeStatus(runtime.status);
}

function isActiveRuntimeStatus(value: unknown): boolean {
  return value === "starting" || value === "thread-started" || value === "running";
}

function isBulkOutputMethod(method: string): boolean {
  return method === "item/commandExecution/outputDelta" || method === "command/exec/outputDelta" || method === "item/fileChange/outputDelta";
}

export function resumeSelectionMessage(runId: string): string {
  return `[supercodex] opened saved session ${sanitizeRunId(runId)}. No execution started. Send a message to continue.`;
}

async function printNativeSessionTranscript(nativeSessionPath?: string | null): Promise<void> {
  if (!nativeSessionPath) {
    return;
  }
  const transcript = new TuiTranscriptSource({ maxLines: 5000 });
  await transcript.sync({ nativeSessionPath });
  const lines = transcript.snapshot().lines;
  if (lines.length > 0) {
    output.write(`\n[supercodex] loaded Codex session history from ${nativeSessionPath}\n${lines.join("\n")}\n`);
  }
}

class LogTail {
  private readonly offsets = new Map<string, number>();

  async poll(path: string, render: (line: string) => void): Promise<void> {
    let size: number;
    try {
      size = (await stat(path)).size;
    } catch {
      return;
    }
    const previous = this.offsets.get(path);
    const start = previous === undefined ? Math.max(0, size - 64 * 1024) : previous;
    if (size <= start) {
      this.offsets.set(path, size);
      return;
    }
    const handle = await open(path, "r");
    try {
      const length = size - start;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      this.offsets.set(path, size);
      for (const line of buffer.toString("utf8").split(/\r?\n/)) {
        if (line) {
          render(line);
        }
      }
    } finally {
      await handle.close();
    }
  }
}
