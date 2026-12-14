import {LogTail} from "./log-tail.js";
import type {JsonObject} from "./types.js";
export function redactNativeValue(value:unknown):unknown{
  if(Array.isArray(value))return value.map(redactNativeValue);
  if(value&&typeof value==="object"){
    return Object.fromEntries(Object.entries(value as JsonObject).map(([key,item])=>[
      key,/^(access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|openai_api_key|authorization|password|secret|credential|client[_-]?secret)$/i.test(key)?"[redacted]":redactNativeValue(item)
    ]));
  }
  return value;
}
export async function recentNativeEvents(path:string,prefix="",limit=20):Promise<JsonObject[]>{
  const tail=new LogTail(256*1024);
  const result:JsonObject[]=[];
  const max=Math.max(1,Math.min(limit,100));
  await tail.poll(path,line=>{
    try{
      const message=JSON.parse(line) as JsonObject;
      if(!message||typeof message.method!=="string"||!message.method.startsWith(prefix))return;
      const safe=redactNativeValue(message) as JsonObject;
      const detail=JSON.stringify(safe.params??{});
      result.push({method:safe.method,...(safe.id===undefined?{}:{id:safe.id}),params:detail.length>1800?detail.slice(0,1800)+"…":safe.params});
      if(result.length>max)result.shift();
    }catch{/* invalid or incomplete records are not events */}
  });
  if(!tail.has(path))throw Error("Native event log not found: "+path);
  return result;
}
