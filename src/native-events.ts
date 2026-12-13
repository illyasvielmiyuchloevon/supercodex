import {open} from "node:fs/promises";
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
  const handle=await open(path,"r");
  try{
    const size=(await handle.stat()).size;
    const start=Math.max(0,size-256*1024);
    const bytes=Buffer.alloc(size-start);
    const read=await handle.read(bytes,0,bytes.length,start);
    const lines=bytes.subarray(0,read.bytesRead).toString("utf8").split(/\r?\n/);
    if(start>0)lines.shift();
    const result:JsonObject[]=[];
    for(const line of lines){
      try{
        const message=JSON.parse(line) as JsonObject;
        if(typeof message.method!=="string"||!message.method.startsWith(prefix))continue;
        const safe=redactNativeValue(message) as JsonObject;
        const detail=JSON.stringify(safe.params??{});
        result.push({method:safe.method,...(safe.id===undefined?{}:{id:safe.id}),params:detail.length>1800?detail.slice(0,1800)+"…":safe.params});
      }catch{/* a partial final line is not an event */}
    }
    return result.slice(-Math.max(1,Math.min(limit,100)));
  }finally{await handle.close();}
}
