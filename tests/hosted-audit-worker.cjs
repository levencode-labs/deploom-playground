'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {readFileSync}=require('node:fs');
const {createServer}=require('node:http');
const {join}=require('node:path');
const {gzipSync}=require('node:zlib');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const scripts=['vendor/semver.js','severity.js','hosted-audit.js'];
const html='<!doctype html><meta charset="utf-8"><script>window.Lab={t:(_,en)=>en}</script>'+
  scripts.map(name=>'<script src="'+name+'"></script>').join('');
const scriptBytes=new Map(scripts.map(name=>[name,readFileSync(join(__dirname,'../docs',name))]));
const now=Math.floor(Date.now()/1000);
const document={schema:1,source:'OSV',coverage:'npm-ecosystem',ecosystem:'npm',published:now-60,expires:now+3600,
  rows:1,packages:{pkg:[{id:'WORKER-POSITIVE',severity:'HIGH',versions:['1.0.0'],ranges:[]}]}};
const packed=gzipSync(JSON.stringify(document));
const malformed=gzipSync(JSON.stringify({...document,rows:2}));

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
      res.writeHead(200,{'Content-Type':'application/javascript'}).end(scriptBytes.get(path));
      return;
    }
    if(!['audit-data/osv-npm-v1.json','audit-data/osv-npm-v1.json.gz'].includes(path)) {
      res.writeHead(404).end();return;
    }
    requests.push([scenario,path,req.method,req.headers.range]);
    if(!path.endsWith('.gz')){res.writeHead(404).end();return;}
    const bytes=scenario==='invalid'?malformed:packed;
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
    window.Worker=class extends Worker {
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
    return {fresh:index.fresh,sameIndex,states:rows.map(row=>row.state),ids:[...findings.keys()],cancelled,transfers:window.transfers};
  });
  assert.deepEqual(await check(),{fresh:true,sameIndex:true,states:['found','empty','unknown'],ids:['WORKER-POSITIVE'],cancelled:true,transfers:2});

  await page.goto(origin+'/raw/');
  assert.deepEqual(await check(),{fresh:true,sameIndex:true,states:['found','empty','unknown'],ids:['WORKER-POSITIVE'],cancelled:true,transfers:1});

  await page.goto(origin+'/invalid/');
  assert.deepEqual(await page.evaluate(async()=>{
    const error=await LabHostedAudit.load().then(()=>null,error=>error.message);
    return [error,window.transfers,window.terminations];
  }),['HOSTED_SNAPSHOT',1,1]);

  await page.goto(origin+'/blocked/');
  assert.deepEqual(await check(),{fresh:true,sameIndex:true,states:['found','empty','unknown'],ids:['WORKER-POSITIVE'],cancelled:false,transfers:0});
  for(const [scenario,count] of [['aborted',4],['raw',2],['invalid',2],['blocked',2]]) {
    assert.equal(requests.filter(([key])=>key===scenario).length,count);
  }
  assert.ok(requests.every(([,path,method,range])=>method==='GET' &&
    (path.endsWith('.gz')?range==='bytes=0-16777215':range===undefined)));
  assert.deepEqual(errors,[]);
});
