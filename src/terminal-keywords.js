/* Shared settings validation and xterm keyword decorations. */
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.LocalTermKeywords=api;
})(globalThis,function(){
 'use strict';
 const categories=Object.freeze({
  error:{label:'Error',color:'#f55c62',words:['error','errors','err','critical','fatal','failed','failure','panic','exception']},
  warning:{label:'Warning',color:'#ffca08',words:['warning','warnings','warn','caution','deprecated']},
  ok:{label:'OK',color:'#83d451',words:['ok','success','successful','succeeded','passed']},
  info:{label:'Info',color:'#238fe9',words:['info','notice']},
  debug:{label:'Debug',color:'#9389ff',words:['debug','trace','verbose']},
  address:{label:'IP address & MAC',color:'#d55298',words:[]}
 });
 const maxCustom=50;
 const maxLength=100;
 const color=value=>typeof value==='string'&&/^#[a-f0-9]{6}$/i.test(value);
 const plainObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
 const defaultColors=Object.fromEntries(Object.entries(categories).map(([id,value])=>[id,value.color]));
 function resolve(settings){
  return {
   enabled:settings?.enabled===true,
   colors:{...defaultColors,...settings?.colors},
   custom:(settings?.custom||[]).map(entry=>({...entry}))
  };
 }
 function validate(settings){
  if(settings===undefined)return;
  if(!plainObject(settings)||typeof settings.enabled!=='boolean'||!plainObject(settings.colors)||
     Object.keys(settings.colors).length!==Object.keys(categories).length||
     Object.keys(categories).some(id=>!Object.hasOwn(settings.colors,id)||!color(settings.colors[id]))||
     !Array.isArray(settings.custom)||settings.custom.length>maxCustom)throw Error('Invalid keyword highlighting settings.');
  const keywords=new Set();
  for(const entry of settings.custom){
   if(!plainObject(entry)||typeof entry.keyword!=='string'||!entry.keyword||entry.keyword!==entry.keyword.trim()||
      entry.keyword.length>maxLength||/[\x00-\x1f\x7f]/.test(entry.keyword)||!color(entry.color)){
    throw Error('Enter a keyword or phrase and choose a color for each custom rule.');
   }
   const key=entry.keyword.toLowerCase();
   if(keywords.has(key))throw Error('Each custom keyword must be unique.');
   keywords.add(key);
  }
 }
 const escapeRegex=word=>word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const wordChars='\\p{L}\\p{M}\\p{N}_';
 const octet='(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])';
 const ipv4=`(?:${octet}\\.){3}${octet}`;
 const ipv4Whole=new RegExp(`^${ipv4}$`);
 const colonMac=/^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/i;
 function isIPv6(address){
  if(address.includes('.')){
   const last=address.lastIndexOf(':');
   if(!ipv4Whole.test(address.slice(last+1)))return false;
   address=address.slice(0,last+1)+'0:0';
  }
  const halves=address.split('::');
  if(halves.length>2)return false;
  const groups=halves.flatMap(half=>half?half.split(':'):[]);
  if(groups.some(group=>! /^[a-f0-9]{1,4}$/i.test(group)))return false;
  return halves.length===2?groups.length<8:groups.length===8;
 }
 function createMatcher(settings){
  const words=new Map();
  for(const [id,category] of Object.entries(categories)){
   for(const keyword of category.words)words.set(keyword,settings.colors[id]);
  }
  for(const entry of settings.custom)words.set(entry.keyword.toLowerCase(),entry.color);
  const literals=[...words.keys()].sort((a,b)=>b.length-a.length).map(escapeRegex);
  const keywords=new RegExp(`(?<![${wordChars}])(?:${literals.join('|')})(?![${wordChars}])`,'giu');
  const addresses=new RegExp(`(?<![${wordChars}.])(?:(?:[0-9a-f]{2}-){5}[0-9a-f]{2}(?!-[a-f0-9])|${ipv4}(?![.][0-9])|([a-f0-9]{0,4}:[a-f0-9:.]{1,48})(?!:))(?![${wordChars}])`,'giu');
  return text=>{
   const spans=[];
   for(const match of text.matchAll(keywords)){
    const c=words.get(match[0].toLowerCase());
    if(c)spans.push({start:match.index,end:match.index+match[0].length,color:c});
   }
   let wordIndex=0;
   const addressSpans=[];
   for(const match of text.matchAll(addresses)){
    const address=match[1]?.replace(/\.+$/,'')||match[0];
    if(match[1]&&!colonMac.test(address)&&!isIPv6(address))continue;
    const start=match.index;
    const end=start+address.length;
    while(wordIndex<spans.length&&spans[wordIndex].end<=start)wordIndex++;
    if(spans[wordIndex]?.start<end)continue;
    addressSpans.push({start,end,color:settings.colors.address});
   }
   return spans.concat(addressSpans).sort((a,b)=>a.start-b.start);
  };
 }
 function decorate(term,settings){
  const match=createMatcher(settings);
  const rows=new Map();
  let frame=null;
  function clear(){
   for(const entry of rows.values())entry.marker?.dispose();
   rows.clear();
  }
  function refresh(){
   frame=null;
   const buffer=term.buffer.active;
   if(buffer.type!=='normal'){clear();return;}
   const first=buffer.viewportY;
   const last=Math.min(first+term.rows,buffer.length);
   for(const [index,entry] of rows){
    if(index>=first&&index<last&&(!entry.marker||entry.marker.line===index))continue;
    entry.marker?.dispose();
    rows.delete(index);
   }
   const cursor=buffer.baseY+buffer.cursorY;
   const textByIndex=new Map();
   function rowText(index){
    if(!textByIndex.has(index)){
     const line=buffer.getLine(index);
     const trim=!buffer.getLine(index+1)?.isWrapped;
     textByIndex.set(index,line?.translateToString(trim)||'');
    }
    return textByIndex.get(index);
   }
   for(let index=first;index<last;index++){
    const line=buffer.getLine(index);
    if(!line)continue;
    const text=rowText(index);
    let prefix='',suffix='';
    for(let i=index;i>0&&buffer.getLine(i)?.isWrapped&&prefix.length<=maxLength;i--){
     prefix=(rowText(i-1)+prefix).slice(-maxLength-1);
    }
    for(let i=index+1;buffer.getLine(i)?.isWrapped&&suffix.length<=maxLength;i++){
     suffix=(suffix+rowText(i)).slice(0,maxLength+1);
    }
    const previous=rows.get(index);
    if(previous?.text===text&&previous.prefix===prefix&&previous.suffix===suffix)continue;
    previous?.marker?.dispose();
    const entry={text,prefix,suffix,marker:null};
    rows.set(index,entry);
    const spans=match(prefix+text+suffix)
     .filter(span=>span.end>prefix.length&&span.start<prefix.length+text.length)
     .map(span=>({...span,start:Math.max(0,span.start-prefix.length),end:Math.min(text.length,span.end-prefix.length)}));
    if(!spans.length)continue;
    const marker=term.registerMarker(index-cursor);
    if(!marker)continue;
    entry.marker=marker;
    let column=0;
    let offset=0;
    for(const span of spans){
     while(offset<span.start&&column<term.cols){
      const cell=line.getCell(column);
      offset+=(cell?.getChars()||' ').length;
      column+=cell?.getWidth()||1;
     }
     const startColumn=column;
     while(offset<span.end&&column<term.cols){
      const cell=line.getCell(column);
      offset+=(cell?.getChars()||' ').length;
      column+=cell?.getWidth()||1;
     }
     if(column>startColumn)term.registerDecoration({marker,x:startColumn,width:column-startColumn,foregroundColor:span.color});
    }
   }
  }
  function schedule(){
   if(frame===null)frame=requestAnimationFrame(refresh);
  }
  const events=[term.onRender(schedule),term.onScroll(schedule),term.onWriteParsed(schedule),term.onResize(()=>{
   clear();
   schedule();
  }),term.buffer.onBufferChange(()=>{
   clear();
   schedule();
  })];
  schedule();
  return {dispose(){
   for(const event of events)event.dispose();
   if(frame!==null)cancelAnimationFrame(frame);
   clear();
  }};
 }
 return {categories,maxCustom,maxLength,resolve,validate,createMatcher,decorate};
});
