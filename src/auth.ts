import { copyFile, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { accountAvailable } from "./account-router.js";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathExists, readJson, readText, writeJsonAtomic, writeTextAtomic } from "./fs-utils.js";
import type { JsonObject } from "./types.js";
import type { CodexApprovalPolicy, CodexSandboxMode, ReasoningEffort } from "./types.js";

const stateFile = "state.json";
const canonicalConfig = "config.toml";
const authFile = "auth.json";

export interface CodexRuntimeConfig {
  model?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  sandbox?: CodexSandboxMode | null;
  approvalPolicy?: CodexApprovalPolicy | null;
}

export interface EffectiveCodexConfig {
  model: string | null;
  reasoningEffort: string | null;
  sandbox: CodexSandboxMode | null;
  approvalPolicy: CodexApprovalPolicy | null;
  source: "codex-home" | "supercodex-canonical" | "none";
  path: string | null;
}

export class CodexAuthManager {
  readonly root: string;
  readonly codexHome: string;

  constructor(input: { root?: string; codexHome?: string } = {}) {
    this.root = resolve(input.root ?? join(defaultSupervisorHome(), "codex-auth"));
    this.codexHome = resolve(input.codexHome ?? defaultCodexHome());
  }

  get accountsDir(): string {
    return join(this.root, "accounts");
  }

  get configPath(): string {
    return join(this.root, canonicalConfig);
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
    return join(this.codexHome, canonicalConfig);
  }

  async loadState(): Promise<JsonObject> {
    const state = await readJson<JsonObject>(this.statePath, { accounts: [], active: null, usageLimited: {} });
    if (!Array.isArray(state.accounts)) {
      state.accounts = [];
    }
    if (typeof state.usageLimited !== "object" || state.usageLimited === null || Array.isArray(state.usageLimited)) {
      state.usageLimited = {};
    }
    return state;
  }

  async saveState(state: JsonObject): Promise<void> {
    await writeJsonAtomic(this.statePath, state);
  }

  async listAccounts(): Promise<string[]> {
    const state = await this.loadState();
    const result: string[] = [];
    for (const item of state.accounts as unknown[]) {
      if (typeof item === "string" && (await pathExists(this.accountAuthPath(item)))) {
        result.push(item);
      }
    }
    return result;
  }

  async activeAccount(): Promise<string | null> {
    const state = await this.loadState();
    const accounts = await this.listAccounts();
    return typeof state.active === "string" && accounts.includes(state.active) ? state.active : accounts[0] ?? null;
  }

  async routingActiveAccount(): Promise<string | null> {
    const active = await this.activeAccount();
    if (!active) return null;
    const current = await readFile(this.codexAuthPath()).catch(()=>null);
    if (!current) return null;
    for (const account of [active,...(await this.listAccounts()).filter(name=>name!==active)]) {
      const saved=await readFile(this.accountAuthPath(account)).catch(()=>null);
      if(saved&&credentialIdentity(saved)===credentialIdentity(current))return account;
    }
    return null;
  }

  async captureCurrent(name: string, snapshotConfig = false): Promise<string> {
    const account = sanitizeAccountName(name);
    if (!(await pathExists(this.codexAuthPath()))) {
      throw new Error(`Codex auth file not found: ${this.codexAuthPath()}`);
    }
    const target = this.accountDir(account);
    await mkdir(target, { recursive: true });
    await copyFile(this.codexAuthPath(), join(target, authFile));
    if (snapshotConfig || !(await pathExists(this.configPath))) {
      await this.snapshotConfig();
    } else if (await pathExists(this.configPath)) {
      await copyFile(this.configPath, join(target, canonicalConfig));
    }
    const state = await this.loadState();
    const accounts = (state.accounts as unknown[]).filter((item): item is string => typeof item === "string");
    if (!accounts.includes(account)) {
      accounts.push(account);
    }
    state.accounts = accounts;
    state.active = account;
    await this.saveState(state);
    return target;
  }

  async snapshotConfig(): Promise<string | null> {
    await mkdir(this.root, { recursive: true });
    if (await pathExists(this.codexConfigPath())) {
      await copyFile(this.codexConfigPath(), this.configPath);
    }
    for (const account of await this.listAccounts()) {
      await this.applyAccountConfig(account);
    }
    return this.configPath;
  }

  async applyAccountConfig(account: string): Promise<void> {
    if (!(await pathExists(this.configPath)) || !(await pathExists(this.accountDir(account)))) {
      return;
    }
    await copyFile(this.configPath, join(this.accountDir(account), canonicalConfig));
  }

  async applyAccountToCodexHome(account: string): Promise<void> {
    const cleaned = sanitizeAccountName(account);
    if (!(await pathExists(this.accountAuthPath(cleaned)))) {
      throw new Error(`Unknown Codex auth account: ${cleaned}`);
    }
    await mkdir(this.codexHome, { recursive: true });
    await copyFile(this.accountAuthPath(cleaned), this.codexAuthPath());
    if (await pathExists(this.configPath)) {
      await copyFile(this.configPath, this.codexConfigPath());
      await this.applyAccountConfig(cleaned);
    }
  }

  async prepareEnvironment(baseEnv: NodeJS.ProcessEnv = process.env, project?: string | null, runtime?: CodexRuntimeConfig): Promise<NodeJS.ProcessEnv> {
    await this.ensureHighAccessConfig(project, runtime);
    const active = await this.activeAccount();
    if (active) {
      await this.applyAccountToCodexHome(active);
    }
    return { ...baseEnv, CODEX_HOME: this.codexHome };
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
    return async () => { await rm(path, { force: true }); };
  }

  async markUsageLimited(account: string, resetAt?: number | null): Promise<void> {
    const state = await this.loadState();
    const limits = isPlainObject(state.usageLimited) ? state.usageLimited : {};
    const identity=credentialIdentity(await readFile(this.accountAuthPath(account)));
    for(const alias of await this.listAccounts()){
      const saved=await readFile(this.accountAuthPath(alias)).catch(()=>null);
      if(saved&&credentialIdentity(saved)===identity) limits[alias]={observedAt:Date.now(),resetAt:typeof resetAt==="number"?resetAt:null};
    }
    state.usageLimited = limits;
    await this.saveState(state);
  }

  async eligibleAccounts(): Promise<string[]> {
    const state = await this.loadState();
    const limits = isPlainObject(state.usageLimited) ? state.usageLimited : {};
    const identities=new Set<string>();
    const eligible:string[]=[];
    for(const account of await this.listAccounts()){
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
    if (!(await this.listAccounts()).includes(name)) throw new Error("Account is not registered: " + name);
    const previous=await this.routingActiveAccount();
    if(previous){
      const current=await readFile(this.codexAuthPath());
      await atomicCredentialWrite(this.accountAuthPath(previous),current);
    }
    const data = await readFile(this.accountAuthPath(name));
    await mkdir(this.codexHome,{recursive:true});
    await atomicCredentialWrite(this.codexAuthPath(),data);
    const state = await this.loadState();
    state.active = name;
    await this.saveState(state);
  }

  async rotateAfterUsageLimit(): Promise<string | null> {
    return this.rotateAfterAuthFailure("usage_limit");
  }

  async rotateAfterAuthFailure(reason: "usage_limit" | "unauthorized" = "usage_limit"): Promise<string | null> {
    const accounts = await this.listAccounts();
    if (accounts.length < 2) {
      return null;
    }
    const state = await this.loadState();
    const active = (await this.activeAccount()) ?? accounts[0]!;
    const next = accounts[(accounts.indexOf(active) + 1) % accounts.length]!;
    const authFailures = isPlainObject(state.authFailures) ? state.authFailures : {};
    authFailures[active] = reason;
    state.authFailures = authFailures;
    if (reason === "usage_limit") {
      const usageLimited = isPlainObject(state.usageLimited) ? state.usageLimited : {};
      usageLimited[active] = true;
      state.usageLimited = usageLimited;
    }
    state.active = next;
    await this.saveState(state);
    await this.ensureHighAccessConfig();
    await this.applyAccountToCodexHome(next);
    return next;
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

  async ensureHighAccessConfig(project?: string | null, runtime?: CodexRuntimeConfig): Promise<string> {
    const source = (await readText(this.configPath, "")) || (await readText(this.codexConfigPath(), ""));
    const config = patchCodexConfigForSupervisor(source, project ?? undefined, runtime);
    await mkdir(this.root, { recursive: true });
    await mkdir(this.codexHome, { recursive: true });
    await writeTextAtomic(this.configPath, config);
    await writeTextAtomic(this.codexConfigPath(), config);
    for (const account of await this.listAccounts()) {
      if (await pathExists(this.accountDir(account))) {
        await copyFile(this.configPath, join(this.accountDir(account), canonicalConfig));
      }
    }
    return this.configPath;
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
  const canonicalConfigText = await readText(manager.configPath, "");
  if (canonicalConfigText.trim()) {
    return {
      ...parseCodexConfigText(canonicalConfigText),
      source: "supercodex-canonical",
      path: manager.configPath,
    };
  }
  return { model: null, reasoningEffort: null, sandbox: null, approvalPolicy: null, source: "none", path: null };
}

export function defaultSupervisorHome(): string {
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

export function patchCodexConfigForSupervisor(input: string, project?: string, runtime?: CodexRuntimeConfig): string {
  let lines = input.trimEnd() ? input.trimEnd().split(/\r?\n/) : [];
  if (typeof runtime?.model === "string" && runtime.model.trim()) {
    lines = setTopLevelTomlKey(lines, "model", JSON.stringify(runtime.model.trim()));
  }
  if (typeof runtime?.reasoningEffort === "string" && runtime.reasoningEffort.trim()) {
    lines = setTopLevelTomlKey(lines, "model_reasoning_effort", JSON.stringify(runtime.reasoningEffort.trim()));
  }
  lines = setTopLevelTomlKey(lines, "approval_policy", JSON.stringify(runtime?.approvalPolicy ?? "never"));
  lines = setTopLevelTomlKey(lines, "sandbox_mode", JSON.stringify(runtime?.sandbox ?? "danger-full-access"));
  lines = setTomlSectionKey(lines, "windows", "sandbox", "\"elevated\"");
  if (project?.trim()) {
    lines = setTomlSectionKey(lines, `projects.'${project.trim().replaceAll("'", "\\'")}'`, "trust_level", "\"trusted\"");
  }
  return `${lines.join("\n").trimEnd()}\n`;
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

function setTopLevelTomlKey(lines: string[], key: string, value: string): string[] {
  const next = [...lines];
  const sectionIndex = next.findIndex((line) => isTomlSectionHeader(line));
  const end = sectionIndex >= 0 ? sectionIndex : next.length;
  const keyRe = new RegExp(`^\\s*${escapeRegExp(key)}\\s*=`);
  for (let index = 0; index < end; index++) {
    if (keyRe.test(next[index] ?? "")) {
      next[index] = `${key} = ${value}`;
      return next;
    }
  }
  next.splice(end, 0, `${key} = ${value}`);
  return next;
}

function setTomlSectionKey(lines: string[], section: string, key: string, value: string): string[] {
  const next = [...lines];
  const sectionHeader = `[${section}]`;
  const keyRe = new RegExp(`^\\s*${escapeRegExp(key)}\\s*=`);
  let sectionIndex = next.findIndex((line) => line.trim().toLowerCase() === sectionHeader.toLowerCase());
  if (sectionIndex < 0) {
    if (next.length > 0 && next[next.length - 1]?.trim()) {
      next.push("");
    }
    next.push(sectionHeader, `${key} = ${value}`);
    return next;
  }
  let insertAt = sectionIndex + 1;
  for (let index = sectionIndex + 1; index < next.length; index++) {
    if (isTomlSectionHeader(next[index] ?? "")) {
      break;
    }
    insertAt = index + 1;
    if (keyRe.test(next[index] ?? "")) {
      next[index] = `${key} = ${value}`;
      return next;
    }
  }
  next.splice(insertAt, 0, `${key} = ${value}`);
  return next;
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
