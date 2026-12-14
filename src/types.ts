export type JsonObject = Record<string, unknown>;

// Model-dependent native protocol identifier.
export type ReasoningEffort = string;

export type CodexSandboxMode = "danger-full-access" | "read-only" | "workspace-write";

export type CodexApprovalPolicy = "never" | "on-failure" | "on-request" | "untrusted";

const nativeGoalStatuses = ["active", "paused", "blocked", "usageLimited", "budgetLimited", "complete"] as const;
export type NativeGoalStatus = typeof nativeGoalStatuses[number];
export function isNativeGoalStatus(value: unknown): value is NativeGoalStatus {
  return nativeGoalStatuses.some(status => status === value);
}

/** One request shape shared by session startup, account routing and App Server. */
export interface NativeRunRequest {
  prompt: string;
  threadId?: string | null;
  resume?: boolean;
  resumeOnly?: boolean;
  reactivateGoal?: "user" | "automatic";
  clarify?: boolean;
  keepAlive?: boolean;
  recoveryAfterLimit?: boolean;
  interruptedTurnId?: string | null;
}

export interface NativeRunInput extends NativeRunRequest {
  project: string;
  runId?: string | null;
}

export interface NativeRpcClient {
  request(method: string, params?: unknown, timeoutMs?: number): Promise<JsonObject>;
}

export interface CodexRunResult {
  goalStatus?: NativeGoalStatus;
  rateLimitResetAt?: number | null;
  requestedAuthName?: string;
  returnCode: number;
  classification: string;
  promptPath: string;
  eventLogPath: string;
  stderrPath: string;
  threadId?: string | null;
  turnId?: string | null;
  stdout?: string;
  stderr?: string;
  durationSeconds: number;
  command: string[];
}
