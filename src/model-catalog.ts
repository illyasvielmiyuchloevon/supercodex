/**
 * Workspace-owned model metadata. This module never opens threads or sends turns.
 * A snapshot describes the last model/list response, not account entitlement.
 */
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {dirname,join,resolve} from "node:path";
import {credentialIdentity,type CodexAuthManager} from "./auth.js";
import type {AppServerOptions} from "./app-server.js";
import {readJson,writeJsonAtomic} from "./fs-utils.js";
import {normalizeNativeModels,type NativeModel,type NativeModelRecord} from "./native-models.js";

export interface CatalogScope {key:string;persistent:boolean}
export interface CatalogView {
  models:NativeModel[];
  source:"none"|"cached"|"native";
  refreshing:boolean;
  failed:boolean;
  fetchedAt:number|null;
}
const hash=(value:string|Buffer)=>createHash("sha256").update(value).digest("hex");
const normalizePath=(path:string)=>process.platform==="win32"?resolve(path).toLowerCase():resolve(path);
const absent=async(path:string)=>readFile(path).catch(()=>null);

/** Local fingerprints only. Neither raw credentials nor configuration is persisted. */
export async function catalogScope(project:string,options:AppServerOptions,manager?:CodexAuthManager|null,env:NodeJS.ProcessEnv=process.env):Promise<CatalogScope>{
  const home=manager?.codexHome??env.CODEX_HOME??join(env.USERPROFILE||env.HOME||".",".codex");
  const auth=await absent(join(home,"auth.json"));
  const envKeys=[env.OPENAI_API_KEY,env.CODEX_API_KEY].filter((v):v is string=>Boolean(v));
  const configs=[join(home,"config.toml")];
  for(let dir=resolve(project),i=0;i<32;i++){
    configs.push(join(dir,".codex","config.toml"));
    const parent=dirname(dir);if(parent===dir)break;dir=parent;
  }
  const configData=await Promise.all([...new Set(configs)].map(async path=>{
    const bytes=await absent(path);
    return [normalizePath(path),bytes?hash(bytes):null];
  }));
  // Unknown keychain/provider identity is not safe for cross-process reuse.
  // Project path, effective config files and executable invocation partition snapshots.
  let identity:string|null=null;
  if(auth)try{
    const decoded=JSON.parse(auth.toString("utf8"));
    if(typeof decoded?.OPENAI_API_KEY==="string"&&decoded.OPENAI_API_KEY||typeof decoded?.tokens?.access_token==="string"&&decoded.tokens.access_token||typeof decoded?.tokens?.id_token==="string"&&decoded.tokens.id_token)
      identity=credentialIdentity(auth);
  }catch{/* Unknown identity: memory only. */}
  const scopeKey=hash(JSON.stringify({home:normalizePath(home),project:normalizePath(project),bin:options.codexBin,args:options.codexArgsPrefix??[],
    config:configData,identity,env:envKeys.map(hash),base:env.OPENAI_BASE_URL?hash(env.OPENAI_BASE_URL):null}));
  return {key:scopeKey,persistent:Boolean(identity||envKeys.length)};
}
const cachePath=(project:string,scope:CatalogScope)=>join(resolve(project),".supercodex","catalog-v1",scope.key+".json");
const validScope=(scope:CatalogScope)=>/^[a-f0-9]{64}$/.test(scope.key);
export async function readCatalogCache(project:string,scope:CatalogScope):Promise<NativeModelRecord|null>{
  if(!scope.persistent||!validScope(scope))return null;
  try{
    const data=await readJson<NativeModelRecord|null>(cachePath(project,scope),null);
    if(!data||data.scope!==scope.key||!Number.isFinite(data.fetchedAt)||data.fetchedAt<=0)return null;
    const models=normalizeNativeModels(data.models);
    return models.length?{scope:data.scope,fetchedAt:data.fetchedAt,models}:null;
  }catch{return null;}
}
export async function writeCatalogCache(project:string,scope:CatalogScope,models:NativeModel[],fetchedAt=Date.now()):Promise<void>{
  if(!scope.persistent||!validScope(scope))return;
  const normalized=normalizeNativeModels(models);
  // Preserve last good catalog on empty/error responses.
  if(!normalized.length)return;
  await writeJsonAtomic(cachePath(project,scope),{scope:scope.key,fetchedAt,models:normalized});
}
export const emptyCatalog=():CatalogView=>({models:[],source:"none",refreshing:false,failed:false,fetchedAt:null});

/** One independent metadata controller per workspace. A scope change cancels old probes. */
export class WorkspaceModelCatalog {
  private scope:CatalogScope|null=null;
  private state:CatalogView=emptyCatalog();
  private generation=0;
  private flight:{controller:AbortController;promise:Promise<void>}|null=null;
  private stopped=false;
  private suspended=false;
  private drain:Promise<void>=Promise.resolve();
  private scopeSync:Promise<void>|null=null;
  constructor(private readonly project:string,
    private readonly resolveScope:()=>Promise<CatalogScope>,
    private readonly query:(signal:AbortSignal)=>Promise<NativeModel[]>,
    private readonly publish:(view:CatalogView)=>void){}
  snapshot():CatalogView{return this.state;}
  currentScope():CatalogScope|null{return this.scope;}
  private update(next:CatalogView){this.state=next;if(!this.stopped)this.publish(next);}
  syncScope():Promise<void>{
    if(this.scopeSync)return this.scopeSync;
    const task=this.syncScopeNow().finally(()=>{if(this.scopeSync===task)this.scopeSync=null;});
    this.scopeSync=task;return task;
  }
  private async syncScopeNow():Promise<void>{
    if(this.stopped)return;
    const scope=await this.resolveScope();
    if(this.stopped)return;
    if(this.scope?.key===scope.key)return;
    this.cancel();
    this.scope=scope;
    const generation=++this.generation;
    this.update(emptyCatalog());
    const cached=await readCatalogCache(this.project,scope);
    if(!this.stopped&&generation===this.generation&&cached&&this.state.source==="none")
      this.update({models:cached.models,source:"cached",refreshing:this.state.refreshing,failed:this.state.failed,fetchedAt:cached.fetchedAt});
  }
  async refresh(force=false):Promise<void>{
    await this.syncScope();
    await this.drain;
    if(this.stopped||this.suspended||!this.scope)return;
    if(this.flight)return this.flight.promise;
    if(!force&&(this.state.models.length>0||this.state.failed))return;
    const scope=this.scope;
    const generation=this.generation;
    const controller=new AbortController();
    this.update({...this.state,refreshing:true,failed:false});
    const promise=(async()=>{
      try{
        const models=normalizeNativeModels(await this.query(controller.signal));
        if(controller.signal.aborted||this.stopped||generation!==this.generation)return;
        const after=await this.resolveScope();
        if(after.key!==scope.key){await this.syncScope();return;}
        if(controller.signal.aborted||this.stopped||generation!==this.generation)return;
        if(!models.length)throw Error("Empty model catalog");
        const fetchedAt=Date.now();
        this.update({models,source:"native",refreshing:false,failed:false,fetchedAt});
        await writeCatalogCache(this.project,scope,models,fetchedAt).catch(()=>{});
      }catch{
        if(!controller.signal.aborted&&!this.stopped&&generation===this.generation)
          this.update({...this.state,refreshing:false,failed:true});
      }finally{
        if(this.flight?.controller===controller)this.flight=null;
      }
    })();
    this.flight={controller,promise};
    return promise;
  }
  /** A live native connection can contribute its own verified-scope metadata. */
  observe(record:NativeModelRecord|null):void{
    if(!record||!this.scope||record.scope!==this.scope.key||!record.models.length||this.stopped)return;
    if(this.state.fetchedAt!==null&&this.state.fetchedAt>=record.fetchedAt)return;
    this.update({models:record.models,source:"native",refreshing:false,failed:false,fetchedAt:record.fetchedAt});
  }
  /** Abort metadata discovery before execution acquires the shared account lease. */
  cancel():Promise<void>{
    const flight=this.flight;
    this.flight=null;
    flight?.controller.abort();
    if(this.state.refreshing)this.update({...this.state,refreshing:false});
    if(flight)this.drain=Promise.allSettled([this.drain,flight.promise]).then(()=>{});
    return this.drain;
  }
  suspend():Promise<void>{this.suspended=true;return this.cancel();}
  resume():void{this.suspended=false;}
  close():void{this.stopped=true;void this.cancel();}
}
