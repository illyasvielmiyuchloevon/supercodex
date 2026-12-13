import { resolve } from "node:path";
import { CodexAuthManager } from "./auth.js";
import { defaultAppServerOptions, AppServerRunner, type AppServerOptions } from "./app-server.js";
import { markControlHandled, readPendingControls } from "./control.js";
import {
  ensureSupervisorGitignore,
  loadRecoverableSupervisorSession,
  recordProgress,
  saveSupervisorSession,
} from "./workspace.js";
import {
  consumeForceFreshNext,
  consumePendingAuthName,
  patchSupervisorSettings,
  readSupervisorSettings,
  sanitizeRunId,
  type SupervisorRuntimeSettings,
} from "./settings.js";
import type { CodexRunResult } from "./types.js";
import { runWithAccountRouting } from "./account-router.js";


export interface SupervisorConfig {
  project: string;
  goal: string;
  maxCycles: number;
  maxRetries: number;
  networkTransientMaxRetries: number;
  remoteCompactionMaxRetries: number;
  sameSessionRetryLimit: number;
  retryBaseSeconds: number;
  retryMaxSeconds: number;
  dryRun: boolean;
  appServerOptions: AppServerOptions;
  authManager?: CodexAuthManager | null;
  operatorIntervention?: boolean;
  goalMode?: boolean;
  skipScaffold?: boolean;
  resetSupercodexState?: boolean;
  runId?: string | null;
  supervisorConsole: boolean;
  keepAlive?: boolean;
}

export interface Runner {
  run(input: {
    prompt: string;
    project: string;
    threadId?: string | null;
    resume?: boolean;
    runId?: string | null;
    stageId?: string | null;
    taskId?: string | null;
    workKind?: string | null;
    resumeOnly?: boolean;
    reactivateGoal?: "user" | "automatic";
    clarify?: boolean;
    recoveryAfterLimit?: boolean;
    interruptedTurnId?: string | null;
    keepAlive?: boolean;
  }): Promise<CodexRunResult>;
}

export function defaultSupervisorConfig(project: string): SupervisorConfig {
  return {
    project,
    goal: "",
    maxCycles: Number.POSITIVE_INFINITY,
    maxRetries: 10,
    networkTransientMaxRetries: 10,
    remoteCompactionMaxRetries: 20,
    sameSessionRetryLimit: 10,
    retryBaseSeconds: 5,
    retryMaxSeconds: 60,
    dryRun: false,
    appServerOptions: defaultAppServerOptions,
    authManager: null,
    operatorIntervention: false,
    goalMode: false,
    skipScaffold: false,
    resetSupercodexState: false,
    runId: "default",
    supervisorConsole: true,
  };
}

export class DryRunRunner implements Runner {
  constructor(private readonly options: AppServerOptions = defaultAppServerOptions) {}

  async run(input: {
    prompt: string;
    project: string;
    threadId?: string | null;
    resume?: boolean;
    runId?: string | null;
    stageId?: string | null;
    taskId?: string | null;
    workKind?: string | null;
  }): Promise<CodexRunResult> {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { nowIso } = await import("./fs-utils.js");
    const project = resolve(input.project);
    const logDir = join(project, ".supercodex", "logs", "supercodex");
    await mkdir(logDir, { recursive: true });
    const stamp = nowIso().replaceAll(":", "-");
    const promptPath = join(logDir, `${stamp}-dry-run-prompt.md`);
    const eventLogPath = join(logDir, `${stamp}-dry-run-app-server.jsonl`);
    const stderrPath = join(logDir, `${stamp}-dry-run-stderr.log`);
    await writeFile(promptPath, input.prompt, "utf8");
    await writeFile(
      eventLogPath,
      `dry-run: app-server was not invoked\nwould-run: ${this.options.codexBin} app-server --listen stdio://\nresume=${Boolean(
        input.resume,
      )} thread=${input.threadId ?? "fresh"}\n`,
      "utf8",
    );
    await writeFile(stderrPath, "", "utf8");
    return {
      returnCode: 0,
      classification: "success",
      promptPath,
      eventLogPath,
      stderrPath,
      threadId: input.threadId ?? null,
      durationSeconds: 0,
      command: [this.options.codexBin, "app-server", "--listen", "stdio://"],
    };
  }
}

export class Supervisor {
  private readonly injectedRunner?: Runner;

  constructor(
    private readonly config: SupervisorConfig,
    runner?: Runner,
    private readonly sleeper: (seconds: number) => Promise<void> = sleep,
  ) {
    this.injectedRunner = runner;
  }

  // Codex owns planning, testing, review, continuation and goal completion.
  // Never use a project PLAN or replay an ambiguous user submission.
  async run(): Promise<number> {
    const project = resolve(this.config.project);
    const runId = sanitizeRunId(this.config.runId);
    await ensureSupervisorGitignore(project);
    const pending = await this.handleQueuedControlsBeforeTurn(project, runId);
    const saved = await loadRecoverableSupervisorSession(project, runId);
    const goal = this.config.goal.trim();
    const fresh = await consumeForceFreshNext(project, runId);
    const storedThreadId = fresh ? null : resumableThreadId(saved);
    const prompt = pending?.trim() || (this.config.goalMode && goal ? "/goal " + goal : goal);
    const threadId = prompt.startsWith("/clarify ") || (this.config.goalMode && goal && saved.goal_objective !== goal) ? null : storedThreadId;
    const resumeOnly = !prompt && (Boolean(threadId) || Boolean(this.config.keepAlive));
    if (!prompt && !resumeOnly) {
      await recordProgress(project, "idle", "No saved Codex thread or pending input.");
      return 0;
    }
    await this.applyPendingAuth(project, runId);
    const settings = await readSupervisorSettings(project, runId);
    const options = this.applySettingsToOptions(this.config.appServerOptions, settings);
    const manager = this.config.dryRun ? null : this.config.authManager ?? null;
    const backend = manager && (await manager.listAccounts()).length > 0 ? manager : null;
    const release = backend ? await backend.acquireRoutingLease() : null;
    let result: CodexRunResult;
    try {
      result = await runWithAccountRouting(backend, {
        prompt, threadId, resume: Boolean(threadId), resumeOnly,
        reactivateGoal: resumeOnly ? "user" : undefined,
        clarify: prompt.startsWith("/clarify "),
        keepAlive: Boolean(this.config.keepAlive) && !prompt.startsWith("/clarify "),
      }, async attempt => this.createRunner(options).run({
        ...attempt, project, runId, workKind: this.config.goalMode ? "native-goal" : "native-session",
      }), async () => (await readSupervisorSettings(project, runId)).autoRoute !== false,
      async (from,to) => {
        await recordProgress(project,"account-route","Account route: " + from + " -> " + to + "; reconnecting native thread");
        if (this.config.supervisorConsole) console.log("[supercodex] account route: " + from + " -> " + to);
      });
    } finally { await release?.(); }
    await saveSupervisorSession(project, {
      thread_id: result.threadId ?? threadId ?? null,
      session_id: result.threadId ?? threadId ?? null,
      turn_id: result.turnId ?? null,
      goal_objective: this.config.goalMode && goal ? goal : saved.goal_objective,
      goal_status: result.goalStatus ?? null,
      lastClassification: result.classification,
      lastReturnCode: result.returnCode,
      lastEventLog: result.eventLogPath,
      lastStderrLog: result.stderrPath,
      lastPromptLog: result.promptPath,
      lastCommand: result.command.join(" "),
      dryRun: this.config.dryRun || undefined,
    }, runId);
    await recordProgress(project, "native-result", "Codex: " + result.classification);
    return result.returnCode;
  }

  private createRunner(options: AppServerOptions): Runner {
    if (this.injectedRunner) {
      return this.injectedRunner;
    }
    return this.config.dryRun ? new DryRunRunner(options) : new AppServerRunner(options, this.config.authManager);
  }

  private applySettingsToOptions(options: AppServerOptions, settings: SupervisorRuntimeSettings): AppServerOptions {
    return {
      ...options,
      model: typeof settings.model === "string" && settings.model.trim() ? settings.model.trim() : options.model,
      reasoningEffort: settings.reasoningEffort ?? options.reasoningEffort ?? null,
      inheritNativePermissions: settings.sandbox || settings.approvalPolicy ? false : options.inheritNativePermissions,
      sandbox: settings.sandbox ?? options.sandbox,
      approvalPolicy: settings.approvalPolicy ?? options.approvalPolicy,
    };
  }

  private async applyPendingAuth(project: string, runId: string): Promise<void> {
    const pendingAuth = await consumePendingAuthName(project, runId);
    if (!pendingAuth) {
      return;
    }
    const manager = this.config.authManager as (CodexAuthManager & { useAccount?: (name: string) => Promise<string> }) | null | undefined;
    if (!manager?.useAccount) {
      await recordProgress(project, "auth-switch-skipped", `Requested auth '${pendingAuth}' but no auth manager is configured.`);
      return;
    }
    await manager.useAccount(pendingAuth);
    await recordProgress(project, "auth-switch", `Applied requested Codex auth account '${pendingAuth}' before starting the next turn.`);
  }

  private async handleQueuedControlsBeforeTurn(project: string, runId: string): Promise<string | null> {
    let operatorMessage: string | null = null;
    for (const pending of await readPendingControls(project, runId)) {
      if ((pending.action === "steer" || pending.action === "interrupt") && typeof pending.message === "string" && pending.message.trim()) {
        operatorMessage = joinOperatorMessages(operatorMessage, pending.message.trim());
        await markControlHandled(project, pending, runId);
        continue;
      }
      if (pending.action === "set_settings" && typeof pending.settings === "object" && pending.settings !== null) {
        await patchSupervisorSettings(project, pending.settings as SupervisorRuntimeSettings, runId);
        await markControlHandled(project, pending, runId);
        continue;
      }
      if (pending.action === "auth_use" && typeof pending.authName === "string" && pending.authName.trim()) {
        await patchSupervisorSettings(project, { pendingAuthName: pending.authName.trim() }, runId);
        await markControlHandled(project, pending, runId);
        continue;
      }
      if (pending.action === "fresh_next") {
        await patchSupervisorSettings(project, { forceFreshNext: true }, runId);
        await markControlHandled(project, pending, runId);
        continue;
      }
      if (pending.action === "pause" || pending.action === "resume") {
        await patchSupervisorSettings(project, { paused: pending.action === "pause" }, runId);
        await markControlHandled(project, pending, runId);
      }
    }
    return operatorMessage;
  }

}

export function resumableThreadId(sessionState: Record<string, unknown>): string | null {
  if (sessionState.dryRun) {
    return null;
  }
  const candidate = typeof sessionState.thread_id === "string" ? sessionState.thread_id : typeof sessionState.session_id === "string" ? sessionState.session_id : null;
  return candidate?.trim() ? candidate : null;
}

export function shouldResumeStoredThread(sessionState: Record<string, unknown>, forceFresh = false): boolean {
  const storedThreadId = resumableThreadId(sessionState);
  if (!storedThreadId || forceFresh) {
    return false;
  }
  return true;
}

function sleep(seconds: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, seconds * 1000));
}

function joinOperatorMessages(left: string | null, right: string | null): string | null {
  if (!left) {
    return right;
  }
  if (!right) {
    return left;
  }
  return `${left}\n\n${right}`;
}
