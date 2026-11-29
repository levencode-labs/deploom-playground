'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve,sep}=require('node:path');
const {gzipSync}=require('node:zlib');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const docs=resolve(__dirname,'../docs');
const site='https://deploom-migration-lab.beamyhorse.chatgpt.site';
const publicArchive='https://raw.githubusercontent.com/levencode-labs/deploom-playground/osv-data/osv-npm-v1.json.gz';
const now=Math.floor(Date.now()/1000);
const date=seconds=>new Date(seconds*1000).toISOString().slice(0,10);
const snapshot=(published,expires,version)=>({schema:1,source:'OSV',coverage:'npm-ecosystem',ecosystem:'npm',
  published,expires,rows:1,packages:{pkg:[{id:'RETAINED-HIGH',severity:'HIGH',versions:[version],ranges:[]}]}});
const old=snapshot(now-86460,now+60,'1.0.0');
const fresh=snapshot(now-60,now+300,'2.0.0');
const manifest={name:'hosted-fixture',dependencies:{pkg:'1.0.0',safe:'1.0.0',nested:'1.0.0'}};
const tarball=name=>({version:'1.0.0',resolved:'https://registry.npmjs.org/'+name+'/-/'+name+'-1.0.0.tgz'});
const oldPackages={
  '':manifest,'node_modules/pkg':tarball('pkg'),'node_modules/safe':tarball('safe'),
  'node_modules/nested':{...tarball('nested'),dependencies:{pkg:'1.0.0'}},
  'node_modules/nested/node_modules/pkg':{version:'1.0.0',resolved:'https://private.invalid/pkg/-/pkg-1.0.0.tgz'},
};

async function browserPage(t) {
  const browser=await chromium.launch({executablePath:process.env.PLAYGROUND_CHROME,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:860}});
  page.setDefaultTimeout(6000);
  await page.addInitScript(now=>{
    const realNow=Date.now;
    window.clock=now*1000;
    Date.now=()=>window.clock ?? realNow();
    window.workers=[];
    window.heldChecks=[];
    window.Worker=class extends Worker {
      set onmessage(handler) {
        super.onmessage=event=>{
          if(window.holdChecks && event.data.result?.checked) {
            window.heldChecks.push({states:event.data.result.checked.map(row=>row.state),deliver:()=>handler.call(this,event)});
          } else handler.call(this,event);
        };
      }
      constructor(...args) {
        super(...args);
        window.workers.push(this);
        this.addEventListener('message',({data})=>{
          if(data.result?.checked)window.checked=data.result.checked.map(row=>row.state);
        });
      }
    };
  },now);
  return page;
}

async function files(route,url,{hosted=false}={}) {
  if(url.origin!==site)return route.abort();
  const path=resolve(docs,'.'+url.pathname);
  assert.ok(path.startsWith(docs+sep));
  if(hosted && url.pathname==='/registry.js') {
    const source=readFileSync(path,'utf8');
    assert.ok(source.includes('const hostedAudit = false;'));
    return route.fulfill({contentType:'application/javascript',
      body:source.replace('const hostedAudit = false;','const hostedAudit = true;')});
  }
  return route.fulfill({path});
}

test('the hosted project audit publishes expired checks as unknown after the release catalog barrier',async t=>{
  const page=await browserPage(t);
  let sendReleases;
  const catalogBarrier=new Promise(resolve=>{sendReleases=resolve;});
  t.after(sendReleases);
  const names=Object.keys(manifest.dependencies);
  const catalog={schema:1,published:now-300,packages:Object.fromEntries(names.map(name=>[name,{
    name,versions:{'1.0.0':{}},time:{'1.0.0':new Date((now-10000)*1000).toISOString()},
  }]))};
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/audit-data/osv-npm-v1.json')return route.fulfill({json:old});
    if(url.pathname==='/audit-data/releases-v1.json') {
      await catalogBarrier;
      return route.fulfill({json:catalog});
    }
    return files(route,url,{hosted:true});
  });

  await page.goto(site+'/audit.html?lang=en');
  const file=(name,data)=>({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  await page.locator('#shared-manifest').setInputFiles(file('package.json',manifest));
  await page.locator('#shared-lock').setInputFiles(file('package-lock.json',{name:manifest.name,lockfileVersion:3,packages:oldPackages}));
  await page.locator('#run-audit').click();
  await page.waitForFunction(()=>window.checked?.includes('empty') && window.checked.includes('found'));
  assert.match(await page.locator('#audit-status').innerText(),/Reading the OSV snapshot and release catalog/);
  await page.evaluate(expiry=>{window.clock=(expiry+1)*1000;},old.expires);
  sendReleases();

  await page.locator('#audit-status').getByText(/Audit incomplete/).waitFor();
  assert.match(await page.locator('#audit-status').innerText(),new RegExp('The OSV snapshot expired.*'+date(old.published)));
  assert.match(await page.locator('#security-coverage').innerText(),/0 \/ 3/);
  assert.match(await page.locator('#age-coverage').innerText(),/3 \/ 3/);
  const finding=page.locator('#findings > section > ul > li > details');
  assert.equal(await finding.count(),1);
  await finding.locator('summary').click();
  const source=finding.getByRole('link',{name:'Open source advisory'});
  await source.waitFor();
  assert.equal(await source.getAttribute('href'),'https://osv.dev/vulnerability/RETAINED-HIGH');
  assert.match(await finding.innerText(),/High/i);
  assert.match(await page.locator('#unknown-rows').textContent(),/Unconfirmed copy origin/);
  assert.deepEqual(errors,[]);
});

test('tree and package audits treat Worker messages delivered after expiry as unknown',async t=>{
  const page=await browserPage(t);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/audit-data/osv-npm-v1.json')return route.fulfill({json:old});
    if(url.pathname==='/audit-data/osv-npm-v1.json.gz') {
      return route.fulfill({contentType:'application/gzip',body:gzipSync(JSON.stringify(old))});
    }
    return files(route,url,{hosted:true});
  });
  const deliver=()=>page.evaluate(expiry=>{
    window.clock=(expiry+1)*1000;
    for(const check of window.heldChecks)check.deliver();
    return window.heldChecks.flatMap(check=>check.states);
  },old.expires);

  await page.goto(site+'/tree.html?lang=en');
  await page.evaluate(packs=>{
    window.holdChecks=true;
    const map=LabTreeAdvisories.forLock(packs);
    window.delayedLookups=Promise.all(['node_modules/safe','node_modules/pkg','node_modules/nested/node_modules/pkg']
      .map(path=>map.lookup(path)));
  },oldPackages);
  await page.waitForFunction(()=>window.heldChecks.length===3);
  assert.deepEqual((await deliver()).sort(),['empty','found','found']);
  const tree=await page.evaluate(()=>window.delayedLookups);
  assert.ok(tree.every(result=>result.state==='unknown' && result.source==='OSV · '+date(old.published) &&
    /The OSV snapshot has expired/.test(result.reason)));
  assert.deepEqual(tree.map(result=>result.entries.map(entry=>[entry.id,entry.level])),
    [[],[['RETAINED-HIGH','High']],[['RETAINED-HIGH','High']]]);
  assert.match(tree[2].reason,/public origin is unconfirmed/);

  const file=(name,data)=>({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  for(const [name,workerState] of [['safe','empty'],['pkg','found']]) {
    await page.goto(site+'/advisories.html?lang=en');
    await page.locator('#shared-manifest').setInputFiles(file('package.json',manifest));
    await page.locator('#shared-lock').setInputFiles(file('package-lock.json',{name:manifest.name,lockfileVersion:3,packages:oldPackages}));
    await page.locator('#query-button').waitFor();
    await page.evaluate(()=>{window.holdChecks=true;});
    await page.locator('#package').fill(name);
    await page.locator('#version').fill('1.0.0');
    await page.locator('#query-button').click();
    await page.waitForFunction(()=>window.heldChecks.length===1);
    assert.deepEqual(await deliver(),[workerState]);
    const status=page.locator('#query-status');
    await status.getByText(/The OSV snapshot has expired/).waitFor();
    assert.match(await status.innerText(),new RegExp(date(old.published)));
    assert.doesNotMatch(await status.innerText(),/No known advisories/);
    const finding=page.locator('#advisories > li > details');
    assert.equal(await finding.count(),name==='pkg' ? 1 : 0);
    if(name==='pkg') {
      assert.match(await finding.innerText(),/High/i);
      await finding.locator('summary').click();
      const source=finding.getByRole('link',{name:'Open source advisory'});
      await source.waitFor();
      assert.equal(await source.getAttribute('href'),'https://osv.dev/vulnerability/RETAINED-HIGH');
    }
  }
  assert.deepEqual(errors,[]);
});

test('the dependency map keeps dated positives after Worker loss and replaces them with a newer edition',async t=>{
  const page=await browserPage(t);
  let edition=old, phase='initial';
  const requests=[],errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.href===publicArchive || url.pathname==='/audit-data/osv-npm-v1.json.gz') {
      requests.push([phase,url.href]);
      if(!edition)return route.abort();
      return route.fulfill({contentType:'application/gzip',body:gzipSync(JSON.stringify(edition))});
    }
    return files(route,url);
  });

  await page.goto(site+'/tree.html?lang=en');
  const observations=()=>page.evaluate(async packs=>{
    window.map ??= LabTreeAdvisories.forLock(packs);
    const report=await Promise.all(['node_modules/pkg','node_modules/safe','node_modules/nested/node_modules/pkg']
      .map(path=>window.map.lookup(path)));
    return report.map(({state,entries,publicOrigin,source,reason})=>({state,ids:entries.map(entry=>entry.id),
      level:entries[0]?.level,publicOrigin:publicOrigin===true,source,reason}));
  },oldPackages);
  const original=await observations();
  assert.deepEqual(original.map(item=>item.state),['found','empty','unknown']);
  assert.deepEqual(original.map(item=>item.ids),[['RETAINED-HIGH'],[],['RETAINED-HIGH']]);
  assert.deepEqual(original.map(item=>item.publicOrigin),[true,true,false]);
  assert.ok(original.every(item=>item.source==='OSV · '+date(old.published)));
  assert.equal(await page.evaluate(()=>window.workers.length),1);

  phase='offline';edition=null;
  await page.evaluate(expiry=>{
    window.clock=(expiry+1)*1000;
    const worker=window.workers[0];
    worker.terminate();
    worker.dispatchEvent(new ErrorEvent('error',{cancelable:true}));
  },old.expires);
  const offline=await observations();
  assert.deepEqual(offline.map(item=>item.state),['unknown','unknown','unknown']);
  assert.deepEqual(offline.map(item=>item.ids),[['RETAINED-HIGH'],[],['RETAINED-HIGH']]);
  assert.equal(offline[0].level,'High');
  assert.equal(offline[0].source,'OSV · '+date(old.published));
  assert.equal(offline[0].publicOrigin,true);
  assert.match(offline[0].reason,/snapshot has expired.*could not be loaded/);
  assert.equal(offline[2].publicOrigin,false);
  assert.match(offline[2].reason,/public origin is unconfirmed/);
  assert.deepEqual(requests.filter(([name])=>name==='offline').map(([,url])=>url),
    [site+'/audit-data/osv-npm-v1.json.gz',publicArchive]);

  const otherLock=await page.evaluate(async packs=>{
    const map=LabTreeAdvisories.forLock(packs);
    return (await map.lookup('node_modules/pkg')).entries;
  },oldPackages);
  assert.deepEqual(otherLock,[]);

  phase='new';edition=fresh;
  await page.evaluate(()=>{window.clock+=61000;});
  const updated=await observations();
  assert.deepEqual(updated.map(item=>item.state),['empty','empty','unknown']);
  assert.ok(updated.every(item=>item.ids.length===0 && item.source==='OSV · '+date(fresh.published)));

  phase='offline-after-new';edition=null;
  await page.evaluate(expiry=>{
    window.clock=(expiry+1)*1000;
    const worker=window.workers.at(-1);
    worker.terminate();
    worker.dispatchEvent(new ErrorEvent('error',{cancelable:true}));
  },fresh.expires);
  const after=await observations();
  assert.ok(after.every(item=>item.state==='unknown' && item.ids.length===0));
  assert.deepEqual(errors,[]);
});
