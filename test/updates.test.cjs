'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {Updates,newer,assetFor}=require('../src/updates.cjs');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
test('only newer stable semantic versions update',()=>{assert.equal(newer('v1.10.0','1.9.9'),true);for(const v of ['1.5.6','1.5.5','v1.6.0-beta','junk'])assert.equal(newer(v,'1.5.6'),false);});
test('only the matching verified official asset is selected',()=>{const release={tag_name:'v1.6.0',assets:[{name:'LocalTerm-1.6.0-Mac-AppleSilicon.zip',digest:'sha256:'+'a'.repeat(64),browser_download_url:'https://github.com/x0r3n/LocalTerm/releases/download/v1.6.0/test.zip'}]};assert.ok(assetFor(release,'darwin','arm64'));assert.equal(assetFor(release,'darwin','x64'),null);release.assets[0].digest=null;assert.equal(assetFor(release,'darwin','arm64'),null);});
test('daily automatic checks persist across launches; manual checks bypass the date',async()=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'localterm-update-test-'));const original=global.fetch;let requests=0,messages=0;global.fetch=async()=>{requests++;return {ok:true,json:async()=>({tag_name:'v1.5.6'})};};const args={app:{getPath:()=>dir,getVersion:()=> '1.5.6'},dialog:{showMessageBox:async()=>{messages++;return {response:0};}},getWindow:()=>null};try{await new Updates(args).check();await new Updates(args).check();assert.equal(requests,1);assert.equal(messages,0);await new Updates(args).check(true);assert.equal(requests,2);assert.equal(messages,1);}finally{global.fetch=original;await fs.rm(dir,{recursive:true,force:true});}});
test('a corrupted download never quits or replaces the installed app',async()=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'localterm-update-corrupt-'));const original=global.fetch;let quit=false;const progress=[];global.fetch=async()=>({ok:true,body:(async function*(){yield Buffer.from('bad');})()});try{const updates=new Updates({app:{isPackaged:true,getPath:()=>dir,quit:()=>{quit=true;}},dialog:{},getWindow:()=>null,reportProgress:event=>progress.push(event)});await assert.rejects(updates.install({name:'test.zip',size:3,digest:'sha256:'+'0'.repeat(64),browser_download_url:'https://github.com/x0r3n/LocalTerm/releases/download/v1.6.0/test.zip'}),/verification failed/);assert.equal(quit,false);assert.deepEqual(progress.map(({stage,percent})=>[stage,percent]),[['downloading',undefined],['downloading',100],['verifying',undefined],['idle',undefined]]);}finally{global.fetch=original;await fs.rm(dir,{recursive:true,force:true});}});
test('macOS installer removes its backup only after the new window is ready',{skip:process.platform!=='darwin'},async t=>{
 const {execFile}=require('node:child_process');
 const run=require('node:util').promisify(execFile);
 const {macInstallScript,acknowledgeMacUpdate}=require('../src/updates.cjs');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'lt-mac-update-test-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const tools=path.join(root,'bin');
 await fs.mkdir(tools);
 await fs.writeFile(path.join(tools,'ditto'),'#!/bin/sh\ncp -R "$1" "$2"\n',{mode:0o700});
 await fs.writeFile(path.join(tools,'open'),'#!/bin/sh\nif [ "$1" = -n ]; then exit "${OPEN_RESULT:-0}"; fi\n',{mode:0o700});
 await fs.writeFile(path.join(tools,'sleep'),'#!/bin/sh\nexit 0\n',{mode:0o700});
 for(const scenario of ['ready','timeout','launch-failed']){
  const dir=await fs.mkdtemp(path.join(root,'localterm-update-'));
  const helper=path.join(dir,'install.sh');
  const source=path.join(dir,'new.app');
  const target=path.join(dir,'LocalTerm.app');
  const olderBackup=path.join(dir,'LocalTerm.app.previous-123');
  await fs.mkdir(source);
  await fs.mkdir(target);
  await fs.mkdir(olderBackup);
  await fs.writeFile(path.join(source,'version'),'new');
  await fs.writeFile(path.join(target,'version'),'old');
  await fs.writeFile(helper,macInstallScript.replaceAll('/usr/bin/ditto','ditto').replaceAll('/usr/bin/open','open'));
  if(scenario==='ready')await acknowledgeMacUpdate({isPackaged:true,getPath:()=>root},['--localterm-update-ready='+path.basename(dir)]);
  await run('/bin/sh',[helper,'2147483647',source,target,path.basename(dir)],{env:{...process.env,PATH:tools+':'+process.env.PATH,OPEN_RESULT:scenario==='launch-failed'?'1':'0'}});
  assert.equal(await fs.readFile(path.join(target,'version'),'utf8'),scenario==='launch-failed'?'old':'new');
  assert.equal((await fs.readdir(dir)).filter(name=>name.startsWith('LocalTerm.app.previous-')).length,scenario==='timeout'?2:1);
  assert((await fs.stat(olderBackup)).isDirectory());
 }
});
