const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('node:events');const {installAppShortcuts}=require('../src/shortcuts.cjs');
for(const platform of ['darwin','win32'])test(`${platform} return shortcut blocks Electron Reload before routing to the session`,()=>{const wc=new EventEmitter(),sent=[];wc.send=(...args)=>sent.push(args);installAppShortcuts(wc,platform);let prevented=0;const event={preventDefault:()=>prevented++};const input={type:'keyDown',key:'R',meta:platform==='darwin',control:platform==='win32',alt:false,shift:false};wc.emit('before-input-event',event,input);assert.equal(prevented,1);assert.deepEqual(sent,[['session:return']]);wc.emit('before-input-event',event,{...input,isAutoRepeat:true});assert.equal(prevented,2);assert.equal(sent.length,1);for(const change of [{shift:true},{alt:true},{type:'keyUp'},{key:'t'},{meta:platform!=='darwin',control:platform!=='win32'}])wc.emit('before-input-event',event,{...input,...change});assert.equal(prevented,2);assert.equal(sent.length,1);});
for(const platform of ['darwin','win32'])test(`${platform} zoom shortcuts block whole-window zoom`,()=>{
 const wc=new EventEmitter();
 const sent=[];
 wc.send=(...args)=>sent.push(args);
 installAppShortcuts(wc,platform);
 let prevented=0;
 const event={preventDefault:()=>prevented++};
 const input={type:'keyDown',meta:platform==='darwin',control:platform==='win32'};
 for(const change of [{key:'='},{key:'+',shift:true},{key:'-'},{key:'0'}])wc.emit('before-input-event',event,{...input,...change});
 assert.deepEqual(sent,[['terminal:zoom','in'],['terminal:zoom','in'],['terminal:zoom','out'],['terminal:zoom','reset']]);
 for(const change of [{key:'0',shift:true},{key:'-',alt:true},{key:'+',type:'keyUp'},{key:'-',control:true,meta:true}])wc.emit('before-input-event',event,{...input,...change});
 assert.equal(prevented,4);
});
