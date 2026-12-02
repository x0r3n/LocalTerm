'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {categories,createMatcher,resolve,validate}=require('../src/terminal-keywords.js');

test('keyword matches support literal custom phrases, word boundaries and IP/MAC addresses',()=>{
 const settings=resolve({enabled:true,custom:[{keyword:'eRRoR',color:'#112233'},{keyword:'Retry [1]',color:'#456789'}]});
 validate(settings);
 const text='前 ERROR retry [1] debugged OK warning info DEBUG 192.0.2.1:22 2001:db8::1. 00-11-22-33-44-55 256.0.0.1 12:00:00';
 const matches=createMatcher(settings)(text).map(({start,end,color})=>[text.slice(start,end),color]);
 assert.deepEqual(matches,[
  ['ERROR','#112233'],['retry [1]','#456789'],['OK',categories.ok.color],['warning',categories.warning.color],['info',categories.info.color],
  ['DEBUG',categories.debug.color],['192.0.2.1',categories.address.color],['2001:db8::1',categories.address.color],['00-11-22-33-44-55',categories.address.color]
 ]);
});

test('keyword settings validate preset colors and reject duplicate custom terms',()=>{
 assert.doesNotThrow(()=>validate(undefined));
 assert.throws(()=>validate({enabled:true,colors:{},custom:[]}),/Invalid keyword/);
 const settings=resolve({custom:[{keyword:'boom',color:'#123456'},{keyword:'BOOM',color:'#654321'}]});
 assert.throws(()=>validate(settings),/unique/);
});
