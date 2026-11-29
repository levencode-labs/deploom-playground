'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const {readFile,mkdtemp,rm}=require('node:fs/promises');
const {createServer}=require('node:http');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {promisify}=require('node:util');
const {gzipSync}=require('node:zlib');
const run=promisify(execFile);

const cases=['raw-200','identity-206','missing-range','wrong-range','short-body','double-gzip'];

async function exercise() {
  const control=await fetch('/control/audit-data/osv-npm-v1.json.gz');
  const bytes=new Uint8Array(await control.arrayBuffer());
  const doubleGzip=control.headers.get('content-encoding')==='gzip' && control.headers.get('content-length')===null &&
    bytes[0]===0x1f && bytes[1]===0x8b;
  const outcomes=[];
  for(const scenario of cases) {
    const profile={location:new URL('https://deploom-migration-lab.beamyhorse.chatgpt.site/tree.html')};
    let publicCalls=0, finding, error;
    install(profile,(url,options)=>{
      if(url.startsWith('https://')) {
        publicCalls++;
        return Promise.reject(Error('Public fallback is offline'));
      }
      return fetch('/'+scenario+'/'+url,options);
    });
    try {
      const index=await profile.LabHostedAudit.load(undefined,{publicTree:true});
      if(index.fresh)finding=index.packages.pkg[0].id;
    } catch(failure) {error=failure.message;}
    outcomes.push({scenario,publicCalls,finding,error});
  }
  document.querySelector('#result').textContent=JSON.stringify({doubleGzip,outcomes});
}

test('Chromium requests the same-origin archive without HTTP compression and checks the whole range',async t=>{
  const source=await readFile(join(__dirname,'../docs/hosted-audit.js'),'utf8');
  const html='<!doctype html><meta charset="utf-8"><pre id="result">pending</pre><script>'+
    'const install=(window,fetch)=>{'+source+'}; const cases='+JSON.stringify(cases)+'; ('+exercise.toString()+
    ')().catch(error=>document.querySelector("#result").textContent=String(error));</script>';
  const now=Math.floor(Date.now()/1000), id='CHROMIUM-RANGE';
  const packed=gzipSync(JSON.stringify({schema:1,source:'OSV',ecosystem:'npm',coverage:'npm-ecosystem',
    published:now-100,expires:now+1000,rows:1,packages:{pkg:[{id,severity:'HIGH',versions:['1.0.0'],ranges:[]}]}}));
  const doubled=gzipSync(packed), requests=[];
  const server=createServer((req,res)=>{
    if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html);return;}
    if(!req.url.endsWith('/osv-npm-v1.json.gz')){res.writeHead(404).end();return;}
    const mode=req.url.split('/')[1], {range}=req.headers, encoding=req.headers['accept-encoding'];
    requests.push({mode,range,encoding});
    const headers={'Content-Type':'application/gzip','Cache-Control':'no-store'};
    if(mode==='control' || mode==='double-gzip' || encoding!=='identity') {
      res.writeHead(200,{...headers,'Content-Encoding':'gzip'});
      res.write(doubled.subarray(0,7));res.end(doubled.subarray(7));return;
    }
    if(mode==='raw-200'){res.writeHead(200,{...headers,'Content-Length':packed.byteLength}).end(packed);return;}
    if(mode==='identity-206')headers['Content-Range']='bytes 0-'+(packed.byteLength-1)+'/'+packed.byteLength;
    if(mode==='wrong-range')headers['Content-Range']='bytes 1-'+(packed.byteLength-1)+'/'+packed.byteLength;
    if(mode==='short-body')headers['Content-Range']='bytes 0-'+packed.byteLength+'/'+(packed.byteLength+1);
    res.writeHead(206,headers);
    res.write(packed.subarray(0,7));res.end(packed.subarray(7));
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));

  const chrome=process.env.PLAYGROUND_CHROME || 'google-chrome';
  const version=await run(chrome,['--version'],{timeout:10000});
  t.diagnostic(version.stdout.trim());
  const profile=await mkdtemp(join(tmpdir(),'playground-chromium-'));
  t.after(()=>rm(profile,{recursive:true,force:true}));
  const args=['--headless','--disable-gpu','--disable-background-networking','--no-first-run','--no-default-browser-check',
    '--user-data-dir='+profile,'--dump-dom','--virtual-time-budget=12000','http://127.0.0.1:'+server.address().port+'/'];
  const {stdout}=await run(chrome,args,{timeout:25000});
  const rendered=stdout.match(/<pre id="result">([^<]+)<\/pre>/)?.[1];
  const result=JSON.parse(rendered);
  t.diagnostic(JSON.stringify({result,requests}));
  assert.equal(result.doubleGzip,true);
  assert.deepEqual(requests.slice(1),cases.map(mode=>({mode,range:'bytes=0-16777215',encoding:'identity'})));
  assert.deepEqual(result.outcomes.map(({scenario,publicCalls,finding,error})=>({scenario,publicCalls,finding,error})),
    cases.map((scenario,i)=>i<2
      ? {scenario,publicCalls:0,finding:id,error:undefined}
      : {scenario,publicCalls:1,finding:undefined,error:'Public fallback is offline'}));
});
