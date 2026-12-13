import type { CodexRunResult, JsonObject } from "./types.js";

export interface AccountRoutingBackend {
  listAccounts(): Promise<string[]>;
  activeAccount(): Promise<string | null>;
  routingActiveAccount?(): Promise<string | null>;
  markUsageLimited(account: string, resetAt?: number | null): Promise<void>;
  eligibleAccounts(): Promise<string[]>;
  activateRoutedAccount(account: string): Promise<void>;
}

export type RouteAttempt = {
  prompt: string;
  threadId: string | null;
  resume: boolean;
  resumeOnly: boolean;
  reactivateGoal?: "user" | "automatic";
  clarify?: boolean;
  keepAlive?: boolean;
  recoveryAfterLimit?: boolean;
  interruptedTurnId?: string | null;
};

export function selectAccount(accounts: readonly string[], eligible: readonly string[], active: string | null, visited: ReadonlySet<string>): string | null {
  const start = active === null ? 0 : accounts.indexOf(active) + 1;
  for (let i=0;i<accounts.length;i++) {
    const account = accounts[(start+i)%accounts.length];
    if (account && account !== active && eligible.includes(account) && !visited.has(account)) return account;
  }
  return null;
}

// Use server-reported reset timestamps only. A missing timestamp leaves the
// account blocked until the user rechecks its availability; never reset quota.
export function accountAvailable(marker: unknown, now = Date.now()): boolean {
  if (!marker) return true;
  if (typeof marker !== "object" || Array.isArray(marker)) return false;
  const resetAt = (marker as JsonObject).resetAt;
  return typeof resetAt === "number" && Number.isFinite(resetAt) && resetAt <= now;
}

export async function runWithAccountRouting(
  backend: AccountRoutingBackend | null, attempt: RouteAttempt,
  run: (attempt: RouteAttempt) => Promise<CodexRunResult>,
  enabled: () => Promise<boolean>, onRoute: (from: string, to: string) => Promise<void>,
): Promise<CodexRunResult> {
  let current = attempt;
  const visited = new Set<string>();
  while (true) {
    const active = backend ? await (backend.routingActiveAccount?.() ?? backend.activeAccount()) : null;
    if (active) visited.add(active);
    const result = await run(current);
    if (backend && result.classification === "auth_switch" && result.requestedAuthName && result.threadId) {
      await backend.activateRoutedAccount(result.requestedAuthName);
      if (active) await onRoute(active, result.requestedAuthName);
      visited.clear();
      current = {...current,prompt:"",threadId:result.threadId,resume:true,resumeOnly:true,reactivateGoal:undefined,recoveryAfterLimit:false};
      continue;
    }
    if (!backend || !active || result.classification !== "usage_limit") return result;
    if (await (backend.routingActiveAccount?.() ?? backend.activeAccount()) !== active) return result;
    await backend.markUsageLimited(active, result.rateLimitResetAt);
    if(!await enabled())return result;
    const next = selectAccount(await backend.listAccounts(), await backend.eligibleAccounts(), active, visited);
    // Never replay a prompt whose submission is ambiguous.
    if (!next || !result.threadId || current.clarify) return result;
    await backend.activateRoutedAccount(next);
    await onRoute(active,next);
    current = {
      ...current, prompt: "", threadId: result.threadId, resume:true, resumeOnly:true,
      reactivateGoal:"automatic", recoveryAfterLimit:true, interruptedTurnId:result.turnId,
    };
  }
}
