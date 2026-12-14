import { open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

interface LogCursor {
  offset: number;
  dev: number;
  ino: number;
  decoder: StringDecoder;
  fragment: string;
  discardPrefix: boolean;
}

/** One cursor per file, measured in bytes; only complete lines are delivered. */
export class LogTail {
  private readonly cursors = new Map<string, LogCursor>();

  constructor(private readonly initialBytes=Infinity) {}

  has(path:string):boolean { return this.cursors.has(path); }
  reset():void { this.cursors.clear(); }

  async poll(path:string,render:(line:string)=>void):Promise<boolean>{
    const handle=await open(path,"r").catch(error=>{
      if((error as NodeJS.ErrnoException).code==="ENOENT")return null;
      throw error;
    });
    if(!handle)return false;
    try{
      // Stat and read the same open file, not two different pathname targets.
      const {size,dev,ino}=await handle.stat();
      let cursor=this.cursors.get(path);
      if(!cursor||cursor.dev!==dev||cursor.ino!==ino||size<cursor.offset){
        // Only a first attachment may limit its historical prefix. A new
        // file or a detected truncation is read from byte zero.
        let offset=cursor?0:Math.max(0,size-this.initialBytes);
        let discardPrefix=false;
        if(offset>0){
          const previous=Buffer.alloc(1);
          const {bytesRead}=await handle.read(previous,0,1,offset-1);
          if(bytesRead===0)offset=0;
          else discardPrefix=previous[0]!==0x0a;
        }
        cursor={offset,dev,ino,decoder:new StringDecoder("utf8"),fragment:"",discardPrefix};
        this.cursors.set(path,cursor);
      }
      if(size<=cursor.offset)return false;
      const buffer=Buffer.alloc(Math.min(64*1024,size-cursor.offset));
      let changed=false;
      while(cursor.offset<size){
        const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,size-cursor.offset),cursor.offset);
        if(bytesRead===0)break;
        // Advance by actual bytes returned, not the earlier stat size.
        cursor.offset+=bytesRead;
        changed=true;
        const lines=(cursor.fragment+cursor.decoder.write(buffer.subarray(0,bytesRead))).split("\n");
        cursor.fragment=lines.pop()??"";
        for(const raw of lines){
          if(cursor.discardPrefix){cursor.discardPrefix=false;continue;}
          render(raw.endsWith("\r")?raw.slice(0,-1):raw);
        }
      }
      return changed;
    }finally{await handle.close();}
  }
}
