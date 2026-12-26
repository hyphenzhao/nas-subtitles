// Calls the browser's own UI in a disposable profile, via a private CDP pipe.
// First run: python3 tests/browser-fixture.py
// Then: tests/browser-run.sh /path/to/pairing-code.txt
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {readFileSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
const work = resolve('.browser-test');
const ext = resolve('extension');
const browser = process.env.CHROME_FOR_TESTING || work+'/chrome-linux64/chrome';
const probe = !process.argv[2];
const token = probe ? '' : readFileSync(process.argv[2],'utf8').trim();
if (!probe && !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Expected a single pairing code in the file');
const movie = readFileSync(work+'/english.webm');
const server = createServer((req,res)=>{
  if (req.url==='/english.webm') {
    const start = Number(req.headers.range?.match(/bytes=(\d+)-/)?.[1]||0);
    const headers={'Content-Type':'video/webm','Accept-Ranges':'bytes','Content-Length':movie.length-start};
    if(req.headers.range) headers['Content-Range']='bytes '+start+'-'+(movie.length-1)+'/'+movie.length;
    res.writeHead(req.headers.range?206:200,headers);
    res.end(movie.subarray(start));
  } else {
    res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
    res.end(`<!doctype html><title>English · Video test</title>
    <style>body{background:#081427;color:white;font:16px sans-serif;display:grid;min-height:98vh;place-content:center;}
    main{width:80vw;} video{width:100%;border-radius:14px} h2{font-weight:400;margin:0 0 14px;color:#b3d9ff}</style>
    <main><h2>English listening test</h2><video id="fixture" preload="auto" src="/english.webm" loop playsinline controls></video></main>`);
  }
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port+'/';
const profile=mkdtempSync(work+'/isolated-profile-');
const chrome = spawn(browser,[
  '--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking',
  '--disable-sync','--disable-component-update','--disable-gpu','--password-store=basic',
  '--disable-extensions-except='+ext,'--load-extension='+ext,'--disable-default-apps',
  '--remote-debugging-pipe','--window-size=1150,820', '--autoplay-policy=no-user-gesture-required',
  '--ozone-platform=x11',origin
],{stdio:['ignore','ignore','pipe','pipe','pipe']});
let errors='';
chrome.stderr.on('data',data=>{errors=(errors+data.toString()).slice(-3000);});
let counter = 0, pending = new Map(), carry = Buffer.alloc(0);

chrome.stdio[4].on('data',chunk=>{
    carry=Buffer.concat([carry,chunk]); let end;
    while ((end=carry.indexOf(0)) !== -1) {
        const msg=JSON.parse(carry.subarray(0,end));carry=carry.subarray(end+1);
        const p=pending.get(msg.id);
        if(p){ pending.delete(msg.id); clearTimeout(p.timer); msg.error?p.reject(new Error(msg.error.message)):p.resolve(msg.result); }
    }
});
function send(method,params={},sessionId) {
    const id=++counter;
    return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Timeout '+method));},12000);
        pending.set(id,{resolve,reject,timer});
        chrome.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0');
    });
}
const targets=async()=>(await send('Target.getTargets')).targetInfos;
async function until(fn,what,ms=8000) {
    const start=Date.now();
    while (Date.now()-start < ms) {const r=await fn();if(r)return r;await wait(125);}
    throw new Error('Timeout: '+what);
}
async function session(filter,what,ms) {
    const t=await until(async()=> (await targets()).find(filter),what,ms);
    return (await send('Target.attachToTarget',{targetId:t.targetId,flatten:true})).sessionId;
}
async function evaluate(s,expression) {
    const e=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true},s);
    if(e.exceptionDetails) throw new Error(e.exceptionDetails.exception?.description || e.exceptionDetails.text);
    return e.result.value;
}
async function click(s,selector) {
    const {x,y}=await evaluate(s,`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    assert(x>0 && y>0,'Button is not visible: '+selector);
    for(const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1},s);
}
async function screenshot(s,name) {
    const {data}=await send('Page.captureScreenshot',{format:'png'},s);
    const prefix = (process.argv[3]?'mock-':'') + (browser.includes('msedge') ? 'edge-' : '');
    writeFileSync(work+'/'+prefix+name+'.png',Buffer.from(data,'base64'));
}
function key(k) {execFileSync('python3',['tests/browser-key.py',k]);}
async function captions(page) {
    const {root}=await send('DOM.getDocument',{depth:-1,pierce:true},page);
    function collect(n,inside=false){
        inside ||= n.attributes?.includes('nas-subtitles-overlay');
        if(inside && n.attributes?.some((k,i)=>i%2===0 && k==='hidden')) return [];
        return (inside && n.nodeType===3 ? [n.nodeValue] : []).concat(
            [...n.children||[],...n.shadowRoots||[]].flatMap(c=>c.nodeName==='STYLE'?[]:collect(c,inside)));
    }
    return collect(root).filter(Boolean);
}
let page,worker;
async function test() {
    console.log((await send('Browser.getVersion')).product);
    page=await session(t=>t.type==='page'&&t.url===origin,'fixture');
    worker=await session(t=>t.type==='service_worker'&&t.url.endsWith('/worker.js'),'MV3 worker');
    await until(()=>evaluate(worker,'typeof chrome!=="undefined" && !!chrome.commands'),'ready extension APIs');
    console.log('Registered shortcuts:',await evaluate(worker,'chrome.commands.getAll().then(x=>x.map(m=>m.shortcut))'));
    await until(()=>evaluate(page,'document.querySelector("video")?.readyState>=2'),'video data');
    await send('Page.bringToFront',{},page);
    await wait(800);key('Alt_L+Shift_L+y');
    const popup=await session(t=>t.url.endsWith('/popup.html'),'action popup');
    await until(()=>evaluate(popup,'!!document.querySelector("#token")'),'pairing input');
    await wait(300);await screenshot(popup,'popup-before');
    if(probe) return;
    await evaluate(popup,`(()=>{const t=document.querySelector('#token'); t.value=${JSON.stringify(token)}; t.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
    if (process.argv[3] && /^ws:\/\/127\.0\.0\.1:\d+\/v1\/live$/.test(process.argv[3]) && process.argv[2].includes('mock-')){
        await evaluate(popup,`document.querySelector('#url').value=${JSON.stringify(process.argv[3])}`);
    }
    await click(popup,'#save');
    await until(()=>evaluate(worker,'chrome.storage.local.get("token").then(x=>x.token?.length===43)'),'saved configuration');
    await wait(350);assert(await evaluate(popup,'!document.getElementById("token").value'));
    await screenshot(popup,'popup-after');
    const launched=Date.now();
    await click(popup,'#toggle');
    const state=()=>evaluate(worker,'chrome.storage.session.get(["session","lastError"])');
    const ready=await until(async()=>{
        const x=await state();
        if(x.lastError) throw new Error('Start failed: '+x.lastError);
        return x.session?.status==='live'&&x;
    },'connected NAS',55000);
    console.log('Translation status:',ready.session.status,'ready in',((Date.now()-launched)/1000).toFixed(1),'s');
    const offscreen=await session(t=>t.url.endsWith('/offscreen.html'),'audio document');

    const sound=await evaluate(offscreen,`({context:current?.context?.state,track:current?.stream?.getAudioTracks()[0]?.readyState})`);
    assert.equal(sound.context,'running');assert.equal(sound.track,'live');
    console.log('Web Audio:',sound);
    await send('Page.bringToFront',{},page);
    // Silence only the test output device, preserving the browser's tab capture.
    await evaluate(offscreen,"current.context.setSinkId({type:'none'})");
    // In an isolated, paused test page disconnect(destination) succeeds only
    // for a real connection. Restore it synchronously before playing audio.
    const proto=await send('Runtime.evaluate',{expression:'MediaStreamAudioSourceNode.prototype'},offscreen);
    const sources=await send('Runtime.queryObjects',{prototypeObjectId:proto.result.objectId},offscreen);
    const link=await send('Runtime.callFunctionOn',{objectId:sources.objects.objectId,returnByValue:true,
        functionDeclaration:`function(){
            const node=this.find(n=>n.mediaStream===current.stream);
            if(!node) return false;
            const output=node.context.destination;
            node.disconnect(output);node.connect(output);return true;
        }`},offscreen);
    assert.equal(link.result.value,true,'Expected an audible path from the captured tab to the destination');
    console.log('Verified direct sound output path');
    await evaluate(page,'fixture.play()');
    await wait(550);
    console.log('Captured audio:', await evaluate(offscreen,'({sent:current?.transport?.out,time:current?.context?.currentTime,rate:current?.context?.sampleRate})'));
    const seen=new Set();const start=Date.now()-550;
    let first=0, fullscreen=false;
    while(Date.now()-start<45000){
        const caption=await captions(page);
        const line=caption.join(' / ');
        if(!line && Date.now()-start>2000){
            const status=await state();
            if(status.lastError) throw new Error('NAS: '+status.lastError);
        }
        if(line&&!seen.has(line)){
            console.log(((Date.now()-start)/1000).toFixed(1)+'s',line.slice(0,240));
            seen.add(line);
            if(/[\u3400-\u9fff]/.test(line)&&/[A-Za-z]{3,}/.test(line)){
                if(!process.argv[3]) await screenshot(page,'live-'+(fullscreen?'full-':'page-')+String(seen.size).padStart(2,'0'));
                if(!first){first=Date.now();await screenshot(page,'subtitles');}
                else if(!fullscreen && Date.now()-first>900){
                    await evaluate(page,'fixture.requestFullscreen()');await wait(450);
                    await screenshot(page,'fullscreen');
                    fullscreen=await evaluate(page,'document.fullscreenElement === fixture');
                }
            }
        }
        if(first && fullscreen && seen.size>=3 && Date.now()-start>(process.argv[3]?11000:14600)) break;
        await wait(200);
    }
    assert(first,'Expected a bilingual subtitle on the video');
    assert(fullscreen,'Expected rendered video fullscreen');
    await evaluate(page,'document.fullscreenElement ? document.exitFullscreen() : undefined');
    await wait(400);await evaluate(page,'fixture.pause()');
    if(process.argv[3]){
        key('Alt_L+Shift_L+y');
        const controls=await session(t=>t.url.endsWith('/popup.html'),'in-session toolbar');
        await until(()=>evaluate(controls,'!!document.querySelector("#home:not([hidden])")'),'controls loaded');
        await click(controls,'[data-mode="zh"]');
        await until(async()=>{const lines=await captions(page);return lines.length===1 && /[\u3400-\u9fff]/.test(lines[0]);},'Chinese only');
        await click(controls,'[data-mode="both"]');
        await until(async()=> (await captions(page)).length===2,'bilingual restored');
        await send('Page.bringToFront',{},page);
        console.log('Changed and restored subtitle language mode');
    }
    await wait(250);await evaluate(page,'fixture.currentTime=1');
    await wait(500);
    assert.deepEqual(await captions(page),[],'Seek should remove stale subtitles');
    key('Alt_L+Shift_L+u');
    await until(async()=>!(await state()).session,'stop shortcut');
    assert(!(await targets()).some(t=>t.url.endsWith('/offscreen.html')),'Capture document leaked');
    const final=await state();assert(!final.lastError,final.lastError);
    console.log('Stopped and released the tab.');
    if(process.argv[3]){
        key('Alt_L+Shift_L+u');
        await until(async()=> (await state()).session?.status==='live','reopen shortcut');
        await send('Page.navigate',{url:origin+'next'},page);
        await until(async()=>!(await state()).session,'navigation cleanup');
        assert(!(await targets()).some(t=>t.url.endsWith('/offscreen.html')),'Navigation left the capture live');
        console.log('Verified stop on navigation');
    }
}
try {await test();console.log(probe?'PROBE PASS':'BROWSER PASS');}
catch(e){
    console.error(String(e).replaceAll(token||'<empty>','[redacted]'));
    if(chrome.exitCode===null){
        console.error('Targets:',(await targets()).map(t=>[t.type,t.url.split('?')[0]]));
        if(page)await screenshot(page,'failure').catch(()=>{});
        if(worker) console.error('Session:',await evaluate(worker,'chrome.storage.session.get(["session","lastError"])').catch(()=>null));
    } else console.error('Chrome exited:',chrome.exitCode,errors.slice(-350));
    process.exitCode=1;
}
finally {
    if(chrome.exitCode===null) {
        const closed=once(chrome,'close');await send('Browser.close').catch(()=>{});
        await Promise.race([closed,wait(1800)]);if(chrome.exitCode===null)chrome.kill();
    }
    server.closeAllConnections();server.close();
    rmSync(profile,{recursive:true,force:true,maxRetries:3});
}
