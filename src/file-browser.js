'use strict';
(()=>{
 const root=$('sftp-browser');let id=null,epoch=0,busy=false,activeTransfer=null;
 const panes={local:{path:'',parent:'',entries:[],selected:new Set()},remote:{path:'.',parent:'.',entries:[],selected:new Set()}};
 const status=el('div','sftp-status','Choose a host to start an SFTP connection.');status.setAttribute('role','status');
 const toolbar=el('div','sftp-heading');toolbar.append(el('h2',null,'SFTP'),button('Return to hosts','subtle',()=>{root.hidden=true;state.view='hosts';render();}),status);
 const progressPanel=el('div','sftp-progress');
 progressPanel.hidden=true;
 const progressDetails=el('div','sftp-progress-details');
 const progressFile=el('span','sftp-progress-file');
 const progressStats=el('span','sftp-progress-stats');
 const progressBar=el('progress');
 progressBar.max=100;
 progressBar.setAttribute('aria-label','SFTP file transfer progress');
 progressDetails.append(progressFile,progressStats);
 progressPanel.append(progressDetails,progressBar);
 const grid=el('div','sftp-grid');root.append(toolbar,progressPanel,grid);
 function showTransferProgress({name,index,count,size,bytes,bytesPerSecond=null,complete=false}={}){
  const percent=complete?100:size>0?Math.min(99,Math.floor(bytes/size*100)):null;
  if(percent===null)progressBar.removeAttribute('value');
  else progressBar.value=percent;
  progressFile.textContent=name?(count>1?`File ${index} of ${count} · ${name}`:name):'Preparing transfer…';
  progressFile.title=name||'';
  const speed=bytesPerSecond===null?'—':formatSize(Math.round(bytesPerSecond))+'/s';
  progressStats.textContent=percent===null?speed:`${percent}% · ${speed}`;
  progressPanel.hidden=false;
 }
 function isBusy(value){busy=value;root.querySelectorAll('button,input,select').forEach(b=>b.disabled=value);}
 async function operate(p){return call('files:operate',{...p,id});}
 function report(r){const results=r.results||[];const failed=results.filter(x=>x.status==='failed');status.textContent=`${results.filter(x=>['copied','deleted'].includes(x.status)).length} completed · ${results.filter(x=>x.status==='skipped').length} skipped · ${failed.length} failed${failed.length?' — '+failed.slice(0,3).map(x=>x.name+': '+x.error).join('; '):''}`;}
 function visible(side){const p=panes[side];const q=p.filter.value.toLowerCase();return p.entries.filter(e=>e.name.toLowerCase().includes(q));}
 function draw(side){const p=panes[side];p.pathInput.value=p.path;p.body.replaceChildren();p.count.textContent=`${p.selected.size} selected`;
 for(const entry of visible(side)){const row=el('tr');const check=document.createElement('input');check.type='checkbox';check.checked=p.selected.has(entry.name);check.setAttribute('aria-label','Select '+entry.name);check.onchange=()=>{if(check.checked)p.selected.add(entry.name);else p.selected.delete(entry.name);p.count.textContent=`${p.selected.size} selected`;};const choice=el('td');choice.append(check);row.append(choice);const name=el('td',null,(entry.type==='directory'?'📁 ':entry.type==='link'?'↗ ':'')+entry.name);row.append(name,el('td',null,entry.mtime?new Date(entry.mtime).toLocaleString():''),el('td',null,entry.type==='file'?formatSize(entry.size):'—'),el('td',null,entry.type));row.ondblclick=()=>{if(entry.type==='directory'&&!busy)run(()=>load(side,join(side,p.path,entry.name)));};p.body.append(row);}
 if(!p.body.children.length){const row=el('tr'),cell=el('td',null,'No files');cell.colSpan=5;row.append(cell);p.body.append(row);}}
 function join(side,base,name){const slash=side==='local'&&window.api.platform==='win32'?'\\':'/';return base.replace(/[\\/]$/,'')+slash+name;}
 function formatSize(n){if(n<1024)return n+' B';if(n<1048576)return (n/1024).toFixed(1)+' KB';return (n/1048576).toFixed(1)+' MB';}
 async function load(side,dir){if(side==='remote'&&!id)return;const token=epoch;const result=await operate({op:'list',side,path:dir});if(token!==epoch)return;Object.assign(panes[side],result);panes[side].selected.clear();draw(side);}
 async function run(fn){if(busy)return;isBusy(true);try{await fn();}catch(e){status.textContent=e.message;notify(e.message);}finally{isBusy(false);}}
 async function transfer(side){
  if(!id)throw Error('Choose a remote host first.');
  const p=panes[side];
  if(!p.selected.size)throw Error('Select files to copy.');
  const other=side==='local'?'remote':'local';
  const token=epoch;
  status.textContent=side==='local'?'Uploading files…':'Downloading files…';
  activeTransfer=token;
  showTransferProgress();
  try{
   const result=await operate({op:'transfer',direction:side==='local'?'upload':'download',from:p.path,to:panes[other].path,names:[...p.selected]});
   if(epoch!==token)return;
   await load(other,panes[other].path);
   if(epoch===token)report(result);
  }finally{
   if(activeTransfer===token){
    activeTransfer=null;
    progressPanel.hidden=true;
   }
  }
 }
 for(const side of ['local','remote']){const p=panes[side];const panel=el('section','sftp-panel');const heading=el('div','sftp-panel-heading');heading.append(el('h3',null,side==='local'?'Local filesystem':'Remote host'));p.count=el('span','muted','0 selected');heading.append(p.count);panel.append(heading);
 if(side==='local'){const shortcuts=el('div','sftp-local-shortcuts');shortcuts.append(button('Choose folder…','',()=>run(async()=>{const dir=await call('files:chooseLocal');if(dir)await load('local',dir);})),el('span','muted','Browse folders or enter a path, including another drive.'));panel.append(shortcuts);}
 if(side==='remote'){const hosts=el('div','sftp-hosts');p.hostSearch=el('input');p.hostSearch.type='search';p.hostSearch.placeholder='Search hosts…';p.hostList=el('select');p.hostList.setAttribute('aria-label','SFTP host');const connectButton=button('Connect','primary',()=>run(async()=>{const hostId=p.hostList.value;if(!hostId)throw Error('Choose a host.');if(id)await call('ssh:close',{id});id=null;epoch++;const token=epoch;status.textContent='Connecting…';const result=await call('files:connect',{hostId});if(token!==epoch){await call('ssh:close',{id:result.id});return;}id=result.id;p.path='.';await load('remote','.');status.textContent='Connected · '+p.hostList.selectedOptions[0].textContent;}));hosts.append(p.hostSearch,p.hostList,connectButton);p.hostSearch.oninput=hostsList;panel.append(hosts);}
 const form=el('form','sftp-path');p.pathInput=el('input');p.pathInput.setAttribute('aria-label',side+' directory');const up=button('↑','',()=>run(()=>load(side,p.parent)));const refresh=button('↻','',()=>run(()=>load(side,p.path)));const go=el('button',null,'Go');form.append(up,refresh,p.pathInput,go);form.onsubmit=e=>{e.preventDefault();run(()=>load(side,p.pathInput.value));};panel.append(form);
 const actions=el('div','sftp-actions');p.filter=el('input');p.filter.type='search';p.filter.placeholder='Filter files…';p.filter.oninput=()=>draw(side);actions.append(p.filter,button('Select all','',()=>{for(const e of visible(side))p.selected.add(e.name);draw(side);}),button('Clear','',()=>{p.selected.clear();draw(side);}),button(side==='local'?'Upload →':'← Download','primary',()=>run(()=>transfer(side))),button('Delete','',()=>run(async()=>{if(side==='remote'&&!id)throw Error('Choose a host.');const result=await operate({op:'delete',side,path:p.path,names:[...p.selected]});await load(side,p.path);report(result);})));panel.append(actions);
 const wrap=el('div','sftp-table-wrap'),table=el('table','sftp-table'),thead=el('thead'),titles=el('tr');for(const text of ['','Name','Modified','Size','Kind'])titles.append(el('th',null,text));thead.append(titles);p.body=el('tbody');table.append(thead,p.body);wrap.append(table);panel.append(wrap,el('p','muted','Double-click folders to open. Select multiple files with the checkboxes. Copy supports regular files; Delete removes files and empty folders.'));grid.append(panel);}
 function hostsList(){const p=panes.remote,selected=p.hostList.value,q=p.hostSearch.value.toLowerCase();p.hostList.replaceChildren();for(const host of [...(state.data?.hosts||[])].sort((a,b)=>a.label.localeCompare(b.label))){if(![host.label,host.address,host.group,host.username].join(' ').toLowerCase().includes(q))continue;const option=el('option',null,`${host.label} · ${host.username}@${host.address}`);option.value=host.id;p.hostList.append(option);}if([...p.hostList.options].some(o=>o.value===selected))p.hostList.value=selected;}
 function openSftp(){
  if(state.locked)return;
  $('terminal-logs').hidden=true;
  $('workspace').classList.remove('terminal-mode');
  $('library').hidden=true;
  $('sessions').hidden=true;
  root.hidden=false;
  updateReturnButton();
  hostsList();
  if(!panes.local.path)run(()=>load('local',''));
 }
 $('sftp-browser-open').addEventListener('click',openSftp);
 $('terminal-sftp').addEventListener('click',openSftp);
 window.api.on('files:progress',details=>{if(activeTransfer===epoch)showTransferProgress(details);});
 window.api.on('ssh:closed',event=>{if(event.id===id){id=null;status.textContent='SFTP connection closed. Select a host to reconnect.';}});
 window.sftpBrowser={reset(){epoch++;activeTransfer=null;progressPanel.hidden=true;progressFile.textContent='';progressFile.title='';progressStats.textContent='';progressBar.removeAttribute('value');const old=id;id=null;if(old)call('ssh:close',{id:old}).catch(()=>{});for(const p of Object.values(panes)){p.entries=[];p.path='';p.selected.clear();p.body.replaceChildren();}panes.remote.hostSearch.value='';panes.remote.hostList.replaceChildren();root.hidden=true;status.textContent='Choose a host to start an SFTP connection.';}};
})();
