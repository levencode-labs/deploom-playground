'use strict';

const assert = require('node:assert/strict');
const {execFile, execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {createServer} = require('node:http');
const {cpus, release, totalmem} = require('node:os');
const {resolve, sep, extname} = require('node:path');
const {promisify} = require('node:util');
const {gunzipSync} = require('node:zlib');
const playwright = process.env.PLAYWRIGHT_MODULE || 'playwright';
const {chromium} = require(playwright);
const playwrightVersion = require(playwright + '/package.json').version;

const base = '4d32fb11f6bda617a826729cd6cc97a9a3359543';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const docs = resolve(__dirname, '../docs');
const source = execFileSync('git', ['show', base + ':docs/hosted-audit.js'], {cwd:docs});
const candidate = readFileSync(resolve(docs, 'hosted-audit.js'));
const baselineUi = execFileSync('git', ['show', base + ':docs/tree-advisories.js'], {cwd:docs});
const archive = readFileSync(process.argv[2]);
const repeats = Number(process.argv[3] || '5');
const unpacked = gunzipSync(archive);
const provenance = JSON.parse(unpacked);
const sizes = {archiveBytes:archive.length, unpackedBytes:unpacked.length};
const clockAt = process.env.N03_CLOCK_AT || null;
const clockMs = clockAt ? Date.parse(clockAt) : Date.now();
function offsetWallClock(epoch) {
  const realNow=Date.now;
  const offset=epoch-realNow();
  Date.now=()=>realNow()+offset;
}
const fixtures = {
  fresh: archive,
  stale:readFileSync(resolve(docs, 'audit-data/osv-npm-v1.json.gz')),
};
const manifest = {name:'bench',dependencies:{lodash:'4.17.20','nth-check':'2.1.1','fixture-unlisted':'1.0.0'}};
const packages = {'':manifest};
for(const [name,version] of Object.entries(manifest.dependencies)) {
  packages['node_modules/'+name] = {version,resolved:'https://registry.npmjs.org/'+name+'/-/'+name+'-'+version+'.tgz'};
}
packages['node_modules/fixture-unlisted'].dependencies = {lodash:'4.17.20'};
packages['node_modules/fixture-unlisted/node_modules/lodash'] = {version:'4.17.20',resolved:'https://private.invalid/lodash/-/lodash-4.17.20.tgz'};
const lock = {name:manifest.name,lockfileVersion:3,packages};
const mime = {'.html':'text/html','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml'};
const run = promisify(execFile);
const stats = values => {
  const sorted = [...values].sort((a,b)=>a-b);
  return {n:sorted.length,p50:sorted[Math.ceil(sorted.length*.5)-1],p95:sorted[Math.ceil(sorted.length*.95)-1],max:sorted.at(-1)};
};

async function peakRss(browser) {
  if(process.platform!=='win32') return {unavailable:'Windows process metrics are required'};
  const session=await browser.newBrowserCDPSession();
  const {processInfo}=await session.send('SystemInfo.getProcessInfo');
  await session.detach();
  const pids=processInfo.map(({id})=>Number(id));
  assert.ok(pids.length && pids.every(Number.isInteger));
  const command = '@('+pids.join(',')+') | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue } | Select-Object Id,WorkingSet64,PeakWorkingSet64 | ConvertTo-Json -Compress';
  try {
    const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{timeout:5000});
    const found=[JSON.parse(stdout)].flat();
    const byId=new Map(found.map(p=>[p.Id,p]));
    const processes=processInfo.map(({id,type})=>({id,type,rss:byId.get(id)?.WorkingSet64,peakRss:byId.get(id)?.PeakWorkingSet64}));
    const renderers=processes.filter(p=>p.type==='renderer');
    return {processes,maxRendererPeakRss:renderers.length && renderers.every(p=>p.peakRss)
      ? Math.max(...renderers.map(p=>p.peakRss)) : null,
      sumOfProcessPeaks:processes.every(p=>p.peakRss) ? processes.reduce((sum,p)=>sum+p.peakRss,0) : null};
  } catch(error) {
    return {unavailable:error.message};
  }
}

function installObservers() {
  window.measure={longTasks:[],inputs:[],workers:0,workerErrors:[],painted:[]};
  const createWorker=window.Worker;
  window.Worker=class extends createWorker {
    constructor(...args) {
      super(...args);
      window.measure.workers++;
      this.addEventListener('error',event=>window.measure.workerErrors.push(event.message || 'worker error'));
    }
  };
  const observer=new PerformanceObserver(list=>{
    for(const entry of list.getEntries()) window.measure.longTasks.push({start:entry.startTime,duration:entry.duration});
  });
  observer.observe({entryTypes:['longtask']});
  document.addEventListener('click', event=>{
    if(event.isTrusted && event.target.closest('#map-fit')) {
      window.measure.inputs.push({delivery:performance.now()-event.timeStamp, start:event.timeStamp});
    }
  },true);
  document.addEventListener('DOMContentLoaded',()=>{
    new MutationObserver(()=>{
      const section=document.querySelector('#map-advisories');
      if(section?.querySelector('small')) {
        const text=document.querySelector('#network-info > strong').textContent;
        requestAnimationFrame(()=>requestAnimationFrame(()=>window.measure.painted.push({text,time:performance.now()})));
      }
    }).observe(document.querySelector('#network-info'),{childList:true,subtree:true});
  },{once:true});
}

function dispatchClick(session, point) {
  const timestamp=Date.now()/1000;
  return Promise.all(['mousePressed','mouseReleased'].map(type=>session.send('Input.dispatchMouseEvent',{
    type,x:point.x,y:point.y,timestamp,button:'left',clickCount:1,
  })));
}

async function sample(origin, scenario, variant) {
  const browser=await chromium.launch({executablePath:process.env.PLAYGROUND_CHROME,headless:true,
    args:['--disable-background-networking','--disable-renderer-backgrounding']});
  const context=await browser.newContext({viewport:{width:1280,height:860}});
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  const errors=[],external=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',req=>{if(!req.url().startsWith(origin+'/'))external.push(req.url());});
  await context.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
  const session=await context.newCDPSession(page);
  await page.addInitScript(installObservers);
  if(clockAt)await page.addInitScript(offsetWallClock,clockMs);
  try {
    await page.goto(origin+'/'+variant+'/tree.html?lang=en');
    const file=(name,value)=>({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});
    await page.locator('#shared-manifest').setInputFiles(file('package.json',manifest));
    await page.locator('#shared-lock').setInputFiles(file('package-lock.json',lock));
    const node=(name,privateCopy=false)=>page.locator('#network-map').getByRole('button',{
      name:new RegExp('^'+name+' · .* · '+(privateCopy?'node_modules/fixture-unlisted/':'')+'node_modules/'+name+'(?: · (?:Critical|High|Moderate))?$')
    });
    const lodash=node('lodash');
    const fit=page.locator('#map-fit');
    await lodash.focus();
    await lodash.press('Enter');
    await fit.scrollIntoViewIfNeeded();
    const box=await fit.boundingBox();
    const point={x:box.x+box.width/2,y:box.y+box.height/2};
    assert.equal(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.id,point),'map-fit');
    await scenario.requested;
    const start=await page.evaluate(()=>performance.now());
    scenario.release();
    const issued=[];
    const beat=setInterval(()=>issued.push(dispatchClick(session,point)),25);
    let cold;
    try {
      const painted=await page.waitForFunction(s=>window.measure.painted.find(entry=>entry.time>=s),start,{timeout:20000});
      cold=(await painted.jsonValue()).time-start;
    } finally {
      clearInterval(beat);
      await Promise.all(issued);
    }
    const metric=await page.evaluate(({start,cold})=>{
      const {longTasks,inputs,workers,workerErrors}=window.measure;
      const within=time=>time>=start && time<=start+cold;
      return {longTasks:longTasks.filter(task=>within(task.start)),inputs:inputs.filter(input=>within(input.start)),workers,workerErrors};
    },{start,cold});
    const result=async()=>page.locator('#map-advisories').evaluate(section=>({text:section.innerText,
      links:[...section.querySelectorAll('a')].map(a=>[a.textContent,a.href])}));
    const finding=await result();
    const memory=await peakRss(browser);
    const warm=[];
    const requestsBeforeWarm=scenario.requests;
    for(const [name,privateCopy] of [['nth-check',false],['fixture-unlisted',false],['lodash',true],['lodash',false]]) {
      const target=node(name,privateCopy);
      await target.focus();
      const began=await page.evaluate(()=>performance.now());
      await target.press('Enter');
      const painted=await page.waitForFunction(({name,began})=>window.measure.painted.find(entry=>entry.time>=began &&
        entry.text.startsWith(name+' · ')),{name,began});
      warm.push({name,privateCopy,ms:(await painted.jsonValue()).time-began,verdict:await result()});
    }
    return {variant,kind:scenario.kind,coldMs:cold,warm,requests:scenario.requests,warmRequests:scenario.requests-requestsBeforeWarm,
      ...metric,peakRss:memory,finding,errors,external};
  } finally {
    await browser.close();
  }
}

async function main() {
  assert.ok(Number.isSafeInteger(repeats)&&repeats>0);
  assert.notDeepEqual(candidate,source);
  assert.ok(clockMs >= provenance.published*1000 && clockMs < provenance.expires*1000,
    'Pass a fresh public snapshot or set N03_CLOCK_AT to a date when it was fresh');
  let scenario;
  const server=createServer((req,res)=>{
    const [,variant,...parts]=new URL(req.url,'http://127.0.0.1').pathname.split('/');
    const file=parts.join('/');
    if(file==='audit-data/osv-npm-v1.json') {
      scenario.requests++;
      res.writeHead(404).end();
      return;
    }
    if(file==='audit-data/osv-npm-v1.json.gz') {
      scenario.requests++;
      scenario.notify();
      const data=fixtures[scenario.kind];
      scenario.gate.then(()=>res.writeHead(206,{'Content-Type':'application/gzip','Cache-Control':'no-store',
        'Content-Range':'bytes 0-'+(data.length-1)+'/'+data.length,'Content-Length':data.length}).end(data));
      return;
    }
    if(file==='hosted-audit.js') {
      res.writeHead(200,{'Content-Type':'application/javascript'});
      if(clockAt && req.headers['sec-fetch-dest']==='worker'){
        res.write("'use strict'; ("+offsetWallClock.toString()+")("+clockMs+");\n");
      }
      res.end(variant==='baseline'?source:candidate);
      return;
    }
    if(variant==='baseline' && file==='tree-advisories.js') {
      res.writeHead(200,{'Content-Type':'application/javascript'}).end(baselineUi);
      return;
    }
    const path=resolve(docs,file);
    if(!path.startsWith(docs+sep)){res.writeHead(404).end();return;}
    try {res.writeHead(200,{'Content-Type':mime[extname(path)]||'application/octet-stream'}).end(readFileSync(path));}
    catch {res.writeHead(404).end();}
  });
  await new Promise((done,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',done);});
  const origin='http://127.0.0.1:'+server.address().port;
  const version=await chromium.launch({executablePath:process.env.PLAYGROUND_CHROME,headless:true});
  const chromiumVersion=version.version();
  await version.close();
  const runs=[];
  try {
    for(const kind of ['fresh','stale']) {
      for(let i=0;i<(kind==='fresh'?repeats:1);i++) {
        for(const variant of i%2?['candidate','baseline']:['baseline','candidate']) {
          scenario={kind,requests:0};
          scenario.requested=new Promise(resolve=>{scenario.notify=resolve;});
          scenario.gate=new Promise(resolve=>{scenario.release=resolve;});
          const result=await sample(origin,scenario,variant);
          runs.push(result);
          console.error(JSON.stringify({kind,variant,i,coldMs:result.coldMs,inputs:stats(result.inputs.map(i=>i.delivery)),
            maxTask:Math.max(0,...result.longTasks.map(task=>task.duration)),
            peakRss:result.peakRss.maxRendererPeakRss,workers:result.workers,errors:result.errors}));
        }
      }
    }
    for(const kind of ['fresh','stale']) {
      const group=runs.filter(run=>run.kind===kind);
      const canonical=(({finding,warm})=>({finding,warm:warm.map(({name,privateCopy,verdict})=>({name,privateCopy,verdict}))}));
      assert.match(group[0].finding.text,/GHSA-35jh-r3h4-6jhm/);
      assert.match(group[0].warm.find(item=>item.privateCopy).verdict.text,/public origin is unconfirmed/);
      if(kind==='fresh')assert.match(group[0].warm[0].verdict.text,/No advisories/);
      else {
        assert.match(group[0].finding.text,/expired/);
        assert.match(group[0].warm[0].verdict.text,/expired/);
      }
      for(const result of group) {
        assert.deepEqual(canonical(result),canonical(group[0]));
        assert.deepEqual(result.errors,[]);
        assert.deepEqual(result.workerErrors,[]);
        assert.deepEqual(result.external,[]);
        assert.equal(result.workers>0,result.variant==='candidate');
        if(kind==='fresh')assert.equal(result.warmRequests,0);
      }
    }
  } finally {
    const metadata={base,baselineSha256:digest(source),candidateSha256:digest(candidate),node:process.version,
      chromium:chromiumVersion,playwright:playwrightVersion,os:release(),arch:process.arch,cpu:cpus()[0]?.model,cpus:cpus().length,ram:totalmem(),
      clockAt,fresh:{...sizes,sha256:digest(archive),rows:provenance.rows,packages:Object.keys(provenance.packages).length,
        published:new Date(provenance.published*1000).toISOString(),expires:new Date(provenance.expires*1000).toISOString()},
      stale:{archiveBytes:fixtures.stale.length,sha256:digest(fixtures.stale)}};
    console.log(JSON.stringify({metadata,runs},null,2));
    server.close();
    server.closeAllConnections();
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
