'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const now = Math.floor(Date.now()/1000);
const events = [{introduced:'0'},{fixed:'2.0.1'}];
const advisory = (id,severity='HIGH') => ({id,severity,versions:[],ranges:[{type:'SEMVER',events}]});
const tarball = version => ({version,resolved:'https://registry.npmjs.org/nth-check/-/nth-check-'+version+'.tgz'});
const npm = (entries={}) => ({'':{},...entries});

function index(overrides={}) {
  return {schema:1,source:'OSV',ecosystem:'npm',coverage:'npm-ecosystem',rows:1,published:now-500,expires:now+500,
    packages:{'nth-check':[advisory('GHSA-example')]},...overrides};
}
function fixture(data, {fetch=()=>new Response(JSON.stringify(data)),...globals}={}) {
  const requests = [];
  const context = vm.createContext({Lab:{t:(_,en)=>en},URL,Response,AbortController,ReadableStream,TextDecoder,
    DecompressionStream,performance,setTimeout,clearTimeout,fetch:async (url,options) => {
      requests.push({url,options});
      if (!data) throw Error('unavailable');
      return fetch(url,options);
    },...globals});
  context.window=context;
  const files=['vendor/semver.js','vendor/js-yaml.min.js','vendor/yarn-classic.js','yarn-lock.js','lock-graph.js',
    'vendor/cvss4.js','severity.js','audit-model.js','hosted-audit.js','tree-advisories.js'];
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(__dirname,'../docs',file),'utf8'),context,{filename:file});
  return {requests,forLock:context.LabTreeAdvisories.forLock,read:context.LabYarn.read};
}

test('map checks exact installed copies, preserves provenance and only downloads one generic same-origin snapshot',async()=>{
  const f=fixture(index()), packages=npm({
    'node_modules/alias':{name:'nth-check',...tarball('1.0.2')},
    'node_modules/nth-check':tarball('2.0.1'),
    'node_modules/old/node_modules/nth-check':{version:'1.0.2'},
    'node_modules/workspace':{version:'1.0.2',link:true},
    'node_modules/private':{version:'1.0.2',private:true},
    'node_modules/git':{version:'1.0.2',resolved:'git+ssh://git.example/private/repo'}
  });
  Object.defineProperty(packages,'unrelated',{enumerable:true,get(){throw Error('enumerated an invisible copy');}});
  const map=f.forLock(packages);
  for(const path of ['', 'unlocked', 'node_modules/workspace', 'node_modules/private', 'node_modules/git']) {
    assert.equal((await map.lookup(path)).state,'unknown');
  }
  assert.equal((await f.forLock(null).lookup('nth-check@1.0.2')).state,'unknown');
  assert.equal(f.requests.length,0);
  const [affected,fixed,ambiguous]=await Promise.all(['node_modules/alias','node_modules/nth-check',
    'node_modules/old/node_modules/nth-check'].map(map.lookup));
  assert.equal(affected.state,'found');
  assert.equal(affected.entries[0].level,'High');
  assert.equal(fixed.state,'empty');
  assert.equal(ambiguous.state,'unknown');assert.equal(ambiguous.entries[0].id,'GHSA-example');
  assert.match(ambiguous.reason,/public origin is unconfirmed/);
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].url,'audit-data/osv-npm-v1.json');
  assert.equal(f.requests[0].options.mode,'same-origin');assert.equal(f.requests[0].options.body,undefined);
});

test('deduplicates overlapping package ranges and advisory aliases, drops withdrawn records and keeps metadata',async()=>{
  const rows=[advisory('GHSA-one'),advisory('GHSA-one'),advisory('CVE-two','MEDIUM'),advisory('OUT-1'),{...advisory('OUT-2'),withdrawn:'2026-01-01'}];
  const f=fixture(index({rows:rows.length,packages:{'nth-check':rows},advisories:{
    'GHSA-one':{aliases:['CVE-two','CVE-two'],summary:'Advisory title',published:'2026-01-01T00:00:00Z'},
    'CVE-two':{aliases:['OSV-three']},
    'OUT-1':{withdrawn:'2026-01-01'}
  }}));
  const result=await f.forLock(npm({'node_modules/nth-check':tarball('1.0.2')})).lookup('node_modules/nth-check');
  assert.equal(result.entries.length,1);
  const entry=result.entries[0];
  assert.equal(entry.id,'GHSA-one');assert.equal(entry.level,'High');assert.equal(entry.summary,'Advisory title');
  assert.deepEqual(Array.from(entry.aliases),['CVE-two','OSV-three']);
  assert.equal(entry.published,'2026-01-01T00:00:00Z');
});

test('Yarn Classic tarballs and Berry descriptors keep distinct provenance',async()=>{
  const f=fixture(index());
  const classic=f.read('# yarn lockfile v1\n\nnth-check@^1.0.0:\n  version "1.0.2"\n  resolved "https://registry.yarnpkg.com/nth-check/-/nth-check-1.0.2.tgz"\n');
  const berry=f.read('__metadata:\n  version: 8\n"nth-check@npm:^1.0.0":\n  version: "1.0.2"\n  resolution: "nth-check@npm:1.0.2"\n');
  assert.equal((await f.forLock(classic.packages).lookup('nth-check@^1.0.0')).state,'found');
  const result=await f.forLock(berry.packages).lookup('nth-check@npm:^1.0.0');
  assert.equal(result.state,'unknown');assert.equal(result.publicOrigin,false);assert.equal(result.entries[0].level,'High');
  assert.equal(f.requests.length,1);
});

test('incomplete, unavailable and expired data never produce a clean verdict',async()=>{
  for(const data of [null,index({expires:now-30}),index({packages:{'nth-check':[{id:'unknown',versions:[],ranges:[{type:'GIT',events:[]}]}]}})]) {
    const f=fixture(data), key='node_modules/nth-check';
    const map=f.forLock(npm({[key]:tarball('1.0.2')}));
    const result=await map.lookup(key);
    assert.equal(result.state,'unknown');assert.ok(result.reason);
    await map.lookup(key);assert.equal(f.requests.length,1);
  }
});

test('a bounded refresh retains stale high findings and provenance, then retries after the cooldown',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:now*1000});
  const plain='audit-data/osv-npm-v1.json', packed=plain+'.gz';
  const raw='https://raw.githubusercontent.com/levencode-labs/deploom-playground/osv-data/osv-npm-v1.json.gz';
  for(const [address,sources] of [
    ['http://localhost/tree.html',[plain]],
    ['https://levencode-labs.github.io/deploom-playground/tree.html',[raw,packed]],
    ['https://deploom-migration-lab.beamyhorse.chatgpt.site/tree.html',[packed,raw]],
  ]) {
    t.mock.timers.setTime(now*1000);
    let phase='fresh';
    const data=index({expires:now+500});
    const f=fixture(data,{Date,performance:{now:()=>Date.now()},location:new URL(address),fetch(url){
      if(phase==='pending')return new Promise(()=>{});
      const body=phase==='recovered'
        ? index({published:now+500,expires:now+1300,packages:{'nth-check':[advisory('NEW-HIGH')]}})
        : data;
      const json=JSON.stringify(body);
      if(url!==raw)return new Response(json);
      const gzip=require('node:zlib').gzipSync(json);
      return new Response(gzip,{headers:{'content-length':String(gzip.byteLength)}});
    }});
    const key='node_modules/nth-check';
    const map=f.forLock(npm({[key]:tarball('1.0.2')}));
    const before=await map.lookup(key);
    assert.equal(before.state,'found');
    assert.equal(before.entries[0].level,'High');

    t.mock.timers.tick(500000);
    phase='pending';
    const pending=[map.lookup(key),map.lookup(key)];
    assert.ok(f.requests[1].options.signal);
    t.mock.timers.tick(15000);
    if(sources.length===2) {
      await new Promise(resolve=>setImmediate(resolve));
      assert.ok(f.requests[2].options.signal);
      t.mock.timers.tick(15000);
    }
    const [stale,concurrent]=await Promise.all(pending);
    assert.equal(stale.state,'unknown');
    assert.equal(stale.publicOrigin,true);
    assert.equal(stale.entries[0].level,'High');
    assert.equal(stale.entries[0].id,before.entries[0].id);
    assert.equal(stale.source,before.source);
    assert.match(stale.reason,/expired/);
    assert.deepEqual(concurrent,stale);
    assert.deepEqual(f.requests.map(({url})=>url),[sources[0],...sources]);
    assert.equal((await map.lookup(key)).state,'unknown');
    assert.equal(f.requests.length,1+sources.length);

    phase='recovered';
    t.mock.timers.tick(60000);
    const recovered=await map.lookup(key);
    assert.equal(recovered.state,'found');
    assert.equal(recovered.entries[0].id,'NEW-HIGH');
    assert.equal(f.requests.at(-1).url,sources[0]);
  }
});
