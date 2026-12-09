'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const timestamp=Math.floor(Date.now()/1000);
const row=(name,version,publicOrigin=true)=>({name,version,publicOrigin});
const advisory=(id,events)=>({id,severity:'HIGH',versions:[],ranges:[{type:'SEMVER',events}]});
function snapshot(packages,extra={}) {
  return {schema:1,source:'OSV',ecosystem:'npm',coverage:'npm-ecosystem',published:timestamp-90,expires:timestamp+500,
    rows:Object.values(packages).reduce((total,records)=>total+records.length,0),packages,...extra};
}
const browser={AbortController,DecompressionStream,Response,TextDecoder,ReadableStream,performance};
function context(fetch,overrides={}) {
  const ctx=vm.createContext({...browser,Lab:{t:(_,en)=>en},setTimeout,clearTimeout,fetch,...overrides});
  ctx.window=ctx;
  for(const script of ['vendor/semver.js','vendor/cvss4.js','severity.js','hosted-audit.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../docs',script),'utf8'),ctx,{filename:script});
  return ctx.LabHostedAudit;
}
function model(data) {
  const requests=[];
  const api=context(async(path,opts)=>{
    requests.push([path,opts]);return new Response(JSON.stringify(data));
  });
  async function run(rows) {
    const signal=new AbortController().signal, index=await api.load(signal),records=new Map();
    api.check(index,rows,records,signal);return records;
  }
  return {api,requests,run};
}

test('the saved lodash and nth-check advisories match before the public fix, including prereleases',async()=>{
  // Published npm affected ranges in osv.dev/vulnerability/GHSA-35jh-r3h4-6jhm and GHSA-rp65-9cf3-cjxr.
  const db=model(snapshot({
    lodash:[advisory('GHSA-35jh-r3h4-6jhm',[{introduced:'0'},{fixed:'4.17.21'}])],
    'nth-check':[advisory('GHSA-rp65-9cf3-cjxr',[{introduced:'0'},{fixed:'2.0.1'}])],
  }));
  const inputs=[row('lodash','4.17.20'),row('lodash','4.17.21'),row('nth-check','2.0.1-rc.1'),row('nth-check','2.0.1')];
  const results=await db.run(inputs);
  assert.deepEqual(inputs.map(r=>r.state),['found','empty','found','empty']);
  assert.ok(inputs.every(r=>r.lookedUp));
  assert.equal(results.get('GHSA-35jh-r3h4-6jhm').level,'High');
  assert.equal(results.get('GHSA-rp65-9cf3-cjxr').href,'https://osv.dev/vulnerability/GHSA-rp65-9cf3-cjxr');
  assert.equal(results.get('GHSA-rp65-9cf3-cjxr').published,'');
  await db.run([row('@private/internal-library','1.0.0',false)]);
  const [request]=db.requests;
  assert.equal(db.requests.length,1);
  assert.equal(request[0],'audit-data/osv-npm-v1.json');assert.equal(request[1].mode,'same-origin');assert.equal(request[1].body,undefined);
});

test('OSV unions exact versions, inclusive last_affected, disjoint intervals, and exclusive upper limits',async()=>{
  const one=advisory('G-1',[{fixed:'3.2.5'},{introduced:'1.0.0'},{introduced:'3.0.0'},{fixed:'1.1.0'}]);
  const two={id:'G-2',severity:null,versions:['0.1.0+build.1'],ranges:[{type:'ECOSYSTEM',events:[
    {last_affected:'2.0.0-beta.2'},{introduced:'2.0.0-beta.1'}]}]};
  const limit=advisory('G-3',[{introduced:'4.0.0'},{limit:'5.0.0'},{limit:'4.5.0'}]);
  const db=model(snapshot({pkg:[one,two,limit]}));
  const versions=['0.1.0+build.1','0.1.0+build.2','1.0.0','1.1.0','2.0.0-beta.1','2.0.0-beta.2','2.0.0','3.1.0','3.2.5','4.7.0','5.0.0'];
  const inputs=versions.map(v=>row('pkg',v));await db.run(inputs);
  assert.deepEqual(inputs.map(r=>r.ids.join()),['G-2','','G-1','','G-2','G-2','','G-1','','G-3','']);
});

test('unresolved or malformed records preserve known findings without a completeness claim',async()=>{
  const positive=advisory('MATCH',[{introduced:'0'}]);
  const unsupported={id:'UNRESOLVED',versions:[],ranges:[{type:'GIT',events:[{introduced:'0'}]}]};
  const db=model(snapshot({pkg:[positive,unsupported],patched:[{...unsupported,id:'MATCH'},positive],
    missing:[{id:'INCOMPLETE',versions:[],ranges:[]}],empty:[{id:'NOT-THIS',versions:['2.0.0'],ranges:[]}]}));
  const inputs=['pkg','patched','missing','empty','@internal/private','constructor'].map(name=>row(name,'1.0.0',name!=='@internal/private'));
  const results=await db.run(inputs);
  assert.deepEqual(inputs.map(r=>r.state),['unknown','found','unknown','empty','unknown','empty']);
  assert.deepEqual(Array.from(inputs[0].ids),['MATCH']);assert.equal(results.size,1);
  assert.ok(inputs.every(r=>r.lookedUp));
});

test('a stale index can retain historical findings but does not mark rows checked; invalid indices reject',async()=>{
  const packages={pkg:[advisory('A',[{introduced:'0'}])]};
  const stale=model(snapshot(packages,{published:timestamp-20,expires:timestamp-10}));
  const inputs=[row('pkg','1.0.0'),row('other','1.0.0')];await stale.run(inputs);
  assert.deepEqual(inputs.map(r=>r.state),['unknown','unknown']);assert.ok(inputs.every(r=>!r.lookedUp));
  assert.deepEqual(Array.from(inputs[0].ids),['A']);
  for(const override of [{rows:2},{coverage:'partial'},{schema:2},{published:timestamp+100},{expires:timestamp-300},{published:'yesterday'}]) {
    await assert.rejects(model(snapshot(packages,override)).api.load(),/HOSTED_SNAPSHOT/);
  }
  const bad=model(snapshot(packages));const signal=AbortSignal.abort();
  await assert.rejects(bad.api.load(signal),{name:'AbortError'});assert.equal(bad.requests.length,0);
});

test('snapshot metadata cannot extend the seven-day advisory lifetime',async()=>{
  const packages={pkg:[advisory('A',[{introduced:'0'}])]};
  const lifetime=7*86400;
  for(const published of [timestamp-90,timestamp-2*lifetime]) {
    await assert.rejects(model(snapshot(packages,{published,expires:timestamp+lifetime})).api.load(),
      /HOSTED_SNAPSHOT/);
  }
  const boundary=model(snapshot(packages,{published:timestamp-lifetime+30,expires:timestamp+30}));
  const inputs=[row('pkg','1.0.0')];
  await boundary.run(inputs);
  assert.equal(inputs[0].state,'found');
  const stale=model(snapshot(packages,{published:timestamp-lifetime-30,expires:timestamp-30}));
  await stale.run(inputs);
  assert.equal(inputs[0].state,'unknown');
  assert.equal(inputs[0].lookedUp,false);
});

test('hosted findings use local advisory metadata for multiple packages without another request',async()=>{
  const record=advisory('GHSA-test',[{introduced:'0'}]);
  const dates={published:'2025-01-01T10:00:00Z',modified:'2025-06-01T10:00:00Z'};
  const db=model(snapshot({one:[record],two:[record]}, {advisories:{
    'GHSA-test':{summary:'Two affected packages',aliases:['CVE-2025-10000'],...dates,href:'https://example.test/track'},
  }}));
  const inputs=[row('one','1.0.0'),row('two','2.0.0')];
  const records=await db.run(inputs);
  assert.equal(db.requests.length,1);
  assert.equal(records.size,1);
  const finding=records.get(record.id);
  assert.equal(finding.summary,'Two affected packages');
  assert.equal(finding.published,dates.published);
  assert.equal(finding.modified,dates.modified);
  assert.equal(finding.source,'OSV');
  assert.deepEqual(Array.from(finding.aliases),['CVE-2025-10000']);
  assert.equal(finding.href,'https://osv.dev/vulnerability/GHSA-test');
  assert.ok(inputs.every(r=>r.ids[0]===record.id));
});

test('legacy inline advisory fields stay usable; a missing publication date is not inferred',async()=>{
  const record={...advisory('A',[{introduced:'0'}]),summary:'Saved title',modified:'2026-01-01T12:00:00Z'};
  const db=model(snapshot({pkg:[record]}));
  const result=(await db.run([row('pkg','1.0.0')])).get('A');
  assert.equal(result.summary,'Saved title');
  assert.equal(result.modified,record.modified);
  assert.equal(result.published,'');
});

test('hosted findings retain standard CVSS scores as well as legacy severity labels',async()=>{
  const scores=[{type:'CVSS_V3',score:'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'}];
  const vector4='CVSS:4.0/AV:N/AC:L/AT:P/PR:N/UI:N/VC:N/VI:N/VA:L/SC:N/SI:N/SA:N';
  const packages={
    scores:[{...advisory('SCORES',[{introduced:'0'}]),severity:null,severityScores:scores}],
    both:[{...advisory('BOTH',[{introduced:'0'}]),severity:'CRITICAL',severityScores:scores}],
    legacy:[advisory('LEGACY',[{introduced:'0'}])],
    version4:[{...advisory('VERSION4',[{introduced:'0'}]),severity:null,
      severityScores:[{type:'CVSS_V4',score:vector4}]}],
    unsupported:[{...advisory('UNSUPPORTED',[{introduced:'0'}]),severity:null,
      severityScores:[{type:'CVSS_V4',score:'CVSS:4.0/invalid'}]}],
  };
  const db=model(snapshot(packages));
  const records=await db.run(Object.keys(packages).map(name=>row(name,'1.0.0')));
  assert.deepEqual(['SCORES','BOTH','LEGACY','UNSUPPORTED'].map(id=>{
    const {level,score}=records.get(id);return {level,score};
  }),[{level:'Critical',score:9.8},{level:'Critical',score:9.8},{level:'High',score:null},{level:'Unknown',score:null}]);
  const finding4=records.get('VERSION4');
  assert.equal(finding4.level,'Medium');assert.equal(finding4.score,6.3);
  assert.equal(finding4.scoreVector,vector4);assert.equal(finding4.scoreVersion,'4.0');
  assert.equal(finding4.scoreNomenclature,'CVSS-B');
  assert.equal(db.requests.length,1);
});

test('the packed hosted export is a fixed same-origin fallback for a missing plain export',async()=>{
  const raw=snapshot({pkg:[advisory('A',[{introduced:'0'}])]}, {advisories:{A:{summary:'Title'}}});
  const calls=[];
  for(const encoded of [true,false]) {
    const ctx=vm.createContext({...browser,Lab:{t:(_,en)=>en},setTimeout,clearTimeout,fetch:async(url,options)=>{
      calls.push({url,options});
      if(!url.endsWith('.gz'))return new Response(null,{status:404});
      if(!encoded)return new Response(JSON.stringify(raw));
      const gzip=require('node:zlib').gzipSync(JSON.stringify(raw));
      return new Response(new ReadableStream({start(controller){
        controller.enqueue(gzip.subarray(0,1));controller.enqueue(gzip.subarray(1));controller.close();
      }}));
    }});
    ctx.window=ctx;
    for(const s of ['vendor/semver.js','vendor/cvss4.js','severity.js','hosted-audit.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../docs',s),'utf8'),ctx);
    const index=await ctx.LabHostedAudit.load(), results=new Map();
    ctx.LabHostedAudit.check(index,[row('pkg','1.0.0')],results);
    assert.equal(results.get('A').summary,'Title');
  }
  const paths=['audit-data/osv-npm-v1.json','audit-data/osv-npm-v1.json.gz'];
  assert.deepEqual(calls.map(({url})=>url),paths.concat(paths));
  assert.ok(calls.every(({options})=>options.mode==='same-origin' && options.redirect==='error' && options.body===undefined));
  assert.deepEqual(calls.map(({options})=>options.headers?.Range),[undefined,'bytes=0-16777215',undefined,'bytes=0-16777215']);
});

test('a truncated compressed snapshot does not provide a trusted index',async()=>{
  const payload=Buffer.from(require('node:zlib').gzipSync(JSON.stringify(snapshot({pkg:[advisory('A',[{introduced:'0'}])]})))).subarray(0,16);
  const ctx=vm.createContext({...browser,setTimeout,clearTimeout,fetch:async url=>
    url.endsWith('.gz')?new Response(payload):new Response(null,{status:404})});
  ctx.window=ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../docs/hosted-audit.js'),'utf8'),ctx);
  await assert.rejects(ctx.LabHostedAudit.load());
  assert.throws(()=>ctx.LabHostedAudit.check({},[],new Map()),/HOSTED_SNAPSHOT/);
});

test('the tree loads the configured fixed source without sending project information',async()=>{
  const archive='https://raw.githubusercontent.com/levencode-labs/deploom-playground/osv-data/osv-npm-v1.json.gz';
  const plain='audit-data/osv-npm-v1.json', packed=plain+'.gz';
  const data=snapshot({pkg:[advisory('A',[{introduced:'0'}])]});
  const code=fs.readFileSync(path.join(__dirname,'../docs/hosted-audit.js'),'utf8');
  const sites=[
    ['https://levencode-labs.github.io/deploom-playground/tree',archive],
    ['https://deploom-migration-lab.beamyhorse.chatgpt.site/tree',packed],
    ['https://levencode-labs.github.io/other/tree',plain],
    ['https://deploom-migration-lab.beamyhorse.chatgpt.site.example/tree',plain],
    ['http://localhost:8080/tree',plain],
  ];
  for(const [page,source] of sites) {
    const requests=[];
    const ctx=vm.createContext({...browser,setTimeout,clearTimeout,location:new URL(page+'?private=project'),fetch:async(url,opts)=>{
      requests.push({url,opts});
      if(!url.endsWith('.gz'))return new Response(JSON.stringify(data));
      const gzip=require('node:zlib').gzipSync(JSON.stringify(data));
      return new Response(gzip,url===archive?{headers:{'content-length':String(gzip.byteLength)}}:{});
    }});
    ctx.window=ctx;vm.runInContext(code,ctx);
    const tree=await ctx.LabHostedAudit.load(undefined,{publicTree:true});
    assert.equal(tree.fresh,true);assert.equal(requests.length,1);
    assert.equal(requests[0].url,source);
    const {opts}=requests[0];
    assert.equal(opts.credentials,source===archive?'omit':'same-origin');
    assert.equal(opts.mode,source===archive?'cors':'same-origin');
    assert.equal(opts.referrerPolicy,'no-referrer');assert.equal(opts.redirect,'error');assert.equal(opts.body,undefined);
    assert.equal(opts.headers?.Range,source===packed?'bytes=0-16777215':undefined);
    await ctx.LabHostedAudit.load();
    assert.equal(requests.at(-1).url,plain);
  }
});

test('the official tree uses a fresh alternate or retains stale dated findings if the alternate is unavailable',async()=>{
  const data=snapshot({pkg:[advisory('A',[{introduced:'0'}])]});
  const stale={...data,published:timestamp-500,expires:timestamp-100};
  const code=fs.readFileSync(path.join(__dirname,'../docs/hosted-audit.js'),'utf8');
  for(const first of [stale,null]) for(const second of [data,null]) {
    const calls=[];
    const ctx=vm.createContext({...browser,setTimeout,clearTimeout,location:new URL('https://deploom-migration-lab.beamyhorse.chatgpt.site/tree'),
      fetch:async(url,options)=>{
        calls.push({url,options});
        const payload=url.startsWith('https://')?second:first;
        if(!payload)throw TypeError('offline');
        const json=JSON.stringify(payload);
        if(!url.startsWith('https://'))return new Response(json);
        const gzip=require('node:zlib').gzipSync(json);
        return new Response(gzip,{headers:{'content-length':String(gzip.byteLength)}});
      }});
    ctx.window=ctx;vm.runInContext(code,ctx);
    const loading=ctx.LabHostedAudit.load(undefined,{publicTree:true});
    if(!first && !second)await assert.rejects(loading);
    else {
      const loaded=await loading;
      assert.equal(loaded.fresh,Boolean(second));
      assert.equal(loaded.published,(second||first).published);
    }
    assert.equal(calls.length,2);assert.equal(calls[0].url,'audit-data/osv-npm-v1.json.gz');
    assert.equal(calls[1].url,'https://raw.githubusercontent.com/levencode-labs/deploom-playground/osv-data/osv-npm-v1.json.gz');
    assert.equal(calls[1].options.credentials,'omit');assert.equal(calls[1].options.referrerPolicy,'no-referrer');
  }
});

test('each official source gets a deadline and a timed-out first source falls back',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const data=snapshot({pkg:[advisory('A',[{introduced:'0'}])]});
  const calls=[];
  const api=context((url,{signal})=>{
    calls.push({url,signal});
    return calls.length===1 ? new Promise(()=>{}) : new Response(JSON.stringify(data));
  },{location:new URL('https://levencode-labs.github.io/deploom-playground/tree.html')});
  const load=api.load(undefined,{publicTree:true});
  assert.ok(calls[0].signal);
  assert.equal(calls[0].signal.aborted,false);
  t.mock.timers.tick(15000);
  assert.equal((await load).fresh,true);
  assert.equal(calls[0].signal.aborted,true);
  assert.equal(calls[1].url,'audit-data/osv-npm-v1.json.gz');
  assert.equal(calls[1].signal.aborted,false);
});

test('a stalled hosted archive body is cancelled and caller abort stops all fallback',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let started, cancelled=0;
  const reading=new Promise(resolve=>{started=resolve;});
  const calls=[];
  const api=context((url,{signal})=>{
    calls.push({url,signal});
    if(!url.endsWith('.gz'))return new Response(null,{status:404});
    return new Response(new ReadableStream({pull(){started();return new Promise(()=>{});},cancel(){cancelled++;}}));
  });
  const load=api.load();
  await reading;
  assert.equal(calls.length,2);
  assert.ok(calls[1].signal);
  const failure=assert.rejects(load,/HOSTED_SNAPSHOT_TIMEOUT/);
  t.mock.timers.tick(15000);
  await failure;
  assert.equal(calls[1].signal.aborted,true);
  assert.equal(cancelled,1);

  const controller=new AbortController();
  const pending=context((url,{signal})=>{
    calls.push({url,signal});return new Promise(()=>{});
  },{location:new URL('https://levencode-labs.github.io/deploom-playground/tree.html')});
  const aborting=pending.load(controller.signal,{publicTree:true});
  controller.abort();
  await assert.rejects(aborting,{name:'AbortError'});
  assert.equal(calls.length,3);
  assert.equal(calls[2].signal.aborted,true);
});

test('browser-decoded responses require a valid encoded Content-Length',async()=>{
  const data=JSON.stringify(snapshot({pkg:[advisory('A',[{introduced:'0'}])]}));
  const goodLength=require('node:zlib').gzipSync(data).byteLength;
  for(const target of ['audit-data/osv-npm-v1.json','audit-data/osv-npm-v1.json.gz']) {
    for(const length of [null,'invalid','1.5','0',String(17*1024*1024),String(goodLength)]) {
      const headers={'content-encoding':'gzip'};
      if(length!==null)headers['content-length']=length;
      const api=context(url=>url===target?new Response(data,{headers}):new Response(null,{status:404}));
      if(length===String(goodLength))assert.equal((await api.load()).fresh,true);
      else await assert.rejects(api.load(),/HOSTED_SNAPSHOT_SIZE/);
    }
  }
});

test('an official CORS response needs visible identity encoding or a bounded transfer length',async()=>{
  const archived='https://raw.githubusercontent.com/levencode-labs/deploom-playground/osv-data/osv-npm-v1.json.gz';
  const local='audit-data/osv-npm-v1.json.gz';
  const data=id=>JSON.stringify(snapshot({pkg:[advisory(id,[{introduced:'0'}])]}));
  const text=data('PRIMARY'), gzip=require('node:zlib').gzipSync(text);
  for(const [body, length, encoding, accepted] of [
    [gzip,String(gzip.byteLength),null,true],
    [gzip,null,'identity',true],
    [text,String(gzip.byteLength),null,true],
    [gzip,null,null,false],
    [text,null,null,false],
    [text,'1e3',null,false],
  ]) {
    const calls=[];
    const api=context(url=>{
      calls.push(url);
      if(url===local)return new Response(data('FALLBACK'));
      const headers={};
      if(length!==null)headers['content-length']=length;
      if(encoding!==null)headers['content-encoding']=encoding;
      return new Response(body,{headers});
    },{location:new URL('https://levencode-labs.github.io/deploom-playground/tree.html')});
    const result=await api.load(undefined,{publicTree:true});
    assert.equal(result.packages.pkg[0].id,accepted?'PRIMARY':'FALLBACK');
    assert.deepEqual(calls,accepted?[archived]:[archived,local]);
  }
});

test('the Sites archive requests bounded identity transfer with the public fallback offline',async()=>{
  const local='audit-data/osv-npm-v1.json.gz';
  const packed=require('node:zlib').gzipSync(JSON.stringify(snapshot({pkg:[advisory('A',[{introduced:'0'}])]})));
  const location=new URL('https://deploom-migration-lab.beamyhorse.chatgpt.site/tree.html');
  for(const [status, headers] of [
    [200,{}],[206,{'content-range':'bytes 0-'+(packed.byteLength-1)+'/'+packed.byteLength}],
  ]) {
    const calls=[];
    const api=context((url,options)=>{
      calls.push(url);
      if(url!==local)throw Error('offline');
      // Simulate a server adding an outer gzip coding only on an ordinary request.
      if(options.headers?.Range!=='bytes=0-16777215')return new Response(packed,{headers:{'content-encoding':'gzip'}});
      return new Response(packed,{status,headers});
    },{location});
    assert.equal((await api.load(undefined,{publicTree:true})).fresh,true);
    assert.deepEqual(calls,[local]);
  }
});

test('only a complete identity range can provide a hosted snapshot',async()=>{
  const packed=require('node:zlib').gzipSync(JSON.stringify(snapshot({pkg:[advisory('A',[{introduced:'0'}])]})));
  const size=packed.byteLength, complete='bytes 0-'+(size-1)+'/'+size;
  for(const headers of [
    {},
    {'content-range':'bytes 1-'+(size-1)+'/'+size},
    {'content-range':'bytes 0-'+(size-2)+'/'+size},
    {'content-range':'bytes 0-'+(size-1)+'/*'},
    {'content-range':'bytes 0-16777216/16777217'},
    {'content-range':'bytes 0-'+size+'/'+(size+1)},
    {'content-range':'bytes 0-'+(size-2)+'/'+(size-1)},
    {'content-range':complete,'content-length':String(size-1)},
    {'content-range':complete,'content-encoding':'gzip','content-length':String(size)},
  ]) {
    const api=context(url=>url.endsWith('.gz')?new Response(packed,{status:206,headers}):new Response(null,{status:404}));
    await assert.rejects(api.load(),/HOSTED_SNAPSHOT/);
  }
  const unsolicited=context(()=>new Response(packed,{status:206,headers:{'content-range':complete}}));
  await assert.rejects(unsolicited.load(),/HOSTED_SNAPSHOT/);
});

test('snapshot size limits apply before parsing and also without a content length',async()=>{
  let rejectedBody=false;
  const tooLong=new Response(new ReadableStream({cancel(){rejectedBody=true;}}),{
    headers:{'content-encoding':'gzip','content-length':String(17*1024*1024)},
  });
  await assert.rejects(context(()=>tooLong).load(),/HOSTED_SNAPSHOT_SIZE/);
  assert.equal(rejectedBody,true);
  const chunk=new Uint8Array(1024*1024);
  const countStream=(chunks,{archive=false}={})=>{
    let pulled=0,cancelled=false;
    const body=new ReadableStream({
      pull(controller){
        if(pulled===chunks){controller.close();return;}
        if(archive && pulled===0) controller.enqueue(Uint8Array.of(0x1f,0x8b));
        else controller.enqueue(chunk);
        pulled++;
      },
      cancel(){cancelled=true;},
    });
    return {body,stats:()=>({pulled,cancelled})};
  };
  const ignoredDecoder=class { decode() { return ''; } };
  for(const mode of ['plain','archive','decoded']) {
    const archive=mode!=='plain';
    const input=countStream(mode==='archive'?30:mode==='decoded'?4:140,{archive});
    const expanded=countStream(140);
    const response=new Response(input.body);
    const api=context(url=>archive && !url.endsWith('.gz')?new Response(null,{status:404}):response,{
      DecompressionStream:class {
        constructor() {
          if(mode==='archive')return new TransformStream();
          this.readable=expanded.body;
          this.writable=new WritableStream();
        }
      },
      TextDecoder:ignoredDecoder,
    });
    await assert.rejects(api.load(),/HOSTED_SNAPSHOT_SIZE/);
    if(mode==='decoded') {
      assert.equal(expanded.stats().cancelled,true);
      assert.ok(expanded.stats().pulled<=131);
    } else {
      assert.equal(input.stats().cancelled,true);
      assert.ok(input.stats().pulled<=(mode==='archive'?19:131));
    }
  }
});
