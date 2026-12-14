import { join } from "node:path";
import { listJsonFiles, readJson, writeJsonAtomic } from "./fs-utils.js";
import { supercodexDataRoot } from "./settings.js";
import type { JsonObject } from "./types.js";
import { redactNativeValue } from "./native-events.js";

export function parseNativeRpc(input: string): { method: string; params?: JsonObject } {
  const match = input.trim().match(/^([A-Za-z][A-Za-z0-9_./-]*)(?:\s+([\s\S]+))?$/);
  if (!match?.[1]) throw new Error("Usage: /rpc <method> [JSON object]");
  return validateNativeRpc(match[1], match[2] ? JSON.parse(match[2]) : undefined);
}

/** Validate structured requests without converting them back into slash text. */
export function validateNativeRpc(method: string, params?: unknown): { method: string; params?: JsonObject } {
  if (!/^[A-Za-z][A-Za-z0-9_./-]*$/.test(method)) throw new Error("Usage: /rpc <method> [JSON object]");
  // Session ownership stays with the adapter; don't race its lifecycle.
  if (/^(initialize|initialized|shutdown|exit)$/.test(method) ||
      /^(thread\/(start|resume|fork|unsubscribe)|turn\/(start|steer|interrupt)|thread\/goal\/(set|clear))$/.test(method)) {
    throw new Error("Use the dedicated session command or supercodex codex for lifecycle changes.");
  }
  if (params === undefined) return { method };
  if (!params || typeof params !== "object" || Array.isArray(params)) throw new Error("RPC params must be a JSON object.");
  return { method, params: params as JsonObject };
}
export interface NativeRpcResult {
  id: string;
  method: string;
  result?: unknown;
  error?: string;
}
function resultsDir(project: string, runId?: string | null): string {
  return join(supercodexDataRoot(project, runId), "rpc-results");
}
function validResultId(id: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(id);
}
export async function saveNativeRpcResult(project: string, runId: string | null | undefined, result: NativeRpcResult): Promise<void> {
  if (!validResultId(result.id)) throw new Error("Invalid RPC result ID.");
  await writeJsonAtomic(join(resultsDir(project, runId), result.id + ".json"), redactNativeValue(result));
}

/** Poll a particular request without enumerating or parsing unrelated results. */
export async function readNativeRpcResult(project: string, runId: string | null | undefined, id: string): Promise<NativeRpcResult | null> {
  if (!validResultId(id)) return null;
  const result = await readJson<NativeRpcResult | null>(join(resultsDir(project, runId), id + ".json"), null);
  return result?.id === id && typeof result.method === "string" && result.method ? result : null;
}

export async function readNativeRpcResults(project: string, runId?: string | null, excludedIds?: ReadonlySet<string>): Promise<NativeRpcResult[]> {
  const entries = await listJsonFiles(resultsDir(project, runId));
  const results: NativeRpcResult[] = [];
  for (const name of entries) {
    const id = name.slice(0, -5);
    if (excludedIds?.has(id)) continue;
    const result = await readNativeRpcResult(project, runId, id);
    if (result) results.push(result);
  }
  return results;
}
