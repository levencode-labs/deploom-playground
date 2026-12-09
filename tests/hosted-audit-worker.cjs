'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {readFileSync}=require('node:fs');
const {createServer}=require('node:http');
const {join}=require('node:path');
const {gzipSync}=require('node:zlib');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const scripts=['vendor/semver.js','vendor/cvss4.js','severity.js','hosted-audit.js'];
const html='<!doctype html><meta charset="utf-8"><script>window.Lab={t:(_,en)=>en}</script>'+
  scripts.map(name=>'<script src="'+name+'"></script>').join('');
const scriptBytes=new Map(scripts.map(name=>[name,readFileSync(join(__dirname,'../docs',name))]));
const now=Math.floor(Date.now()/1000);
const document={schema:1,source:'OSV',coverage:'npm-ecosystem',ecosystem:'npm',published:now-60,expires:now+3600,
  rows:2,packages:{pkg:[{id:'WORKER-POSITIVE',severity:null,versions:['1.0.0'],ranges:[],
    severityScores:[{type:'CVSS_V3',score:'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'}]}],
    cvss4:[{id:'WORKER-CVSS4',severity:null,versions:['1.0.0'],ranges:[],
      severityScores:[{type:'CVSS_V4',score:'CVSS:4.0/AV:N/AC:L/AT:P/PR:N/UI:N/VC:N/VI:N/VA:L/SC:N/SI:N/SA:N'}]}]}};
const packed=gzipSync(JSON.stringify(document));
const malformed=gzipSync(JSON.stringify({...document,rows:3}));
const extended=gzipSync(JSON.stringify({...document,expires:document.published+7*86400+1}));

test('Chromium worker validates, cancels its stream, and retries without an incomplete index',async t=>{
  const requests=[];
  let markClosed;
  const earlyClose=new Promise(resolve=>{markClosed=resolve;});
  const server=createServer((req,res)=>{
    const [,scenario,...parts]=req.url.split('/');
    const path=parts.join('/');
    if(!path){res.writeHead(200,{'Content-Type':'text/html'}).end(html);return;}
    if(scriptBytes.has(path)) {
      if(scenario==='blocked' && req.headers['sec-fetch-dest']==='worker') {res.writeHead(404).end();return;}
      res.writeHead(200,{'Content-Type':'application/javascript'});
      if(scenario==='scheduler' && path==='hosted-audit.js' && req.headers['sec-fetch-dest']==='worker') {
        res.write("'use strict'; const schedule=self.setTimeout; let resume; "+
          "self.setTimeout=(fn,delay)=>{ self.postMessage({checkpoint:true}); "+
          "if(resume)return schedule(fn,delay); resume=()=>schedule(()=>{fn(); "+
          "schedule(()=>self.postMessage({settled:true}),0);},delay); }; "+
          "self.addEventListener('message',({data})=>{if(data.cancel)resume?.();});\n");
      }
      res.end(scriptBytes.get(path));
      return;
    }
    if(!['audit-data/osv-npm-v1.json','audit-data/osv-npm-v1.json.gz'].includes(path)) {
      res.writeHead(404).end();return;
    }
    requests.push([scenario,path,req.method,req.headers.range]);
    if(!path.endsWith('.gz')){res.writeHead(404).end();return;}
    const bytes=scenario==='invalid'?malformed:scenario==='extended'?extended:packed;
    if(scenario==='raw') {
      res.writeHead(200,{'Content-Type':'application/gzip','Content-Length':bytes.length}).end(bytes);
      return;
    }
    res.writeHead(206,{'Content-Type':'application/gzip','Content-Range':'bytes 0-'+(bytes.length-1)+'/'+bytes.length,
      'Content-Length':bytes.length});
    if(scenario==='aborted' && requests.filter(([key,p])=>key===scenario && p===path).length===1) {
      res.once('close',markClosed);
      res.write(bytes.subarray(0,12));
    } else res.end(bytes);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const origin='http://127.0.0.1:'+server.address().port;

  const browser=await chromium.launch({executablePath:process.env.PLAYGROUND_CHROME,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
    window.transfers=0;
    window.terminations=0;
    window.checkpoints=0;
    window.replies=[];
    window.Worker=class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message',({data})=>{
          if(data.checkpoint)window.checkpoints++;
          if(data.settled)window.settled=true;
          if(data.result?.checked)window.replies.push(data.result.checked.length);
        });
      }
      postMessage(message,...args) {
        super.postMessage(message,...args);
        if(message.body)window.transfers++;
      }
      terminate() {
        window.terminations++;
        super.terminate();
      }
    };
  });

  await page.goto(origin+'/aborted/');
  await page.evaluate(()=>{
    window.stop=new AbortController();
    window.loadResult=LabHostedAudit.load(window.stop.signal).then(()=>null,error=>error.message);
  });
  await page.waitForFunction(()=>window.transfers===1);
  assert.equal(await page.evaluate(()=>{
    window.stop.abort(Error('caller cancelled'));
    return window.loadResult;
  }),'caller cancelled');
  let timeout;
  try {
    await Promise.race([earlyClose,new Promise((_,reject)=>{
      timeout=setTimeout(()=>reject(Error('aborted archive HTTP stream was not stopped')),5000);
    })]);
  } finally {clearTimeout(timeout);}
  assert.equal(await page.evaluate(()=>window.terminations),1);
  assert.equal(requests.length,2);

  const check=()=>page.evaluate(async()=>{
    const index=await LabHostedAudit.load();
    const sameIndex=await LabHostedAudit.load()===index;
    const rows=[['pkg','1.0.0',true],['pkg','2.0.0',true],['pkg','2.0.0',false]]
      .map(([name,version,publicOrigin])=>({name,version,publicOrigin}));
    const findings=new Map();
    const controller=new AbortController();
    const abandoned=[{name:'pkg',version:'1.0.0',publicOrigin:true}];
    const pending=Promise.resolve(LabHostedAudit.check(index,abandoned,new Map(),controller.signal));
    controller.abort();
    const cancelled=await pending.then(()=>false,error=>error.name==='AbortError' && abandoned[0].state===undefined);
    await LabHostedAudit.check(index,rows,findings);
    const {level,score}=findings.get('WORKER-POSITIVE');
    if(level!=='Critical' || score!==9.8)throw Error('The hosted reader lost the standard CVSS score');
    const records4=new Map();
    await LabHostedAudit.check(index,[{name:'cvss4',version:'1.0.0',publicOrigin:true}],records4);
    const result4=records4.get('WORKER-CVSS4');
    if(result4?.level!=='Medium' || result4?.score!==6.3 || result4?.scoreNomenclature!=='CVSS-B' ||
      result4?.scoreVector!=='CVSS:4.0/AV:N/AC:L/AT:P/PR:N/UI:N/VC:N/VI:N/VA:L/SC:N/SI:N/SA:N') {
      throw Error('The hosted reader lost the CVSS 4.0 score or its vector');
    }
    return {fresh:index.fresh,sameIndex,states:rows.map(row=>row.state),ids:[...findings.keys()],cancelled,transfers:window.transfers};
  });
  assert.deepEqual(await check(),{fresh:true,sameIndex:true,states:['found','empty','unknown'],ids:['WORKER-POSITIVE'],cancelled:true,transfers:2});

  await page.goto(origin+'/raw/');
  assert.deepEqual(await check(),{fresh:true,sameIndex:true,states:['found','empty','unknown'],ids:['WORKER-POSITIVE'],cancelled:true,transfers:1});

  await page.goto(origin+'/scheduler/');
  await page.evaluate(async()=>{
    window.index=await LabHostedAudit.load();
    window.stop=new AbortController();
    const rows=Array.from({length:30000},()=>({name:'pkg',version:'1.0.0',publicOrigin:true}));
    window.longCheck=LabHostedAudit.check(window.index,rows,new Map(),window.stop.signal)
      .then(()=>false,error=>error.name==='AbortError' && rows.every(row=>row.state===undefined));
  });
  await page.waitForFunction(()=>window.checkpoints>0);
  assert.deepEqual(await page.evaluate(async()=>{
    window.stop.abort();
    const short=[{name:'pkg',version:'1.0.0',publicOrigin:true}];
    const records=new Map();
    await LabHostedAudit.check(window.index,short,records);
    return {cancelled:await window.longCheck,short:short[0].state,records:[...records.keys()],replies:window.replies};
  }),{cancelled:true,short:'found',records:['WORKER-POSITIVE'],replies:[1]});
  await page.waitForFunction(()=>window.settled);
  assert.equal(await page.evaluate(()=>window.checkpoints),1);
  assert.equal(await page.evaluate(()=>window.terminations),0);

  await page.goto(origin+'/invalid/');
  assert.deepEqual(await page.evaluate(async()=>{
    const error=await LabHostedAudit.load().then(()=>null,error=>error.message);
    return [error,window.transfers,window.terminations];
  }),['HOSTED_SNAPSHOT',1,1]);

  await page.goto(origin+'/extended/');
  assert.deepEqual(await page.evaluate(async()=>{
    const error=await LabHostedAudit.load().then(()=>null,error=>error.message);
    return [error,window.transfers,window.terminations];
  }),['HOSTED_SNAPSHOT',1,1]);

  await page.goto(origin+'/blocked/');
  assert.deepEqual(await check(),{fresh:true,sameIndex:true,states:['found','empty','unknown'],ids:['WORKER-POSITIVE'],cancelled:false,transfers:0});
  for(const [scenario,count] of [['aborted',4],['raw',2],['scheduler',2],['invalid',2],['extended',2],['blocked',2]]) {
    assert.equal(requests.filter(([key])=>key===scenario).length,count);
  }
  assert.ok(requests.every(([,path,method,range])=>method==='GET' &&
    (path.endsWith('.gz')?range==='bytes=0-16777215':range===undefined)));
  assert.deepEqual(errors,[]);
});
