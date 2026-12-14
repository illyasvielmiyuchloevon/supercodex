import { resolve } from "node:path";
import { CodexAuthManager } from "./auth.js";
import { defaultAppServerOptions, AppServerRunner, applySessionSettings, type AppServerOptions } from "./app-server.js";
import { markControlHandled, readPendingControls, requestCloseSession } from "./control.js";
import {
  ensureSupercodexGitignore,
  loadNativeSessionState,
  recordProgress,
  saveSessionRecord,
} from "./workspace.js";
import {
  consumePendingAuthName,
  readSessionSettings,
  sanitizeRunId,
} from "./settings.js";
import type { CodexRunResult, NativeRunInput } from "./types.js";
import { runWithAccountRouting } from "./account-router.js";
import { nativeGoalObjective } from "./native-commands.js";


export interface NativeSessionConfig {
  project: string;
  initialPrompt: string;
  dryRun: boolean;
  appServerOptions: AppServerOptions;
  authManager?: CodexAuthManager | null;
  runId?: string | null;
  sessionConsole: boolean;
  keepAlive?: boolean;
}

export interface Runner {
  run(input: NativeRunInput): Promise<CodexRunResult>;
}

export function defaultNativeSessionConfig(project: string, overrides: Partial<Omit<NativeSessionConfig, "project">> = {}): NativeSessionConfig {
  return {
    project,
    initialPrompt: "",
    dryRun: false,
    appServerOptions: defaultAppServerOptions,
    authManager: null,
    runId: "default",
    sessionConsole: true,
    ...overrides,
  };
}

/** Both terminal frontends use the same native session defaults. */
export function terminalSessionConfig(input: {project:string;runId:string;goal?:string;authManager:CodexAuthManager;appServerOptions:AppServerOptions}, keepAlive = false): NativeSessionConfig {
  return defaultNativeSessionConfig(input.project, {
    initialPrompt: input.goal?.trim() ? "/goal " + input.goal.trim() : "",
    runId: input.runId,
    authManager: input.authManager,
    appServerOptions: {...input.appServerOptions, streamConsole:false},
    sessionConsole: false,
    keepAlive,
  });
}

/** Request closure and retire that exact request if the run finished first. */
export async function closeOwnedSession(project: string, runId: string, task: Promise<number>): Promise<void> {
  const request = await requestCloseSession(project, runId);
  try { await task; }
  finally {
    const pending = (await readPendingControls(project, runId)).find(item => item.id === request.id);
    if (pending) await markControlHandled(project, pending, runId);
  }
}

export class DryRunRunner implements Runner {
  constructor(private readonly options: AppServerOptions = defaultAppServerOptions) {}

  async run(input: NativeRunInput): Promise<CodexRunResult> {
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

export class NativeSession {
  private readonly injectedRunner?: Runner;

  constructor(
    private readonly config: NativeSessionConfig,
    runner?: Runner,
  ) {
    this.injectedRunner = runner;
  }

  // Codex owns planning, testing, review, continuation and goal completion.
  // Never use a project PLAN or replay an ambiguous user submission.
  async run(): Promise<number> {
    const project = resolve(this.config.project);
    const runId = sanitizeRunId(this.config.runId);
    await ensureSupercodexGitignore(project);
    const pending = await this.handleQueuedControlsBeforeTurn(project, runId);
    const { session: saved, nativeInfo } = await loadNativeSessionState(project, runId);
    const storedThreadId = resumableThreadId(saved);
    const prompt = pending?.trim() || this.config.initialPrompt.trim();
    const objective = nativeGoalObjective(prompt);
    const clarify = prompt.startsWith("/clarify ");
    // Keep the existing local thread selection behavior for explicit goals.
    // The app-server, not this cached objective, determines native goal state.
    const savedObjective = nativeInfo.goal === null ? null : nativeInfo.goal?.objective ?? saved.goal_objective;
    const threadId = clarify || (objective !== null && savedObjective !== objective) ? null : storedThreadId;
    const resumeOnly = !prompt && (Boolean(threadId) || Boolean(this.config.keepAlive));
    if (!prompt && !resumeOnly) {
      await recordProgress(project, "idle", "No saved Codex thread or pending input.");
      return 0;
    }
    const manager = this.config.dryRun ? null : this.config.authManager ?? null;
    const backend = manager && (await manager.listAccounts()).length > 0 ? manager : null;
    const release = backend ? await backend.acquireRoutingLease() : null;
    let result: CodexRunResult;
    try {
      if (!this.config.dryRun) await this.applyPendingAuth(project, runId, backend);
      result = await runWithAccountRouting(backend, {
        prompt, threadId, resume: Boolean(threadId), resumeOnly,
        reactivateGoal: resumeOnly ? "user" : undefined,
        clarify,
        keepAlive: Boolean(this.config.keepAlive) && !clarify,
      }, async attempt => {
        const options = applySessionSettings(this.config.appServerOptions, await readSessionSettings(project, runId));
        return this.createRunner(options).run({ ...attempt, project, runId });
      }, async () => (await readSessionSettings(project, runId)).autoRoute !== false,
      async (from,to) => {
        await recordProgress(project,"account-route","Account route: " + from + " -> " + to + "; reconnecting native thread");
        if (this.config.sessionConsole) console.log("[supercodex] account route: " + from + " -> " + to);
      });
    } finally { await release?.(); }
    const resultThread = result.threadId ?? threadId ?? null;
    const sameThread = Boolean(resultThread && resultThread === saved.thread_id);
    await saveSessionRecord(project, {
      thread_id: resultThread,
      ...(sameThread ? { nativeSessionPath: saved.nativeSessionPath, title: saved.title, preview: saved.preview } : {}),
      turn_id: result.turnId ?? null,
      goal_objective: objective ?? (sameThread ? saved.goal_objective : undefined),
      goal_status: result.goalStatus ?? null,
      lastClassification: result.classification,
      lastEventLog: result.eventLogPath,
      lastStderrLog: result.stderrPath,
      // Real executions already record these diagnostics in runtime.json.
      // Dry runs have no App Server runtime record.
      ...(this.config.dryRun ? {
        lastReturnCode: result.returnCode,
        lastPromptLog: result.promptPath,
        lastCommand: result.command.join(" "),
      } : {}),
      dryRun: this.config.dryRun || undefined,
    }, runId);
    return result.returnCode;
  }

  private createRunner(options: AppServerOptions): Runner {
    if (this.injectedRunner) {
      return this.injectedRunner;
    }
    return this.config.dryRun ? new DryRunRunner(options) : new AppServerRunner(options, this.config.authManager);
  }

  private async applyPendingAuth(project: string, runId: string, backend: CodexAuthManager | null): Promise<void> {
    const pendingAuth = await consumePendingAuthName(project, runId);
    if (!pendingAuth) {
      return;
    }
    const manager = this.config.authManager;
    if (!manager) {
      await recordProgress(project, "auth-switch-skipped", `Requested auth '${pendingAuth}' but no auth manager is configured.`);
      return;
    }
    if (!backend) throw new Error("Account is not registered: " + pendingAuth);
    // The session already holds the shared credential lease.
    await backend.activateRoutedAccount(pendingAuth);
    await recordProgress(project, "auth-switch", `Applied requested Codex auth account '${pendingAuth}' before starting the next turn.`);
  }

  private async handleQueuedControlsBeforeTurn(project: string, runId: string): Promise<string | null> {
    const messages: string[] = [];
    for (const pending of await readPendingControls(project, runId)) {
      if (pending.action === "steer" && typeof pending.message === "string" && pending.message.trim()) {
        messages.push(pending.message.trim());
        await markControlHandled(project, pending, runId);
        continue;
      }
      if (pending.action === "pause" || pending.action === "resume" || pending.action === "interrupt") {
        // Live execution controls never become a new user message on reconnect.
        await markControlHandled(project, pending, runId);
      }
    }
    return messages.join("\n\n") || null;
  }

}

export function resumableThreadId(sessionState: Record<string, unknown>): string | null {
  if (sessionState.dryRun) {
    return null;
  }
  const candidate = typeof sessionState.thread_id === "string" ? sessionState.thread_id : null;
  return candidate?.trim() ? candidate : null;
}

