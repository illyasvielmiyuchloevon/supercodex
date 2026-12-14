import { copyFile, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { accountAvailable } from "./account-router.js";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathExists, readJson, readText, writeJsonAtomic } from "./fs-utils.js";
import type { JsonObject } from "./types.js";
import type { CodexApprovalPolicy, CodexSandboxMode } from "./types.js";

const stateFile = "state.json";
const configFile = "config.toml";
const authFile = "auth.json";

interface SavedAccountState {
  accounts: string[];
  active: string | null;
  usageLimited: JsonObject;
}

function normalizeAccountState(value: unknown): SavedAccountState {
  const state = isPlainObject(value) ? value : {};
  const accounts = [...new Set(Array.isArray(state.accounts) ? state.accounts.filter((item): item is string => typeof item === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(item)) : [])];
  const usageLimited = isPlainObject(state.usageLimited) ? state.usageLimited : {};
  return {
    accounts,
    active: typeof state.active === "string" && accounts.includes(state.active) ? state.active : null,
    usageLimited: Object.fromEntries(accounts.filter(name => Object.hasOwn(usageLimited, name)).map(name => [name, usageLimited[name]])),
  };
}

export interface EffectiveCodexConfig {
  model: string | null;
  reasoningEffort: string | null;
  sandbox: CodexSandboxMode | null;
  approvalPolicy: CodexApprovalPolicy | null;
  source: "codex-home" | "none";
  path: string | null;
}

export class CodexAuthManager {
  readonly root: string;
  readonly codexHome: string;

  constructor(input: { root?: string; codexHome?: string } = {}) {
    this.root = resolve(input.root ?? join(defaultSupercodexHome(), "codex-auth"));
    this.codexHome = resolve(input.codexHome ?? defaultCodexHome());
  }

  get accountsDir(): string {
    return join(this.root, "accounts");
  }

  get statePath(): string {
    return join(this.root, stateFile);
  }

  accountDir(name: string): string {
    return join(this.accountsDir, sanitizeAccountName(name));
  }

  accountAuthPath(name: string): string {
    return join(this.accountDir(name), authFile);
  }

  codexAuthPath(): string {
    return join(this.codexHome, authFile);
  }

  codexConfigPath(): string {
    return join(this.codexHome, configFile);
  }

  async loadState(): Promise<SavedAccountState> {
    return normalizeAccountState(await readJson<unknown>(this.statePath, {}));
  }

  async saveState(state: SavedAccountState): Promise<void> {
    await writeJsonAtomic(this.statePath, normalizeAccountState(state));
  }

  private async availableRegisteredAccounts(state: SavedAccountState): Promise<string[]> {
    const result: string[] = [];
    for (const account of state.accounts) {
      if (await pathExists(this.accountAuthPath(account))) result.push(account);
    }
    return result;
  }

  async listAccounts(): Promise<string[]> {
    return this.availableRegisteredAccounts(await this.loadState());
  }

  async activeAccount(): Promise<string | null> {
    const state = await this.loadState();
    const accounts = await this.availableRegisteredAccounts(state);
    return state.active && accounts.includes(state.active) ? state.active : accounts[0] ?? null;
  }

  async routingActiveAccount(): Promise<string | null> {
    const state = await this.loadState();
    const current = await readFile(this.codexAuthPath()).catch(()=>null);
    return current ? this.matchActiveCredential(state, current) : null;
  }

  private async matchActiveCredential(state: SavedAccountState, current: Buffer): Promise<string | null> {
    const identity = credentialIdentity(current);
    const accounts = state.active ? [state.active,...state.accounts.filter(name=>name!==state.active)] : state.accounts;
    for (const account of accounts) {
      const saved=await readFile(this.accountAuthPath(account)).catch(()=>null);
      if(saved&&credentialIdentity(saved)===identity)return account;
    }
    return null;
  }

  async captureCurrent(name: string): Promise<string> {
    const account = sanitizeAccountName(name);
    if (!(await pathExists(this.codexAuthPath()))) {
      throw new Error(`Codex auth file not found: ${this.codexAuthPath()}`);
    }
    const target = this.accountDir(account);
    await mkdir(target, { recursive: true });
    await copyFile(this.codexAuthPath(), join(target, authFile));
    const state = await this.loadState();
    const accounts = state.accounts;
    if (!accounts.includes(account)) {
      accounts.push(account);
    }
    state.accounts = accounts;
    state.active = account;
    await this.saveState(state);
    return target;
  }

  /** Serialize managed runs sharing a writable Codex credential store. */
  async acquireRoutingLease(): Promise<() => Promise<void>> {
    await mkdir(this.codexHome, { recursive: true });
    const path = join(this.codexHome, ".supercodex-account-routing.lock");
    const handle = await open(path, "wx", 0o600).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("Another managed session holds the shared Codex account lease. Use another CODEX_HOME, or remove a stale lease only after confirming no session is running.");
      throw error;
    });
    try { await handle.writeFile(String(process.pid)); }
    catch (error) { await handle.close(); await rm(path,{force:true}); throw error; }
    await handle.close();
    let release: Promise<void> | undefined;
    return () => release ??= rm(path, { force: true });
  }

  async markUsageLimited(account: string, resetAt?: number | null): Promise<void> {
    const state = await this.loadState();
    const limits = state.usageLimited;
    const identity=credentialIdentity(await readFile(this.accountAuthPath(account)));
    for(const alias of state.accounts){
      const saved=await readFile(this.accountAuthPath(alias)).catch(()=>null);
      if(saved&&credentialIdentity(saved)===identity) limits[alias]={observedAt:Date.now(),resetAt:typeof resetAt==="number"?resetAt:null};
    }
    state.usageLimited = limits;
    await this.saveState(state);
  }

  async eligibleAccounts(): Promise<string[]> {
    const state = await this.loadState();
    const limits = state.usageLimited;
    const identities=new Set<string>();
    const eligible:string[]=[];
    for(const account of state.accounts){
      const data=await readFile(this.accountAuthPath(account)).catch(()=>null);
      if(!data||!accountAvailable(limits[account]))continue;
      const identity=credentialIdentity(data);
      if(identities.has(identity))continue;
      identities.add(identity);eligible.push(account);
    }
    return eligible;
  }

  // Explicitly registered accounts only. Leave config, thread databases and
  // quota state untouched; atomically replace the credential file.
  async activateRoutedAccount(account: string): Promise<void> {
    const name = sanitizeAccountName(account);
    const state = await this.loadState();
    if (!state.accounts.includes(name) || !(await pathExists(this.accountAuthPath(name)))) throw new Error("Account is not registered: " + name);
    const current=await readFile(this.codexAuthPath()).catch(()=>null);
    const previous=current?await this.matchActiveCredential(state,current):null;
    if(previous&&current)await atomicCredentialWrite(this.accountAuthPath(previous),current);
    const data = await readFile(this.accountAuthPath(name));
    await mkdir(this.codexHome,{recursive:true});
    await atomicCredentialWrite(this.codexAuthPath(),data);
    // Preserve independently updated registrations and quota markers.
    const latest = await this.loadState();
    latest.active = name;
    await this.saveState(latest);
  }

  async useAccount(name: string): Promise<string> {
    const account=sanitizeAccountName(name);
    const release=await this.acquireRoutingLease();
    try { await this.activateRoutedAccount(account);return this.accountDir(account); }
    finally {await release();}
  }

  async resetUsageLimits(): Promise<void> {
    const state = await this.loadState();
    state.usageLimited = {};
    await this.saveState(state);
  }

}

export async function readEffectiveCodexConfig(manager: CodexAuthManager): Promise<EffectiveCodexConfig> {
  const codexHomeConfig = await readText(manager.codexConfigPath(), "");
  if (codexHomeConfig.trim()) {
    return {
      ...parseCodexConfigText(codexHomeConfig),
      source: "codex-home",
      path: manager.codexConfigPath(),
    };
  }
  return { model: null, reasoningEffort: null, sandbox: null, approvalPolicy: null, source: "none", path: null };
}

export function defaultSupercodexHome(): string {
  return process.env.SUPERCODEX_HOME?.trim() || join(process.env.USERPROFILE || process.env.HOME || ".", ".supercodex");
}

export function defaultCodexHome(): string {
  return process.env.CODEX_HOME?.trim() || join(process.env.USERPROFILE || process.env.HOME || ".", ".codex");
}

export function sanitizeAccountName(value: string): string {
  const cleaned = value.trim().replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "");
  if (!cleaned) {
    throw new Error("Auth account name must not be empty.");
  }
  return cleaned;
}

export function runCodexLogin(codexBin = "codex", codexHome?: string): number {
  const env = codexHome ? { ...process.env, CODEX_HOME: codexHome } : process.env;
  const result = spawnSync(codexBin, ["login"], { stdio: "inherit", shell: process.platform === "win32", env });
  return result.status ?? 1;
}

export function parseCodexConfigText(input: string): Pick<EffectiveCodexConfig, "model" | "reasoningEffort" | "sandbox" | "approvalPolicy"> {
  return {
    model: parseTopLevelTomlString(input, "model"),
    reasoningEffort: parseTopLevelTomlString(input, "model_reasoning_effort") ?? parseTopLevelTomlString(input, "reasoning_effort"),
    sandbox: parseSandboxModeFromConfig(parseTopLevelTomlString(input, "sandbox_mode")),
    approvalPolicy: parseApprovalPolicyFromConfig(parseTopLevelTomlString(input, "approval_policy")),
  };
}

function parseTopLevelTomlString(input: string, key: string): string | null {
  const keyRe = new RegExp(`^${escapeRegExp(key)}\\s*=\\s*(.+)$`);
  for (const rawLine of input.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (isTomlSectionHeader(line)) {
      break;
    }
    const match = line.match(keyRe);
    if (!match) {
      continue;
    }
    return parseTomlScalarString(match[1] ?? "");
  }
  return null;
}

function parseSandboxModeFromConfig(value: string | null): CodexSandboxMode | null {
  return value === "danger-full-access" || value === "read-only" || value === "workspace-write" ? value : null;
}

function parseApprovalPolicyFromConfig(value: string | null): CodexApprovalPolicy | null {
  return value === "never" || value === "on-failure" || value === "on-request" || value === "untrusted" ? value : null;
}

function parseTomlScalarString(rawValue: string): string | null {
  const value = rawValue.trim();
  if (!value) {
    return null;
  }
  if (value.startsWith('"')) {
    const match = value.match(/^"((?:\\.|[^"\\])*)"/);
    if (!match) {
      return null;
    }
    try {
      return JSON.parse(`"${match[1]}"`) as string;
    } catch {
      return match[1] ?? null;
    }
  }
  if (value.startsWith("'")) {
    const match = value.match(/^'([^']*)'/);
    return match?.[1] ?? null;
  }
  return value.split("#", 1)[0]?.trim() || null;
}

function isTomlSectionHeader(line: string): boolean {
  return /^\s*\[[^\]]+\]\s*$/.test(line);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Identity comparison only; never logs token or identity data. When stable
 * identity claims are unavailable use exact credential bytes (fail closed). */
export function credentialIdentity(bytes:Buffer):string {
  const hash=(s:string|Buffer)=>createHash("sha256").update(s).digest("hex");
  try{
    const auth=JSON.parse(bytes.toString("utf8")) as JsonObject;
    if(typeof auth.OPENAI_API_KEY==="string"&&auth.OPENAI_API_KEY)return hash("api:"+auth.OPENAI_API_KEY);
    const tokens=isPlainObject(auth.tokens)?auth.tokens:{};
    const jwt=typeof tokens.id_token==="string"?tokens.id_token:"";
    const payload=jwt.split(".")[1];
    if(payload){
      const claims=JSON.parse(Buffer.from(payload,"base64url").toString("utf8")) as JsonObject;
      const details=isPlainObject(claims["https://api.openai.com/auth"])?claims["https://api.openai.com/auth"] as JsonObject:{};
      const user=details.chatgpt_user_id??claims.sub;
      const account=tokens.account_id??details.chatgpt_account_id;
      if(typeof user==="string"&&typeof account==="string")return hash("chatgpt:"+user+":"+account);
    }
  }catch{/* unrecognized credential format */}
  return hash(bytes);
}
async function atomicCredentialWrite(path:string,data:Buffer):Promise<void>{
  const tmp=path+"."+randomUUID()+".tmp";
  try{await writeFile(tmp,data,{mode:0o600,flag:"wx"});await rename(tmp,path);}
  finally{await rm(tmp,{force:true});}
}
