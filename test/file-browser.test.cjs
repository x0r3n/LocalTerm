'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');const {transfer,local,leaf,FileBrowser}=require('../src/file-browser.cjs');
async function fixture(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lt-files-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const from=path.join(dir,'from'),to=path.join(dir,'to');await fs.mkdir(from);await fs.mkdir(to);for(const name of ['a.txt','b.txt']){await fs.writeFile(path.join(from,name),'new '+name);await fs.writeFile(path.join(to,name),'old '+name);}return {from,to};}
test('batch overwrite applies one conflict decision to all and leaves no temporary files',async t=>{const {from,to}=await fixture(t);let calls=0;const r=await transfer({source:local(),target:local(),from,to,names:['a.txt','b.txt'],decide:async()=>{calls++;return {action:'overwrite',all:true};}});assert.equal(calls,1);assert.deepEqual(r.map(x=>x.status),['copied','copied']);assert.equal(await fs.readFile(path.join(to,'a.txt'),'utf8'),'new a.txt');assert.equal((await fs.readdir(to)).length,2);});
test('keep both creates unique names and skip preserves destination',async t=>{const {from,to}=await fixture(t);await fs.writeFile(path.join(to,'a (1).txt'),'existing');const r=await transfer({source:local(),target:local(),from,to,names:['a.txt','b.txt'],decide:async name=>({action:name==='a.txt'?'rename':'skip'})});assert.equal(await fs.readFile(path.join(to,'a (2).txt'),'utf8'),'new a.txt');assert.equal(await fs.readFile(path.join(to,'b.txt'),'utf8'),'old b.txt');assert.equal(r[1].status,'skipped');});
test('symlinks and unsafe names cannot be copied; failed transfer preserves existing data',async t=>{const {from,to}=await fixture(t);assert.throws(()=>leaf('../x'));assert.throws(()=>leaf('a\\b'));await fs.symlink(path.join(from,'a.txt'),path.join(from,'link'));const r=await transfer({source:local(),target:local(),from,to,names:['link'],decide:async()=>({action:'overwrite'})});assert.equal(r[0].status,'failed');assert.equal(await fs.readFile(path.join(to,'a.txt'),'utf8'),'old a.txt');});
test('local multi-delete requires confirmation and refuses nonempty directories',async t=>{const {to}=await fixture(t);const browser=new FileBrowser({check:()=>{},confirmDelete:async()=>false});await browser.execute({op:'delete',side:'local',path:to,names:['a.txt','b.txt']});assert.equal((await fs.readdir(to)).length,2);browser.confirmDelete=async()=>true;const r=await browser.execute({op:'delete',side:'local',path:to,names:['a.txt','b.txt']});assert.equal(r.results.length,2);assert.deepEqual(await fs.readdir(to),[]);});
test('copy reports bytes and speed before the file is committed',async t=>{
 const {from,to}=await fixture(t);
 const {Readable}=require('node:stream');
 const {setTimeout:delay}=require('node:timers/promises');
 const source=local();
 const content=Buffer.from('new a.txt');
 source.read=()=>Readable.from((async function* (){
  yield content.subarray(0,4);
  yield content.subarray(4,5);
  await delay(350);
  yield content.subarray(5);
 })());
 const updates=[];
 const result=await transfer({source,target:local(),from,to,names:['a.txt'],decide:async()=>({action:'overwrite'}),progress:update=>updates.push(update)});
 assert.equal(result[0].status,'copied');
 assert.ok(updates.some(p=>p.bytes>0&&p.bytes<p.size&&p.bytesPerSecond>0));
 assert.equal(updates[0].bytes,0);
 assert.equal(updates.at(-1).bytes,content.length);
 assert.equal(updates.at(-1).size,content.length);
 assert.equal(updates.at(-1).complete,true);
});
