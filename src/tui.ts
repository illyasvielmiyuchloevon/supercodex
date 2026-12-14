import { readAgentTuiConfig, saveTuiLanguage } from "./opentui/config.js";
import { normalizeTuiLanguage, tr, resolveTuiLocale, languageNames, type TuiLocale } from "./tui-i18n.js";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { open, stat } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { join, resolve } from "node:path";
import { CodexAuthManager, readEffectiveCodexConfig } from "./auth.js";
import { requestSteer, requestTurnInterrupt } from "./control.js";
import { defaultAppServerOptions, type AppServerOptions } from "./app-server.js";
import { summarizeAppServerNotification } from "./app-server-events.js";
import { shouldSuppressCodexStderr } from "./codex-stderr.js";
import { defaultSupervisorConfig, Supervisor } from "./supervisor.js";
import {
  answerInteraction,
  chooseInteraction,
  readPendingInteractions,
  summarizeInteraction,
  type InteractionRecord,
} from "./interactions.js";
import {
  copySupervisorSessionPreferences,
  parseApprovalPolicy,
  parsePermissionSetting,
  parseReasoningEffort,
  parseSandboxMode,
  patchSupervisorSettings,
  readSupervisorSettings,
  sanitizeRunId,
} from "./settings.js";
import { formatRunSessions, listRunSessions, prepareRunSessionForResume, resolveRunSessionSelector, runSessionsPayload } from "./run-sessions.js";
import { loadNativeSessionState, loadSupervisorRuntime } from "./workspace.js";
import { canonicalSlashCommandName, slashHelpText } from "./tui-commands.js";
import { TuiTranscriptSource } from "./tui-transcript.js";
import { managedPlainTextAction, shouldCreateFreshRunForManagedMessage } from "./managed-input.js";
import { runOpenTuiFrontend } from "./opentui-launcher.js";
import { isTextareaNewlineKey } from "./opentui/textarea-keybindings.js";
import type { JsonObject } from "./types.js";
import {
  displayCellWidth,
  padRightCells,
  shortenByCellWidth,
  sliceTextByCellWidth,
  sliceTextEndByCellWidth,
} from "./display-width.js";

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
  let activeRunStarted = !options.managed;
  let activeRunIsResume = false;
  let tail = new LogTail();
  let currentEventLog: string | null = null;
  let currentStderrLog: string | null = null;
  let supervisorPromise: Promise<number> | null = null;

  console.log(`SuperCodex · ${project} · /help`);

  const interval = setInterval(() => {
    void (async () => {
      const runtime = await loadSupervisorRuntime(project, activeRunId);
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
          if (supervisorPromise) {
            console.log("[supercodex] run is already active; interrupt or wait before starting a new goal.");
            continue;
          }
          if (!goalRequest.trim()) {
            console.log("Usage: /goal <objective>");
            continue;
          }
          activeRunId = createFreshRunId();
          activeRunStarted = true;
          activeRunIsResume = false;
          currentEventLog = null;
          currentStderrLog = null;
          tail = new LogTail();
          const started = await startManagedSupervisor({
            project,
            runId: activeRunId,
            goalOrInstruction: goalRequest,
            operatorIntervention: false,
            goalMode: true,
            authManager: options.authManager,
            appServerOptions: options.appServerOptions ?? defaultAppServerOptions,
            current: supervisorPromise,
          });
          supervisorPromise = started.task;
          void started.task?.finally(() => {
            if (supervisorPromise === started.task) {
              supervisorPromise = null;
            }
          });
          continue;
        }
        const newRequest = parseNewRequest(line);
        if (newRequest !== null) {
          if (supervisorPromise) {
            console.log("[supercodex] run is already active; interrupt or wait before starting a new session.");
            continue;
          }
          const previousRunId = activeRunId;
          activeRunId = createFreshRunId();
          activeRunStarted = false;
          activeRunIsResume = false;
          currentEventLog = null;
          currentStderrLog = null;
          tail = new LogTail();
          await copySupervisorSessionPreferences(project, previousRunId, activeRunId);
          console.log(`[supercodex] new session ${activeRunId}.`);
          if (!newRequest.trim()) {
            continue;
          }
          activeRunStarted = true;
          const started = await startManagedSupervisor({
            project,
            runId: activeRunId,
            goalOrInstruction: newRequest,
            operatorIntervention: true,
            authManager: options.authManager,
            appServerOptions: options.appServerOptions ?? defaultAppServerOptions,
            current: supervisorPromise,
          });
          supervisorPromise = started.task;
          void started.task?.finally(() => {
            if (supervisorPromise === started.task) {
              supervisorPromise = null;
            }
          });
          continue;
        }
        const startRequest = parseStartRequest(line);
        if (startRequest !== null) {
          if (!supervisorPromise) {
            activeRunId = startRequest.trim() ? sanitizeRunId(startRequest) : resumeRunId;
            activeRunStarted = true;
            activeRunIsResume = true;
            currentEventLog = null;
            currentStderrLog = null;
            tail = new LogTail();
          }
          const started = await startManagedSupervisor({
            project,
            runId: activeRunId,
            goalOrInstruction: "",
            operatorIntervention: false,
            authManager: options.authManager,
            appServerOptions: options.appServerOptions ?? defaultAppServerOptions,
            current: supervisorPromise,
          });
          supervisorPromise = started.task;
          void started.task?.finally(() => {
            if (supervisorPromise === started.task) {
              supervisorPromise = null;
            }
          });
          continue;
        }
        const resumeRequest = parseResumeRequest(line);
        if (resumeRequest !== null) {
          const selector = resumeRequest.trim();
          if (selector === "current" || selector === "--current") {
            await patchSupervisorSettings(project, { paused: false }, activeRunId);
            console.log("[supercodex] current run resumed from pause.");
            continue;
          }
          const sessions = await listRunSessions(project);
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
          if (supervisorPromise) {
            console.log("[supercodex] run is already active; wait for it to stop or interrupt it before switching sessions.");
            continue;
          }
          const prepared = await prepareRunSessionForResume(project, selected);
          activeRunId = prepared.runId;
          activeRunStarted = true;
          activeRunIsResume = true;
          currentEventLog = null;
          currentStderrLog = null;
          tail = new LogTail();
          await printNativeSessionTranscript(prepared.nativePath);
          console.log(resumeSelectionMessage(activeRunId));
          continue;
        }
        if (line.trim() && !line.trim().startsWith("/")) {
          let action = managedPlainTextAction({
            supervisorRunning: Boolean(supervisorPromise),
            activeRunStarted,
            activeRunIsResume,
          });
          if (action === "new_message") {
            activeRunId = createFreshRunId();
            activeRunStarted = false;
            activeRunIsResume = false;
            currentEventLog = null;
            currentStderrLog = null;
            tail = new LogTail();
            action = "initial_message";
          }
          if (action === "initial_message") {
            activeRunStarted = true;
            const started = await startManagedSupervisor({
              project,
              runId: activeRunId,
              goalOrInstruction: line.trim(),
              operatorIntervention: true,
              authManager: options.authManager,
              appServerOptions: options.appServerOptions ?? defaultAppServerOptions,
              current: supervisorPromise,
            });
            supervisorPromise = started.task;
            void started.task?.finally(() => {
              if (supervisorPromise === started.task) {
                supervisorPromise = null;
              }
            });
            continue;
          }
          const request = await requestSteer(project, line.trim(), activeRunId);
          activeRunStarted = true;
          console.log(`[supercodex] queued operator message ${request.id}`);
          if (!supervisorPromise) {
            const started = await startManagedSupervisor({
              project,
              runId: activeRunId,
              goalOrInstruction: "",
              operatorIntervention: true,
              authManager: options.authManager,
              appServerOptions: options.appServerOptions ?? defaultAppServerOptions,
              current: supervisorPromise,
            });
            supervisorPromise = started.task;
            void started.task?.finally(() => {
              if (supervisorPromise === started.task) {
                supervisorPromise = null;
              }
            });
          }
          continue;
        }
      }
      const shouldExit = await handleAttachInput(project, activeRunId, line, options.authManager, { supervisorRunning: Boolean(supervisorPromise) });
      if (shouldExit) {
        return 0;
      }
    }
  } finally {
    clearInterval(interval);
    rl.close();
  }
}

async function startManagedSupervisor(input: {
  project: string;
  runId: string;
  goalOrInstruction: string;
  authManager: CodexAuthManager;
  appServerOptions: AppServerOptions;
  current: Promise<number> | null;
  operatorIntervention?: boolean;
  goalMode?: boolean;
  report?: (message: string) => void;
}): Promise<{ task: Promise<number> | null }> {
  const report = input.report ?? ((message: string) => console.log(message));
  if (input.current) {
    report("[supercodex] run is already active; plain text will steer the active turn.");
    if (input.goalOrInstruction.trim()) {
      await requestSteer(input.project, input.goalOrInstruction.trim(), input.runId);
    }
    return { task: input.current };
  }
  const instruction = input.goalOrInstruction.trim();
  if (instruction && input.operatorIntervention) {
    await requestSteer(input.project, instruction, input.runId);
  }
  const config = {
    ...defaultSupervisorConfig(input.project),
    goal: input.operatorIntervention ? "" : instruction,
    goalMode: Boolean(input.goalMode),
    runId: input.runId,
    authManager: input.authManager,
    operatorIntervention: Boolean(input.operatorIntervention),
    appServerOptions: { ...input.appServerOptions, streamConsole: false },
    supervisorConsole: false,
  };
  report(input.operatorIntervention ? `[supercodex] starting fresh session ${input.runId}.` : `[supercodex] starting/resuming run ${input.runId}.`);
  const promise = (async () => {
    try {
      const code = await new Supervisor(config).run();
      report(`[supercodex] run stopped with code=${code}`);
      return code;
    } catch (error) {
      report(`[supercodex] run failed: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  })();
  return { task: promise };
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

export { managedPlainTextAction, shouldCreateFreshRunForManagedMessage } from "./managed-input.js";

export async function handleAttachInput(
  projectInput: string,
  runIdInput: string | null | undefined,
  rawLine: string,
  authManager: CodexAuthManager,
  options: { supervisorRunning?: boolean } = {},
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
        console.log(JSON.stringify(await readSupervisorSettings(project, runId), null, 2));
        return false;
      }
      await patchSupervisorSettings(project, { model: arg }, runId);
      console.log(`[supercodex] model set for next turn: ${arg}`);
      return false;
    case "reasoning":
      if (!arg) {
        console.log(JSON.stringify(await readSupervisorSettings(project, runId), null, 2));
        return false;
      }
      await patchSupervisorSettings(project, { reasoningEffort: parseReasoningEffort(arg) }, runId);
      console.log(`[supercodex] reasoning set for next turn: ${arg}`);
      return false;
    case "auth":
      if (!arg) {
        console.log(JSON.stringify({ accounts: await authManager.listAccounts(), active: await authManager.activeAccount() }, null, 2));
        return false;
      }
      if (await shouldApplyAuthImmediately(project, runId, Boolean(options.supervisorRunning))) {
        await authManager.useAccount(arg);
        await patchSupervisorSettings(project, { pendingAuthName: null }, runId);
        console.log(`[supercodex] auth switched immediately: ${await authManager.activeAccount()}`);
        return false;
      }
      await patchSupervisorSettings(project, { pendingAuthName: arg }, runId);
      console.log(`[supercodex] auth set for next turn: ${arg}`);
      return false;
    case "permissions":
    case "permission":
    case "perms":
      if (!arg) {
        console.log(formatPermissionsHelp(await readSupervisorSettings(project, runId)));
        return false;
      }
      {
        const next = await patchSupervisorSettings(project, parsePermissionSetting(arg), runId);
        await persistCodexRuntimePreferences(project, authManager, next);
        console.log(`[supercodex] permissions set for next turn: sandbox=${next.sandbox ?? defaultAppServerOptions.sandbox} approval=${next.approvalPolicy ?? defaultAppServerOptions.approvalPolicy}`);
      }
      return false;
    case "sandbox":
      if (!arg) {
        console.log(formatPermissionsHelp(await readSupervisorSettings(project, runId)));
        return false;
      }
      {
        const next = await patchSupervisorSettings(project, { sandbox: parseSandboxMode(arg) }, runId);
        await persistCodexRuntimePreferences(project, authManager, next);
        console.log(`[supercodex] sandbox set for next turn: ${next.sandbox}`);
      }
      return false;
    case "approval":
    case "ask-for-approval":
      if (!arg) {
        console.log(formatPermissionsHelp(await readSupervisorSettings(project, runId)));
        return false;
      }
      {
        const next = await patchSupervisorSettings(project, { approvalPolicy: parseApprovalPolicy(arg) }, runId);
        await persistCodexRuntimePreferences(project, authManager, next);
        console.log(`[supercodex] approval set for next turn: ${next.approvalPolicy}`);
      }
      return false;
    case "fresh-next":
      await patchSupervisorSettings(project, { forceFreshNext: true }, runId);
      console.log("[supercodex] Next message starts a new Codex thread.");
      return false;
    case "interrupt": {
      const request = await requestTurnInterrupt(project, arg, runId);
      console.log(`[supercodex] interrupt queued ${request.id}`);
      return false;
    }
    case "pause":
      await patchSupervisorSettings(project, { paused: true }, runId);
      console.log("[supercodex] run will pause before the next turn.");
      return false;
    case "resume":
      if (arg === "current" || arg === "--current") {
        await patchSupervisorSettings(project, { paused: false }, runId);
        console.log("[supercodex] current run resumed from pause.");
        return false;
      }
      {
        const sessions = await listRunSessions(project);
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

async function printAttachStatus(project: string, runId: string, authManager: CodexAuthManager, options: { freshIdle?: boolean } = {}): Promise<void> {
  if (options.freshIdle) {
    console.log(JSON.stringify(await freshIdleStatus(project, runId, authManager), null, 2));
    return;
  }
  const snapshot = await loadNativeSessionState(project, runId);
  const runtime = await loadSupervisorRuntime(project, runId);
  const settings = await readSupervisorSettings(project, runId);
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

async function freshIdleStatus(project: string, runId: string, authManager: CodexAuthManager): Promise<JsonObject> {
  return {
    runId,
    runtimeStatus: "idle",
    threadId: null,
    turnId: null,
    settings: await readSupervisorSettings(project, runId),
    effectiveCodexConfig: await readEffectiveCodexConfig(authManager),
    activeAuth: await authManager.activeAccount(),
    auth: {
      active: await authManager.activeAccount(),
      accounts: await authManager.listAccounts(),
    },
    interactions: summarizeInteractions(await readPendingInteractions(project, runId)),
  };
}

async function persistCodexRuntimePreferences(project: string, authManager: CodexAuthManager, settings: { model?: string | null; reasoningEffort?: AppServerOptions["reasoningEffort"] | null; sandbox?: AppServerOptions["sandbox"] | null; approvalPolicy?: AppServerOptions["approvalPolicy"] | null }): Promise<void> {
  await authManager.ensureHighAccessConfig(project, {
    model: settings.model,
    reasoningEffort: settings.reasoningEffort,
    sandbox: settings.sandbox,
    approvalPolicy: settings.approvalPolicy,
  });
}

function formatPermissionsHelp(settings: { sandbox?: string | null; approvalPolicy?: string | null }): string {
  const sandbox = settings.sandbox ?? defaultAppServerOptions.sandbox;
  const approval = settings.approvalPolicy ?? defaultAppServerOptions.approvalPolicy;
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
  const sandbox = settings.sandbox ?? defaultAppServerOptions.sandbox;
  const approval = settings.approvalPolicy ?? defaultAppServerOptions.approvalPolicy;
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

async function shouldApplyAuthImmediately(project: string, runId: string, supervisorRunning: boolean): Promise<boolean> {
  if (supervisorRunning) {
    return false;
  }
  const runtime = await loadSupervisorRuntime(project, runId);
  return !isActiveRuntimeStatus(runtime.status);
}

function isActiveRuntimeStatus(value: unknown): boolean {
  return value === "starting" || value === "thread-started" || value === "running";
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return null;
}

export interface TuiKey {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  sequence?: string;
}

export interface TerminalFrame {
  columns: number;
  rows: number;
  lines: string[];
  cursorRow: number;
  cursorColumn: number;
}

function summarizeEventLogLine(line: string): string[] {
  if (!line.trim()) {
    return [];
  }
  let message: JsonObject;
  try {
    message = JSON.parse(line) as JsonObject;
  } catch {
    return [`[codex app-server] ${line}`];
  }
  const method = typeof message.method === "string" ? message.method : "";
  const params = typeof message.params === "object" && message.params !== null && !Array.isArray(message.params) ? (message.params as JsonObject) : {};
  if (method === "item/agentMessage/delta") {
    const delta = typeof params.delta === "string" ? params.delta : "";
    return delta ? [delta] : [];
  }
  if (isBulkOutputMethod(method)) {
    return [];
  }
  const summary = summarizeAppServerNotification(message);
  return summary ? [summary.text.trimEnd()] : [];
}

function isBulkOutputMethod(method: string): boolean {
  return method === "item/commandExecution/outputDelta" || method === "command/exec/outputDelta" || method === "item/fileChange/outputDelta";
}

export function resumeSelectionMessage(runId: string): string {
  return `[supercodex] selected saved session ${sanitizeRunId(runId)}. Type a message to continue it, or use /start ${sanitizeRunId(runId)} to auto-run saved work.`;
}

export function interactionChoiceForKey(
  str: string,
  key: TuiKey,
  interaction: Pick<InteractionRecord, "choices">,
  selectedIndex = 0,
): string | null {
  if (key.name === "return") {
    return interaction.choices[clampSelection(selectedIndex, interaction.choices.length)]?.id ?? null;
  }
  if (key.name && /^[1-6]$/.test(key.name)) {
    return interaction.choices[Number(key.name) - 1]?.id ?? null;
  }
  const value = str.toLowerCase();
  if (value === "a") {
    return "accept";
  }
  if (value === "s") {
    return "accept-session";
  }
  if (value === "d") {
    return "decline";
  }
  if (value === "c") {
    return "cancel";
  }
  return null;
}

function clampSelection(index: number, length: number): number {
  if (length <= 0) {
    return 0;
  }
  if (!Number.isFinite(index) || index < 0) {
    return 0;
  }
  return Math.min(index, length - 1);
}

function isPasteKey(str: string, key: TuiKey): boolean {
  return Boolean(key.ctrl && key.name?.toLowerCase() === "v") || str === "\u0016" || key.sequence === "\u0016";
}

function isTextInputKey(key: TuiKey): boolean {
  if (!key.name) {
    return true;
  }
  return !new Set(["up", "down", "left", "right", "home", "end", "return", "backspace", "delete", "escape", "tab"]).has(key.name);
}

function transcriptScrollDelta(key: TuiKey, terminalRows: number): number {
  const page = Math.max(3, Math.floor(terminalRows / 2));
  if (key.name === "pageup" || (key.ctrl && key.name?.toLowerCase() === "u")) {
    return page;
  }
  if (key.name === "pagedown" || (key.ctrl && key.name?.toLowerCase() === "d")) {
    return -page;
  }
  return 0;
}

export function shouldTreatRawInputAsPaste(value: string): boolean {
  if (!value) {
    return false;
  }
  if (value.includes("\u001b[200~") || value.includes("\u001b[201~")) {
    return true;
  }
  if (value === "\u0016" || value === "\r" || value === "\n") {
    return false;
  }
  if (/^\u001b\[[0-9;?]*[A-Za-z~]$/.test(value)) {
    return false;
  }
  const normalized = normalizePastedText(value);
  if (!normalized) {
    return false;
  }
  if (value.includes("\r") || value.includes("\n")) {
    return normalized.trim().length > 0;
  }
  return Array.from(value).length > 1 && !value.includes("\u001b");
}

export function normalizePastedText(value: string): string {
  const withoutBracketedPaste = value.replace(/\u001b\[200~/g, "").replace(/\u001b\[201~/g, "");
  const withoutTrailingBreaks = withoutBracketedPaste.replace(/(?:\r\n|\r|\n)+$/g, "");
  return withoutTrailingBreaks
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n+/g, " ")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

export function inputViewport(prompt: string, inputText: string, cursor: number, columns: number): { line: string; cursorColumn: number } {
  const boundedCursor = Math.max(0, Math.min(cursor, inputText.length));
  const visibleText = inputText.replace(/\n/g, "\\n");
  const beforeCursor = inputText.slice(0, boundedCursor).replace(/\n/g, "\\n");
  const afterCursor = visibleText.slice(beforeCursor.length);
  const promptWidth = displayCellWidth(prompt);
  const available = Math.max(1, Math.floor(columns) - promptWidth - 1);
  const before = sliceTextEndByCellWidth(beforeCursor, available);
  const after = sliceTextByCellWidth(afterCursor, available - displayCellWidth(before));
  const visible = `${before}${after}`;
  const cursorColumn = Math.max(1, Math.min(columns, promptWidth + displayCellWidth(before) + 1));
  return { line: sliceTextByCellWidth(`${prompt}${visible}`, columns), cursorColumn };
}

export function createTerminalFrame(input: {
  lines: string[];
  columns: number;
  rows: number;
  cursorRow: number;
  cursorColumn: number;
}): TerminalFrame {
  const columns = Math.max(1, Math.floor(input.columns));
  const rows = Math.max(1, Math.floor(input.rows));
  const lines: string[] = [];
  for (let index = 0; index < rows; index++) {
    lines.push(padRight(input.lines[index] ?? "", columns));
  }
  return {
    columns,
    rows,
    lines,
    cursorRow: Math.max(1, Math.min(rows, Math.floor(input.cursorRow))),
    cursorColumn: Math.max(1, Math.min(columns, Math.floor(input.cursorColumn))),
  };
}

export function renderFrameDiff(previous: TerminalFrame | null, next: TerminalFrame, forceFull = false): string {
  const cursor = `\x1b[${next.cursorRow};${next.cursorColumn}H`;
  const full = forceFull || !previous || previous.columns !== next.columns || previous.rows !== next.rows;
  if (full) {
    return `\x1b[?25l\x1b[2J\x1b[H${next.lines.join("\n")}${cursor}\x1b[?25h`;
  }
  const chunks: string[] = [];
  for (let index = 0; index < next.rows; index++) {
    if (previous.lines[index] !== next.lines[index]) {
      chunks.push(`\x1b[${index + 1};1H${next.lines[index] ?? ""}`);
    }
  }
  const cursorChanged = previous.cursorRow !== next.cursorRow || previous.cursorColumn !== next.cursorColumn;
  if (chunks.length === 0 && !cursorChanged) {
    return "";
  }
  return `\x1b[?25l${chunks.join("")}${cursor}\x1b[?25h`;
}

async function readSystemClipboardText(): Promise<string> {
  const candidates = clipboardCommands();
  const errors: string[] = [];
  for (const [command, args] of candidates) {
    try {
      return await execFileText(command, args);
    } catch (error) {
      errors.push(`${command}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(errors.length > 0 ? errors.join("; ") : "no clipboard command available");
}

function clipboardCommands(): Array<[string, string[]]> {
  if (process.platform === "win32") {
    const script = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw";
    return [
      ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]],
      ["pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command", script]],
    ];
  }
  if (process.platform === "darwin") {
    return [["pbpaste", []]];
  }
  return [
    ["wl-paste", ["--no-newline"]],
    ["xclip", ["-selection", "clipboard", "-out"]],
    ["xsel", ["--clipboard", "--output"]],
  ];
}

function execFileText(command: string, args: string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(command, args, { encoding: "utf8", maxBuffer: 1024 * 1024 * 4, timeout: 3000, windowsHide: true }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      resolvePromise(stdout);
    });
  });
}

function horizontal(width: number): string {
  return "-".repeat(Math.max(0, width));
}

function padRight(value: string, width: number): string {
  return padRightCells(value, width);
}

function shorten(value: string, width: number): string {
  return shortenByCellWidth(value, width);
}

function invert(value: string): string {
  return `\x1b[7m${value}\x1b[27m`;
}

function color(value: string, name: "cyan" | "yellow"): string {
  const code = name === "cyan" ? 36 : 33;
  return `\x1b[${code}m${value}\x1b[39m`;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
