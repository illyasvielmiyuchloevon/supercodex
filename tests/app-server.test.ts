import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AppServerClient, AppServerRunner, defaultAppServerOptions, applySessionSettings, GoalTurnJournal, ensureNativeGoal, findNativeGoal, classifyAppServerFailure, summarizeAppServerNotification } from "../src/app-server.js";
import { requestSteer } from "../src/control.js";
import { patchSessionSettings } from "../src/settings.js";

test("classifyAppServerFailure maps structured Codex errors", () => {
  assert.equal(classifyAppServerFailure({ codexErrorInfo: "usageLimitExceeded" }), "usage_limit");
  assert.equal(classifyAppServerFailure({ codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } } }), "network_transient");
  assert.equal(classifyAppServerFailure({ codexErrorInfo: "contextWindowExceeded" }), "context_window_exceeded");
});

test("classifyAppServerFailure recognizes remote pre-sampling compaction failures", () => {
  const text = [
    'Error running remote compact task: stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses/compact)',
    "codex_core::compact_remote: remote compaction failed",
    "codex_core::session::turn: Failed to run pre-sampling compact",
  ].join("\n");

  assert.equal(classifyAppServerFailure({ error: { message: text, codexErrorInfo: "other" } }), "remote_compaction_failed");
});

test("classifyAppServerFailure promotes deterministic remote compaction overflow to context window exceeded", () => {
  const text = [
    "codex_core::compact_remote: remote compaction failed",
    "all_history_items_model_visible_bytes=2513704",
    "estimated_tokens_of_items_added_since_last_successful_api_response=253095",
    "model_context_window_tokens=Some(258400)",
    "failing_compaction_request_model_visible_bytes=2535051",
  ].join("\n");

  assert.equal(classifyAppServerFailure({ error: { message: text, codexErrorInfo: "other" } }), "context_window_exceeded");
});

test("classifyAppServerFailure keeps text fallbacks for session and usage failures", () => {
  assert.equal(classifyAppServerFailure("thread 123 not found"), "session_not_found");
  assert.equal(classifyAppServerFailure("You've hit your usage limit"), "usage_limit");
  assert.equal(classifyAppServerFailure("401 Unauthorized: token_invalidated"), "unauthorized");
  assert.equal(classifyAppServerFailure("refresh_token_reused"), "unauthorized");
});

test("runner failure classification promotes usage-limit hints from stderr over remote compaction fallback", () => {
  const runner = new AppServerRunner();
  const classify = (runner as unknown as {
    classifyFailureWithDiagnostics(primary: unknown, stderrText: string): string;
  }).classifyFailureWithDiagnostics.bind(runner);

  assert.equal(
    classify(
      { message: "Failed to run pre-sampling compact" },
      "https://chatgpt.com/codex/settings/usage to purchase more credits or try again later.",
    ),
    "usage_limit",
  );
});

test("runner failure classification keeps nested usageLimitExceeded code when diagnostics are wrapped", () => {
  const runner = new AppServerRunner();
  const classify = (runner as unknown as {
    classifyFailureWithDiagnostics(primary: unknown, stderrText: string): string;
  }).classifyFailureWithDiagnostics.bind(runner);

  const primary = {
    error: {
      message: "Error running remote compact task",
      codexErrorInfo: "usageLimitExceeded",
    },
  };
  const stderr = [
    "codex_core::compact_remote: remote compaction failed",
    "model_context_window_tokens=Some(258400)",
    "failing_compaction_request_model_visible_bytes=1027309",
  ].join("\n");
  assert.equal(classify(primary, stderr), "usage_limit");
});

test("waitForTurnCompletion accepts a completion event observed before waiter registration", async () => {
  const runner = new AppServerRunner();
  const wait = (runner as unknown as {
    waitForTurnCompletion(input: {
      client: {
        onNotification(handler: (message: unknown) => void): void;
        request(): Promise<unknown>;
        hasExited(): boolean;
        exitSummary(): string;
        stderrText(): string;
        idleSeconds(): number;
        lastActivitySummary(): string;
      };
      project: string;
      threadId: string;
      turnId: string;
      initialCompletion: unknown;
      liveRequests: Map<string, string | number>;
    }): Promise<unknown>;
  }).waitForTurnCompletion.bind(runner);

  const completion = { turn: { id: "turn-1", status: "completed" } };
  const result = await wait({
    client: {
      onNotification() {},
      hasExited() {
        return false;
      },
      exitSummary() {
        return "still running";
      },
      stderrText() {
        return "";
      },
      idleSeconds() {
        return 0;
      },
      lastActivitySummary() {
        return "test";
      },
      async request() {
        throw new Error("request should not be called after initial completion");
      },
    },
    project: ".",
    threadId: "thread-1",
    turnId: "turn-1",
    initialCompletion: completion,
    liveRequests: new Map(),
  });
  assert.equal(result, completion);
});

test("waitForTurnCompletion returns stderr diagnostics when app-server exits mid-turn", async () => {
  const runner = new AppServerRunner(undefined, null);
  const wait = (runner as unknown as {
    waitForTurnCompletion(input: {
      client: {
        onNotification(handler: (message: unknown) => void): void;
        request(): Promise<unknown>;
        hasExited(): boolean;
        exitSummary(): string;
        stderrText(): string;
        idleSeconds(): number;
        lastActivitySummary(): string;
      };
      project: string;
      threadId: string;
      turnId: string;
      initialCompletion: unknown;
      liveRequests: Map<string, string | number>;
    }): Promise<Record<string, unknown>>;
  }).waitForTurnCompletion.bind(runner);
  const project = await mkdtemp(join(tmpdir(), "supercodex-wait-"));

  const result = await wait({
    client: {
      onNotification() {},
      async request() {
        throw new Error("request should not be called after app-server exit");
      },
      hasExited() {
        return true;
      },
      exitSummary() {
        return "codex app-server exited code=1 signal=null";
      },
      stderrText() {
        return "401 Unauthorized: token_invalidated";
      },
      idleSeconds() {
        return 0;
      },
      lastActivitySummary() {
        return "test";
      },
    },
    project,
    threadId: "thread-1",
    turnId: "turn-1",
    initialCompletion: null,
    liveRequests: new Map(),
  });
  assert.equal(classifyAppServerFailure(result), "unauthorized");
});

test("waitForTurnCompletion fast-fails usage-limit compaction loops and interrupts turn", async () => {
  const runner = new AppServerRunner(undefined, null);
  const wait = (runner as unknown as {
    waitForTurnCompletion(input: {
      client: {
        onNotification(handler: (message: unknown) => void): void;
        request(method: string, params: unknown): Promise<unknown>;
        hasExited(): boolean;
        exitSummary(): string;
        stderrText(): string;
        idleSeconds(): number;
        lastActivitySummary(): string;
      };
      project: string;
      threadId: string;
      turnId: string;
      initialCompletion: unknown;
      liveRequests: Map<string, string | number>;
    }): Promise<Record<string, unknown>>;
  }).waitForTurnCompletion.bind(runner);

  const requests: string[] = [];
  const result = await wait({
    client: {
      onNotification() {},
      async request(method) {
        requests.push(method);
        return {};
      },
      hasExited() {
        return false;
      },
      exitSummary() {
        return "still running";
      },
      stderrText() {
        return [
          "codex_core::session::turn: Failed to run pre-sampling compact",
          '[codex error] {"error":{"message":"Error running remote compact task: You\'ve hit your usage limit.","codexErrorInfo":"usageLimitExceeded"}}',
        ].join("\n");
      },
      idleSeconds() {
        return 0;
      },
      lastActivitySummary() {
        return "stderr";
      },
    },
    project: ".",
    threadId: "thread-usage",
    turnId: "turn-usage",
    initialCompletion: null,
    liveRequests: new Map(),
  });

  const turn = result.turn as { status?: string; error?: { message?: string } };
  assert.equal(turn.status, "failed");
  assert.match(turn.error?.message ?? "", /usage limit/i);
  assert.deepEqual(requests, ["turn/interrupt"]);
});

test("waitForTurnCompletion can interrupt an explicitly configured idle turn", async () => {
  const runner = new AppServerRunner({ ...undefinedDefaultOptions(), idleTimeoutSeconds: 1 }, null);
  const wait = (runner as unknown as {
    waitForTurnCompletion(input: {
      client: {
        onNotification(handler: (message: unknown) => void): void;
        request(method: string, params?: unknown): Promise<unknown>;
        hasExited(): boolean;
        exitSummary(): string;
        stderrText(): string;
        idleSeconds(): number;
        lastActivitySummary(): string;
      };
      project: string;
      threadId: string;
      turnId: string;
      initialCompletion: unknown;
      liveRequests: Map<string, string | number>;
    }): Promise<Record<string, unknown>>;
  }).waitForTurnCompletion.bind(runner);
  const project = await mkdtemp(join(tmpdir(), "supercodex-idle-"));
  const requests: string[] = [];

  const result = await wait({
    client: {
      onNotification() {},
      async request(method) {
        requests.push(method);
        return {};
      },
      hasExited() {
        return false;
      },
      exitSummary() {
        return "still running";
      },
      stderrText() {
        return "";
      },
      idleSeconds() {
        return 2;
      },
      lastActivitySummary() {
        return "item/completed";
      },
    },
    project,
    threadId: "thread-1",
    turnId: "turn-1",
    initialCompletion: null,
    liveRequests: new Map(),
  });

  assert.deepEqual(requests, ["turn/interrupt"]);
  assert.equal(classifyAppServerFailure(result), "idle_timeout");
});

test("waitForTurnCompletion forwards active steering text directly to Codex app-server", async () => {
  const runner = new AppServerRunner(undefined, null);
  const wait = (runner as unknown as {
    waitForTurnCompletion(input: {
      client: {
        onNotification(handler: (message: unknown) => void): void;
        request(method: string, params?: unknown): Promise<unknown>;
        hasExited(): boolean;
        exitSummary(): string;
        stderrText(): string;
        idleSeconds(): number;
        lastActivitySummary(): string;
      };
      project: string;
      runId?: string | null;
      threadId: string;
      turnId: string;
      initialCompletion: unknown;
      liveRequests: Map<string, string | number>;
    }): Promise<Record<string, unknown>>;
  }).waitForTurnCompletion.bind(runner);
  const project = await mkdtemp(join(tmpdir(), "supercodex-steer-"));
  const steerText = "运行中这句话应直接发送";
  await requestSteer(project, steerText, "default");
  const requests: Array<{ method: string; params?: unknown }> = [];
  let notify: ((message: unknown) => void) | null = null;

  const result = await wait({
    client: {
      onNotification(handler) {
        notify = handler;
      },
      async request(method, params) {
        requests.push({ method, params });
        if (method === "turn/steer") {
          notify?.({ method: "turn/completed", params: { turn: { id: "turn-1", status: "completed" } } });
        }
        return {};
      },
      hasExited() {
        return false;
      },
      exitSummary() {
        return "still running";
      },
      stderrText() {
        return "";
      },
      idleSeconds() {
        return 0;
      },
      lastActivitySummary() {
        return "test";
      },
    },
    project,
    runId: "default",
    threadId: "thread-1",
    turnId: "turn-1",
    initialCompletion: null,
    liveRequests: new Map(),
  });

  assert.equal((result.turn as { status?: string }).status, "completed");
  assert.deepEqual(requests, [
    {
      method: "turn/steer",
      params: {
        threadId: "thread-1",
        expectedTurnId: "turn-1",
        input: [{ type: "text", text: steerText, text_elements: [] }],
      },
    },
  ]);
});

test("thread/start uses Codex app-server startup source accepted by stable CLI", () => {
  const runner = new AppServerRunner();
  const params = (runner as unknown as { threadStartParams(project: string): Record<string, unknown> }).threadStartParams(".");
  assert.equal(params.sessionStartSource, "startup");
});

test("thread/resume params reopen the saved Codex app-server thread", () => {
  const runner = new AppServerRunner();
  const params = (runner as unknown as { threadResumeParams(threadId: string, project: string): Record<string, unknown> }).threadResumeParams("thr_saved", ".");
  assert.equal(params.threadId, "thr_saved");
  assert.equal(params.persistExtendedHistory, undefined); // not in native 0.177.4 schema
  assert.equal(params.sandbox, undefined); // native configuration is inherited
  assert.equal(params.approvalPolicy, undefined);
});

test("new native goal uses thread/goal/set, not turn/start or text replay", async () => {
  const calls: Array<{method:string; params?:unknown}> = [];
  const goal = { threadId: "thr", objective: "Build all", status: "active" };
  const client = { async request(method:string, params?:unknown) { calls.push({method,params}); return {goal}; } };
  assert.deepEqual(await ensureNativeGoal(client, "thr", "Build all", false), goal);
  assert.deepEqual(calls, [{method:"thread/goal/set",params:{threadId:"thr",objective:"Build all",status:"active",origin:"user"}}]);
});

test("resuming a native goal does not replay it; pause and budget are respected", async () => {
  for (const status of ["active","paused","blocked","budgetLimited","usageLimited","complete"]) {
    const calls:string[]=[];
    const client={async request(method:string){calls.push(method);return {goal:{threadId:"thr",objective:"Build all",status}};}};
    assert.equal((await ensureNativeGoal(client,"thr","Build all",true)).status,status);
    assert.deepEqual(calls,["thread/goal/get"]);
  }
});

test("explicit user resume reactivates paused goal but not budget-limited goal", async () => {
  for(const initial of ["paused","budgetLimited"]){
    const calls: Array<{method:string;params?:unknown}>=[];
    const client={async request(method:string,params?:unknown){calls.push({method,params});return {goal:{threadId:"thr",objective:"Build all",status:method==="thread/goal/set"?"active":initial}};}};
    const result=await ensureNativeGoal(client,"thr","Build all",true,"user");
    assert.equal(result.status,initial==="paused"?"active":"budgetLimited");
    assert.equal(calls.length,initial==="paused"?2:1);
    if(initial==="paused") assert.deepEqual(calls[1],{method:"thread/goal/set",params:{threadId:"thr",status:"active",origin:"user"}});
  }
});

test("native goal protocol failure is explicit; ordinary sessions can still be used", async () => {
  const client={async request():Promise<Record<string,unknown>>{throw new Error('{"code":-32601,"message":"Method not found"}');}};
  await assert.rejects(ensureNativeGoal(client,"thr","Build all",false),/Native goal protocol/);
  assert.equal(await findNativeGoal(client,"thr"),null);
});

test("buffered notifications keep fast turns separate by thread and survive completion before start", () => {
  const journal=new GoalTurnJournal();
  journal.observe({method:"turn/completed",params:{threadId:"other",turn:{id:"x",status:"completed"}}});
  journal.observe({method:"turn/completed",params:{threadId:"thr",turn:{id:"t1",status:"completed"}}});
  journal.observe({method:"turn/started",params:{threadId:"thr",turn:{id:"t1",status:"inProgress"}}});
  journal.observe({method:"turn/started",params:{threadId:"thr",turn:{id:"t2",status:"inProgress"}}});
  assert.equal(journal.next("thr",new Set()),"t1");
  assert.deepEqual(journal.completion("thr","t1"),{threadId:"thr",turn:{id:"t1",status:"completed"}});
  assert.equal(journal.next("thr",new Set(["t1"])),"t2");
  assert.equal(journal.completion("thr","t2"),null);
});

test("native lifecycle consumes two completed turns before reporting goal complete", async () => {
  const runner=new AppServerRunner(undefinedDefaultOptions(),null);
  const journal=new GoalTurnJournal();
  for(const id of ["t1","t2"]) journal.observe({method:"turn/completed",params:{threadId:"thr",turn:{id,status:"completed"}}});
  const started:string[]=[];
  let reads=0;
  const calls:string[]=[];
  const client={async request(method:string){
    calls.push(method);
    if(method==="thread/read")return {thread:{turns:[]}};
    if(method==="thread/goal/set")return {goal:{threadId:"thr",objective:"Build all",status:"active"}};
    if(method==="thread/goal/get")return {goal:{threadId:"thr",objective:"Build all",status:++reads===1?"active":"complete"}};
    throw new Error("unexpected method "+method);
  }};
  const lifecycle=runner as unknown as {runGoalLifecycle(input:Record<string,unknown>):Promise<{goalStatus:string}>};
  const result=await lifecycle.runGoalLifecycle({client,project:"unused",threadId:"thr",objective:"Build all",resume:false,journal,liveRequests:new Map(),
    saveRunning:async(id:string)=>{started.push(id);}});
  assert.deepEqual(started,["t1","t2"]);
  assert.equal(result.goalStatus,"complete");
  assert.ok(!calls.includes("turn/start"));
});

function undefinedDefaultOptions() {
  return {
    codexBin: "codex",
    model: null,
    reasoningEffort: null,
    sandbox: "danger-full-access" as const,
    approvalPolicy: "never" as const,
    timeoutSeconds: null,
    idleTimeoutSeconds: null,
    startupTimeoutSeconds: 180,
    streamConsole: true,
  };
}

test("summarizeAppServerNotification renders command progress for console streaming", () => {
  assert.deepEqual(
    summarizeAppServerNotification({
      method: "item/started",
      params: { item: { type: "commandExecution", command: "npm test" } },
    }),
    { text: "[codex command] npm test\n" },
  );
  assert.deepEqual(
    summarizeAppServerNotification({
      method: "item/completed",
      params: { item: { type: "commandExecution", command: "npm test", exitCode: 0, durationMs: 12 } },
    }),
    { text: "[codex command] completed exit=0 durationMs=12\n" },
  );
  assert.deepEqual(
    summarizeAppServerNotification({
      method: "item/commandExecution/outputDelta",
      params: { delta: "ok\n" },
    }),
    { text: "ok\n", inline: true },
  );
  assert.deepEqual(
    summarizeAppServerNotification({
      method: "item/completed",
      params: {
        item: {
          type: "fileChange",
          status: "completed",
          changes: [
            { type: "modified", path: "src/a.ts" },
            { type: "created", path: "src/new.ts" },
            { type: "deleted", path: "src/old.ts" },
          ],
        },
      },
    }),
    { text: "[codex fileChange] completed status=completed changes=3\nM src/a.ts\nA src/new.ts\nD src/old.ts\n" },
  );
});

test("AppServerClient routes app-server server requests instead of dropping unknown ids", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-server-request-"));
  const client = new AppServerClient(undefinedDefaultOptions(), project, join(project, "stderr.log"), join(project, "events.jsonl"));
  const captured: unknown[] = [];
  client.onServerRequest((message) => {
    captured.push(message);
  });

  await (client as unknown as { handleLine(line: string): Promise<void> }).handleLine(
    JSON.stringify({
      id: "request-1",
      method: "item/fileChange/requestApproval",
      params: { threadId: "thread-1", turnId: "turn-1", itemId: "item-1", reason: "need write access" },
    }),
  );

  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0], {
    id: "request-1",
    method: "item/fileChange/requestApproval",
    params: { threadId: "thread-1", turnId: "turn-1", itemId: "item-1", reason: "need write access" },
  });
});


test("native permission overrides are independent at thread start and resume", () => {
  for (const [settings, expected] of [
    [{ sandbox: "workspace-write" as const }, { sandbox: "workspace-write", approvalPolicy: undefined }],
    [{ approvalPolicy: "on-request" as const }, { sandbox: undefined, approvalPolicy: "on-request" }],
    [{ sandbox: "danger-full-access" as const, approvalPolicy: "never" as const }, { sandbox: "danger-full-access", approvalPolicy: "never" }],
  ] as const) {
    const options = applySessionSettings(defaultAppServerOptions, settings);
    const runner = new AppServerRunner(options) as unknown as {
      threadStartParams(project: string): Record<string, unknown>;
      threadResumeParams(threadId: string, project: string): Record<string, unknown>;
    };
    for (const params of [runner.threadStartParams("."), runner.threadResumeParams("thread", ".")]) {
      assert.equal(params.sandbox, expected.sandbox);
      assert.equal(params.approvalPolicy, expected.approvalPolicy);
    }
  }
});

test("clearing a native permission override never revives a stale explicit option", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-native-permissions-"));
  const options = { ...defaultAppServerOptions, sandbox: "workspace-write" as const, approvalPolicy: "on-request" as const };
  const runner = new AppServerRunner(options) as unknown as {
    nextTurnOverrides(project: string, runId?: string | null, clarify?: boolean): Promise<Record<string, unknown>>;
  };
  await patchSessionSettings(project, { sandbox: null });
  const partial = await runner.nextTurnOverrides(project);
  assert.equal(partial.sandboxPolicy, undefined);
  assert.equal(partial.approvalPolicy, "on-request");
  await patchSessionSettings(project, { approvalPolicy: null });
  assert.deepEqual(await runner.nextTurnOverrides(project), {});
  assert.deepEqual(await runner.nextTurnOverrides(project, undefined, true), {
    sandboxPolicy: { type: "readOnly", networkAccess: false },
    approvalPolicy: "never",
  });
  const inherited = applySessionSettings(options, { sandbox: null, approvalPolicy: null });
  assert.equal(inherited.sandbox, null);
  assert.equal(inherited.approvalPolicy, null);
});


test("model and effort use the same native-default semantics on start, resume and turn", async () => {
  const project = await mkdtemp(join(tmpdir(), "supercodex-native-defaults-"));
  const explicit = { ...defaultAppServerOptions, model: "old-model", reasoningEffort: "high" };
  const settings = { model: null, reasoningEffort: null };
  assert.equal(applySessionSettings(explicit, {}).model, "old-model");
  assert.equal(applySessionSettings(explicit, {}).reasoningEffort, "high");
  const inherited = applySessionSettings(explicit, settings);
  assert.equal(inherited.model, null);
  assert.equal(inherited.reasoningEffort, null);
  const runner = new AppServerRunner(inherited) as unknown as {
    threadStartParams(project: string): Record<string, unknown>;
    threadResumeParams(threadId: string, project: string): Record<string, unknown>;
  };
  for (const params of [runner.threadStartParams(project), runner.threadResumeParams("thread", project)]) {
    assert.equal(params.model, null);
    assert.equal(params.config, undefined);
  }
  const live = new AppServerRunner(explicit) as unknown as {
    nextTurnOverrides(project: string): Promise<Record<string, unknown>>;
  };
  assert.deepEqual(await live.nextTurnOverrides(project), { model: "old-model", effort: "high" });
  await patchSessionSettings(project, settings);
  assert.deepEqual(await live.nextTurnOverrides(project), {});
  await patchSessionSettings(project, { model: "native-model", reasoningEffort: "max" });
  assert.deepEqual(await live.nextTurnOverrides(project), { model: "native-model", effort: "max" });
});


test("assistant and tool deltas share the native notification formatter",()=>{
  for(const method of ["item/agentMessage/delta","item/commandExecution/outputDelta","command/exec/outputDelta","item/fileChange/outputDelta"]){
    assert.deepEqual(summarizeAppServerNotification({method,params:{delta:"一段\ntext"}}),{text:"一段\ntext",inline:true});
    assert.equal(summarizeAppServerNotification({method,params:{delta:""}}),null);
  }
});


test("an already observed native goal is reused without a second goal/get", async () => {
  const observed = {threadId:"thr",objective:"Build all",status:"paused" as const};
  const calls: Array<{method:string;params?:unknown}> = [];
  const client = {async request(method:string,params?:unknown) {
    calls.push({method,params});
    return {goal:{...observed,status:"active"}};
  }};
  assert.deepEqual(await ensureNativeGoal(client,"thr","Build all",true,undefined,observed),observed);
  assert.deepEqual(calls,[]);
  assert.equal((await ensureNativeGoal(client,"thr","Build all",true,"user",observed)).status,"active");
  assert.deepEqual(calls,[{method:"thread/goal/set",params:{threadId:"thr",status:"active",origin:"user"}}]);
  await assert.rejects(ensureNativeGoal(client,"thr","Different goal",true,undefined,observed),/conflict/);
});

test("native goal continuation has no implicit sixty second deadline", async (t) => {
  const project=await mkdtemp(join(tmpdir(),"supercodex-goal-wait-"));
  for(const idleTimeoutSeconds of [null,60]){
    let elapsed=0;
    const now=t.mock.method(performance,"now",()=>elapsed);
    try{
      const runner=new AppServerRunner({...defaultAppServerOptions,idleTimeoutSeconds,streamConsole:false}) as unknown as {
        runGoalLifecycle(input:Record<string,unknown>):Promise<{goalStatus:string}>;
      };
      let reads=0;
      const goal={threadId:"thr",objective:"Build all",status:"active"};
      const client={
        hasExited:()=>false,
        async request(method:string){
          if(method==="thread/goal/set")return {goal};
          if(method==="thread/read"){elapsed=61_000;return {thread:{turns:[]}};}
          if(method==="thread/goal/get"){reads++;return {goal:{...goal,status:"complete"}};}
          throw Error("Unexpected method "+method);
        },
      };
      const result=runner.runGoalLifecycle({client,project,threadId:"thr",objective:"Build all",resume:false,journal:new GoalTurnJournal(),
        liveRequests:new Map(),saveRunning:async()=>{}});
      if(idleTimeoutSeconds===null){assert.equal((await result).goalStatus,"complete");assert.equal(reads,1);}
      else {await assert.rejects(result,/Timed out waiting for an active native goal continuation/);assert.equal(reads,0);}
    }finally{now.mock.restore();}
  }
});
