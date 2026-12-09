'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let JSDOM;
try { ({ JSDOM } = require(process.env.LOCALTERM_JSDOM || 'jsdom')); } catch {}
const uiTest = JSDOM ? test : test.skip;
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
async function setup({ deferConnect = false, platform = 'darwin', initialHosts = [], initialLogs = [] } = {}) {
  let resolveConnect; let sessionCount=0; let clipboardText='',finishPaste=null; const forwards=new Map();
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../src/index.html'), 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://localterm.test' });
  const w = dom.window;
  w.structuredClone = structuredClone;
  const terminals=[];const records = []; const listeners = {}; let data = { hosts: structuredClone(initialHosts), keys: [], snippets: [], knownHosts: {}, settings: {} }; let locked = true;
  const snapshot = () => ({ locked, path: '/tmp/example.ltvault', ...(locked ? {} : { data: structuredClone(data) }) });
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
  w.confirm = () => true;
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.Terminal = class { constructor(options){this.options=options;terminals.push(this);} cols = 80; rows = 24; open(element) {element.addEventListener('terminal-input',event=>this.input?.(event.detail));element.addEventListener('terminal-selection',event=>{this.selection=event.detail;this.selectionChanged?.();});} onSelectionChange(callback){this.selectionChanged=callback;} getSelection(){return this.selection||'';} paste(text){records.push(['terminal:paste-input',text]);this.input?.(text);} writeln() {} write() {} loadAddon() {} onData(callback) {this.input=callback;} dispose() {records.push(['terminal:dispose']);} focus() {} };
  w.FitAddon = { FitAddon: class { fit() {} } };
  w.api = { platform, on: (name, callback) => { const previous=listeners[name];listeners[name]=payload=>{previous?.(payload);callback(payload);}; return () => {}; }, call: async (name, payload = {}) => {
    records.push([name, payload]);
    if (name === 'terminal:copy'){clipboardText=payload.text;return;}
    if (name === 'terminal:paste')return finishPaste?new Promise(resolve=>finishPaste.resolve=resolve):{text:clipboardText};
    if(name==='files:connect')return {id:'sftp-test'};
    if(name==='files:operate'){if(payload.op==='list')return {path:payload.path||'/local',parent:'/',entries:[{name:'example.txt',type:'file',size:4,mtime:0}]};return {results:payload.names.map(name=>({name,status:'copied'}))};}
    if (name === 'vault:state') return snapshot();
    if (name === 'vault:create') { locked = false; return snapshot(); }
    if (name === 'vault:save') { data = structuredClone(payload.data); return snapshot(); }
    if (name === 'vault:lock') { locked = true; return snapshot(); }
    if (name === 'ssh:connect') return deferConnect ? new Promise(resolve => { resolveConnect = resolve; }) : { id: 'session-'+(++sessionCount) };
    if (['ssh:start','ssh:close','ssh:resize'].includes(name)) return {};
    if(name==='logs:list')return initialLogs;
    if(name==='forward:list')return [...forwards.values()];
    if(name==='forward:start'){const status={ruleId:payload.ruleId,status:'running',bindPort:1080};forwards.set(payload.ruleId,status);return status;}
    if(name==='forward:stop'){forwards.delete(payload.ruleId);listeners['forward:status']?.({ruleId:payload.ruleId,status:'stopped'});return {};}
    throw Error('Unexpected API method: ' + name);
  } };
  w.eval(fs.readFileSync(path.join(__dirname, '../src/terminal-themes.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '../src/terminal-keywords.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8')+'\n'+fs.readFileSync(path.join(__dirname, '../src/file-browser.js'), 'utf8'));
  await tick();
  const submit = id => w.document.getElementById(id).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  const click = id => w.document.getElementById(id).click();
  return { dom, w, records, listeners, terminals, submit, click, getData: () => data, getClipboard:()=>clipboardText, setClipboard:text=>clipboardText=text, deferPaste:()=>{finishPaste={};return text=>finishPaste.resolve({text});}, completeConnect: () => resolveConnect({ id: 'session-1' }) };
}
uiTest('create vault confirms password and never writes unmatched password', async () => {
  const ui = await setup(); const { w, click, submit, records } = ui; const d = w.document;
  click('create-vault'); assert.equal(d.getElementById('create-dialog').open, true);
  d.getElementById('create-password').value = 'a strong test password'; d.getElementById('create-confirm').value = 'different'; submit('create-form'); await tick();
  assert.equal(records.filter(([name]) => name === 'vault:create').length, 0);
  assert.match(d.getElementById('toast').textContent, /do not match/);
  d.getElementById('create-confirm').value = 'a strong test password'; submit('create-form'); await tick();
  assert.equal(records.filter(([name]) => name === 'vault:create').length, 1);
  assert.equal(d.getElementById('workspace').hidden, false);
  assert.equal(d.getElementById('create-password').value, ''); assert.equal(d.getElementById('create-confirm').value, '');
  ui.dom.window.close();
});
uiTest('host CRUD preserves literal values and lock clears sensitive editors', async () => {
  const ui = await setup(); const { w, click, submit } = ui; const d = w.document;
  click('create-vault'); d.getElementById('create-password').value = d.getElementById('create-confirm').value = 'a strong test password'; submit('create-form'); await tick();
  click('add-item');
  const fields = d.getElementById('editor-fields'); fields.querySelector('[name=label]').value = '<img src=x onerror=alert(1)>'; fields.querySelector('[name=address]').value = 'example.test'; fields.querySelector('[name=password]').value = 'host-secret'; submit('editor-form'); await tick();
  assert.equal(ui.getData().hosts.length, 1); assert.equal(ui.getData().hosts[0].password, 'host-secret');
  assert.equal(d.querySelector('.card h3').textContent, '<img src=x onerror=alert(1)>'); assert.equal(d.querySelectorAll('.card img').length, 0);
  [...d.querySelectorAll('.card button')].find(b => b.textContent === 'Edit').click();
  assert.equal(fields.querySelector('[name=password]').value, 'host-secret'); click('lock'); await tick();
  assert.equal(d.getElementById('workspace').hidden, true); assert.equal(fields.childElementCount, 0); assert.equal(d.querySelectorAll('dialog[open]').length, 0); assert.equal(d.getElementById('items').childElementCount, 0);
  ui.dom.window.close();
});
uiTest('SSH stream starts only after terminal is registered', async () => {
  const ui = await setup(); const { w, click, submit, records } = ui; const d = w.document;
  click('create-vault'); d.getElementById('create-password').value = d.getElementById('create-confirm').value = 'a strong test password'; submit('create-form'); await tick();
  click('add-item'); const fields = d.getElementById('editor-fields'); fields.querySelector('[name=label]').value = 'Demo'; fields.querySelector('[name=address]').value = 'example.test'; submit('editor-form'); await tick();
  [...d.querySelectorAll('.card button')].find(b => b.textContent.startsWith('Connect')).click(); await tick();
  assert.deepEqual(records.filter(([name]) => name.startsWith('ssh:')).map(([name]) => name), ['ssh:connect', 'ssh:start']);
  assert.equal(d.getElementById('sessions').hidden, false); assert.equal(d.querySelectorAll('.terminal-pane').length, 1);
  ui.dom.window.close();
});

uiTest('locking while SSH connection is pending closes late connection', async () => {
  const ui = await setup({ deferConnect: true }); const { w, click, submit, records } = ui; const d = w.document;
  click('create-vault'); d.getElementById('create-password').value = d.getElementById('create-confirm').value = 'a strong test password'; submit('create-form'); await tick();
  click('add-item'); const fields = d.getElementById('editor-fields'); fields.querySelector('[name=label]').value = 'Demo'; fields.querySelector('[name=address]').value = 'example.test'; submit('editor-form'); await tick();
  [...d.querySelectorAll('.card button')].find(b => b.textContent.startsWith('Connect')).click(); await tick();
  click('lock'); await tick(); ui.completeConnect(); await tick();
  assert.equal(records.some(([name]) => name === 'ssh:start'), false);
  assert.equal(records.some(([name]) => name === 'ssh:close'), true);
  assert.equal(d.querySelectorAll('.terminal-pane').length, 0);
  assert.equal(d.getElementById('workspace').hidden, true);
  ui.dom.window.close();
});

async function unlock(ui){ui.click('create-vault');ui.w.document.getElementById('create-password').value=ui.w.document.getElementById('create-confirm').value='a strong test password';ui.submit('create-form');await tick();}
async function addHost(ui,label){ui.w.document.querySelector('[data-view=hosts]').click();ui.click('add-item');const fields=ui.w.document.getElementById('editor-fields');fields.querySelector('[name=label]').value=label;fields.querySelector('[name=address]').value=label.toLowerCase()+'.test';ui.submit('editor-form');await tick();}
async function openHost(ui,label){if(!ui.w.document.getElementById('sessions').hidden)ui.click('back-library');const card=[...ui.w.document.querySelectorAll('.card')].find(c=>c.querySelector('h3').textContent===label);[...card.querySelectorAll('button')].find(b=>b.textContent.startsWith('Connect')).click();await tick();}
uiTest('double-clicking a host card connects once while card buttons keep their own actions',async()=>{
 const ui=await setup();
 try {
   await unlock(ui);
   await addHost(ui,'Demo');
   const card=ui.w.document.querySelector('.host-card');
   const doubleClick=target=>target.dispatchEvent(new ui.w.MouseEvent('dblclick',{bubbles:true,detail:2}));
   const edit=[...card.querySelectorAll('button')].find(button=>button.textContent==='Edit');
   doubleClick(edit);
   assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,0);
   doubleClick(card.querySelector('h3'));
   await tick();
   assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,1);
 } finally {
   ui.dom.window.close();
 }
});
uiTest('terminal log rows keep date, host, user and delete separate from the output',async()=>{
 const logs=[
   {id:'a',updated:1000,host:'Short',username:'user',text:'first output'},
   {id:'b',updated:0,host:'A longer host label',username:'another-user',text:'second output'}
 ];
 const ui=await setup({initialLogs:logs});
 try {
   await unlock(ui);
   ui.click('terminal-logs-open');
   await tick();
   const root=ui.w.document.getElementById('terminal-logs');
   const rows=[...root.querySelectorAll('.terminal-log-row:not(.terminal-log-headings)')];
   assert.equal(rows.length,2);
   assert.equal(root.querySelector('pre').hidden,true);
   for(const [index,row] of rows.entries()){
     assert.deepEqual([...row.querySelectorAll('.terminal-log-columns span')].slice(1).map(cell=>cell.textContent),[logs[index].host,logs[index].username]);
     assert.equal(row.lastElementChild.textContent,'Delete');
     row.firstElementChild.click();
     assert.equal(root.querySelector('pre').textContent,logs[index].text);
   }
   const filter=root.querySelector('input[type=search]');
   const search=value=>{
     filter.value=value;
     filter.dispatchEvent(new ui.w.Event('input'));
   };
   search('  SHORT ');
   assert.deepEqual(rows.map(row=>row.hidden),[false,true]);
   assert.equal(root.querySelector('pre').hidden,true);
   search('another-user');
   assert.ok(rows.every(row=>row.hidden));
   assert.match(root.textContent,/No logs match this host/);
   search('');
   assert.ok(rows.every(row=>!row.hidden));
 } finally {
   ui.dom.window.close();
 }
});
uiTest('two and three terminal columns preserve independent session selection, focus and closing',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta','Gamma'])await addHost(ui,label);
 await openHost(ui,'Alpha');assert.equal(d.getElementById('workspace').classList.contains('terminal-mode'),true);
 const layout=d.getElementById('terminal-layout');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));
 assert.equal(d.querySelectorAll('.empty-terminal').length,1);
 await openHost(ui,'Beta');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));assert.equal(d.querySelectorAll('.terminal-pane.active').length,2);assert.equal(layout.value,'2');
 await openHost(ui,'Gamma');d.querySelector('[data-workspace]').click();layout.value='3';layout.dispatchEvent(new ui.w.Event('change'));await new Promise(res=>setTimeout(res,25));
 assert.equal(d.querySelectorAll('.terminal-pane.active').length,3);assert.equal(d.querySelectorAll('.empty-terminal').length,0);assert.match(d.getElementById('terminal-panes').style.gridTemplateColumns,/repeat\(3/);
 const visible=()=>[...d.querySelectorAll('.terminal-pane.active')];const alpha=visible().find(p=>p.querySelector('select').value==='session-1');alpha.dispatchEvent(new ui.w.Event('pointerdown',{bubbles:true}));assert.equal(alpha.classList.contains('focused'),true);
 const select=alpha.querySelector('select');select.value='session-3';select.dispatchEvent(new ui.w.Event('change'));assert.equal(new Set(visible().map(p=>p.querySelector('select').value)).size,3);assert.equal(d.querySelector('.terminal-pane.focused select').value,'session-3');
 for(const pane of visible()){const id=pane.querySelector('select').value;pane.querySelector('.terminal-mount').dispatchEvent(new ui.w.CustomEvent('terminal-input',{detail:'typed-'+id}));}await tick();for(const id of ['session-1','session-2','session-3'])assert(ui.records.some(([name,p])=>name==='ssh:data'&&p.id===id&&p.data==='typed-'+id));
 assert(ui.records.some(([name,p])=>name==='ssh:resize'&&p.id==='session-1'));assert(ui.records.some(([name,p])=>name==='ssh:resize'&&p.id==='session-2'));assert(ui.records.some(([name,p])=>name==='ssh:resize'&&p.id==='session-3'));
 d.querySelector('.terminal-pane.focused .pane-close').click();await tick();assert.equal(visible().length,2);assert.equal(d.querySelectorAll('.empty-terminal').length,0);assert.equal(layout.value,'2');
 ui.click('back-library');assert.equal(d.getElementById('workspace').classList.contains('terminal-mode'),false);assert.equal(d.getElementById('library').hidden,false);
 ui.dom.window.close();
});
uiTest('forwarding types save target fields correctly and running rule edits stop the tunnel',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);await addHost(ui,'Gateway');d.querySelector('[data-view=forwards]').click();ui.click('add-item');let fields=d.getElementById('editor-fields');
 fields.querySelector('[name=label]').value='SOCKS proxy';fields.querySelector('[data-type=dynamic]').click();fields.querySelector('[name=bindPort]').value='1080';assert.equal(fields.querySelector('[name=targetPort]').disabled,true);assert.equal(fields.querySelector('.forward-target').hidden,true);ui.submit('editor-form');await tick();
 assert.equal(ui.getData().forwards.length,1);const rule=ui.getData().forwards[0];assert.equal(rule.type,'dynamic');assert.equal(rule.bindAddress,'127.0.0.1');assert.equal(rule.bindPort,1080);assert.equal('targetAddress' in rule,false);assert.match(d.querySelector('.card .address').textContent,/SOCKS5/);
 [...d.querySelectorAll('.card button')].find(b=>b.textContent==='Start').click();await tick();assert.match(d.querySelector('.forward-state').textContent,/Running/);
 [...d.querySelectorAll('.card button')].find(b=>b.textContent==='Edit').click();fields=d.getElementById('editor-fields');fields.querySelector('[data-type=remote]').click();assert.equal(fields.querySelector('[name=targetPort]').disabled,false);fields.querySelector('[name=targetAddress]').value='localhost';fields.querySelector('[name=targetPort]').value='3000';ui.submit('editor-form');await tick();
 assert(ui.records.some(([name,p])=>name==='forward:stop'&&p.ruleId===rule.id));assert.equal(ui.getData().forwards[0].type,'remote');assert.equal(ui.getData().forwards[0].targetPort,3000);assert.match(d.querySelector('.forward-state').textContent,/Stopped/);
 ui.listeners['forward:status']({ruleId:rule.id,status:'error',message:'Port already in use'});assert.match(d.querySelector('.forward-state').textContent,/Port already in use/);
 [...d.querySelectorAll('.card button')].find(b=>b.textContent==='Start').click();await tick();[...d.querySelectorAll('.card button')].find(b=>b.textContent==='Delete').click();await tick();assert.equal(ui.getData().forwards.length,0);assert.equal(ui.records.filter(([name])=>name==='forward:stop').length,2);
 ui.click('lock');await tick();ui.listeners['forward:status']({ruleId:rule.id,status:'running'});assert.equal(d.getElementById('items').childElementCount,0);ui.dom.window.close();
});
uiTest('dragging tabs docks left/right/top/bottom and center drops swap sessions without reconnecting',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta','Gamma']){await addHost(ui,label);await openHost(ui,label);}
 const paneFor=id=>[...d.querySelectorAll('.terminal-pane')].find(p=>p.querySelector('select')?.value===id);
 const drag=(id,pane,x,y)=>{const tab=d.querySelector(`[data-session="${id}"]`)||paneFor(id).querySelector('.pane-drag-grip');pane.getBoundingClientRect=()=>({left:0,top:0,width:400,height:400});d.elementFromPoint=()=>pane;tab.dispatchEvent(new ui.w.MouseEvent('pointerdown',{bubbles:true,button:0,clientX:20,clientY:20}));d.dispatchEvent(new ui.w.MouseEvent('pointermove',{bubbles:true,cancelable:true,clientX:x,clientY:y}));assert(pane.dataset.dropZone);d.dispatchEvent(new ui.w.MouseEvent('pointerup',{bubbles:true,clientX:x,clientY:y}));};
 drag('session-1',paneFor('session-3'),390,200);assert.equal(d.querySelectorAll('.terminal-pane.active').length,2);assert.equal(d.getElementById('terminal-layout').value,'custom');assert.equal(paneFor('session-1').style.left,'calc(50% + 3px)');
 drag('session-2',paneFor('session-3'),200,390);assert.equal(d.querySelectorAll('.terminal-pane.active').length,3);assert.equal(paneFor('session-2').style.top,'calc(50% + 3px)');assert.equal(paneFor('session-3').style.top,'calc(0% + 3px)');
 drag('session-1',paneFor('session-2'),200,200);assert.equal(d.querySelectorAll('.terminal-pane.active').length,3);assert.equal(paneFor('session-1').style.top,'calc(50% + 3px)');
 drag('session-2',paneFor('session-3'),200,2);assert.equal(new Set([...d.querySelectorAll('.terminal-pane.active select')].map(s=>s.value)).size,3);assert.equal(paneFor('session-2').style.top,'calc(0% + 3px)');
 drag('session-1',paneFor('session-2'),2,200);assert.equal(d.querySelectorAll('.terminal-pane.active').length,3);assert.equal(d.querySelectorAll('[data-drop-zone]').length,0);assert.equal(d.body.classList.contains('terminal-dragging'),false);assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,3);
 const layout=d.getElementById('terminal-layout');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));assert.equal(d.getElementById('terminal-panes').classList.contains('docked'),false);assert.equal(d.querySelectorAll('.terminal-pane.active').length,2);
 ui.dom.window.close();
});
uiTest('cancelled or locked drags clear previews and external drops never rearrange terminals',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta']){await addHost(ui,label);await openHost(ui,label);}
 const pane=d.querySelector('.terminal-pane.active');pane.getBoundingClientRect=()=>({left:0,top:0,width:400,height:400});const over=()=>new ui.w.MouseEvent('dragover',{bubbles:true,cancelable:true,clientX:390,clientY:200});pane.dispatchEvent(over());assert.equal(pane.dataset.dropZone,undefined);
 const tab=d.querySelector('[data-session="session-1"]');const start=new ui.w.Event('dragstart',{bubbles:true,cancelable:true});Object.defineProperty(start,'dataTransfer',{value:{setData(){}}});tab.dispatchEvent(start);pane.dispatchEvent(over());assert.equal(pane.dataset.dropZone,'right');d.dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(pane.dataset.dropZone,undefined);
 tab.dispatchEvent(start);pane.dispatchEvent(over());ui.click('terminal-lock');await tick();assert.equal(d.querySelectorAll('[data-drop-zone]').length,0);assert.equal(d.body.classList.contains('terminal-dragging'),false);assert.equal(d.getElementById('workspace').hidden,true);ui.dom.window.close();
});
uiTest('Cmd+T creates searchable independent host tabs and connects selected host without closing sessions',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);await addHost(ui,'Alpha');await addHost(ui,'Beta');await openHost(ui,'Alpha');
 const shortcut=()=>d.querySelector('.terminal-content').dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'t',metaKey:true,bubbles:true,cancelable:true}));shortcut();await new Promise(resolve=>setTimeout(resolve,25));
 assert.equal(d.querySelectorAll('[data-picker]').length,1);assert.equal(d.getElementById('host-picker').hidden,false);assert.equal(d.getElementById('terminal-panes').hidden,true);assert.equal(d.activeElement.id,'host-picker-search');assert.equal(d.querySelectorAll('.picker-host').length,2);assert.equal(d.querySelectorAll('[data-session]').length,1);
 const search=d.getElementById('host-picker-search');search.value='bEtA';search.dispatchEvent(new ui.w.Event('input'));assert.equal(d.querySelectorAll('.picker-host').length,1);assert.match(d.querySelector('.picker-host').textContent,/Beta/);
 d.dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'t',metaKey:true,bubbles:true,cancelable:true}));assert.equal(d.querySelectorAll('[data-picker]').length,2);assert.equal(search.value,'');
 d.querySelectorAll('[data-picker]')[0].click();assert.equal(search.value,'bEtA');search.dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));await tick();
 assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,2);assert.equal(ui.records.filter(([name])=>name==='ssh:close').length,0);assert.equal(d.querySelectorAll('[data-session]').length,2);assert.equal(d.querySelectorAll('[data-picker]').length,1);assert.equal(d.getElementById('host-picker').hidden,true);assert.equal(d.getElementById('terminal-panes').hidden,false);
 ui.dom.window.close();
});
uiTest('new host tabs filter addresses/users/groups, close with Escape, and clear on lock',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);await addHost(ui,'Alpha');await openHost(ui,'Alpha');ui.click('new-terminal-tab');const search=d.getElementById('host-picker-search');
 for(const query of ['alpha.test','root']){search.value=query;search.dispatchEvent(new ui.w.Event('input'));assert.equal(d.querySelectorAll('.picker-host').length,1);}
 search.value='unmatched';search.dispatchEvent(new ui.w.Event('input'));assert.match(d.querySelector('.picker-empty').textContent,/No matching/);search.dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));assert.equal(d.getElementById('host-picker').hidden,true);assert.equal(d.querySelectorAll('[data-picker]').length,0);assert.equal(d.querySelectorAll('[data-session]').length,1);
 d.dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'t',metaKey:true,bubbles:true,cancelable:true}));ui.listeners['ssh:closed']({id:'session-1'});await tick();assert.equal(d.getElementById('host-picker').hidden,false);
 ui.click('lock');await tick();assert.equal(d.querySelectorAll('[data-picker]').length,0);assert.equal(search.value,'');assert.equal(d.getElementById('host-picker-results').childElementCount,0);d.dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'t',metaKey:true,bubbles:true,cancelable:true}));assert.equal(d.querySelectorAll('[data-picker]').length,0);ui.dom.window.close();
});
uiTest('failed connections keep the new-tab search and existing terminal available for retry',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);await addHost(ui,'Alpha');await addHost(ui,'Beta');await openHost(ui,'Alpha');
 const original=ui.w.api.call;ui.w.api.call=async(name,payload)=>{if(name==='ssh:connect')throw Error('Authentication failed');return original(name,payload);};ui.click('new-terminal-tab');const search=d.getElementById('host-picker-search');search.value='beta';search.dispatchEvent(new ui.w.Event('input'));d.querySelector('.picker-host').click();await tick();assert.equal(d.getElementById('host-picker').hidden,false);assert.equal(search.value,'beta');assert.match(d.getElementById('toast').textContent,/Authentication failed/);assert.equal(d.querySelectorAll('[data-session]').length,1);assert.equal(d.querySelectorAll('[data-picker]').length,1);d.querySelector('[data-session]').click();assert.equal(d.getElementById('terminal-panes').hidden,false);assert.equal(ui.records.some(([name])=>name==='ssh:close'),false);ui.dom.window.close();
});
uiTest('Windows Ctrl+T and Ctrl+K open and focus the host picker while Mac shortcuts stay distinct',async()=>{
 const ui=await setup({platform:'win32'});const d=ui.w.document;await unlock(ui);await addHost(ui,'Windows host');await openHost(ui,'Windows host');
 d.querySelector('.terminal-content').dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'t',ctrlKey:true,bubbles:true,cancelable:true}));assert.equal(d.getElementById('host-picker').hidden,false);assert.equal(d.activeElement.id,'host-picker-search');assert.match(d.getElementById('new-terminal-tab').title,/Ctrl\+T/);assert.equal(d.querySelector('.picker-search>span').textContent,'Ctrl+K');
 d.querySelector('.picker-host').focus();d.dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true,cancelable:true}));assert.equal(d.activeElement.id,'host-picker-search');const count=d.querySelectorAll('[data-picker]').length;d.dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'t',metaKey:true,bubbles:true,cancelable:true}));assert.equal(d.querySelectorAll('[data-picker]').length,count);ui.dom.window.close();
});
uiTest('top return button and platform shortcut restore the focused split session without scrolling or reconnecting',async()=>{
 for(const platform of ['darwin','win32']){
  const ui=await setup({platform});const d=ui.w.document;await unlock(ui);assert.equal(d.getElementById('return-session-top').hidden,true);await addHost(ui,'Alpha');await addHost(ui,'Beta');await openHost(ui,'Alpha');const layout=d.getElementById('terminal-layout');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));await openHost(ui,'Beta');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));
  const first=[...d.querySelectorAll('.terminal-pane.active')].find(p=>p.querySelector('select').value==='session-1');first.dispatchEvent(new ui.w.Event('pointerdown',{bubbles:true}));ui.click('back-library');d.getElementById('library').scrollTop=9999;const top=d.getElementById('return-session-top');assert.equal(top.hidden,false);assert(top.closest('header'));assert(!d.getElementById('library').contains(top));assert.match(top.textContent,/2/);assert(top.textContent.includes(platform==='darwin'?'⌘R':'Ctrl+R'));
  ui.click('return-session-top');assert.equal(d.getElementById('sessions').hidden,false);assert.equal(d.querySelector('.terminal-pane.focused select').value,'session-1');assert.equal(layout.value,'2');ui.click('back-library');const key=new ui.w.KeyboardEvent('keydown',{key:'r',metaKey:platform==='darwin',ctrlKey:platform==='win32',bubbles:true,cancelable:true});d.getElementById('search').dispatchEvent(key);assert.equal(key.defaultPrevented,true);assert.equal(d.getElementById('sessions').hidden,false);assert.equal(d.querySelector('.terminal-pane.focused select').value,'session-1');
  ui.click('back-library');ui.click('add-item');ui.listeners['session:return']();assert.equal(d.getElementById('library').hidden,false);assert.equal(d.getElementById('editor').open,true);ui.click('cancel-editor');ui.listeners['session:return']();assert.equal(d.getElementById('sessions').hidden,false);assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,2);assert.equal(ui.records.filter(([name])=>name==='ssh:close').length,0);ui.click('terminal-lock');await tick();assert.equal(top.hidden,true);ui.listeners['session:return']();assert.equal(d.getElementById('workspace').hidden,true);ui.dom.window.close();
 }
});
uiTest('closing either pane of a two-terminal split expands the survivor and resizes it without reconnecting',async()=>{
 for(const closeId of ['session-1','session-2']){const ui=await setup();const d=ui.w.document;await unlock(ui);await addHost(ui,'Alpha');await addHost(ui,'Beta');await openHost(ui,'Alpha');const layout=d.getElementById('terminal-layout');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));await openHost(ui,'Beta');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));const before=ui.records.length;
  [...d.querySelectorAll('.terminal-pane.active')].find(p=>p.querySelector('select').value===closeId).querySelector('.pane-close').click();
  await new Promise(resolve=>setTimeout(resolve,30));const survivor=closeId==='session-1'?'session-2':'session-1';assert.equal(layout.value,'1');assert.equal(d.querySelectorAll('.terminal-pane.active').length,1);assert.equal(d.querySelector('.terminal-pane.active select').value,survivor);assert.equal(d.querySelectorAll('.empty-terminal').length,0);assert.equal(d.getElementById('terminal-panes').classList.contains('docked'),false);assert.match(d.getElementById('terminal-panes').style.gridTemplateColumns,/repeat\(1/);assert(ui.records.slice(before).some(([name,p])=>name==='ssh:resize'&&p.id===survivor));assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,2);ui.dom.window.close();
 }
});
uiTest('closing a docked pane removes its empty branch, then the last survivor fills the terminal area',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta','Gamma']){await addHost(ui,label);await openHost(ui,label);}
 const paneFor=id=>[...d.querySelectorAll('.terminal-pane')].find(p=>p.querySelector('select')?.value===id);
 const drag=(id,target,x,y)=>{target.getBoundingClientRect=()=>({left:0,top:0,width:400,height:400});d.elementFromPoint=()=>target;d.querySelector(`[data-session="${id}"]`).dispatchEvent(new ui.w.MouseEvent('pointerdown',{bubbles:true,button:0,clientX:20,clientY:20}));d.dispatchEvent(new ui.w.MouseEvent('pointermove',{bubbles:true,cancelable:true,clientX:x,clientY:y}));d.dispatchEvent(new ui.w.MouseEvent('pointerup',{bubbles:true,clientX:x,clientY:y}));};
 drag('session-1',paneFor('session-3'),390,200);drag('session-2',paneFor('session-3'),200,390);paneFor('session-3').querySelector('.pane-close').click();await tick();assert.equal(d.querySelectorAll('.terminal-pane.active').length,2);assert.equal(d.querySelectorAll('.empty-terminal').length,0);for(const pane of d.querySelectorAll('.terminal-pane.active'))assert.equal(pane.style.height,'calc(100% - 6px)');paneFor('session-1').querySelector('.pane-close').click();await tick();assert.equal(d.getElementById('terminal-layout').value,'1');assert.equal(d.querySelectorAll('.terminal-pane.active').length,1);assert.equal(paneFor('session-2').style.width,'');assert.equal(paneFor('session-2').style.height,'');assert.equal(d.getElementById('terminal-panes').classList.contains('docked'),false);ui.dom.window.close();
});
uiTest('closing a visible pane collapses the split without pulling a hidden tab into the layout',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta','Gamma']){await addHost(ui,label);await openHost(ui,label);}const layout=d.getElementById('terminal-layout');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));const visible=[...d.querySelectorAll('.terminal-pane.active')];const closed=visible[0].querySelector('select').value,survivor=visible[1].querySelector('select').value;visible[0].querySelector('.pane-close').click();await tick();assert.equal(d.querySelectorAll('[data-session]').length,2);assert.equal(d.querySelectorAll('.terminal-pane.active').length,1);assert.equal(d.querySelector('.terminal-pane.active select').value,survivor);assert.equal(layout.value,'1');assert(ui.records.some(([name,p])=>name==='ssh:close'&&p.id===closed));ui.dom.window.close();
});

uiTest('split workspace survives a new standalone host tab and repeated tab switches',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta']){await addHost(ui,label);await openHost(ui,label);}
 const layout=d.getElementById('terminal-layout');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));const workspace=d.querySelector('[data-workspace]').dataset.workspace;
 assert.equal(d.querySelectorAll('[data-workspace]').length,1);assert.equal(d.querySelectorAll('[data-session]').length,0);assert.match(d.querySelector('[data-workspace]').textContent,/Workspace/);
 const first=d.querySelector('.terminal-pane.active');first.dispatchEvent(new ui.w.Event('pointerdown',{bubbles:true}));const focused=first.querySelector('select').value;
 await addHost(ui,'Gamma');ui.click('new-terminal-tab');d.querySelectorAll('.picker-host')[2].click();await tick();
 assert.equal(layout.value,'1');assert.equal(d.querySelectorAll('.terminal-pane.active').length,1);assert.equal(d.querySelector('.terminal-pane.active select').value,'session-3');assert.equal(d.querySelectorAll('[data-session]').length,1);
 for(let i=0;i<3;i++){d.querySelector(`[data-workspace="${workspace}"]`).click();assert.equal(d.querySelectorAll('.terminal-pane.active').length,2);assert.equal(d.querySelector('.terminal-pane.focused select').value,focused);d.querySelector('[data-session="session-3"]').click();assert.equal(layout.value,'1');assert.equal(d.querySelectorAll('.terminal-pane.active').length,1);}
 assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,3);assert.equal(ui.records.filter(([name])=>name==='ssh:close').length,0);ui.dom.window.close();
});
uiTest('dragging a standalone tab over a workspace groups it and restores custom geometry after switching',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta']){await addHost(ui,label);await openHost(ui,label);}const layout=d.getElementById('terminal-layout');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));await addHost(ui,'Gamma');await openHost(ui,'Gamma');
 const tab=d.querySelector('[data-session="session-3"]');tab.dispatchEvent(new ui.w.MouseEvent('pointerdown',{bubbles:true,button:0,clientX:20,clientY:20}));d.elementFromPoint=()=>d.querySelector('[data-workspace]');d.dispatchEvent(new ui.w.MouseEvent('pointermove',{bubbles:true,cancelable:true,clientX:100,clientY:20}));await new Promise(resolve=>setTimeout(resolve,380));assert.equal(d.querySelectorAll('.terminal-pane.active').length,2);assert.equal(d.querySelector('[data-session="session-3"]'),tab);
 const target=d.querySelector('.terminal-pane.active');target.getBoundingClientRect=()=>({left:0,top:0,width:400,height:400});d.elementFromPoint=()=>target;d.dispatchEvent(new ui.w.MouseEvent('pointermove',{bubbles:true,cancelable:true,clientX:200,clientY:390}));d.dispatchEvent(new ui.w.MouseEvent('pointerup',{bubbles:true,clientX:200,clientY:390}));assert.equal(d.querySelectorAll('.terminal-pane.active').length,3);assert.equal(d.querySelectorAll('[data-session]').length,0);assert.equal(layout.value,'custom');
 const geometry=[...d.querySelectorAll('.terminal-pane.active')].map(p=>p.style.cssText);await addHost(ui,'Delta');await openHost(ui,'Delta');d.querySelector('[data-workspace]').click();assert.deepEqual([...d.querySelectorAll('.terminal-pane.active')].map(p=>p.style.cssText),geometry);assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,4);ui.dom.window.close();
});
uiTest('closing a hidden grouped pane preserves standalone tab and collapses the group to its survivor',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta']){await addHost(ui,label);await openHost(ui,label);}const layout=d.getElementById('terminal-layout');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));await addHost(ui,'Gamma');await openHost(ui,'Gamma');
 const hidden=[...d.querySelectorAll('.terminal-pane')].find(p=>p.querySelector('select')?.value==='session-1');hidden.querySelector('.pane-close').click();await tick();assert.equal(d.querySelector('.terminal-pane.active select').value,'session-3');assert.equal(d.querySelectorAll('[data-workspace]').length,0);d.querySelector('[data-session="session-2"]').click();assert.equal(layout.value,'1');assert.equal(d.querySelectorAll('.terminal-pane.active').length,1);ui.click('terminal-lock');await tick();assert.equal(d.querySelectorAll('[data-workspace]').length,0);ui.dom.window.close();
});
uiTest('independent workspaces keep their members and closing one leaves the other connected',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);const layout=d.getElementById('terminal-layout');
 for(const label of ['Alpha','Beta']){await addHost(ui,label);await openHost(ui,label);}layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));const first=d.querySelector('[data-workspace]').dataset.workspace;
 for(const label of ['Gamma','Delta']){await addHost(ui,label);await openHost(ui,label);}layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));assert.equal(d.querySelectorAll('[data-workspace]').length,2);
 const visible=()=>[...d.querySelectorAll('.terminal-pane.active select')].map(p=>p.value).sort();assert.deepEqual(visible(),['session-3','session-4']);d.querySelector(`[data-workspace="${first}"]`).click();assert.deepEqual(visible(),['session-1','session-2']);d.querySelector(`[data-workspace="${first}"] span`).click();await tick();await tick();assert.equal(d.querySelectorAll('[data-workspace]').length,1);assert.deepEqual(visible(),['session-3','session-4']);assert.equal(ui.records.filter(([name])=>name==='ssh:close').length,2);ui.dom.window.close();
});
uiTest('mouse release after dragging never activates an unrelated tab and the next deliberate click still works',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta','Gamma']){await addHost(ui,label);await openHost(ui,label);}
 const source=d.querySelector('[data-session="session-1"]'),target=d.querySelector('.terminal-pane.active');target.getBoundingClientRect=()=>({left:0,top:0,width:400,height:400});d.elementFromPoint=()=>target;
 source.dispatchEvent(new ui.w.MouseEvent('pointerdown',{bubbles:true,button:0,clientX:20,clientY:20}));d.dispatchEvent(new ui.w.MouseEvent('pointermove',{bubbles:true,cancelable:true,clientX:390,clientY:200}));assert.equal(d.querySelector('[data-session="session-1"]'),source);d.dispatchEvent(new ui.w.MouseEvent('pointerup',{bubbles:true,cancelable:true,clientX:390,clientY:200}));assert.equal(d.querySelectorAll('.terminal-pane.active').length,2);
 const other=d.querySelector('[data-session="session-2"]');other.dispatchEvent(new ui.w.MouseEvent('click',{bubbles:true,cancelable:true,detail:1}));assert.equal(d.querySelectorAll('.terminal-pane.active').length,2);other.dispatchEvent(new ui.w.MouseEvent('click',{bubbles:true,cancelable:true,detail:1}));assert.equal(d.querySelectorAll('.terminal-pane.active').length,1);assert.equal(d.querySelector('.terminal-pane.active select').value,'session-2');assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,3);ui.dom.window.close();
});
uiTest('passing over a tab does not switch views and leaving cancels the pending drag hover',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta']){await addHost(ui,label);await openHost(ui,label);}
 const source=d.querySelector('[data-session="session-2"]'),other=d.querySelector('[data-session="session-1"]'),pane=d.querySelector('.terminal-pane.active');source.dispatchEvent(new ui.w.MouseEvent('pointerdown',{bubbles:true,button:0,clientX:20,clientY:20}));d.elementFromPoint=()=>other;d.dispatchEvent(new ui.w.MouseEvent('pointermove',{bubbles:true,cancelable:true,clientX:100,clientY:20}));assert.equal(d.querySelector('.terminal-pane.active select').value,'session-2');d.elementFromPoint=()=>pane;d.dispatchEvent(new ui.w.MouseEvent('pointermove',{bubbles:true,cancelable:true,clientX:200,clientY:200}));await new Promise(resolve=>setTimeout(resolve,380));assert.equal(d.querySelector('.terminal-pane.active select').value,'session-2');d.dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(d.body.classList.contains('terminal-dragging'),false);assert.equal(d.querySelectorAll('[data-drop-zone]').length,0);ui.dom.window.close();
});
uiTest('host editor saves ordered jump selections and supports reverting to a direct route',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['First jump','Second jump','Target'])await addHost(ui,label);const edit=label=>[...d.querySelectorAll('.card')].find(c=>c.querySelector('h3').textContent===label).querySelector('.card-actions button.subtle').click();edit('Target');const fields=d.getElementById('editor-fields'),select=fields.querySelector('[aria-label="Add jump host"]');assert(![...select.options].some(o=>o.textContent.startsWith('Target')));const data=ui.getData(),ids=data.hosts.slice(0,2).map(h=>h.id);for(const id of ids){select.value=id;select.dispatchEvent(new ui.w.Event('change'));}assert.equal(fields.querySelectorAll('.jump-host-row').length,2);ui.submit('editor-form');await tick();assert.deepEqual(ui.getData().hosts[2].jumpHostIds,ids);edit('Target');assert.equal(fields.querySelectorAll('.jump-host-row').length,2);fields.querySelector('.jump-host-row .subtle').click();fields.querySelector('.jump-host-row .subtle').click();ui.submit('editor-form');await tick();assert.deepEqual(ui.getData().hosts[2].jumpHostIds,[]);ui.dom.window.close();
});
uiTest('imported jump metadata proposes matching hosts and saving clears only the jump migration blocker',async()=>{
 const ui=await setup({initialHosts:[{id:'a',label:'Bastion',address:'jump.test',username:'root',port:22,sourceApp:'Termius',sourceId:'source-jump'},{id:'b',label:'Imported target',address:'private.test',username:'root',port:22,sourceMetadata:{jumpHostIds:['source-jump']},migrationBlockers:['SSH jump-host chain needs configuration.','Hardware-backed authentication unsupported.']}]});const d=ui.w.document;await unlock(ui);[...d.querySelectorAll('.card')][1].querySelector('.card-actions button.subtle').click();assert.match(d.querySelector('.jump-host-list').textContent,/Bastion/);ui.submit('editor-form');await tick();assert.deepEqual(ui.getData().hosts[1].jumpHostIds,[ui.getData().hosts[0].id]);assert.deepEqual(ui.getData().hosts[1].migrationBlockers,['Hardware-backed authentication unsupported.']);ui.dom.window.close();
});
uiTest('jump host choices are alphabetical and searchable without reordering the chosen route',async()=>{
 const hosts=[['z','Zulu','gateway.test','ops'],['b','beta','second.test','admin'],['a','Alpha','first.test','root'],['t','Target','private.test','user']].map(([id,label,address,username])=>({id,label,address,username,port:22,group:id==='b'?'Datacenter':''}));
 const ui=await setup({initialHosts:hosts});const d=ui.w.document;await unlock(ui);[...d.querySelectorAll('.card')].find(c=>c.querySelector('h3').textContent==='Target').querySelector('.card-actions button.subtle').click();const select=d.querySelector('[aria-label="Add jump host"]'),search=d.querySelector('[aria-label="Search jump hosts"]');const options=()=>[...select.options].filter(o=>o.value).map(o=>o.value);assert.deepEqual(options(),['a','b','z']);select.value='z';select.dispatchEvent(new ui.w.Event('change'));select.value='a';select.dispatchEvent(new ui.w.Event('change'));search.value='DATACENTER';search.dispatchEvent(new ui.w.Event('input'));assert.deepEqual(options(),['b']);search.value='second.test';search.dispatchEvent(new ui.w.Event('input'));assert.deepEqual(options(),['b']);search.value='admin';search.dispatchEvent(new ui.w.Event('input'));assert.deepEqual(options(),['b']);search.value='unmatched';search.dispatchEvent(new ui.w.Event('input'));assert.equal(select.disabled,true);assert.match(d.querySelector('.jump-host-editor [role=status]').textContent,/No matching/);search.value='';search.dispatchEvent(new ui.w.Event('input'));assert.equal(select.disabled,false);ui.submit('editor-form');await tick();assert.deepEqual(ui.getData().hosts.find(h=>h.id==='t').jumpHostIds,['z','a']);ui.dom.window.close();
});
uiTest('remote session exit removes its split pane and the last exit returns to the host library',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta']){await addHost(ui,label);await openHost(ui,label);}const layout=d.getElementById('terminal-layout');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));ui.listeners['ssh:closed']({id:'session-1'});await tick();assert.equal(d.querySelectorAll('.terminal-pane').length,1);assert.equal(layout.value,'1');assert.equal(d.querySelector('.terminal-pane.active select').value,'session-2');ui.listeners['ssh:closed']({id:'session-2'});await tick();assert.equal(d.querySelectorAll('.terminal-pane').length,0);assert.equal(d.getElementById('sessions').hidden,true);assert.equal(d.getElementById('library').hidden,false);assert.equal(d.getElementById('return-session-top').hidden,true);assert.equal(ui.records.filter(([name])=>name==='ssh:close').length,0);ui.dom.window.close();
});
uiTest('a background remote exit preserves the host picker or host library currently in use',async()=>{
 for(const surface of ['picker','library']){const ui=await setup();const d=ui.w.document;await unlock(ui);await addHost(ui,'Alpha');await openHost(ui,'Alpha');if(surface==='picker'){ui.click('new-terminal-tab');const input=d.getElementById('host-picker-search');input.value='alpha';input.dispatchEvent(new ui.w.Event('input'));}else ui.click('back-library');ui.listeners['ssh:closed']({id:'session-1'});await tick();if(surface==='picker'){assert.equal(d.getElementById('host-picker').hidden,false);assert.equal(d.getElementById('host-picker-search').value,'alpha');assert.equal(d.querySelectorAll('[data-picker]').length,1);}else assert.equal(d.getElementById('library').hidden,false);assert.equal(d.querySelectorAll('.terminal-pane').length,0);ui.dom.window.close();}
});
uiTest('manual close racing the server close disposes the session once without a second close request',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);await addHost(ui,'Alpha');await openHost(ui,'Alpha');const original=ui.w.api.call;ui.w.api.call=async(name,payload)=>{if(name==='ssh:close')ui.listeners['ssh:closed']({id:payload.id});return original(name,payload);};d.querySelector('[data-session] span').click();await tick();ui.listeners['ssh:closed']({id:'session-1'});await tick();assert.equal(ui.records.filter(([name])=>name==='ssh:close').length,1);assert.equal(ui.records.filter(([name])=>name==='terminal:dispose').length,1);assert.equal(d.querySelectorAll('.terminal-pane').length,0);assert.equal(d.getElementById('library').hidden,false);ui.dom.window.close();
});
uiTest('right-click Duplicate opens a fresh connection to the clicked host and keeps the original alive',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta']){await addHost(ui,label);await openHost(ui,label);}const sourceId=ui.getData().hosts[0].id;const tab=d.querySelector('[data-session="session-1"]');const event=new ui.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:120,clientY:40});tab.dispatchEvent(event);assert.equal(event.defaultPrevented,true);const menu=d.getElementById('terminal-context-menu');assert.equal(menu.hidden,false);assert.equal(menu.querySelector('[role=menuitem]').textContent,'Duplicate');menu.querySelector('button').click();await tick();assert.equal(menu.hidden,true);assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,3);assert.equal(ui.records.filter(([name])=>name==='ssh:connect').at(-1)[1].hostId,sourceId);assert.equal(d.querySelectorAll('.terminal-pane').length,3);assert.equal(d.querySelector('.terminal-pane.active select').value,'session-3');assert.equal(d.getElementById('terminal-layout').value,'1');assert.equal(ui.records.filter(([name])=>name==='ssh:close').length,0);ui.dom.window.close();
});
uiTest('workspace and pane context menus duplicate the selected member without changing the saved split',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta']){await addHost(ui,label);await openHost(ui,label);}const layout=d.getElementById('terminal-layout');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));const first=[...d.querySelectorAll('.terminal-pane.active')].find(p=>p.querySelector('select').value==='session-1');first.dispatchEvent(new ui.w.Event('pointerdown',{bubbles:true}));d.querySelector('[data-workspace]').dispatchEvent(new ui.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));d.getElementById('terminal-context-menu').querySelector('button').click();await tick();assert.equal(d.querySelectorAll('.terminal-pane.active').length,1);d.querySelector('[data-workspace]').click();assert.equal(d.querySelectorAll('.terminal-pane.active').length,2);const beta=[...d.querySelectorAll('.terminal-pane.active')].find(p=>p.querySelector('select').value==='session-2');beta.querySelector('.pane-heading').dispatchEvent(new ui.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));d.getElementById('terminal-context-menu').querySelector('button').click();await tick();assert.equal(ui.records.filter(([name])=>name==='ssh:connect').at(-1)[1].hostId,ui.getData().hosts[1].id);assert.equal(d.querySelectorAll('[data-workspace]').length,1);assert.equal(ui.records.filter(([name])=>name==='ssh:close').length,0);ui.dom.window.close();
});
uiTest('terminal context menu dismisses on Escape, outside pointer and vault lock and ignores stale sessions',async()=>{
 const ui=await setup();const d=ui.w.document;await unlock(ui);await addHost(ui,'Alpha');await openHost(ui,'Alpha');const menu=d.getElementById('terminal-context-menu'),open=()=>d.querySelector('[data-session]').dispatchEvent(new ui.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));open();d.dispatchEvent(new ui.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(menu.hidden,true);open();d.body.dispatchEvent(new ui.w.MouseEvent('pointerdown',{bubbles:true,button:0}));assert.equal(menu.hidden,true);open();const staleButton=menu.querySelector('button');ui.click('terminal-lock');await tick();assert.equal(menu.hidden,true);staleButton.click();await tick();assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,1);assert.equal(menu.childElementCount,0);ui.dom.window.close();
});

uiTest('Vault settings saves automatic locking preferences and restores them on reopen',async()=>{
 const ui=await setup();await unlock(ui);const d=ui.w.document;ui.click('vault-menu');assert.equal(d.getElementById('auto-lock-enabled').checked,true);assert.equal(d.getElementById('auto-lock-minutes').value,'15');
 d.getElementById('auto-lock-minutes').value='45';d.getElementById('auto-lock-screen').checked=false;ui.submit('auto-lock-form');await tick();assert.equal(ui.getData().settings.autoLock.idleMinutes,45);assert.equal(ui.getData().settings.autoLock.onScreenLock,false);
 ui.click('close-settings');ui.click('vault-menu');assert.equal(d.getElementById('auto-lock-minutes').value,'45');assert.equal(d.getElementById('auto-lock-screen').checked,false);
 d.getElementById('auto-lock-enabled').checked=false;d.getElementById('auto-lock-enabled').dispatchEvent(new ui.w.Event('change'));assert.equal(d.getElementById('auto-lock-minutes').disabled,true);ui.submit('auto-lock-form');await tick();assert.equal(ui.getData().settings.autoLock.enabled,false);assert.equal(ui.getData().settings.autoLock.idleMinutes,45);ui.dom.window.close();
});

for(const platform of ['darwin','win32'])uiTest(`terminal selection copies and right-click pastes into clicked split pane (${platform})`,async()=>{
 const ui=await setup({platform});await unlock(ui);for(const label of ['Alpha','Beta']){await addHost(ui,label);await openHost(ui,label);}const d=ui.w.document;const layout=d.getElementById('terminal-layout');layout.value='2';layout.dispatchEvent(new ui.w.Event('change'));const panes=[...d.querySelectorAll('.terminal-pane.active')];const alpha=panes.find(p=>p.querySelector('select').value==='session-1');const content=alpha.querySelector('.terminal-content');content.querySelector('.terminal-mount').dispatchEvent(new ui.w.CustomEvent('terminal-selection',{detail:'selected text\nsecond line'}));await tick();assert.equal(ui.getClipboard(),'selected text\nsecond line');content.querySelector('.terminal-mount').dispatchEvent(new ui.w.CustomEvent('terminal-selection',{detail:''}));await tick();assert.equal(ui.getClipboard(),'selected text\nsecond line');ui.setClipboard('clipboard payload');const event=new ui.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2});content.dispatchEvent(event);await tick();assert.equal(event.defaultPrevented,true);const sent=ui.records.filter(([name])=>name==='ssh:data').at(-1)[1];assert.equal(sent.id,'session-1');assert.equal(sent.data,'clipboard payload');assert.equal(d.getElementById('terminal-context-menu').hidden,true);ui.dom.window.close();
});
uiTest('clipboard settings persist, apply to existing terminals, and leave tab Duplicate available',async()=>{
 const ui=await setup();await unlock(ui);await addHost(ui,'Alpha');await openHost(ui,'Alpha');const d=ui.w.document;ui.click('back-library');ui.click('vault-menu');assert.equal(d.getElementById('terminal-clipboard-enabled').checked,true);d.getElementById('terminal-clipboard-enabled').checked=false;ui.submit('terminal-clipboard-form');await tick();assert.equal(ui.getData().settings.terminalClipboard.enabled,false);ui.click('close-settings');ui.click('vault-menu');assert.equal(d.getElementById('terminal-clipboard-enabled').checked,false);ui.click('close-settings');ui.click('return-session-top');const content=d.querySelector('.terminal-content');const count=ui.records.length;content.querySelector('.terminal-mount').dispatchEvent(new ui.w.CustomEvent('terminal-selection',{detail:'should not copy'}));const event=new ui.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2});content.dispatchEvent(event);await tick();assert.equal(event.defaultPrevented,false);assert.equal(ui.records.slice(count).some(([name])=>name.startsWith('terminal:')),false);d.querySelector('[data-session]').dispatchEvent(new ui.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));assert.equal(d.getElementById('terminal-context-menu').hidden,false);ui.dom.window.close();
});
uiTest('pending clipboard paste is discarded after vault lock or session close',async()=>{
 for(const close of ['lock','close']){const ui=await setup();await unlock(ui);await addHost(ui,'Alpha');await openHost(ui,'Alpha');const content=ui.w.document.querySelector('.terminal-content');const finish=ui.deferPaste();content.dispatchEvent(new ui.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));await tick();if(close==='lock')ui.click('terminal-lock');else ui.listeners['ssh:closed']({id:'session-1'});await tick();finish('must not be sent');await tick();assert.equal(ui.records.some(([name])=>name==='terminal:paste-input'),false);ui.dom.window.close();}
});

uiTest('host themes update only matching open terminals and Default restores original colors',async()=>{
 const ui=await setup();await unlock(ui);await addHost(ui,'Alpha');await addHost(ui,'Beta');await openHost(ui,'Alpha');await openHost(ui,'Alpha');await openHost(ui,'Beta');const d=ui.w.document;assert.equal(ui.terminals[0].options.theme.background,'#0d131c');ui.click('back-library');const edit=()=>{const card=[...d.querySelectorAll('.card')].find(c=>c.querySelector('h3').textContent==='Alpha');[...card.querySelectorAll('button')].find(b=>b.textContent==='Edit').click();};edit();assert.equal(d.querySelectorAll('[data-terminal-theme]').length,5);d.querySelector('[data-terminal-theme="ember-dune"]').click();assert.equal(d.querySelector('.theme-preview').style.backgroundColor,'rgb(122, 37, 30)');ui.submit('editor-form');await tick();assert.equal(ui.getData().hosts[0].terminalTheme.preset,'ember-dune');assert.equal(ui.terminals[0].options.theme.background,'#7a251e');assert.equal(ui.terminals[1].options.theme.background,'#7a251e');assert.equal(ui.terminals[2].options.theme.background,'#0d131c');edit();assert.equal(d.querySelector('[data-terminal-theme="ember-dune"]').getAttribute('aria-pressed'),'true');d.querySelector('[data-terminal-theme="default"]').click();ui.submit('editor-form');await tick();assert.equal(ui.terminals[0].options.theme.background,'#0d131c');assert.equal(ui.terminals[0].options.theme.selectionForeground,undefined);assert.equal(ui.records.filter(([name])=>name==='ssh:close').length,0);ui.dom.window.close();
});
uiTest('custom theme color controls preview, validate, persist and initialize a new terminal',async()=>{
 const ui=await setup();await unlock(ui);await addHost(ui,'Alpha');const d=ui.w.document;[...d.querySelector('.card').querySelectorAll('button')].find(b=>b.textContent==='Edit').click();d.querySelector('[data-terminal-theme="custom"]').click();const change=(key,value)=>{const input=d.querySelector(`[data-theme-hex="${key}"]`);input.value=value;input.dispatchEvent(new ui.w.Event('input'));};change('background','bad');ui.submit('editor-form');await tick();assert.equal(d.getElementById('editor').open,true);assert.equal(ui.getData().hosts[0].terminalTheme.preset,'default');change('background','#112233');change('foreground','#ddeeff');change('cursor','#ffcc00');change('selectionBackground','#334455');change('selectionForeground','#ffffff');assert.equal(d.querySelector('.theme-preview').style.backgroundColor,'rgb(17, 34, 51)');ui.submit('editor-form');await tick();assert.equal(ui.getData().hosts[0].terminalTheme.colors.background,'#112233');await openHost(ui,'Alpha');assert.equal(ui.terminals[0].options.theme.foreground,'#ddeeff');assert.equal(ui.terminals[0].options.theme.cursor,'#ffcc00');assert.equal(ui.terminals[0].options.theme.selectionBackground,'#334455');assert.equal(ui.terminals[0].options.theme.selectionForeground,'#ffffff');ui.click('back-library');[...d.querySelector('.card').querySelectorAll('button')].find(b=>b.textContent==='Edit').click();assert.equal(d.querySelector('[data-theme-hex="background"]').value,'#112233');ui.dom.window.close();
});

uiTest('terminal zoom changes only the focused session and resets independently',async()=>{
 const ui=await setup();
 try{
   await unlock(ui);
   await addHost(ui,'Alpha');
   await addHost(ui,'Beta');
   await openHost(ui,'Alpha');
   const zoom=ui.listeners['terminal:zoom'];
   zoom('in');
   zoom('in');
   await openHost(ui,'Beta');
   zoom('out');
   assert.deepEqual(ui.terminals.map(term=>term.options.fontSize),[15,12]);
   const doc=ui.w.document;
   doc.querySelector('[data-session="session-1"]').click();
   zoom('reset');
   assert.deepEqual(ui.terminals.map(term=>term.options.fontSize),[13,12]);
   ui.click('terminal-workspace');
   zoom('in');
   assert.deepEqual(ui.terminals.map(term=>term.options.fontSize),[13,12]);
 }finally{
   ui.dom.window.close();
 }
});
uiTest('terminal bar opens SFTP and returns to the same SSH session',async()=>{
 const ui=await setup();
 try {
  await unlock(ui);
  await addHost(ui,'Demo');
  await openHost(ui,'Demo');
  const doc=ui.w.document;
  const pane=doc.querySelector('.terminal-pane.active');
  const sftpButton=doc.getElementById('terminal-sftp');
  assert.equal(sftpButton.previousElementSibling.id,'terminal-workspace');
  assert.equal(sftpButton.nextElementSibling.id,'terminal-tabs');
  ui.click('terminal-sftp');
  await tick();
  assert.equal(doc.getElementById('sftp-browser').hidden,false);
  assert.equal(doc.getElementById('sessions').hidden,true);
  assert(ui.records.some(([name,p])=>name==='files:operate'&&p.op==='list'&&p.side==='local'));
  assert.equal(doc.getElementById('return-session-top').hidden,false);
  ui.click('return-session-top');
  assert.equal(doc.getElementById('sftp-browser').hidden,true);
  assert.equal(doc.getElementById('sessions').hidden,false);
  assert.equal(doc.querySelector('.terminal-pane.active'),pane);
  assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,1);
  assert.equal(ui.records.filter(([name])=>name==='ssh:close').length,0);
 } finally {
  ui.dom.window.close();
 }
});
uiTest('SFTP transfer shows percent and speed while the upload is pending',async()=>{
 const ui=await setup({initialHosts:[{id:'h',label:'Server',username:'qa',address:'test'}]});
 try {
  await unlock(ui);
  ui.click('sftp-browser-open');
  await tick();
  const doc=ui.w.document;
  const panels=doc.querySelectorAll('.sftp-panel');
  [...panels[1].querySelectorAll('button')].find(button=>button.textContent==='Connect').click();
  await tick();
  const apiCall=ui.w.api.call;
  let finishUpload;
  ui.w.api.call=(method,payload)=>{
   if(method==='files:operate'&&payload.op==='transfer')return new Promise(resolve=>{finishUpload=resolve;});
   return apiCall(method,payload);
  };
  const file=panels[0].querySelector('input[type=checkbox]');
  file.click();
  [...panels[0].querySelectorAll('button')].find(button=>button.textContent==='Upload →').click();
  const progress=doc.querySelector('.sftp-progress');
  assert.equal(progress.hidden,false);
  ui.listeners['files:progress']({name:'example.txt',index:1,count:2,size:4096,bytes:1024,bytesPerSecond:2048});
  assert.equal(progress.querySelector('progress').value,25);
  assert.equal(progress.querySelector('.sftp-progress-file').textContent,'File 1 of 2 · example.txt');
  assert.equal(progress.querySelector('.sftp-progress-stats').textContent,'25% · 2.0 KB/s');
  finishUpload({results:[{name:'example.txt',status:'copied'}]});
  await tick();
  assert.equal(progress.hidden,true);
  assert.match(doc.querySelector('.sftp-status').textContent,/1 completed/);
 } finally {
  ui.dom.window.close();
 }
});
uiTest('two-pane SFTP selects a host, copies a batch and clears on vault lock',async()=>{const ui=await setup({initialHosts:[{id:'h',label:'Server',username:'qa',address:'test'}]});await unlock(ui);ui.click('sftp-browser-open');await tick();const d=ui.w.document;assert.equal(d.getElementById('sftp-browser').hidden,false);const panels=d.querySelectorAll('.sftp-panel');assert.equal(panels.length,2);[...panels[1].querySelectorAll('button')].find(b=>b.textContent==='Connect').click();await tick();const check=panels[0].querySelector('input[type=checkbox]');check.checked=true;check.dispatchEvent(new ui.w.Event('change'));[...panels[0].querySelectorAll('button')].find(b=>b.textContent==='Upload →').click();await tick();assert.ok(ui.records.some(([method,p])=>method==='files:operate'&&p.op==='transfer'&&p.direction==='upload'&&p.names[0]==='example.txt'));ui.click('lock');await tick();assert.equal(d.getElementById('sftp-browser').hidden,true);assert.equal(d.querySelectorAll('.sftp-table tbody tr').length,0);ui.dom.window.close();});
uiTest('terminal logs settings default to 2000 and layout actions move into tab menu',async()=>{const ui=await setup();await unlock(ui);await addHost(ui,'Alpha');await openHost(ui,'Alpha');const d=ui.w.document;assert.ok(d.getElementById('terminal-bar').contains(d.getElementById('terminal-workspace')));d.querySelector('[data-session]').dispatchEvent(new ui.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));assert.match(d.getElementById('terminal-context-menu').textContent,/Layout: 2 columns/);ui.click('terminal-workspace');ui.click('vault-menu');assert.equal(d.getElementById('terminal-log-lines').value,'2000');d.getElementById('terminal-log-lines').value='500';ui.submit('terminal-logs-form');await tick();assert.ok(ui.records.some(([method,p])=>method==='logs:settings'&&p.lines===500));ui.dom.window.close();});
uiTest('dragging tabs reorders without reconnecting or switching sessions',async()=>{
 const ui=await setup(),d=ui.w.document;await unlock(ui);for(const label of ['Alpha','Beta','Gamma']){await addHost(ui,label);await openHost(ui,label);}
 const order=()=>[...d.querySelectorAll('#terminal-tabs [data-session]')].map(tab=>tab.dataset.session);
 const move=(from,to,x)=>{const source=d.querySelector(`[data-session="${from}"]`),target=d.querySelector(`[data-session="${to}"]`);target.getBoundingClientRect=()=>({left:100,width:100});d.elementFromPoint=()=>target;source.dispatchEvent(new ui.w.MouseEvent('pointerdown',{bubbles:true,button:0,clientX:20,clientY:20}));d.dispatchEvent(new ui.w.MouseEvent('pointermove',{bubbles:true,cancelable:true,clientX:x,clientY:20}));d.dispatchEvent(new ui.w.MouseEvent('pointerup',{bubbles:true,cancelable:true,clientX:x,clientY:20}));};
 move('session-1','session-3',190);assert.deepEqual(order(),['session-2','session-3','session-1']);assert.equal(d.querySelector('.terminal-pane.active select').value,'session-3');d.querySelector('[data-session="session-2"]').click();assert.deepEqual(order(),['session-2','session-3','session-1']);move('session-1','session-2',110);assert.deepEqual(order(),['session-1','session-2','session-3']);assert.equal(d.querySelector('.terminal-pane.active select').value,'session-2');assert.equal(ui.records.filter(([name])=>name==='ssh:connect').length,3);assert.equal(d.querySelectorAll('[data-workspace]').length,0);ui.dom.window.close();
});

uiTest('a host-specific SSH keepalive override survives reopening the editor', async () => {
 const ui = await setup();
 const doc = ui.w.document;
 await unlock(ui);
 await addHost(ui, 'Compatibility host');
 const edit = () => doc.querySelector('.card-actions button.subtle').click();
 const setting = () => doc.querySelector('[name=sshKeepAlive]');
 edit();
 assert.equal(setting().value, 'on');
 setting().value = 'off';
 ui.submit('editor-form');
 await tick();
 assert.equal(ui.getData().hosts[0].sshKeepAlive, false);
 edit();
 assert.equal(setting().value, 'off');
 ui.dom.window.close();
});


uiTest('update progress stays above settings until the updater clears it', async () => {
 const ui = await setup();
 const doc = ui.w.document;
 try {
  await unlock(ui);
  ui.click('vault-menu');
  const showProgress = ui.listeners['update:progress'];
  const dialog = doc.getElementById('update-progress');
  const bar = doc.getElementById('update-progress-bar');
  showProgress({stage: 'downloading'});
  assert.equal(dialog.open, true);
  assert.equal(bar.hasAttribute('value'), false);
  showProgress({stage: 'downloading', percent: 42});
  assert.equal(bar.value, 42);
  assert.equal(doc.getElementById('update-progress-percent').textContent, '42%');
  showProgress({stage: 'verifying'});
  assert.equal(bar.hasAttribute('value'), false);
  assert.match(doc.getElementById('update-progress-status').textContent, /Verifying/);
  showProgress({stage: 'restarting'});
  ui.listeners['vault:locked']();
  assert.equal(dialog.open, true);
  assert.equal(doc.getElementById('settings').open, false);
  showProgress({stage: 'idle'});
  assert.equal(dialog.open, false);
 } finally {
  ui.dom.window.close();
 }
});
uiTest('vault settings save configurable keyword highlights and clear custom rules on lock',async()=>{
 const ui=await setup();
 try{
  await unlock(ui);
  ui.click('vault-menu');
  const doc=ui.w.document;
  const enabled=doc.getElementById('terminal-keywords-enabled');
  assert.equal(enabled.checked,false);
  assert.equal(doc.querySelectorAll('#terminal-keyword-colors input[type=color]').length,6);
  enabled.click();
  assert.equal(doc.getElementById('terminal-keywords-rules').disabled,false);
  ui.click('add-terminal-keyword');
  const row=doc.querySelector('.keyword-rule');
  row.querySelector('input[type=text]').value='  Deploy complete  ';
  row.querySelector('input[type=color]').value='#13ceda';
  doc.querySelector('#terminal-keyword-colors [name=error]').value='#be1620';
  ui.submit('terminal-keywords-form');
  await tick();
  assert.equal(ui.getData().settings.terminalKeywords.enabled,true);
  assert.equal(ui.getData().settings.terminalKeywords.colors.error,'#be1620');
  assert.deepEqual(ui.getData().settings.terminalKeywords.custom,[{keyword:'Deploy complete',color:'#13ceda'}]);
  ui.click('close-settings');
  ui.click('vault-menu');
  assert.equal(doc.querySelector('.keyword-rule input[type=text]').value,'Deploy complete');
  ui.click('close-settings');
  ui.click('lock');
  await tick();
  assert.equal(doc.querySelectorAll('.keyword-rule').length,0);
 }finally{
  ui.dom.window.close();
 }
});
uiTest('splitter drag preserves the third column and restores widths after switching workspace tabs',async()=>{
 const ui=await setup();
 try{
  await unlock(ui);
  for(const name of ['Alpha','Beta','Gamma','Delta'])await addHost(ui,name);
  for(const name of ['Alpha','Beta','Gamma','Delta'])await openHost(ui,name);
  const doc=ui.w.document;
  const container=doc.getElementById('terminal-panes');
  Object.defineProperty(container,'clientWidth',{value:920});
  const layout=doc.getElementById('terminal-layout');
  layout.value='3';
  layout.dispatchEvent(new ui.w.Event('change'));
  const [first,second]=container.querySelectorAll('.pane-splitter');
  const secondPosition=second.style.left;
  for(const [type,clientX] of [['pointerdown',310],['pointermove',430],['pointerup',430]]){
   first.dispatchEvent(new ui.w.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX}));
  }
  assert.equal(first.getAttribute('aria-valuenow'),'47');
  assert.equal(second.style.left,secondPosition);
  assert.equal(layout.value,'3');
  const columns=container.style.gridTemplateColumns;
  const workspace=doc.querySelector('[data-workspace]').dataset.workspace;
  doc.querySelector('[data-session]').click();
  assert.equal(container.querySelectorAll('.pane-splitter').length,0);
  doc.querySelector('[data-workspace="'+workspace+'"]').click();
  assert.equal(container.style.gridTemplateColumns,columns);
  assert.equal(ui.records.filter(([method])=>method==='ssh:connect').length,4);
 }finally{
  ui.dom.window.close();
 }
});
uiTest('custom splitter resizes stacked panes within their branch and restores its ratio',async()=>{
 const ui=await setup();
 try{
  await unlock(ui);
  for(const name of ['Alpha','Beta','Gamma'])await addHost(ui,name);
  for(const name of ['Alpha','Beta','Gamma'])await openHost(ui,name);
  const doc=ui.w.document;
  const container=doc.getElementById('terminal-panes');
  Object.defineProperty(container,'clientHeight',{value:400});
  const target=doc.querySelector('.terminal-pane.active');
  target.getBoundingClientRect=()=>({left:0,top:0,width:400,height:400});
  doc.elementFromPoint=()=>target;
  doc.querySelector('[data-session="session-1"]').dispatchEvent(new ui.w.MouseEvent('pointerdown',{bubbles:true,button:0,clientX:20,clientY:20}));
  for(const type of ['pointermove','pointerup'])doc.dispatchEvent(new ui.w.MouseEvent(type,{bubbles:true,cancelable:true,clientX:200,clientY:390}));
  const splitter=container.querySelector('.pane-splitter[data-axis=y]');
  for(const [type,clientY] of [['pointerdown',200],['pointermove',260],['pointerup',260]]){
   splitter.dispatchEvent(new ui.w.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientY}));
  }
  assert.equal(splitter.style.top,'65%');
  const workspace=doc.querySelector('[data-workspace]').dataset.workspace;
  doc.querySelector('[data-session="session-2"]').click();
  doc.querySelector('[data-workspace="'+workspace+'"]').click();
  assert.equal(container.querySelector('.pane-splitter[data-axis=y]').style.top,'65%');
 }finally{
  ui.dom.window.close();
 }
});

uiTest('terminal Browse files shows its own upload progress and completion',async()=>{
 const ui=await setup();
 try{
  await unlock(ui);
  await addHost(ui,'Alpha');
  await openHost(ui,'Alpha');
  const doc=ui.w.document;
  const callApi=ui.w.api.call;
  let uploadId,finish;
  ui.w.api.call=(method,payload)=>{
   if(method==='sftp:list')return Promise.resolve([]);
   if(method==='sftp:upload'){
    uploadId=payload.uploadId;
    return new Promise(resolve=>{finish=resolve;});
   }
   return callApi(method,payload);
  };
  doc.querySelector('[data-session]').dispatchEvent(new ui.w.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
  [...doc.querySelectorAll('#terminal-context-menu button')].find(button=>button.textContent==='Browse files').click();
  await tick();
  const dialog=doc.getElementById('files');
  assert.equal(dialog.open,true);
  ui.click('upload-file');
  const progress=dialog.querySelector('progress');
  const readout=dialog.querySelector('.sftp-progress-stats');
  assert.equal(doc.getElementById('upload-file').disabled,true);
  ui.listeners['sftp:upload-progress']({uploadId:'other',name:'ignored',size:500,bytes:100,bytesPerSecond:1024});
  assert.equal(progress.parentElement.hidden,true);
  ui.listeners['sftp:upload-progress']({uploadId,name:'sample.bin',size:500,bytes:100,bytesPerSecond:1024});
  assert.equal(progress.value,20);
  assert.equal(readout.textContent,'20% · 1.0 KB/s');
  ui.listeners['sftp:upload-progress']({uploadId,name:'sample.bin',size:500,bytes:500,bytesPerSecond:2048,complete:true});
  finish({ok:true});
  await tick();
  assert.equal(progress.value,100);
  assert.equal(dialog.querySelector('[role=status]').textContent,'Upload complete.');
  assert.equal(doc.getElementById('upload-file').disabled,false);
 }finally{
  ui.dom.window.close();
 }
});
