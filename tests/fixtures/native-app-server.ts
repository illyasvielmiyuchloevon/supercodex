import {appendFileSync,readFileSync,writeFileSync} from "node:fs";
import {createInterface} from "node:readline";
type Obj=Record<string,unknown>;
const input=createInterface({input:process.stdin});
let goal:Obj|null=null;
let turnCount=0;
const turns:Obj[]=[];
const parallelIndex=process.argv.indexOf("--parallel-workspace");
const threadId=parallelIndex>=0?"native-thread-"+process.pid:"native-test-thread";
let parallelTask="";
const emit=(message:Obj)=>process.stdout.write(JSON.stringify(message)+"\n");
const notify=(method:string,params:Obj)=>emit({method,params});
const reply=(id:unknown,result:unknown)=>emit({id,result});
function startTurn(){
  const turn={id:"turn-"+(++turnCount),status:"inProgress",items:[]};
  turns.push(turn);
  notify("turn/started",{threadId,turn});
  return turn;
}
function finishTurn(turn:Obj){
  turn.status="completed";
  notify("turn/completed",{threadId,turn});
}
input.on("line",line=>{
  const m=JSON.parse(line) as Obj;
  if(parallelIndex>=0){
    const result=m.result as Obj|undefined;
    appendFileSync(process.argv[parallelIndex+1]!,JSON.stringify({pid:process.pid,threadId,method:m.method,response:m.id==="parallel-approval"&&Boolean(result),decision:result?.decision})+"\n","utf8");
    if(m.id==="parallel-approval"&&result){
      const turn=turns[turns.length-1]!;
      notify("item/agentMessage/delta",{threadId,turnId:turn.id,itemId:"parallel-result",delta:"Result "+parallelTask+" "+String(result.decision)});
      finishTurn(turn);return;
    }
  }
  const catalogIndex=process.argv.indexOf("--catalog-only");
  if(catalogIndex>=0){
    appendFileSync(process.argv[catalogIndex+1]!,String(m.method)+"\n","utf8");
    const methods=process.argv.includes("--history-catalog")?["initialize","initialized","model/list","thread/list","thread/read","thread/name/set"]:["initialize","initialized","model/list"];
    if(!methods.includes(String(m.method))){emit({id:m.id,error:{code:-32601,message:"metadata-only fixture forbids execution"}});return;}
  }
  const p=(m.params??{}) as Obj;
  if(m.id==="questions"&&m.result){
    const answers=(m.result as Obj).answers as Obj;
    if(JSON.stringify(answers)!==JSON.stringify({lang:{answers:["Rust"]},scope:{answers:["CLI"]}})){
      emit({method:"error",params:{message:"incorrect question response"}});
      process.exitCode=1;input.close();return;
    }
    if(goal)goal.status="complete";
    notify("thread/goal/updated",{threadId,goal});
    finishTurn(turns[turns.length-1]!);return;
  }
  const historyMode=process.argv.includes("--history-catalog");
  const namePath=process.argv[catalogIndex+1]+".name";
  const savedName=()=>{try{return readFileSync(namePath,"utf8");}catch{return "Terrain work";}};
  switch(m.method){
    case "initialize": reply(m.id,{userAgent:"mock-native/1"});break;
    case "initialized":break;
    case "model/list":if(process.argv.includes("--catalog-stall"))break;
      if(process.argv.includes("--selector-catalog")){
        const effort=(reasoningEffort:string)=>({reasoningEffort,description:reasoningEffort});
        reply(m.id,{data:[{id:"alpha",model:"fixture-alpha",displayName:"fixture-alpha",description:"Fixture alpha",isDefault:true,defaultReasoningEffort:"low",supportedReasoningEfforts:["low","high"].map(effort)},{id:"beta",model:"fixture-beta",displayName:"fixture-beta",description:"Fixture beta",isDefault:false,defaultReasoningEffort:"medium",supportedReasoningEfforts:["medium","max","persistent"].map(effort)}],nextCursor:null});break;
      }
      reply(m.id,{data:[{id:"mock",model:"mock",displayName:"Mock",isDefault:true,supportedReasoningEfforts:[{reasoningEffort:"persistent",description:"Persistent"}]}],nextCursor:null});break;
    case "thread/start":
    case "thread/resume":reply(m.id,{thread:{id:threadId,turns}});break;
    case "thread/list":{
      if(!historyMode){reply(m.id,{data:[],nextCursor:null});break;}
      const cwd=process.cwd();
      const row=(id:string,name:string,updatedAt:number,where=cwd)=>({id,name,preview:name,cwd:where,updatedAt,path:null,status:{type:"notLoaded"}});
      if(p.cursor==="second"){reply(m.id,{data:[row("history-b","Castle design",1760000000),row("outside","Other project",1760000002,cwd+"-other")],nextCursor:null});break;}
      reply(m.id,{data:[row("history-a",savedName(),1760000001)],nextCursor:"second"});break;
    }
    case "thread/name/set":{
      if(historyMode&&p.threadId==="history-a"&&typeof p.name==="string"){writeFileSync(namePath,p.name,"utf8");reply(m.id,{});break;}
      emit({id:m.id,error:{code:-32602,message:"Unknown fixture thread"}});break;
    }
    case "thread/read":{
      if(historyMode){
        reply(m.id,{thread:{id:p.threadId,name:savedName(),turns:[{id:"saved-turn",status:"completed",items:[
          {id:"saved-user",type:"userMessage",content:[{type:"text",text:"Native saved request",text_elements:[]}]},
          {id:"saved-response",type:"agentMessage",text:"Native saved response"},
          {id:"saved-command",type:"commandExecution",command:"git status",status:"completed",exitCode:0,aggregatedOutput:"clean"}
        ]}]}});break;
      }
      reply(m.id,{thread:{id:threadId,turns}});break;
    }
    case "thread/goal/get":reply(m.id,{goal});break;
    case "thread/goal/set":{
      if(p.objective){goal={threadId,objective:p.objective,status:"active",tokenBudget:null,tokensUsed:0};}
      else if(goal)goal.status=p.status;
      reply(m.id,{goal});
      if(goal?.status==="active"){
        finishTurn(startTurn());
        startTurn();
        emit({id:"questions",method:"item/tool/requestUserInput",params:{threadId,turnId:"turn-"+turnCount,itemId:"input",questions:[
          {id:"lang",question:"Language?",isOther:false,isSecret:false,options:[{label:"Rust"}]},
          {id:"scope",question:"Scope?",isOther:true,isSecret:false,options:null}
        ]}});
      }
      break;
    }
    case "turn/start":{
      const turn=startTurn();reply(m.id,{turn});
      if(parallelIndex>=0){
        const items=Array.isArray(p.input)?p.input:[];parallelTask=String((items[0] as Obj|undefined)?.text??"");
        emit({id:"parallel-approval",method:"item/commandExecution/requestApproval",params:{threadId,turnId:turn.id,itemId:"parallel-command",command:"check "+parallelTask,availableDecisions:["accept","decline"]}});break;
      }
      notify("item/agentMessage/delta",{threadId,turnId:turn.id,itemId:"reply",delta:"continued"});
      finishTurn(turn);break;
    }
    case "test/exit-reply":
      process.stderr.write("final stderr one\nfinal stderr two\n",()=>{
        notify("test/final",{threadId});
        process.stdout.write(JSON.stringify({id:m.id,result:{finished:true}})+"\n",()=>process.exit(0));
      });
      break;
    case "test/ping":reply(m.id,{pid:process.pid,threadId,turnCount,goalStatus:goal?.status});break;
    default:if(m.id!==undefined)emit({id:m.id,error:{code:-32601,message:"unknown method"}});
  }
});
