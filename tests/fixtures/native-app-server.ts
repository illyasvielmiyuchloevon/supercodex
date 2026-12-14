import {appendFileSync} from "node:fs";
import {createInterface} from "node:readline";
type Obj=Record<string,unknown>;
const input=createInterface({input:process.stdin});
let goal:Obj|null=null;
let turnCount=0;
const turns:Obj[]=[];
const threadId="native-test-thread";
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
  const catalogIndex=process.argv.indexOf("--catalog-only");
  if(catalogIndex>=0){
    appendFileSync(process.argv[catalogIndex+1]!,String(m.method)+"\n","utf8");
    if(!["initialize","initialized","model/list"].includes(String(m.method))){emit({id:m.id,error:{code:-32601,message:"metadata-only fixture forbids execution"}});return;}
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
    case "thread/read":reply(m.id,{thread:{id:threadId,turns}});break;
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
      notify("item/agentMessage/delta",{threadId,turnId:turn.id,itemId:"reply",delta:"continued"});
      finishTurn(turn);break;
    }
    case "test/ping":reply(m.id,{pid:process.pid,threadId,turnCount,goalStatus:goal?.status});break;
    default:if(m.id!==undefined)emit({id:m.id,error:{code:-32601,message:"unknown method"}});
  }
});
