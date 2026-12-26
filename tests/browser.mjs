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
const ext = resolve(process.env.SHENGYI_EXTENSION_DIR || 'extension');
if (ext.includes(',')) throw new Error('Choose a single extension directory without commas');
const manifest = JSON.parse(readFileSync(resolve(ext,'manifest.json'),'utf8'));
assert.equal(manifest.manifest_version,3,'Expected a Manifest V3 extension directory');
assert.equal(manifest.background?.service_worker,'worker.js','Unexpected extension package');
const browser = process.env.CHROME_FOR_TESTING || work+'/chrome-linux64/chrome';
const probe = !process.argv[2];
const token = probe ? '' : readFileSync(process.argv[2],'utf8').trim();
if (!probe && !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Expected a single pairing code in the file');
const mock = !!process.argv[3];
if (mock && (!/^ws:\/\/127\.0\.0\.1:\d+\/v1\/live$/.test(process.argv[3]) || !process.argv[2].includes('/mock-'))) {
    throw new Error('A mock run needs a temporary pairing file and loopback endpoint');
}
const movie = readFileSync(work+'/v11-mixed.webm');
const fixtureInfo = JSON.parse(readFileSync(work+'/v11-mixed.json', 'utf8'));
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
    <style>body{background:#081427;color:white;font:16px sans-serif;display:grid;min-height:100vh;margin:0;place-content:center;}
    main{width:min(82vw,140vh);} video{width:100%;border-radius:14px} h2{font-weight:400;margin:0 0 14px;color:#b3d9ff}</style>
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
    const prefix = 'v11-' + (mock?'mock-':'') + (browser.includes('msedge') ? 'edge-' : 'chrome-');
    writeFileSync(work+'/'+prefix+name+'.png',Buffer.from(data,'base64'));
}
function key(k) {execFileSync('python3',['tests/browser-key.py',k]);}
// Resolve only this fixture's closed caption root from the isolated browser.
// A MutationObserver catches transient states that periodic snapshots might miss.
async function watchCaptions(page) {
    const {root} = await send('DOM.getDocument',{depth:-1,pierce:true},page);
    function find(n) {
        if(n.attributes?.includes('nas-subtitles-overlay')) return n.shadowRoots?.[0];
        for (const child of n.children || []) {
            const result = find(child);
            if (result) return result;
        }
    }
    const shadow = find(root);
    assert(shadow,'No active subtitle overlay');
    const {object} = await send('DOM.resolveNode',{backendNodeId:shadow.backendNodeId},page);
    const result = await send('Runtime.callFunctionOn',{
        objectId:object.objectId,
        functionDeclaration:`function() {
            const box = this.querySelector('.box');
            const media = document.querySelector('video');
            const lines = [];
            const read = selector => {
                const el = this.querySelector(selector);
                return el && !el.hidden && el.getClientRects().length ? el.textContent.trim() : '';
            };
            function snapshot() {
                if (!box.getClientRects().length || box.classList.contains('hint')) return null;
                const zh=read('.zh'),en=read('.en'),previous=read('.previous');
                if (!zh && !en && !previous) return null;
                return {zh,en,previous,final:box.dataset.final};
            }
            let last = '';
            function record(){
                const line=snapshot(),sig=JSON.stringify(line);
                if(last!==sig) lines.push({time:media.currentTime, wall:performance.now(), line});
                last=sig;
            }
            const observer=new MutationObserver(record);
            observer.observe(this,{attributes:true,characterData:true,childList:true,subtree:true});
            observer.observe(this.host,{attributes:true});
            record();
            return {lines,snapshot};
        }`
    },page);
    assert(!result.exceptionDetails && result.result.objectId,'Cannot watch overlay');
    const objectId = result.result.objectId;
    return async function read() {
        const {result,exceptionDetails} = await send('Runtime.callFunctionOn',{
            objectId, returnByValue:true,
            functionDeclaration:'function(){return {line:this.snapshot(),events:this.lines.splice(0),time:document.querySelector("video").currentTime}}'
        },page);
        assert(!exceptionDetails,'Failed to read caption events');
        return result.value;
    };
}
async function selected(popup,key,value) {
    const selector='[data-'+key+'="'+value+'"][aria-pressed="true"]';
    return evaluate(popup,'!!document.querySelector('+JSON.stringify(selector)+')');
}
async function controls() {
    key('Alt_L+Shift_L+y');
    const popup=await session(t=>t.url.endsWith('/popup.html'),'in-session toolbar');
    await until(()=>evaluate(popup,'!!document.querySelector("#home:not([hidden])")'),'controls loaded');
    await wait(120);
    return popup;
}
async function switchPace(popup,pace,id) {
    await click(popup,'[data-pace="'+pace+'"]');
    await until(()=>selected(popup,'pace',pace),'selected '+pace);
    await until(async()=>await evaluate(worker,'chrome.storage.local.get("pace").then(x=>x.pace)')===pace,'saved pace');
    const running=await evaluate(worker,'chrome.storage.session.get("session").then(x=>x.session)');
    assert.equal(running?.id,id,'Changing display pace interrupted the session');
    assert.equal(running?.status,'live');
}
let page,worker;
async function test() {
    console.log((await send('Browser.getVersion')).product);
    page=await session(t=>t.type==='page'&&t.url===origin,'fixture');
    worker=await session(t=>t.type==='service_worker'&&t.url.endsWith('/worker.js'),'MV3 worker');
    await until(()=>evaluate(worker,'typeof chrome!=="undefined" && !!chrome.commands'),'ready extension APIs');
    const version=await evaluate(worker,'chrome.runtime.getManifest().version');
    assert.equal(version,manifest.version,'Loaded extension version differs from the selected directory');
    console.log('Extension version:',version);
    console.log('Registered shortcuts:',await evaluate(worker,'chrome.commands.getAll().then(x=>x.map(m=>m.shortcut))'));
    await until(()=>evaluate(page,'document.querySelector("video")?.readyState>=2'),'video data');
    await send('Page.bringToFront',{},page);
    await wait(800);key('Alt_L+Shift_L+y');
    const popup=await session(t=>t.url.endsWith('/popup.html'),'action popup');
    await until(()=>evaluate(popup,'!!document.querySelector("#token")'),'pairing input');
    await wait(300);await screenshot(popup,'popup-before');
    if(probe) return;
    await evaluate(popup,`(()=>{const t=document.querySelector('#token'); t.value=${JSON.stringify(token)}; t.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
    if (mock){
        await evaluate(popup,`document.querySelector('#url').value=${JSON.stringify(process.argv[3])}`);
    }
    await click(popup,'#save');
    await until(()=>evaluate(worker,'chrome.storage.local.get("token").then(x=>x.token?.length===43)'),'saved configuration');
    await wait(350);assert(await evaluate(popup,'!document.getElementById("token").value'));
    if (mock) assert.equal(await evaluate(worker,'chrome.storage.local.get("url").then(x=>x.url)'),process.argv[3]);
    assert(await selected(popup,'pace','sentence'),'Default should withhold drafts');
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
    const read=await watchCaptions(page);
    assert(await evaluate(offscreen,'current.transport.supportsPace'),'Server must support pace updates');
    await evaluate(page,'fixture.play()');
    const sentenceEvents=[];
    let long, retained, fullscreen=false;
    await until(async()=>{
        const {line, events, time}=await read();
        for (const event of events) {
            if (!event.line) continue;
            assert.equal(event.line.final,'true','Draft leaked in sentence mode');
            if (sentenceEvents.at(-1)?.line.zh===event.line.zh) continue;
            sentenceEvents.push(event);
            const {en,zh,previous}=event.line;
            assert(zh && en,'Expected both languages');
            console.log(event.time.toFixed(2)+'s sentence',zh,'/',en,previous?'previous: '+previous:'');
            if (!long && en.length>=55) long=event;
            else if(long && !retained && previous===long.line.zh && zh!==previous) {
                retained=event;
                await screenshot(page,'retained');
            }
        }
        if(!fullscreen && sentenceEvents.length>=2 && line?.en){
            await screenshot(page,'window');
            await evaluate(page,'fixture.requestFullscreen()');
            await until(()=>evaluate(page,'document.fullscreenElement===fixture'),'native fullscreen');
            await wait(350);
            await screenshot(page,'fullscreen');
            fullscreen=true;
        }
        if (retained && time-retained.time>.70) {
            assert.equal(line?.previous,long.line.zh,'Long sentence vanished as the next one appeared');
            console.log('Long sentence visible for at least', (time-long.time).toFixed(2),
                        's, including', (time-retained.time).toFixed(2),'s with the following sentence');
            return true;
        }
        if(time>fixtureInfo.speech[6].start+1.5) throw new Error('No long/short pair with readable previous line');
        if(!line && (await state()).lastError) throw new Error('NAS session ended unexpectedly');
        return false;
    },'sentence-mode translation',25000);
    assert(fullscreen && sentenceEvents.length>=3,'Insufficient bilingual final sentences');
    await evaluate(page,'fixture.pause()');
    await evaluate(page,'document.exitFullscreen()');
    await wait(400);
    const panel=await controls();
    await click(panel,'[data-mode="zh"]');
    await until(async()=>{const {line}=await read();return line?.zh && !line.en;},'Chinese only with optional previous sentence');
    await click(panel,'[data-mode="both"]');
    await until(async()=>{const {line}=await read();return line?.zh && line.en;},'bilingual restored');
    await switchPace(panel,'live',ready.session.id);
    await screenshot(panel,'controls-live');
    await send('Page.bringToFront',{},page);
    // Seek to the next long utterance. Clearing must not discard the chosen pace.
    const start=fixtureInfo.speech[6].start-.15;
    await evaluate(page,'fixture.currentTime='+start);
    await wait(350);
    assert.equal((await read()).line,null,'Seek should remove current and previous subtitles');
    await evaluate(page,'fixture.play()');
    let draft,final;
    await until(async()=>{
        const {events,time}=await read();
        for (const event of events) {
            if (!event.line) continue;
            const {zh,en}=event.line;
            if(event.line.final==='false'){
                if (!draft) {
                    draft=event;
                    await screenshot(page,'draft');
                }
                console.log(event.time.toFixed(2)+'s draft',zh,'/',en);
            } else if(draft && event.line.final==='true'){
                final=event;
                console.log(event.time.toFixed(2)+'s revised',zh,'/',en);
                return true;
            }
        }
        if(time<start-.5 || time>fixtureInfo.speech[7].start+1) throw new Error('No draft replaced by a final caption');
        return false;
    },'live draft then final',11000);
    assert(draft && final && final.time>draft.time,'Expected draft and final in order');
    await evaluate(page,'fixture.pause()');
    if(mock) {
        await evaluate(page,'fixture.currentTime='+start);
        await until(async()=>!(await read()).line,'no stale text before replay');
        await evaluate(page,'fixture.play()');
    }
    const restored=await controls();
    assert(await selected(restored,'pace','live'),'Live preference did not persist');
    if(mock) await until(async()=> (await read()).line?.final==='false','new draft during replay');
    await switchPace(restored,'sentence',ready.session.id);
    await send('Page.bringToFront',{},page);
    if(mock) {
        await until(async()=> (await read()).line===null,'in-progress draft disappears on switch',800);
        await until(async()=>{
            const {events,line}=await read();
            assert(events.every(e=>!e.line || e.line.final==='true'),'Draft reappeared after switching back');
            return line?.final==='true' && line.en.length>=55;
        },'final sentence still includes speech before the switch',7500);
        await evaluate(page,'fixture.pause()');
    }
    console.log('Switched pace without reconnecting, verified live drafts and restored sentence mode');
    key('Alt_L+Shift_L+u');
    await until(async()=>!(await state()).session,'stop shortcut');
    assert(!(await targets()).some(t=>t.url.endsWith('/offscreen.html')),'Capture document leaked');
    const stopped=await state();assert(!stopped.lastError,stopped.lastError);
    console.log('Stopped and released the tab.');
    if(mock){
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
