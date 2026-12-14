import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import {randomUUID} from "node:crypto";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { mkdir, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { CodexAuthManager } from "./auth.js";
import { markControlHandled, markControlObserved, readPendingControls } from "./control.js";
import { appendLog, nowIso, writeTextAtomic } from "./fs-utils.js";
import {
  captureInteractionRequest,
  expireInteractionRequests,
  isInteractionRequest,
  markInteractionHandled,
  readInteractionResponses,
  summarizeInteraction,
} from "./interactions.js";
import { summarizeAppServerNotification } from "./app-server-events.js";
import { shouldSuppressCodexStderr } from "./codex-stderr.js";
import { patchSupervisorSettings, readSupervisorSettings, type SupervisorRuntimeSettings } from "./settings.js";
import type { CodexApprovalPolicy, CodexRunResult, CodexSandboxMode, JsonObject, NativeGoalStatus, ReasoningEffort } from "./types.js";
import { saveSupervisorRuntime } from "./workspace.js";
import { clarificationPrompt } from "./clarification.js";
import { parseNativeRpc, saveNativeRpcResult } from "./native-rpc.js";
import { loadNativeModels, saveNativeModels, type NativeModel } from "./native-models.js";
import { catalogScope, writeCatalogCache } from "./model-catalog.js";
import { NativeSessionProjection, saveNativeSessionInfo } from "./native-session-info.js";
import { redactNativeValue } from "./native-events.js";

export { summarizeAppServerNotification } from "./app-server-events.js";

export interface AppServerOptions {
  codexBin: string;
  codexArgsPrefix?: string[];
  model?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  sandbox: CodexSandboxMode | null;
  approvalPolicy: CodexApprovalPolicy | null;
  timeoutSeconds?: number | null;
  idleTimeoutSeconds?: number | null;
  startupTimeoutSeconds?: number | null;
  streamConsole: boolean;
}

export const defaultAppServerOptions: AppServerOptions = {
  codexBin: "codex",
  model: null,
  reasoningEffort: null,
  sandbox: null,
  approvalPolicy: null,
  timeoutSeconds: null,
  idleTimeoutSeconds: null,
  startupTimeoutSeconds: 180,
  streamConsole: true,
};

/** Unset permission fields are inherited independently from Codex. */
export function applySessionSettings(options: AppServerOptions, settings: SupervisorRuntimeSettings): AppServerOptions {
  return {
    ...options,
    model: typeof settings.model === "string" && settings.model.trim() ? settings.model.trim() : options.model,
    reasoningEffort: settings.reasoningEffort ?? options.reasoningEffort ?? null,
    sandbox: settings.sandbox === undefined ? options.sandbox : settings.sandbox,
    approvalPolicy: settings.approvalPolicy === undefined ? options.approvalPolicy : settings.approvalPolicy,
  };
}

type PendingRequest = {
  resolve: (value: JsonObject) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
};

type RequestId = string | number;

export class AppServerClient {
  private process: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<RequestId, PendingRequest>();
  private lineQueue: Promise<void> = Promise.resolve();
  private notificationHandlers: Array<(message: JsonObject) => void> = [];
  private serverRequestHandlers: Array<(message: JsonObject) => void | Promise<void>> = [];
  private exited = false;
  private exitCode: number | null = null;
  private exitSignal: NodeJS.Signals | null = null;
  private readonly stderrTail: string[] = [];
  private lastActivityAt = performance.now();
  private lastActivityKind = "spawn";

  constructor(
    private readonly options: AppServerOptions,
    private readonly project: string,
    private readonly stderrPath: string,
    private readonly eventLogPath: string,
    private readonly env?: NodeJS.ProcessEnv,
  ) {}

  command(): string[] {
    return [this.options.codexBin, ...(this.options.codexArgsPrefix??[]), "app-server", "--listen", "stdio://"];
  }

  spawnCommand(): string[] {
    const invocation = resolveCodexInvocation(this.options.codexBin);
    return [invocation.command, ...invocation.argsPrefix, ...(this.options.codexArgsPrefix??[]), "app-server", "--listen", "stdio://"];
  }

  async start(signal?:AbortSignal): Promise<JsonObject> {
    signal?.throwIfAborted();
    await mkdir(join(this.project, ".supercodex", "logs", "supercodex"), { recursive: true });
    signal?.throwIfAborted();
    const command = this.spawnCommand();
    const bin = command[0]!;
    const args = command.slice(1);
    const proc = spawn(bin, args, {
      cwd: this.project,
      env: this.env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.process = proc;
    proc.stdin.on("error",()=>undefined);
    proc.on("error", error => {
      this.exited = true;
      for (const pending of this.pending.values()) { clearTimeout(pending.timeout); pending.reject(error); }
      this.pending.clear();
    });
    proc.on("exit", (code, signal) => {
      this.exited = true;
      this.exitCode = code;
      this.exitSignal = signal;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timeout);
        pending.reject(new Error(`codex app-server exited before completing request. ${this.exitSummary()}\n${this.stderrText()}`));
      }
      this.pending.clear();
    });

    createInterface({ input: proc.stdout }).on("line", (line) => {
      this.lineQueue = this.lineQueue.then(() => this.handleLine(line)).catch((error) => {
        if (this.options.streamConsole) {
          console.error(`[supercodex] failed to process app-server output: ${error instanceof Error ? error.message : String(error)}`);
        }
      });
    });
    createInterface({ input: proc.stderr }).on("line", (line) => {
      const suppress = shouldSuppressCodexStderr(line);
      if (!suppress) {
        this.recordActivity("stderr");
        this.recordStderrLine(line);
      }
      void appendLog(this.stderrPath, `${line}\n`).catch(() => undefined);
      if (this.options.streamConsole && !suppress) {
        console.error(`[codex app-server] ${line}`);
      }
    });

    const init = await this.request(
      "initialize",
      {
        clientInfo: { name: "supercodex", title: "SuperCodex", version: "0.2.0" },
        capabilities: { experimentalApi: true },
      },
      (this.options.startupTimeoutSeconds ?? 180) * 1000,
    );
    this.notify("initialized");
    return init;
  }

  onNotification(handler: (message: JsonObject) => void): void {
    this.notificationHandlers.push(handler);
  }

  onServerRequest(handler: (message: JsonObject) => void | Promise<void>): void {
    this.serverRequestHandlers.push(handler);
  }

  request(method: string, params?: unknown, timeoutMs = 300_000): Promise<JsonObject> {
    if (this.exited || !this.process?.stdin.writable) {
      return Promise.reject(new Error("codex app-server is not running"));
    }
    const id = this.nextId++;
    const payload = params === undefined ? { method, id } : { method, id, params };
    return new Promise((resolvePromise, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for app-server response to ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject, timeout });
      this.process!.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  notify(method: string, params?: unknown): void {
    if (!this.process?.stdin.writable) {
      return;
    }
    const payload = params === undefined ? { method } : { method, params };
    this.process.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  respond(id: RequestId, result: unknown): void {
    if (!this.process?.stdin.writable) {
      return;
    }
    this.process.stdin.write(`${JSON.stringify({ id, result })}\n`);
  }

  respondError(id: RequestId, code: number, message: string): void {
    if (this.process?.stdin.writable) this.process.stdin.write(JSON.stringify({ id, error: { code, message } }) + "\n");
  }

  async stop(): Promise<void> {
    const proc = this.process;
    if (!proc) {
      return;
    }
    // A routed account must not overwrite credentials while the old host is
    // still shutting down. Close stdin first, then terminate if necessary.
    if (!this.exited && proc.exitCode === null && proc.signalCode === null) {
      await new Promise<void>((done) => {
        let timer: ReturnType<typeof setTimeout>;
        const finish = () => { clearTimeout(timer); proc.removeListener("close", finish); done(); };
        proc.once("close", finish);
        timer = setTimeout(() => { if (!this.exited) proc.kill("SIGKILL"); }, 3000);
        proc.stdin.end();
      });
    }
    await this.lineQueue;
    this.process = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("Codex app-server connection closed"));
    }
    this.pending.clear();
  }

  hasExited(): boolean {
    return this.exited;
  }

  exitSummary(): string {
    if (!this.exited) {
      return "codex app-server is still running";
    }
    return `codex app-server exited code=${this.exitCode ?? "null"} signal=${this.exitSignal ?? "null"}`;
  }

  stderrText(): string {
    return this.stderrTail.join("\n");
  }

  idleSeconds(): number {
    return (performance.now() - this.lastActivityAt) / 1000;
  }

  lastActivitySummary(): string {
    return this.lastActivityKind;
  }

  private async handleLine(line: string): Promise<void> {
    this.recordActivity("stdout");
    let message: JsonObject;
    try {
      message = JSON.parse(line) as JsonObject;
    } catch {
      if (this.options.streamConsole) {
        console.log(`[codex app-server] ${line}`);
      }
      return;
    }
    await appendLog(this.eventLogPath, JSON.stringify(redactNativeValue(message))+"\n");
    this.recordActivity(typeof message.method === "string" ? message.method : typeof message.id === "number" ? "response" : "stdout-json");
    if (typeof message.id === "number" || typeof message.id === "string") {
      // Server-initiated requests have an independent ID space.
      if (typeof message.method === "string") {
        for (const handler of this.serverRequestHandlers) await handler(message);
        return;
      }
      const pending = this.pending.get(message.id);
      if (pending) {
        clearTimeout(pending.timeout);
        this.pending.delete(message.id);
        if (message.error) {
          pending.reject(new Error(JSON.stringify(message.error)));
        } else {
          pending.resolve((message.result ?? {}) as JsonObject);
        }
        return;
      }
      return;
    }
    for (const handler of this.notificationHandlers) {
      handler(message);
    }
  }

  private recordStderrLine(line: string): void {
    this.stderrTail.push(line);
    if (this.stderrTail.length > 200) {
      this.stderrTail.shift();
    }
  }

  private recordActivity(kind: string): void {
    this.lastActivityAt = performance.now();
    this.lastActivityKind = kind;
  }
}

/**
 * Metadata-only connection for the empty workspace. Never start/resume a
 * thread, send a turn, set a goal, or write Codex configuration.
 */
export interface NativeMetadataClient {
  request(method:string,params?:unknown,timeoutMs?:number):Promise<JsonObject>;
}
export async function withNativeMetadata<T>(project:string,options:AppServerOptions,manager:CodexAuthManager|null|undefined,read:(client:NativeMetadataClient)=>Promise<T>,signal?:AbortSignal):Promise<T>{
  const dir=await mkdtemp(join(tmpdir(),"supercodex-native-metadata-"));
  let release:(()=>Promise<void>)|null=null;
  let client:AppServerClient|undefined;
  let shutdown:Promise<void>|undefined;
  const stop=()=>shutdown??=(client?.stop()??Promise.resolve());
  const abort=()=>{void stop().catch(()=>{});};
  try{
    signal?.throwIfAborted();
    if(manager&&(await manager.listAccounts()).length)release=await manager.acquireRoutingLease();
    signal?.throwIfAborted();
    client=new AppServerClient({...options,streamConsole:false,startupTimeoutSeconds:Math.min(options.startupTimeoutSeconds??15,15)},
      project,join(dir,"stderr.log"),join(dir,"events.jsonl"),manager?{...process.env,CODEX_HOME:manager.codexHome}:process.env);
    signal?.addEventListener("abort",abort,{once:true});
    await client.start(signal);
    signal?.throwIfAborted();
    return await read(client);
  }finally{
    signal?.removeEventListener("abort",abort);
    try{await stop();}finally{await release?.();await rm(dir,{recursive:true,force:true}).catch(()=>undefined);}
  }
}

export function queryNativeModelCatalog(project:string,options:AppServerOptions,manager?:CodexAuthManager|null,signal?:AbortSignal):Promise<NativeModel[]>{
  return withNativeMetadata(project,options,manager,loadNativeModels,signal);
}

export class AppServerRunner {
  constructor(
    private readonly options: AppServerOptions = defaultAppServerOptions,
    private readonly authManager?: CodexAuthManager | null,
  ) {}

  async run(input: {
    prompt: string;
    project: string;
    threadId?: string | null;
    resume?: boolean;
    runId?: string | null;
    reactivateGoal?: "user" | "automatic";
    resumeOnly?: boolean;
    clarify?: boolean;
    recoveryAfterLimit?: boolean;
    interruptedTurnId?: string | null;
    keepAlive?: boolean;
  }): Promise<CodexRunResult> {
    const project = resolve(input.project);
    const logDir = join(project, ".supercodex", "logs", "supercodex");
    await mkdir(logDir, { recursive: true });
    const stamp = nowIso().replaceAll(":", "-")+"-"+randomUUID().slice(0,8);
    const promptPath = join(logDir, `${stamp}-prompt.md`);
    const eventLogPath = join(logDir, `${stamp}-app-server.jsonl`);
    const stderrPath = join(logDir, `${stamp}-app-server-stderr.log`);
    await writeTextAtomic(promptPath, input.prompt);
    await writeFile(eventLogPath, "", "utf8");
    await writeFile(stderrPath, "", "utf8");

    // Use Codex's own persisted configuration and credentials; do not rewrite
    // config.toml or rotate accounts as a side effect of opening a session.
    const env = this.authManager ? { ...process.env, CODEX_HOME: this.authManager.codexHome } : process.env;
    const client = new AppServerClient(this.options, project, stderrPath, eventLogPath, env);
    const started = performance.now();
    let activeThreadId = input.threadId ?? null;
    let activeTurnId: string | null = null;
    let classification = "failed";
    let returnCode = 1;
    let operatorMessage: string | null = null;
    let controlId: string | null = null;
    let goalStatus: NativeGoalStatus | undefined;
    let rateLimitResetAt: number | null = null;
    let requestedAuthName: string | undefined;
    const goalTurns = new GoalTurnJournal();
    const nativeInfo = new NativeSessionProjection();
    let infoWrite = Promise.resolve();
    let modelLoad: Promise<void> | undefined;
    const liveRequests = new Set<string>();
    const rpcTasks = new Set<Promise<void>>();
    let clarificationQuestions = 0;
    const command = client.command();

    if (this.options.streamConsole) {
      console.log(`[supercodex] codex app-server command: ${formatCommand(command)}`);
      console.log(`[supercodex] prompt log: ${promptPath}`);
      console.log(`[supercodex] event log: ${eventLogPath}`);
      console.log(`[supercodex] stderr log: ${stderrPath}`);
      if (env.CODEX_HOME) {
        console.log(`[supercodex] CODEX_HOME: ${env.CODEX_HOME}`);
      }
    }

    try {
      await expireInteractionRequests(project, input.runId);
      await saveSupervisorRuntime(
        project,
        {
          status: "starting",
          thread_id: activeThreadId,
          turn_id: activeTurnId,
          eventLogPath,
          stderrPath,
          promptPath,
          command: formatCommand(command),
          startedAt: nowIso(),
        },
        input.runId,
      );
      client.onServerRequest(async (message) => {
        if (!isInteractionRequest(message)) {
          if (this.options.streamConsole) {
            console.error(`[codex interaction] unsupported server request ${String(message.method ?? "unknown")}`);
          }
          if (typeof message.id === "string" || typeof message.id === "number") client.respondError(message.id, -32601, "Unsupported client request: " + String(message.method));
          return;
        }
        if (input.clarify && message.method === "item/tool/requestUserInput") {
          const params = isPlainObject(message.params) ? message.params : {};
          const count = Array.isArray(params.questions) ? params.questions.length : 0;
          if (clarificationQuestions + count > 10) {
            if (typeof message.id === "string" || typeof message.id === "number") client.respondError(message.id, -32602, "Clarification limit of 10 questions reached. Summarize using confirmed facts and reasonable assumptions.");
            return;
          }
          clarificationQuestions += count;
        }
        const interaction = await captureInteractionRequest(project, message, input.runId);
        liveRequests.add(interaction.id);
        if (this.options.streamConsole) {
          console.error(`[codex interaction] ${summarizeInteraction(interaction)}`);
          console.error(`[codex interaction] respond in TUI with /approve, /approve-session, /deny, /cancel, or /answer <text>`);
        }
      });
      client.onNotification((message) => {
        goalTurns.observe(message);
        if (nativeInfo.consume(message)) {
          const snapshot = nativeInfo.snapshot();
          infoWrite = infoWrite.then(()=>saveNativeSessionInfo(project,input.runId,snapshot)).catch(()=>undefined);
        }
        if (message.method === "account/rateLimits/updated" && isPlainObject(message.params)) {
          const limits = message.params.rateLimits;
          if (isPlainObject(limits)) {
            for (const window of [limits.primary, limits.secondary]) {
              if (isPlainObject(window) && typeof window.usedPercent === "number" && window.usedPercent >= 100 && typeof window.resetsAt === "number") {
                rateLimitResetAt = Math.max(rateLimitResetAt ?? 0, window.resetsAt * 1000);
              }
            }
          }
        }
        if (this.options.streamConsole) {
          streamNotificationSummary(message);
        }
        if (message.method === "item/agentMessage/delta" && this.options.streamConsole && isPlainObject(message.params)) {
          const delta = typeof message.params.delta === "string" ? message.params.delta : "";
          if (delta) {
            process.stdout.write(delta);
          }
        }
      });

      await client.start();
      modelLoad=(async()=>{
        const scope=await catalogScope(project,this.options,this.authManager,env);
        const models=await loadNativeModels(client);
        // Publish the actual model/list response, even if Codex refreshed its credentials.
        await saveNativeModels(project,input.runId,models,scope.key);
        await writeCatalogCache(project,scope,models).catch(()=>{});
      })().catch(()=>undefined);
      const restrictions = input.clarify ? { sandbox: "read-only", approvalPolicy: "never" } : {};
      const threadResponse = input.resume && input.threadId
        ? await client.request("thread/resume", { ...this.threadResumeParams(input.threadId, project), ...restrictions })
        : await client.request("thread/start", { ...this.threadStartParams(project), ...restrictions });
      const thread = isPlainObject(threadResponse.thread) ? threadResponse.thread : {};
      activeThreadId = typeof thread.id === "string" ? thread.id : activeThreadId;
      if (!activeThreadId) {
        throw new Error("app-server did not return a thread id");
      }
      nativeInfo.setRoot(activeThreadId);
      await infoWrite;
      await saveNativeSessionInfo(project,input.runId,nativeInfo.snapshot());
      await saveSupervisorRuntime(
        project,
        {
          status: "thread-started",
          thread_id: activeThreadId,
          turn_id: activeTurnId,
          eventLogPath,
          stderrPath,
          promptPath,
          command: formatCommand(command),
          startedAt: nowIso(),
        },
        input.runId,
      );

      const seen = new Set<string>();
      let current = {
        prompt: input.prompt, resume: Boolean(input.resume), resumeOnly: Boolean(input.resumeOnly),
        reactivateGoal: input.reactivateGoal, recoveryAfterLimit: Boolean(input.recoveryAfterLimit),
      };
      while (true) {
        goalStatus = undefined;
        let completion: JsonObject;
        let goalObjective = parseGoalObjectiveFromPrompt(current.prompt.trim());
        if (current.resumeOnly) {
          const savedGoal = await findNativeGoal(client, activeThreadId);
          goalObjective = savedGoal?.objective ?? null;
        }
        const saveRunning = async (turnId: string) => {
          activeTurnId = turnId;
          seen.add(turnId);
          await saveSupervisorRuntime(project, {
            status: "running", thread_id: activeThreadId, turn_id: turnId,
            eventLogPath, stderrPath, promptPath, command: formatCommand(command),
            startedAt: nowIso(),
          }, input.runId);
        };
        const setOperator = (message: string | null, id: string | null) => {
          operatorMessage = message;
          controlId = id;
        };
        if (goalObjective !== null) {
          const result = await this.runGoalLifecycle({
            client, project, runId: input.runId, threadId: activeThreadId,
            objective: goalObjective, resume: current.resume,
            reactivateGoal: current.reactivateGoal, journal: goalTurns, saveRunning, setOperator, liveRequests, rpcTasks, completedTurns: seen,
          });
          completion = result.completion;
          goalStatus = result.goalStatus;
        } else {
          const existingGoal = current.resume ? await findNativeGoal(client, activeThreadId) : null;
          let turnId: string | null = null;
          if (current.resumeOnly) {
            turnId = goalTurns.next(activeThreadId, seen) ?? await findRunningTurn(client, activeThreadId);
            if (!turnId && current.recoveryAfterLimit) {
              const history=await client.request("thread/read",{threadId:activeThreadId,includeTurns:true},10_000);
              const thread=isPlainObject(history.thread)?history.thread:{};
              const persisted=Array.isArray(thread.turns)&&thread.turns.some(t=>isPlainObject(t)&&t.id===input.interruptedTurnId);
              if(!input.interruptedTurnId||!persisted)throw Error("Previous submission was not confirmed in native history. Re-enter the instruction rather than replaying it automatically.");
              const resumed = await client.request("turn/start", {
                threadId: activeThreadId,
                input: textTurnInput("Continue the last interrupted request from the current conversation and worktree. Inspect existing changes before repeating any actions."),
                ...(this.options.reasoningEffort ? { effort: this.options.reasoningEffort } : {}),
              });
              if (isPlainObject(resumed.turn) && typeof resumed.turn.id === "string") turnId = resumed.turn.id;
              if (!turnId) throw new Error("Codex did not return a continuation turn ID.");
            }
          } else {
            const text = input.clarify ? clarificationPrompt(current.prompt.replace(/^\/clarify\s+/, "")) : current.prompt;
            const turnResponse = await client.request("turn/start", {
              threadId: activeThreadId, input: textTurnInput(text),
              ...await this.nextTurnOverrides(project, input.runId, Boolean(input.clarify)),
            });
            const turn = isPlainObject(turnResponse.turn) ? turnResponse.turn : {};
            turnId = typeof turn.id === "string" ? turn.id : null;
            if (!turnId) throw new Error("app-server did not return a turn id");
          }
          if (turnId) {
            const targetThread = activeThreadId;
            const targetTurn = turnId;
            await saveRunning(targetTurn);
            completion = await this.waitForTurnCompletion({
              client, project, runId: input.runId, threadId: targetThread, turnId: targetTurn,
              initialCompletion: goalTurns.completion(targetThread, targetTurn),
              readCompletion: () => goalTurns.completion(targetThread, targetTurn),
              nativeGoal: existingGoal?.status === "active", setOperator, liveRequests, rpcTasks,
            });
            const finished = isPlainObject(completion.turn) ? completion.turn.status : null;
            if (finished === "completed" && !input.clarify) {
              const nativeGoal = await findNativeGoal(client, targetThread);
              if (nativeGoal?.status === "active") {
                const result = await this.runGoalLifecycle({
                  client, project, runId: input.runId, threadId: targetThread,
                  objective: nativeGoal.objective, resume: true, journal: goalTurns,
                  saveRunning, setOperator, completedTurns: seen, liveRequests, rpcTasks,
                });
                completion = result.completion;
                goalStatus = result.goalStatus;
              } else goalStatus = nativeGoal?.status;
            }
          } else completion = { turn: { status: "completed" } };
        }
        const completedTurn = isPlainObject(completion.turn) ? completion.turn : {};
        const status = String(completedTurn.status ?? "");
        const failure = status === "failed" ? this.classifyFailureWithDiagnostics(completedTurn.error ?? completion,client.stderrText()) : null;
        if(failure==="usage_limit") {classification="usage_limit";returnCode=1;}
        else if (goalStatus && goalStatus !== "active" && goalStatus !== "complete" && status !== "interrupted") {
          classification = goalStatus === "usageLimited" ? "usage_limit" : "goal_" + goalStatus;
          returnCode = 1;
        } else if (status === "completed") {
          classification = "success";
          returnCode = 0;
        } else if (status === "interrupted") {
          classification = "operator_interrupt";
          returnCode = 130;
        } else {
          classification = this.classifyFailureWithDiagnostics(completedTurn.error ?? completion, client.stderrText());
          returnCode = 1;
        }
        // A managed connection remains available for native RPC, questions,
        // and subsequent user turns even when Codex is idle.
        if (!input.keepAlive || input.clarify || completion.closeSession === true ||
            !["success", "operator_interrupt", "goal_paused", "goal_blocked", "goal_budgetLimited"].includes(classification)) break;
        activeTurnId = null;
        await saveSupervisorRuntime(project, {
          status: "connected", classification, goal_status: goalStatus,
          thread_id: activeThreadId, turn_id: null, eventLogPath, stderrPath, promptPath,
          command: formatCommand(command),
        }, input.runId);
        const action = await this.waitForIdleAction({
          client, project, runId: input.runId, threadId: activeThreadId,
          journal: goalTurns, seen, liveRequests, rpcTasks,
        });
        if (action.kind === "close") break;
        if (action.kind === "auth") {
          requestedAuthName = action.name;
          classification = "auth_switch";
          returnCode = 0;
          break;
        }
        current = {
          prompt: action.kind === "message" ? action.text : "",
          resume: true, resumeOnly: action.kind !== "message",
          reactivateGoal: action.kind === "resume" ? "user" : undefined,
          recoveryAfterLimit: false,
        };
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      await appendLog(stderrPath, `${text}\n`).catch(() => undefined);
      classification = this.classifyFailureWithDiagnostics(text, client.stderrText());
      if (this.options.streamConsole) {
        console.error(`[supercodex] app-server error: ${text}`);
      }
      returnCode = classification === "session_not_found" ? 2 : 1;
    } finally {
      await saveSupervisorRuntime(
        project,
        {
          status: "finished",
          classification,
          goal_status: goalStatus,
          returnCode,
          thread_id: activeThreadId,
          turn_id: activeTurnId,
          eventLogPath,
          stderrPath,
          promptPath,
          command: formatCommand(command),
          durationSeconds: (performance.now() - started) / 1000,
        },
        input.runId,
      ).catch(() => undefined);
      await client.stop();
      await modelLoad;
      await infoWrite;
      await Promise.allSettled([...rpcTasks]);
      await expireInteractionRequests(project, input.runId).catch(() => undefined);
    }

    return {
      returnCode,
      classification,
      goalStatus,
      rateLimitResetAt,
      requestedAuthName,
      promptPath,
      eventLogPath,
      stderrPath,
      threadId: activeThreadId,
      turnId: activeTurnId,
      durationSeconds: (performance.now() - started) / 1000,
      command,
      operatorMessage,
      controlId,
    };
  }

  private threadStartParams(project: string): JsonObject {
    return {
      cwd: project,
      model: this.options.model ?? null,
      ...(this.options.approvalPolicy ? { approvalPolicy: this.options.approvalPolicy } : {}),
      ...(this.options.sandbox ? { sandbox: this.options.sandbox } : {}),
      ...(this.options.reasoningEffort ? { config: { model_reasoning_effort: this.options.reasoningEffort } } : {}),
      serviceName: "supercodex",
      sessionStartSource: "startup",
    };
  }

  private threadResumeParams(threadId: string, project: string): JsonObject {
    return {
      threadId,
      cwd: project,
      model: this.options.model ?? null,
      ...(this.options.approvalPolicy ? { approvalPolicy: this.options.approvalPolicy } : {}),
      ...(this.options.sandbox ? { sandbox: this.options.sandbox } : {}),
      ...(this.options.reasoningEffort ? { config: { model_reasoning_effort: this.options.reasoningEffort } } : {}),
    };
  }

  // One app-server connection owns the entire goal, not one turn. Subscribe
  // before thread/start or thread/resume; a continuation may start in the RPC.
  private async runGoalLifecycle(input: {
    client: AppServerClient;
    project: string;
    runId?: string | null;
    threadId: string;
    objective: string;
    resume: boolean;
    reactivateGoal?: "user" | "automatic";
    journal: GoalTurnJournal;
    completedTurns?: Set<string>;
    liveRequests?: Set<string>;
    rpcTasks?: Set<Promise<void>>;
    saveRunning: (turnId: string) => Promise<void>;
    setOperator: (message: string | null, id: string | null) => void;
  }): Promise<{ completion: JsonObject; goalStatus: NativeGoalStatus }> {
    const { client, threadId, objective, journal } = input;
    const started = performance.now();
    let idleSince = started;
    let goal = await ensureNativeGoal(client, threadId, objective, input.resume, input.reactivateGoal);
    const seen = input.completedTurns ?? new Set<string>();
    while (true) {
      // Notifications are authoritative for fast turns; reconcile with a read
      // when attaching to a turn that was already running before this process.
      let turnId = journal.next(threadId, seen);
      if (!turnId) {
        const response = await client.request("thread/read", { threadId, includeTurns: true }, 10_000);
        const thread = isPlainObject(response.thread) ? response.thread : {};
        const turns = Array.isArray(thread.turns) ? thread.turns : [];
        const running = [...turns].reverse().find((item) => isPlainObject(item) && item.status === "inProgress" && typeof item.id === "string");
        turnId = journal.next(threadId, seen) ?? (isPlainObject(running) && typeof running.id === "string" && !seen.has(running.id) ? running.id : null);
      }
      if (turnId) {
        seen.add(turnId);
        await input.saveRunning(turnId);
        const completion = await this.waitForTurnCompletion({
          client, project: input.project, runId: input.runId, threadId, turnId,
          initialCompletion: journal.completion(threadId, turnId),
          readCompletion: () => journal.completion(threadId, turnId),
          nativeGoal: true, setOperator: input.setOperator, liveRequests: input.liveRequests, rpcTasks: input.rpcTasks,
        });
        const turn = isPlainObject(completion.turn) ? completion.turn : {};
        if (turn.status !== "completed") {
          // Do not convert a failed/interrupted turn into success just because
          // a goal was marked complete before that turn finished.
          const latest = await findNativeGoal(client, threadId).catch(() => null);
          return { completion, goalStatus: latest?.status ?? "active" };
        }
        goal = await readNativeGoal(client, threadId, objective);
        idleSince = performance.now();
        continue;
      }
      if (goal.status !== "active") {
        return { goalStatus: goal.status, completion: {
          turn: { status: goal.status === "complete" ? "completed" : "failed" },
        } };
      }

      // Idle between native continuations: do not race the host by issuing an
      // empty turn/start. Keep servicing operator controls and fail explicitly
      // if the host never admits another turn.
      for (const pending of await readPendingControls(input.project, input.runId)) {
        if (pending.action === "rpc") {
          await this.launchNativeRpc(client, input.project, input.runId, threadId, pending, input.rpcTasks);
          continue;
        }
        if (pending.action === "close_session") {
          await client.request("thread/goal/set", { threadId, status:"paused", origin:"user" });
          await markControlHandled(input.project,pending,input.runId);
          return {goalStatus:"paused",completion:{turn:{status:"interrupted"},closeSession:true}};
        }
        if (pending.action !== "interrupt" && pending.action !== "pause") continue;
        const observed = await markControlObserved(input.project, pending, input.runId);
        if (observed.action === "interrupt" || observed.action === "pause") {
          await client.request("thread/goal/set", { threadId, status: "paused", origin: "user" });
          await markControlHandled(input.project, pending, input.runId);
          input.setOperator(typeof observed.message === "string" ? observed.message : null, observed.id);
          return { goalStatus: "paused", completion: { turn: { status: "interrupted" } } };
        }
        // Leave steering and other controls queued for the next active turn.
      }
      if (client.hasExited()) throw new Error(client.exitSummary() + "\n" + client.stderrText());
      if ((this.options.timeoutSeconds && performance.now() - started >= this.options.timeoutSeconds * 1000) ||
          performance.now() - idleSince >= (this.options.idleTimeoutSeconds ?? 60) * 1000) {
        throw new Error("Timed out waiting for an active native goal continuation");
      }
      await sleep(500);
      goal = await readNativeGoal(client, threadId, objective);
    }
  }

  private async nextTurnOverrides(project: string, runId?: string | null, clarify=false): Promise<JsonObject> {
    const settings = await readSupervisorSettings(project, runId);
    // null clears SuperCodex's override; omitted fields inherit the native thread.
    const effort = settings.reasoningEffort===null?undefined:settings.reasoningEffort??this.options.reasoningEffort;
    const model = settings.model===null?undefined:settings.model??this.options.model;
    const sandbox = settings.sandbox === undefined ? this.options.sandbox : settings.sandbox;
    const sandboxPolicy=clarify?{type:"readOnly",networkAccess:false}:sandbox==="danger-full-access"?{type:"dangerFullAccess"}:sandbox==="read-only"?{type:"readOnly",networkAccess:false}:sandbox==="workspace-write"?{type:"workspaceWrite",writableRoots:[project],networkAccess:false,excludeTmpdirEnvVar:false,excludeSlashTmp:false}:null;
    const approval = clarify ? "never" : settings.approvalPolicy === undefined ? this.options.approvalPolicy : settings.approvalPolicy;
    return { ...(effort ? {effort} : {}), ...(model ? {model} : {}), ...(sandboxPolicy?{sandboxPolicy}:{}), ...(approval?{approvalPolicy:approval}:{}) };
  }

  private async waitForIdleAction(input: {
    client: AppServerClient; project: string; runId?: string | null; threadId: string;
    journal: GoalTurnJournal; seen: Set<string>; liveRequests: Set<string>; rpcTasks: Set<Promise<void>>;
  }): Promise<{kind:"close"} | {kind:"auth";name:string} | {kind:"message";text:string} | {kind:"resume"} | {kind:"native-turn"}> {
    const {client,project,runId,threadId} = input;
    while (!client.hasExited()) {
      for (const response of await readInteractionResponses(project,runId)) {
        if (!input.liveRequests.delete(response.id)) continue;
        client.respond(response.requestId,response.response);
        await markInteractionHandled(project,response,runId);
      }
      for (const pending of await readPendingControls(project,runId)) {
        if (pending.action === "rpc") {
          await this.launchNativeRpc(client,project,runId,threadId,pending,input.rpcTasks);
          continue;
        }
        if (pending.action === "close_session") {
          await markControlHandled(project,pending,runId);
          return {kind:"close"};
        }
        if (pending.action === "steer" && pending.message?.trim()) {
          await markControlObserved(project,pending,runId);
          await markControlHandled(project,pending,runId);
          return {kind:"message",text:pending.message.trim()};
        }
        if (pending.action === "resume") {
          await markControlHandled(project,pending,runId);
          return {kind:"resume"};
        }
        if(pending.action==="pause"){
          const goal=await findNativeGoal(client,threadId);
          if(goal?.status==="active")await client.request("thread/goal/set",{threadId,status:"paused",origin:"user"});
          await markControlHandled(project,pending,runId);continue;
        }
        if (pending.action === "set_settings" && isPlainObject(pending.settings)) {
          await patchSupervisorSettings(project,pending.settings,runId);
        }
        if (pending.action === "auth_use" && pending.authName) {
          await patchSupervisorSettings(project,{pendingAuthName:pending.authName},runId);
        }
        await markControlHandled(project,pending,runId);
      }
      const settings = await readSupervisorSettings(project,runId);
      if (settings.pendingAuthName) {
        await patchSupervisorSettings(project,{pendingAuthName:null},runId);
        return {kind:"auth",name:settings.pendingAuthName};
      }
      // A native review, tool invocation or automatic continuation may start
      // while no user message is queued.
      if (input.journal.next(threadId,input.seen)) return {kind:"native-turn"};
      await sleep(250);
    }
    throw new Error(client.exitSummary());
  }

  private async launchNativeRpc(client: AppServerClient, project: string, runId: string | null | undefined, threadId: string,
    pending: Awaited<ReturnType<typeof readPendingControls>>[number], tasks?: Set<Promise<void>>): Promise<void> {
    await markControlObserved(project, pending, runId);
    // Don't await the RPC in the event/control pump: a native method may itself
    // need approval or user input before returning.
    const task = (async () => {
      const method = pending.rpcMethod ?? "";
      try {
        const parsed = parseNativeRpc(method + (pending.rpcParams === undefined ? "" : " " + JSON.stringify(pending.rpcParams)));
        const params = parsed.params ? { ...parsed.params } : undefined;
        if (params?.threadId === "$thread") params.threadId = threadId;
        const result = await client.request(parsed.method, params, 15_000);
        await saveNativeRpcResult(project, runId, { id: pending.id, method, result });
      } catch (error) {
        await saveNativeRpcResult(project, runId, { id: pending.id, method, error: error instanceof Error ? error.message : String(error) });
      } finally {
        await markControlHandled(project, pending, runId);
      }
    })();
    tasks?.add(task);
    void task.catch(error => console.error("[supercodex RPC]", error)).finally(() => tasks?.delete(task));
  }

  private async waitForTurnCompletion(input: {
    client: AppServerClient;
    project: string;
    runId?: string | null;
    threadId: string;
    turnId: string;
    initialCompletion?: JsonObject | null;
    readCompletion?: () => JsonObject | null;
    nativeGoal?: boolean;
    liveRequests?: Set<string>;
    rpcTasks?: Set<Promise<void>>;
    setOperator: (message: string | null, id: string | null) => void;
  }): Promise<JsonObject> {
    const started = performance.now();
    let nextHeartbeat = started + 30_000;
    let completed: JsonObject | null = input.initialCompletion ?? null;
    if (!input.readCompletion) input.client.onNotification((message) => {
      if (message.method === "turn/completed" && isPlainObject(message.params)) {
        const turn = isPlainObject(message.params.turn) ? message.params.turn : null;
        if (turn?.id === input.turnId) {
          completed = message.params;
        }
      }
    });
    while (!completed) {
      completed = input.readCompletion?.() ?? completed;
      if (completed) break;
      const usageLimitDuringCompaction = detectUsageLimitDuringCompaction(input.client.stderrText());
      if (usageLimitDuringCompaction) {
        await input.client.request("turn/interrupt", { threadId: input.threadId, turnId: input.turnId }).catch(() => ({}));
        return {
          turn: {
            id: input.turnId,
            status: "failed",
            error: {
              message: usageLimitDuringCompaction,
            },
          },
        };
      }
      const interactionResponses = await readInteractionResponses(input.project, input.runId);
      for (const response of interactionResponses) {
        if (input.liveRequests && !input.liveRequests.delete(response.id)) continue;
        input.client.respond(response.requestId, response.response);
        await markInteractionHandled(input.project, response, input.runId);
        if (this.options.streamConsole) {
          console.log(`[supercodex] answered Codex interaction ${response.id} with ${response.choiceId ?? "response"}`);
        }
      }

      const pendingControls = await readPendingControls(input.project, input.runId);
      for (const pending of pendingControls) {
        if (pending.action === "rpc") {
          await this.launchNativeRpc(input.client, input.project, input.runId, input.threadId, pending, input.rpcTasks);
          continue;
        }
        const observed = await markControlObserved(input.project, pending, input.runId);
        if (observed.action === "steer" && typeof observed.message === "string" && observed.message.trim()) {
          await input.client.request("turn/steer", {
            threadId: input.threadId,
            expectedTurnId: input.turnId,
            input: [{ type: "text", text: observed.message, text_elements: [] }],
          });
          await markControlHandled(input.project, pending, input.runId);
          continue;
        }
        if (observed.action === "close_session" || observed.action === "interrupt") {
          input.setOperator(typeof observed.message === "string" ? observed.message : null, observed.id);
          if (input.nativeGoal) await input.client.request("thread/goal/set", { threadId: input.threadId, status: "paused", origin: "user" });
          await input.client.request("turn/interrupt", { threadId: input.threadId, turnId: input.turnId }).catch(() => ({}));
          await markControlHandled(input.project, pending, input.runId);
          return { turn: { id: input.turnId, status: "interrupted" }, closeSession: observed.action === "close_session" };
        }
        if (observed.action === "set_settings" && isPlainObject(observed.settings)) {
          await patchSupervisorSettings(input.project, observed.settings, input.runId);
          await markControlHandled(input.project, pending, input.runId);
          if (this.options.streamConsole) {
            console.log("[supercodex] settings updated; they will apply on the next Codex turn.");
          }
          continue;
        }
        if (observed.action === "auth_use" && typeof observed.authName === "string" && observed.authName.trim()) {
          await patchSupervisorSettings(input.project, { pendingAuthName: observed.authName.trim() }, input.runId);
          await markControlHandled(input.project, pending, input.runId);
          if (this.options.streamConsole) {
            console.log(`[supercodex] auth switch queued for next Codex turn: ${observed.authName.trim()}`);
          }
          continue;
        }
        if (observed.action === "pause" || observed.action === "resume") {
          if (input.nativeGoal) await input.client.request("thread/goal/set", { threadId: input.threadId, status: observed.action === "pause" ? "paused" : "active", origin: "user" });
          await markControlHandled(input.project, pending, input.runId);
          continue;
        }
      }
      const elapsedMs = performance.now() - started;
      if (this.options.timeoutSeconds && elapsedMs >= this.options.timeoutSeconds * 1000) {
        await input.client.request("turn/interrupt", { threadId: input.threadId, turnId: input.turnId }).catch(() => ({}));
        return { turn: { id: input.turnId, status: "failed", error: { message: "Timed out while waiting for Codex turn." } } };
      }
      if (this.options.idleTimeoutSeconds && input.client.idleSeconds() >= this.options.idleTimeoutSeconds) {
        await input.client.request("turn/interrupt", { threadId: input.threadId, turnId: input.turnId }).catch(() => ({}));
        return {
          turn: {
            id: input.turnId,
            status: "failed",
            error: {
              message: `Idle timeout while waiting for Codex turn: no app-server activity for ${Math.round(
                input.client.idleSeconds(),
              )}s; last activity=${input.client.lastActivitySummary()}.`,
            },
          },
        };
      }
      if (input.client.hasExited()) {
        return {
          turn: {
            id: input.turnId,
            status: "failed",
            error: {
              message: `${input.client.exitSummary()}\n${input.client.stderrText()}`,
            },
          },
        };
      }
      if (this.options.streamConsole && performance.now() >= nextHeartbeat) {
        console.log(
          `[supercodex] waiting for Codex app-server turn... elapsed=${Math.round(elapsedMs / 1000)}s idle=${Math.round(
            input.client.idleSeconds(),
          )}s last=${input.client.lastActivitySummary()}`,
        );
        nextHeartbeat = performance.now() + 30_000;
      }
      await sleep(500);
    }
    return completed;
  }

  private classifyFailureWithDiagnostics(primary: unknown, stderrText: string): string {
    const diagnostics = stderrText.trim();
    if (!diagnostics) {
      return classifyAppServerFailure(primary);
    }
    return classifyAppServerFailure({ primary, stderr: diagnostics });
  }
}

export function classifyAppServerFailure(value: unknown): string {
  const code = extractCodexErrorCode(value);
  if (code === "usageLimitExceeded") {
    return "usage_limit";
  }
  if (code === "contextWindowExceeded") {
    return "context_window_exceeded";
  }
  if (
    code === "httpConnectionFailed" ||
    code === "responseStreamConnectionFailed" ||
    code === "responseStreamDisconnected" ||
    code === "responseTooManyFailedAttempts" ||
    code === "serverOverloaded"
  ) {
    return "network_transient";
  }
  if (code === "unauthorized") {
    return "unauthorized";
  }

  const text = JSON.stringify(value).toLowerCase();
  if (text.includes("native goal protocol") || text.includes("native goal conflict")) return "goal_protocol_error";
  if (
    text.includes("401 unauthorized") ||
    text.includes("token_invalidated") ||
    text.includes("refresh_token_reused") ||
    text.includes("authentication token has been invalidated")
  ) {
    return "unauthorized";
  }
  if (text.includes("usage limit") || text.includes("codex/settings/usage")) {
    return "usage_limit";
  }
  if (/\b(thread|session|conversation)\b.*\bnot found\b/.test(text)) {
    return "session_not_found";
  }
  if (
    text.includes("remote compact task") ||
    text.includes("pre-sampling compact") ||
    text.includes("compact_remote") ||
    text.includes("/responses/compact")
  ) {
    const hasCompactionWindowTelemetry =
      text.includes("model_context_window_tokens") &&
      (text.includes("all_history_items_model_visible_bytes") ||
        text.includes("failing_compaction_request_model_visible_bytes") ||
        text.includes("estimated_tokens_of_items_added_since_last_successful_api_response"));
    if (hasCompactionWindowTelemetry) {
      return "context_window_exceeded";
    }
    return "remote_compaction_failed";
  }
  if (
    text.includes("context compaction failed") ||
    text.includes("contextcompaction") ||
    text.includes("context window")
  ) {
    return "context_compaction_failed";
  }
  if (
    ["econnreset", "etimedout", "enotfound", "network", "socket", "stream disconnected", "gateway timeout"].some(
      (pattern) => text.includes(pattern),
    )
  ) {
    return "network_transient";
  }
  if (text.includes("timed out") || text.includes("timeout")) {
    if (text.includes("idle timeout") || text.includes("no app-server activity")) {
      return "idle_timeout";
    }
    return "timeout";
  }
  return "failed";
}

export function resolveCodexInvocation(codexBin: string): { command: string; argsPrefix: string[] } {
  if (process.platform !== "win32") {
    return { command: codexBin, argsPrefix: [] };
  }

  const normalizedBase = basename(codexBin).toLowerCase();
  const candidateRoots: string[] = [];
  if (isAbsolute(codexBin)) {
    candidateRoots.push(dirname(codexBin));
  }
  if (normalizedBase === "codex" || normalizedBase === "codex.cmd" || normalizedBase === "codex.ps1") {
    const appData = process.env.APPDATA;
    if (appData) {
      candidateRoots.push(join(appData, "npm"));
    }
  }
  for (const root of candidateRoots) {
    const candidate = join(root, "node_modules", "@openai", "codex", "bin", "codex.js");
    if (existsSync(candidate)) {
      return { command: process.execPath, argsPrefix: [candidate] };
    }
  }
  return { command: codexBin, argsPrefix: [] };
}

function extractCodexErrorCode(value: unknown): string | null {
  return extractCodexErrorCodeDeep(value, new Set<object>());
}

function extractCodexErrorCodeDeep(value: unknown, seen: Set<object>): string | null {
  if (!isPlainObject(value)) {
    return null;
  }
  if (seen.has(value)) {
    return null;
  }
  seen.add(value);
  const info = value.codexErrorInfo ?? (isPlainObject(value.error) ? value.error.codexErrorInfo : null);
  if (typeof info === "string") {
    return info;
  }
  if (isPlainObject(info)) {
    const key = Object.keys(info)[0];
    if (typeof key === "string" && key.trim()) {
      return key;
    }
  }
  for (const nestedKey of ["primary", "error", "turn", "params", "response", "details"] as const) {
    const nested = value[nestedKey];
    const code = extractCodexErrorCodeDeep(nested, seen);
    if (code) {
      return code;
    }
  }
  return null;
}

function parseGoalObjectiveFromPrompt(prompt: string): string | null {
  const match = prompt.match(/^\/goal(?:\s+([\s\S]*))?$/);
  if (!match) {
    return null;
  }
  return (match[1] ?? "").trim();
}

function detectUsageLimitDuringCompaction(stderrText: string): string | null {
  const text = stderrText.trim();
  if (!text) {
    return null;
  }
  const lower = text.toLowerCase();
  const hasUsageLimitSignal =
    lower.includes("usagelimitexceeded") || lower.includes("usage limit") || lower.includes("codex/settings/usage");
  if (!hasUsageLimitSignal) {
    return null;
  }
  const hasCompactionSignal =
    lower.includes("pre-sampling compact") ||
    lower.includes("remote compact task") ||
    lower.includes("remote compaction failed") ||
    lower.includes("compact_remote");
  if (!hasCompactionSignal) {
    return null;
  }
  return "Codex reported usage limit during pre-sampling compaction. Switch auth and continue with a resumed thread.";
}

function textTurnInput(text: string): JsonObject[] {
  if (!text.trim()) {
    return [];
  }
  return [{ type: "text", text, text_elements: [] }];
}

type GoalRpc = { request(method: string, params?: unknown, timeoutMs?: number): Promise<JsonObject> };
type NativeGoal = { threadId: string; objective: string; status: NativeGoalStatus };

const nativeGoalStatuses = new Set<NativeGoalStatus>(["active", "paused", "blocked", "usageLimited", "budgetLimited", "complete"]);

function decodeNativeGoal(response: JsonObject, threadId: string, objective?: string): NativeGoal | null {
  if (response.goal === null) return null;
  const goal = response.goal;
  if (!isPlainObject(goal) || goal.threadId !== threadId || typeof goal.objective !== "string" ||
      typeof goal.status !== "string" || !nativeGoalStatuses.has(goal.status as NativeGoalStatus)) {
    throw new Error("Native goal protocol: malformed thread goal response");
  }
  if (objective !== undefined && goal.objective.trim() !== objective.trim()) {
    throw new Error("Native goal conflict: stored objective differs from requested objective");
  }
  return { threadId, objective: goal.objective, status: goal.status as NativeGoalStatus };
}

async function goalRpc(client: GoalRpc, method: string, params: JsonObject): Promise<JsonObject> {
  try {
    return await client.request(method, params, 15_000);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/method not found|not supported|unknown method|experimental|disabled|-32601/i.test(detail)) {
      throw new Error("Native goal protocol: " + method + " unavailable: " + detail);
    }
    throw error;
  }
}

// Older Codex versions can still serve ordinary turns. Native goals require
// the actual RPC and fail explicitly if it is unavailable.
export async function findNativeGoal(client: GoalRpc, threadId: string): Promise<NativeGoal | null> {
  try {
    return decodeNativeGoal(await goalRpc(client, "thread/goal/get", { threadId }), threadId);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Native goal protocol: thread/goal/get unavailable:")) return null;
    throw error;
  }
}

async function findRunningTurn(client: GoalRpc, threadId: string): Promise<string | null> {
  const response = await client.request("thread/read", { threadId, includeTurns: true }, 10_000);
  const thread = isPlainObject(response.thread) ? response.thread : {};
  const turns = Array.isArray(thread.turns) ? thread.turns : [];
  const running = [...turns].reverse().find(item => isPlainObject(item) && item.status === "inProgress" && typeof item.id === "string");
  return isPlainObject(running) && typeof running.id === "string" ? running.id : null;
}

export async function readNativeGoal(client: GoalRpc, threadId: string, objective: string): Promise<NativeGoal> {
  const goal = decodeNativeGoal(await goalRpc(client, "thread/goal/get", { threadId }), threadId, objective);
  if (!goal) throw new Error("Native goal protocol: goal disappeared while executing");
  return goal;
}

export async function ensureNativeGoal(
  client: GoalRpc, threadId: string, objective: string, resume: boolean, reactivate?: "user" | "automatic",
): Promise<NativeGoal> {
  if (!objective.trim()) throw new Error("Native goal protocol: objective is required");
  const existing = resume ? decodeNativeGoal(await goalRpc(client, "thread/goal/get", { threadId }), threadId, objective) : null;
  if (existing) {
    const canReactivate = (reactivate === "user" && ["paused", "blocked", "usageLimited"].includes(existing.status)) ||
      (reactivate === "automatic" && existing.status === "usageLimited");
    if (!canReactivate) return existing;
    const updated = decodeNativeGoal(await goalRpc(client, "thread/goal/set", {
      threadId, status: "active", origin: reactivate,
    }), threadId, objective);
    if (!updated) throw new Error("Native goal protocol: reactivation returned no goal");
    return updated;
  }
  const created = decodeNativeGoal(await goalRpc(client, "thread/goal/set", {
    threadId, objective, status: "active", origin: "user",
  }), threadId, objective);
  if (!created) throw new Error("Native goal protocol: creation returned no goal");
  return created;
}

// Buffer notifications before the goal RPC resolves, including turns that
// start and finish entirely between polling iterations. Scope by thread ID.
export class GoalTurnJournal {
  private readonly threads = new Map<string, Map<string, JsonObject | null>>();

  observe(message: JsonObject): void {
    if (message.method !== "turn/started" && message.method !== "turn/completed") return;
    const params = message.params;
    if (!isPlainObject(params) || typeof params.threadId !== "string" || !isPlainObject(params.turn) || typeof params.turn.id !== "string") return;
    const turns = this.threads.get(params.threadId) ?? new Map<string, JsonObject | null>();
    this.threads.set(params.threadId, turns);
    if (message.method === "turn/completed") turns.set(params.turn.id, params);
    else if (!turns.has(params.turn.id)) turns.set(params.turn.id, null);
  }

  next(threadId: string, seen: Set<string>): string | null {
    for (const turnId of this.threads.get(threadId)?.keys() ?? []) if (!seen.has(turnId)) return turnId;
    return null;
  }

  completion(threadId: string, turnId: string): JsonObject | null {
    return this.threads.get(threadId)?.get(turnId) ?? null;
  }
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function streamNotificationSummary(message: JsonObject): void {
  const summary = summarizeAppServerNotification(message);
  if (!summary) {
    return;
  }
  const target = summary.stream === "stderr" ? process.stderr : process.stdout;
  target.write(summary.text);
  if (summary.inline && !summary.text.endsWith("\n")) {
    return;
  }
}

function formatCommand(command: string[]): string {
  return command.join(" ");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
