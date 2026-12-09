const {LogStore}=require('./log-store.cjs');
'use strict';
const {Updates,acknowledgeMacUpdate}=require('./updates.cjs');
const {FileBrowser,trackTransferProgress}=require('./file-browser.cjs');
const {app,BrowserWindow,ipcMain,dialog,powerMonitor,session,clipboard}=require('electron');
const {openRoute}=require('./ssh-route.cjs');
const {Vault}=require('./vault.cjs');
const {Preferences}=require('./preferences.cjs');
const {AutoLock}=require('./auto-lock.cjs');
const {mergeVaults}=require('./import-vault.cjs');
const {installAppShortcuts}=require('./shortcuts.cjs');
const {ForwardManager}=require('./forwarding.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {StringDecoder}=require('node:string_decoder');
const vault=new Vault(),connections=new Map();
let updates,fileBusy=false;
let win, pendingPath, preferences, queue=Promise.resolve(), generation=0;
const serial=fn=>{const job=queue.then(fn);queue=job.catch(()=>{});return job;};
const autoLock=new AutoLock({getVault:()=>vault,lock:()=>lock(),serial});
function emit(event,data){if(win&&!win.isDestroyed())win.webContents.send(event,data);}
function closeSessions(){generation++;forwards.stopAll();for(const s of connections.values()){s.close();}connections.clear();}
function vaultState(){const state=vault.state();return state.locked?{...state,path:pendingPath||state.path}:state;}
function lock(){closeSessions();vault.lock();emit('vault:locked',vaultState());}
async function rememberVault(file,result){pendingPath=file;autoLock.activity();try{await preferences.rememberVault(file);return result;}catch{return {...result,preferenceWarning:'Vault opened, but its path could not be remembered on this computer.'};}}
function unlocked(){if(!vault.key)throw Error('Unlock a vault first.');}
const filters=[{name:'LocalTerm encrypted vault',extensions:['ltvault']}];
async function selectSave(title){return (await dialog.showSaveDialog(win,{title,defaultPath:'My vault.ltvault',filters})).filePath;}
function conn(id){unlocked();const s=connections.get(id);if(!s)throw Error('Session is closed.');return s;}
async function connect({hostId,cols=100,rows=30,terminal=true}) {
 unlocked();const data=structuredClone(vault.data),current=generation,id=crypto.randomUUID();
 const isCurrent=()=>current===generation&&!!vault.key&&!s.closed;
 const s={client:null,stream:null,clients:[],closed:false,close(){if(s.closed)return;s.closed=true;s.stream?.destroy();for(const client of [...s.clients].reverse())client.destroy();connections.delete(id);emit('ssh:closed',{id});}};connections.set(id,s);
 try{
  s.client=await openRoute({data,hostId,isCurrent,register:client=>{s.clients.push(client);client.on('error',e=>{emit('ssh:error',{id,message:e.message});});client.on('close',()=>s.close());},verify:async(host,hash)=>{
   if(!isCurrent())return false;
   const fingerprintKey=`${host.address}:${host.port||22}`,known=vault.data.knownHosts[fingerprintKey];if(known===hash)return true;
   if(known){await dialog.showMessageBox(win,{type:'error',message:'SSH host key changed',detail:`${host.label} · ${fingerprintKey}\nThe server identity differs from the fingerprint saved in your vault. Connection refused. Verify the server and remove its saved fingerprint in the host editor before reconnecting.`,buttons:['Cancel connection']});return false;}
   const fingerprint='SHA256:'+Buffer.from(hash,'hex').toString('base64').replace(/=+$/,'');
   const {response}=await dialog.showMessageBox(win,{type:'warning',message:'Trust this SSH server?',detail:`${host.label} · ${fingerprintKey}\n${fingerprint}\n\nCompare this fingerprint with your server administrator before trusting it.`,buttons:['Cancel','Trust and connect'],defaultId:0,cancelId:0,noLink:true});
   if(response!==1||!isCurrent())return false;
   return serial(async()=>{if(!isCurrent())return false;const latest=vault.data.knownHosts[fingerprintKey];if(latest)return latest===hash;const updated=structuredClone(vault.data);updated.knownHosts[fingerprintKey]=hash;await vault.save(updated);return true;});
  }});
  if(!isCurrent())throw Error('Vault was locked.');
  if(terminal){
   s.stream=await new Promise((resolve,reject)=>{
    const closed=()=>reject(Error('Connection closed.'));s.client.once('close',closed);
    s.client.shell({term:'xterm-256color',cols,rows},(error,stream)=>{s.client.removeListener('close',closed);if(error)return reject(error);if(!isCurrent()){stream.destroy();return reject(Error('Vault was locked.'));}resolve(stream);});
   });
   const stream=s.stream;stream.pause();const decoder=new StringDecoder('utf8');
   stream.on('data',buffer=>emit('ssh:data',{id,data:decoder.write(buffer)}));stream.stderr.on('data',buffer=>emit('ssh:data',{id,data:buffer.toString('utf8')}));stream.on('close',()=>s.close());
  }
  return {id};
 }catch(error){s.close();throw error;}
}

async function sftp(id){const s=conn(id);return new Promise((resolve,reject)=>s.client.sftp((e,v)=>e?reject(e):resolve(v)));}
const forwards=new ForwardManager({openSSH:async hostId=>{const {id}=await connect({hostId,terminal:false});const s=conn(id);return {client:s.client,close:()=>s.close()};},emit:status=>emit('forward:status',status)});
const connectionHosts=hosts=>hosts.map(({terminalTheme,...record})=>record);
async function getLogStore(){
 unlocked();let key=vault.data.settings?.terminalLogKey;if(!key){const data=structuredClone(vault.data);data.settings ||= {};key=crypto.randomBytes(32).toString('base64');data.settings.terminalLogKey=key;await vault.save(data);}
 const store=new LogStore(path.join(app.getPath('userData'),'terminal-logs'),key);const legacy=vault.data.terminalLogs||[];
 if(legacy.length){const existing=await store.read(),ids=new Set(existing.map(l=>l.id));await store.write([...existing,...legacy.filter(l=>!ids.has(l.id))].slice(0,50));const data=structuredClone(vault.data);delete data.terminalLogs;await vault.save(data);}
 return store;
}
const handlers={
 'logs:list':()=>serial(async()=>{unlocked();return (await getLogStore()).read();}),
 'logs:settings':p=>serial(async()=>{unlocked();if(!Number.isInteger(p.lines)||p.lines<100||p.lines>10000)throw Error('Choose 100–10000 lines.');const store=await getLogStore(),logs=await store.read();for(const l of logs)l.text=l.text.split('\n').slice(-p.lines).join('\n');await store.write(logs);const data=structuredClone(vault.data);data.settings ||= {};data.settings.terminalLogLines=p.lines;await vault.save(data);}),
 'logs:save':p=>serial(async()=>{unlocked();if(typeof p.id!=='string'||typeof p.host!=='string'||typeof p.username!=='string'||typeof p.text!=='string'||p.text.length>2*1024*1024)throw Error('Invalid terminal log.');const store=await getLogStore(),limit=vault.data.settings?.terminalLogLines||2000;let logs=(await store.read()).filter(l=>l.id!==p.id);logs.unshift({id:p.id,host:p.host,username:p.username,updated:Date.now(),text:p.text.split('\n').slice(-limit).join('\n').slice(-512*1024)});logs=logs.slice(0,50);while(JSON.stringify(logs).length>4*1024*1024)logs.pop();await store.write(logs);}),
 'logs:delete':p=>serial(async()=>{unlocked();const store=await getLogStore();await store.write((await store.read()).filter(l=>p.id&&l.id!==p.id));}),
 'logs:restore':()=>serial(async()=>{unlocked();const store=await getLogStore();const picked=await dialog.showOpenDialog(win,{title:'Restore encrypted log archive',properties:['openFile'],filters:[{name:'LocalTerm logs',extensions:['ltlogs']}]});if(picked.canceled)return {canceled:true};const archive=new LogStore(store.directory,vault.data.settings.terminalLogKey);archive.file=picked.filePaths[0];const restored=await archive.read(),current=await store.read(),ids=new Set(current.map(l=>l.id));await store.write([...current,...restored.filter(l=>!ids.has(l.id))].slice(0,50));return {restored:true};}),
 'logs:archive':()=>serial(async()=>{unlocked();const store=await getLogStore(),logs=await store.read();if(!logs.length)throw Error('There are no logs to archive.');const result=await dialog.showSaveDialog(win,{title:'Save encrypted log archive',defaultPath:'LocalTerm-logs.ltlogs'});if(result.canceled||!result.filePath)return {canceled:true};await store.archive(result.filePath);return {path:result.filePath};}),
 'files:chooseLocal':async()=>{unlocked();const r=await dialog.showOpenDialog(win,{title:'Choose local folder',properties:['openDirectory']});return r.canceled?null:r.filePaths[0];},
 'files:connect':p=>connect({hostId:p.hostId,terminal:false}),
 'files:operate':async p=>{unlocked();if(fileBusy)throw Error('Wait for the current file operation.');fileBusy=true;const token=generation;try{return await new FileBrowser({getSftp:sftp,check:()=>{unlocked();if(generation!==token)throw Error('Vault changed or locked.');},decide:async name=>{const r=await dialog.showMessageBox(win,{type:'question',message:'A file with this name already exists',detail:name,buttons:['Overwrite','Rename (keep both)','Skip','Cancel remaining'],defaultId:2,cancelId:3,checkboxLabel:'Apply to all remaining conflicts',checkboxChecked:false});return {action:['overwrite','rename','skip','cancel'][r.response],all:r.checkboxChecked};},confirmDelete:async(names,dir,side)=>(await dialog.showMessageBox(win,{type:'warning',message:`Permanently delete ${names.length} selected item(s)?`,detail:`${side==='remote'?'Remote':'Local'}: ${dir}\n${names.slice(0,12).join('\n')}\nFiles are permanently deleted. Only empty folders can be deleted.`,buttons:['Cancel','Delete'],defaultId:0,cancelId:0})).response===1,progress:details=>{if(generation===token)emit('files:progress',details);}}).execute(p);}finally{fileBusy=false;}},
 'update:check':p=>{unlocked();return updates.check(p.manual===true);},
 'vault:state':()=>vaultState(),
 'app:activity':()=>{autoLock.activity();},
 'terminal:copy':p=>{const s=conn(p.id);if(!s.stream)throw Error('Terminal is closed.');if(vault.data.settings?.terminalClipboard?.enabled===false)return; if(typeof p.text!=='string'||p.text.length>1024*1024-64)throw Error('Selected text is too large.');if(p.text)clipboard.writeText(p.text);},
 'terminal:paste':p=>{const s=conn(p.id);if(!s.stream)throw Error('Terminal is closed.');if(vault.data.settings?.terminalClipboard?.enabled===false)return {text:''};const text=clipboard.readText();if(text.length>1024*1024-64)throw Error('Clipboard text is too large.');return {text};},
 'vault:create':p=>serial(async()=>{if(typeof p.password!=='string'||p.password.length<12)throw Error('Use at least 12 characters.');const file=await selectSave('Create encrypted vault');if(!file)return {canceled:true};const state=await vault.create(file,p.password);closeSessions();return rememberVault(file,state);}),
 'vault:open':p=>serial(async()=>{const result=await dialog.showOpenDialog(win,{title:'Open encrypted vault',properties:['openFile'],filters:[...filters,{name:'All files',extensions:['*']}]});if(result.canceled)return {canceled:true};const file=result.filePaths[0];if(!p.password){lock();pendingPath=file;return {locked:true,path:file};}const state=await vault.open(file,p.password);closeSessions();return rememberVault(file,state);}),
 'vault:unlock':p=>serial(async()=>{const file=pendingPath||vault.file;if(!file)throw Error('Choose a vault file first.');const state=await vault.open(file,p.password);closeSessions();return rememberVault(file,state);}),
 'vault:save':p=>serial(()=>{unlocked();const data=structuredClone(p.data);data.knownHosts=structuredClone(vault.data.knownHosts);if(vault.data.terminalLogs)data.terminalLogs=structuredClone(vault.data.terminalLogs);else delete data.terminalLogs;data.settings ||= {};if(vault.data.settings?.terminalLogKey)data.settings.terminalLogKey=vault.data.settings.terminalLogKey;data.settings ||= {};data.settings.terminalLogLines=vault.data.settings?.terminalLogLines||2000;const old=vault.data;return vault.save(data).then(state=>{for(const running of forwards.list()){const before=old.forwards?.find(r=>r.id===running.ruleId),after=state.data.forwards.find(r=>r.id===running.ruleId);if(JSON.stringify(before)!==JSON.stringify(after)||JSON.stringify(connectionHosts(old.hosts))!==JSON.stringify(connectionHosts(state.data.hosts))||JSON.stringify(old.keys)!==JSON.stringify(state.data.keys))forwards.stop(running.ruleId);}return state;});}),
 'vault:forgetHost':p=>serial(async()=>{unlocked();const data=structuredClone(vault.data);delete data.knownHosts[p.address+':'+Number(p.port||22)];return vault.save(data);}),
 'vault:import':p=>serial(async()=>{unlocked();const picked=await dialog.showOpenDialog(win,{title:'Import encrypted LocalTerm vault',properties:['openFile'],filters});if(picked.canceled)return {canceled:true};if(picked.filePaths[0]===vault.file)throw Error('Choose the source vault, not the vault already open.');const source=new Vault();try{await source.open(picked.filePaths[0],p.password);const {data,summary}=mergeVaults(vault.data,source.data);const backup=vault.file+'.before-import-'+Date.now()+'.ltvault';await fs.copyFile(vault.file,backup,require('node:fs').constants.COPYFILE_EXCL);await fs.chmod(backup,0o600);const result=await vault.save(data);return {...result,importSummary:summary,backupPath:backup};}finally{source.lock();}}),
 'vault:saveAs':()=>serial(async()=>{unlocked();const file=await selectSave('Save encrypted vault copy');return file?vault.copy(file):{canceled:true};}),
 'vault:password':p=>serial(()=>vault.password(p.password)),
 'vault:lock':()=>serial(()=>{lock();return vaultState();}),
 'key:read':async()=>{unlocked();const r=await dialog.showOpenDialog(win,{title:'Import SSH private key into encrypted vault',properties:['openFile']});if(r.canceled)return {canceled:true};const stat=await fs.stat(r.filePaths[0]);if(stat.size>1024*1024)throw Error('Key file is too large.');return {privateKey:await fs.readFile(r.filePaths[0],'utf8')};},
 'ssh:connect':p=>connect({hostId:p.hostId,cols:p.cols,rows:p.rows}),
 'forward:list':()=>{unlocked();return forwards.list();},
 'forward:start':async p=>{unlocked();const rule=vault.data.forwards?.find(r=>r.id===p.ruleId);if(!rule)throw Error('Forwarding rule not found.');return forwards.start(structuredClone(rule));},
 'forward:stop':p=>{unlocked();return forwards.stop(p.ruleId);},
 'ssh:start':p=>{conn(p.id).stream?.resume();},
 'ssh:data':p=>{const s=conn(p.id);if(typeof p.data!=='string'||p.data.length>1024*1024)throw Error('Invalid terminal input.');s.stream?.write(p.data);},
 'ssh:resize':p=>{conn(p.id).stream?.setWindow(Math.max(1,Math.min(500,p.rows)),Math.max(1,Math.min(1000,p.cols)),0,0);},
 'ssh:close':p=>{const s=connections.get(p.id);s?.close();},
 'sftp:list':async p=>{const ftp=await sftp(p.id);try{return await new Promise((resolve,reject)=>ftp.readdir(p.path||'.',(e,files)=>e?reject(e):resolve(files.map(f=>({name:f.filename,type:f.attrs.isDirectory()?'directory':'file',size:f.attrs.size})))));}finally{ftp.end();}},
 'sftp:download':async p=>{unlocked();const {filePath}=await dialog.showSaveDialog(win,{title:'Download remote file',defaultPath:path.posix.basename(p.path)});if(!filePath)return {canceled:true};const ftp=await sftp(p.id);try{await new Promise((res,rej)=>ftp.fastGet(p.path,filePath,e=>e?rej(e):res()));return {ok:true};}finally{ftp.end();}},
 'sftp:upload':async ({id,path:directory,uploadId})=>{
  const connection=conn(id);
  const token=generation;
  const picked=await dialog.showOpenDialog(win,{title:'Upload file to server',properties:['openFile']});
  if(picked.canceled)return {canceled:true};
  const file=picked.filePaths[0];
  const name=path.basename(file);
  const target=path.posix.join(directory||'.',name);
  if(generation!==token||conn(id)!==connection)throw Error('Session is closed.');
  const ftp=await sftp(id);
  try{
   const info=await new Promise(resolve=>ftp.stat(target,(e,result)=>resolve(e?null:result)));
   if(info){
    const answer=await dialog.showMessageBox(win,{type:'warning',message:'Replace remote file?',detail:target,buttons:['Cancel','Replace'],defaultId:0,cancelId:0});
    if(answer.response!==1)return {canceled:true};
   }
   if(generation!==token||conn(id)!==connection)throw Error('Session is closed.');
   const {size}=await fs.stat(file);
   const report=details=>{
    if(generation===token&&connections.get(id)===connection)emit('sftp:upload-progress',{uploadId,...details});
   };
   const result=await trackTransferProgress({name,size},report,record=>new Promise((resolve,reject)=>{
    ftp.fastPut(file,target,{step:(total,_chunk,totalSize)=>record(total,totalSize)},error=>error?reject(error):resolve());
   }));
   report({...result,complete:true});
   return {ok:true};
  }finally{ftp.end();}
 }
};
app.whenReady().then(async()=>{
 app.setName('LocalTerm');updates=new Updates({app,dialog,getWindow:()=>win,reportProgress:progress=>emit('update:progress',progress),beforeQuit:()=>serial(async()=>lock())});preferences=new Preferences(app.getPath('userData'));pendingPath=await preferences.lastVault();
 session.defaultSession.setPermissionRequestHandler((_,__,callback)=>callback(false));
 win=new BrowserWindow({width:1320,height:860,minWidth:950,minHeight:650,backgroundColor:'#101216',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,devTools:!app.isPackaged}});
 installAppShortcuts(win.webContents);
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 win.webContents.on('will-navigate',e=>e.preventDefault());
 ipcMain.handle('api',async(event,method,payload={})=>{
  if(event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)throw Error('Unauthorized frame.');
  if(!Object.hasOwn(handlers,method))throw Error('Unknown operation.');autoLock.activity();
  try{return await handlers[method](payload||{});}catch(e){throw Error(e.message||'Operation failed.');}
 });
 powerMonitor.on('lock-screen',()=>autoLock.check('screen'));powerMonitor.on('suspend',()=>autoLock.check('suspend'));
 setInterval(()=>autoLock.check(),1000).unref();
 try{
  await win.loadFile(path.join(__dirname,'index.html'));
  await acknowledgeMacUpdate(app);
 }catch(error){console.error('LocalTerm startup:',error.message);}
});
app.on('window-all-closed',()=>{lock();app.quit();});app.on('before-quit',()=>lock());
