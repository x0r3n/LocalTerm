'use strict';
const fs=require('node:fs/promises'),native=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {pipeline}=require('node:stream/promises');
const {performance}=require('node:perf_hooks');
function leaf(name){if(typeof name!=='string'||!name||name==='.'||name==='..'||/[\\/\0]/.test(name))throw Error('Invalid file name.');return name;}
const missing=e=>e.code==='ENOENT'||e.code===2;
async function exists(adapter,p){try{return await adapter.stat(p);}catch(e){if(missing(e))return null;throw e;}}
function local(){return {join:path.join,dirname:path.dirname,stat:p=>fs.lstat(p),list:async p=>Promise.all((await fs.readdir(p)).map(async name=>{try{const s=await fs.lstat(path.join(p,name));return {name,type:s.isSymbolicLink()?'link':s.isDirectory()?'directory':'file',size:s.size,mtime:s.mtimeMs};}catch{return {name,type:'unavailable',size:0,mtime:0};}})),read:p=>native.createReadStream(p,{flags:native.constants.O_RDONLY| (native.constants.O_NOFOLLOW||0)}),write:p=>native.createWriteStream(p,{flags:'wx',mode:0o600}),rename:(a,b)=>fs.rename(a,b),remove:async p=>{const s=await fs.lstat(p);if(s.isDirectory())await fs.rmdir(p);else await fs.unlink(p);}};}
function remote(ftp){const call=(m,...args)=>new Promise((resolve,reject)=>ftp[m](...args,(e,v)=>e?reject(e):resolve(v)));return {join:path.posix.join,dirname:path.posix.dirname,stat:p=>call('lstat',p),list:async p=>(await call('readdir',p)).filter(f=>!['.','..'].includes(f.filename)).map(f=>({name:f.filename,type:f.attrs.isSymbolicLink()?'link':f.attrs.isDirectory()?'directory':'file',size:f.attrs.size,mtime:f.attrs.mtime*1000})),read:p=>ftp.createReadStream(p),write:p=>ftp.createWriteStream(p,{flags:'wx',mode:0o600}),rename:async(a,b,overwrite)=>{if(overwrite){try{if(!ftp.ext_openssh_rename)throw Object.assign(Error('Unsupported extension'),{code:8});await call('ext_openssh_rename',a,b);}catch(e){if(e.code!==8&&!/does not support/i.test(e.message))throw e;const backup=b+'.localterm-backup-'+crypto.randomUUID();await call('rename',b,backup);try{await call('rename',a,b);}catch(error){await call('rename',backup,b);throw error;}await call('unlink',backup).catch(()=>{});}}else await call('rename',a,b);},remove:async p=>{const s=await call('lstat',p);await call(s.isDirectory()?'rmdir':'unlink',p);}};}
async function trackTransferProgress(details,progress,run){
 let bytes=0;
 let sampledBytes=0;
 let sampledAt=performance.now();
 const start=sampledAt;
 progress({...details,bytes,bytesPerSecond:null});
 const timer=setInterval(()=>{
  const now=performance.now();
  progress({...details,bytes,bytesPerSecond:(bytes-sampledBytes)*1000/(now-sampledAt)});
  sampledBytes=bytes;
  sampledAt=now;
 },250);
 try{
  await run((total,size=details.size)=>{
   bytes=total;
   details.size=size;
  });
  return {...details,bytes,bytesPerSecond:bytes*1000/Math.max(1,performance.now()-start)};
 }finally{
  clearInterval(timer);
 }
}
function copyWithProgress(read,write,details,progress,check){
 return trackTransferProgress(details,progress,async record=>{
  let bytes=0;
  await pipeline(read,async function* (chunks){
   for await(const chunk of chunks){
    check();
    yield chunk;
    bytes+=chunk.length;
    record(bytes);
   }
  },write);
 });
}
async function transfer({source,target,from,to,names,decide,check=()=>{},progress=()=>{}}){
 if(!Array.isArray(names)||!names.length||names.length>10000)throw Error('Select between 1 and 10000 files.');names.forEach(leaf);let policy=null;const results=[];
 const files=[...new Set(names)];
 for(const [index,name] of files.entries()){check();let temporary;try{const input=source.join(from,name);const st=await source.stat(input);if(!st.isFile())throw Error('Only regular files can be copied. Open folders to select their files.');let dest=target.join(to,name),found=await exists(target,dest),overwrite=false;
 if(found){const answer=policy||await decide(name);if(answer.all)policy=answer;if(answer.action==='cancel')break;if(answer.action==='skip'){results.push({name,status:'skipped'});continue;}if(answer.action==='rename'){let i=1;const ext=path.posix.extname(name),base=name.slice(0,name.length-ext.length);do{dest=target.join(to,`${base} (${i++})${ext}`);}while(await exists(target,dest));}else if(answer.action==='overwrite'){if(!found.isFile())throw Error('Cannot overwrite a directory or link. Choose Rename or Skip.');overwrite=true;}else throw Error('Invalid conflict decision.');}
 check();temporary=target.join(to,'.localterm-transfer-'+crypto.randomUUID());const copied=await copyWithProgress(source.read(input),target.write(temporary),{name,index:index+1,count:files.length,size:st.size},progress,check);check();if(!overwrite&&await exists(target,dest))throw Error('Destination appeared during transfer. Retry to choose a conflict action.');await target.rename(temporary,dest,overwrite);temporary=null;results.push({name,status:'copied'});progress({...copied,complete:true});
 }catch(e){results.push({name,status:'failed',error:e.message});}finally{if(temporary)await target.remove(temporary).catch(()=>{});} }
 return results;
}
class FileBrowser{
 constructor({getSftp,check,decide,confirmDelete,progress}){Object.assign(this,{getSftp,check,decide,confirmDelete,progress});this.busy=false;}
 async execute(p){this.check();if(this.busy)throw Error('Wait for the current file operation to finish.');this.busy=true;let ftp;try{const needsRemote=p.side==='remote'||p.op==='transfer';if(needsRemote)ftp=await this.getSftp(p.id);const adapter=p.side==='remote'?remote(ftp):local();let dir=p.path|| (p.side==='remote'?'.':os.homedir());if(typeof dir!=='string'||dir.includes('\0'))throw Error('Invalid directory.');
 if(p.op==='list'){dir=p.side==='remote'?await new Promise((resolve,reject)=>ftp.realpath(dir,(e,v)=>e?reject(e):resolve(v))):path.resolve(dir);return {path:dir,parent:adapter.dirname(dir),entries:(await adapter.list(dir)).sort((a,b)=>(b.type==='directory')-(a.type==='directory')||a.name.localeCompare(b.name))};}
 if(p.op==='transfer'){const source=p.direction==='upload'?local():remote(ftp),target=p.direction==='upload'?remote(ftp):local();if(!['upload','download'].includes(p.direction)||typeof p.from!=='string'||typeof p.to!=='string')throw Error('Invalid transfer.');return {results:await transfer({source,target,from:p.from,to:p.to,names:p.names,decide:this.decide,check:this.check,progress:this.progress})};}
 if(p.op==='delete'){if(!Array.isArray(p.names)||!p.names.length||p.names.length>10000)throw Error('Select files to delete.');p.names.forEach(leaf);if(!await this.confirmDelete(p.names,dir,p.side))return {results:[]};const results=[];for(const name of [...new Set(p.names)]){this.check();try{await adapter.remove(adapter.join(dir,name));results.push({name,status:'deleted'});}catch(e){results.push({name,status:'failed',error:e.message});}}return {results};}
 throw Error('Unknown file operation.');
 }finally{ftp?.end();this.busy=false;}}
}
module.exports={FileBrowser,transfer,local,remote,leaf,trackTransferProgress};
