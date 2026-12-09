'use strict';
(() => {
  const url='audit-data/osv-npm-v1.json';
  const publicCatalog='https://raw.githubusercontent.com/levencode-labs/deploom-playground/osv-data/osv-npm-v1.json.gz';
  const object=x=>x!==null && typeof x==='object' && !Array.isArray(x);
  const known=new WeakSet();
  const workers=new WeakMap();
  const openWorkers=new Set();
  const snapshots=new Map();
  const now=()=>Math.floor(Date.now()/1000);
  const workerUrl=typeof document==='object' && document.currentScript?.src;
  // The tree can keep two sources while refreshing one of them.
  const maxWorkers=3;
  const seconds=x=>Number.isSafeInteger(x) && x>0 && x<8640000000000;

  const sourceTimeout=15000, loadTimeout=30000;
  const maxArchiveBytes=16*1024*1024, maxJsonBytes=128*1024*1024;
  const maxSnapshotLifetime=7*86400;
  const sizeError=()=>Error('HOSTED_SNAPSHOT_SIZE');
  const timeoutError=()=>Error('HOSTED_SNAPSHOT_TIMEOUT');
  const expiredReason=t=>t('Срок действия снимка OSV истёк.','The OSV snapshot has expired.');
  const cancel=stream=>{if(stream)void stream.cancel().catch(()=>{});};

  function cachedSnapshot(source) {
    const index=snapshots.get(source);
    if(workers.get(index)?.failed()) {
      snapshots.delete(source);
      return;
    }
    return index;
  }

  async function load(signal, {publicTree=false}={}) {
    signal?.throwIfAborted();
    const deadline=performance.now()+loadTimeout;
    const location=window.location;
    let sources=['hosted'];
    if(publicTree && location?.origin==='https://deploom-migration-lab.beamyhorse.chatgpt.site') {
      sources=['local-archive','public-archive'];
    } else if(publicTree && location?.origin==='https://levencode-labs.github.io' && location.pathname.startsWith('/deploom-playground/')) {
      sources=['public-archive','local-archive'];
    }
    let latest, failure;
    for(const source of sources) {
      const cached=cachedSnapshot(source);
      if(cached?.fresh)return cached;
      try {
        const archive=source!=='hosted';
        const target=source==='public-archive'?publicCatalog:archive?url+'.gz':url;
        const downloaded=await attempt(target,archive,signal,deadline) ??
          await attempt(url+'.gz',true,signal,deadline);
        const current=cachedSnapshot(source);
        if(!current || downloaded.published>=current.published) {
          workers.get(current)?.retire();
          snapshots.set(source,downloaded);
        } else workers.get(downloaded)?.close();
      } catch(error) {
        signal?.throwIfAborted();
        failure=error;
      }
      const index=cachedSnapshot(source);
      if(index?.fresh)return index;
      if(index && (!latest || index.published>latest.published))latest=index;
    }
    if(latest)return latest;
    throw failure || Error('HOSTED_SNAPSHOT');
  }

  async function attempt(target, archive, parent, deadline) {
    parent?.throwIfAborted();
    const start=performance.now();
    const attemptDeadline=Math.min(deadline,start+sourceTimeout);
    if(attemptDeadline<=start)throw timeoutError();
    const controller=new AbortController(), {signal}=controller;
    const abort=()=>controller.abort(parent.reason);
    const expired=new Promise((_,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    });
    parent?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(()=>controller.abort(timeoutError()),attemptDeadline-start);
    try {
      return await Promise.race([readSnapshot(target,archive,signal,attemptDeadline),expired]);
    } catch(error) {
      // A terminated worker may still hold the transferred response stream open.
      controller.abort(error);
      throw error;
    } finally {
      clearTimeout(timer);
      parent?.removeEventListener('abort',abort);
    }
  }

  async function readJson(body, archive, signal, remainingBytes) {
    const input=body.getReader();
    const readInput=async()=>{
      const chunk=await input.read();
      if(remainingBytes!==null) {
        remainingBytes-=chunk.value?.byteLength ?? 0;
        if(remainingBytes<0 || chunk.done && remainingBytes!==0)throw sizeError();
      }
      return chunk;
    };
    let reader=input;
    const stop=()=>{cancel(reader);if(reader!==input)cancel(input);};
    signal.addEventListener('abort',stop,{once:true});
    try {
      const prefix=[];
      let length=0;
      if(archive) {
        // A .gz URL can be delivered as a raw gzip file or decoded by fetch.
        while(length<2) {
          const {done,value}=await readInput();
          signal.throwIfAborted();
          if(done)break;
          if(value.byteLength){prefix.push(value);length+=value.byteLength;}
        }
        const first=prefix[0], second=first?.byteLength===1?prefix[1]?.[0]:first?.[1];
        if(first?.[0]===0x1f && second===0x8b) {
          let bytes=0;
          const compressed=new ReadableStream({
            async pull(controller) {
              const {done,value}=prefix.length?{value:prefix.shift()}:await readInput();
              signal.throwIfAborted();
              if(done){controller.close();return;}
              bytes+=value.byteLength;
              if(bytes>maxArchiveBytes)throw sizeError();
              controller.enqueue(value);
            },
            cancel:()=>cancel(input),
          });
          reader=compressed.pipeThrough(new DecompressionStream('gzip')).getReader();
        }
      }
      const decoder=new TextDecoder('utf-8',{fatal:true});
      let bytes=0, json='';
      while(true) {
        const {done,value}=reader===input
          ? prefix.length?{value:prefix.shift()}:await readInput()
          : await reader.read();
        signal.throwIfAborted();
        if(done)break;
        bytes+=value.byteLength;
        if(bytes>maxJsonBytes)throw sizeError();
        json+=decoder.decode(value,{stream:true});
      }
      return JSON.parse(json+decoder.decode());
    } finally {
      signal.removeEventListener('abort',stop);
      stop();
      if(reader!==input)reader.releaseLock();
      input.releaseLock();
    }
  }

  function validate(index, timestamp) {
    if(!object(index) || index.schema!==1 || index.source!=='OSV' || index.coverage!=='npm-ecosystem' ||
      index.ecosystem!=='npm' || !seconds(index.published) || !seconds(index.expires) ||
      index.expires<=index.published || index.expires-index.published>maxSnapshotLifetime ||
      index.published>timestamp || !Number.isSafeInteger(index.rows) ||
      index.rows<1 || !object(index.packages))throw Error('HOSTED_SNAPSHOT');
    let rows=0;
    for(const entries of Object.values(index.packages)) {
      if(!Array.isArray(entries) || !entries.length)throw Error('HOSTED_SNAPSHOT');
      rows+=entries.length;
    }
    if(rows!==index.rows)throw Error('HOSTED_SNAPSHOT');
    return index;
  }

  function openWorker() {
    if(!workerUrl || typeof Worker!=='function')return;
    if(openWorkers.size>=maxWorkers)throw Error('HOSTED_SNAPSHOT');
    let worker;
    try {worker=new Worker(workerUrl);} catch {return;}
    openWorkers.add(worker);
    let nextId=0, failure, retired;
    const pending=new Map();
    const close=(error=Error('HOSTED_SNAPSHOT'))=>{
      worker.terminate();
      openWorkers.delete(worker);
      failure=error;
      for(const task of pending.values())task.reject(error);
    };
    worker.onerror=event=>{event.preventDefault();close();};
    worker.onmessageerror=()=>close();
    worker.onmessage=({data:{id,error,result}})=>{
      const task=pending.get(id);
      if(task)error?task.reject(Error(error)):task.resolve(result);
    };
    function request(data,signal,transfer=[]) {
      signal?.throwIfAborted();
      if(failure)return Promise.reject(failure);
      const id=++nextId;
      let stop;
      return new Promise((resolve,reject)=>{
        stop=()=>{
          reject(signal.reason);
          if(data.inputs && !failure)worker.postMessage({cancel:id});
        };
        signal?.addEventListener('abort',stop,{once:true});
        pending.set(id,{resolve,reject});
        worker.postMessage({...data,id},transfer);
      }).finally(()=>{
        signal?.removeEventListener('abort',stop);
        pending.delete(id);
        if(retired && !pending.size)close();
      });
    }
    function retire() {
      retired=true;
      if(!pending.size)close();
    }
    return {request,close,retire,failed:()=>!!failure};
  }

  async function parseSnapshot(body,archive,signal,deadline,rangeBytes) {
    const worker=openWorker();
    if(worker) {
      let ready=false;
      try {
        await worker.request({},signal);
        ready=true;
        const metadata=await worker.request({body,archive,rangeBytes},signal,[body]);
        signal.throwIfAborted();
        if(performance.now()>=deadline)throw timeoutError();
        workers.set(metadata,worker);
        return metadata;
      } catch(error) {
        worker.close();
        signal.throwIfAborted();
        if(ready && error.name!=='DataCloneError')throw error;
      }
    }
    const index=await readJson(body,archive,signal,rangeBytes);
    if(performance.now()>=deadline)throw timeoutError();
    return validate(index,now());
  }

  async function readSnapshot(target, archive, signal, deadline) {
    const published=target===publicCatalog;
    const options={method:'GET',mode:published?'cors':'same-origin',credentials:published?'omit':'same-origin',
      redirect:'error',referrerPolicy:'no-referrer',cache:'no-cache',signal};
    const ranged=archive && !published;
    // Fetch requests identity encoding with Range. Servers may return the entire archive as 200.
    if(ranged)options.headers={Range:`bytes=0-${maxArchiveBytes-1}`};
    const response=await fetch(target,options);
    if(signal.aborted || ![200,206].includes(response.status) || !response.body) {
      cancel(response.body);
      signal.throwIfAborted();
      if(!archive && response.status===404)return null;
      throw Error('HOSTED_SNAPSHOT');
    }
    // Fetch decodes HTTP encodings, and CORS can hide Content-Encoding.
    const encoding=response.headers.get('content-encoding')?.toLowerCase();
    const length=response.headers.get('content-length');
    const needsEncodedLength=encoding ? encoding!=='identity' : published;
    const transferred=Number(length);
    const limit=needsEncodedLength?maxArchiveBytes:maxJsonBytes;
    if(transferred>limit || needsEncodedLength && (!/^\d+$/.test(length) || transferred<=0)) {
      cancel(response.body);
      throw sizeError();
    }
    let rangeBytes=null;
    if(response.status===206) {
      const range=response.headers.get('content-range')?.match(/^bytes 0-(\d+)\/(\d+)$/i);
      const total=Number(range?.[2]);
      if(!ranged || needsEncodedLength || !total || total>maxArchiveBytes || Number(range[1])!==total-1 ||
        length!==null && (!/^\d+$/.test(length) || transferred!==total)) {
        cancel(response.body);
        throw Error('HOSTED_SNAPSHOT');
      }
      rangeBytes=total;
    }
    let index;
    try {
      index=await parseSnapshot(response.body,archive,signal,deadline,rangeBytes);
      signal.throwIfAborted();
    } catch(error) {
      cancel(response.body);
      throw error;
    }
    if(performance.now()>=deadline) {
      workers.get(index)?.close();
      throw timeoutError();
    }
    return trust(index);
  }

  function trust(index) {
    Object.defineProperties(index,{
      fresh:{get:()=>index.published<=now() && now()<index.expires},
      available:{get:()=>!workers.get(index)?.failed()},
    });
    known.add(index);
    return index;
  }
  // OSV compares prerelease versions by precedence, including a prerelease before a stable fix.
  const less=(a,b)=>treeSemver.satisfies(a,'<'+b,{includePrerelease:true});
  function affectedByRange(range,target) {
    if(!object(range) || !['SEMVER','ECOSYSTEM'].includes(range.type) || !Array.isArray(range.events))return null;
    let introduction=false, limited=false, beforeLimit=false, fixed=false, last=false;
    const sequence=[];
    for(const event of range.events) {
      if(!object(event) || Object.keys(event).length!==1)return null;
      const [type]=Object.keys(event), raw=event[type];
      if(!['introduced','fixed','last_affected','limit'].includes(type) || typeof raw!=='string')return null;
      if(type==='introduced')introduction=true;
      if(type==='limit' && raw==='*'){limited=true;beforeLimit=true;continue;}
      const first=type==='introduced' && raw==='0';
      const version=first?null:treeSemver.valid(raw);
      if(!first && !version)return null;
      if(type==='limit'){limited=true;beforeLimit ||= less(target,version);continue;}
      fixed ||= type==='fixed';last ||= type==='last_affected';
      sequence.push({type,version});
    }
    if(!introduction || fixed && last)return null;
    if(limited && !beforeLimit)return false;
    sequence.sort((a,b)=>{
      if(a.version===b.version)return Number(a.type!=='introduced')-Number(b.type!=='introduced');
      if(a.version===null)return -1;
      if(b.version===null)return 1;
      return less(a.version,b.version)?-1:1;
    });
    let affected=false;
    for(let i=0;i<sequence.length;i++){
      const {type,version}=sequence[i];
      if(i && version===sequence[i-1].version && type!==sequence[i-1].type && (type==='fixed' || sequence[i-1].type==='fixed'))return null;
      if(version===null){affected=true;continue;}
      if(type==='last_affected') {if(less(version,target))affected=false;}
      else if(!less(target,version))affected=type==='introduced';
    }
    return affected;
  }
  function match(record,version) {
    const versions=record.versions, ranges=record.ranges;
    if(Array.isArray(versions) && versions.includes(version))return true;
    let unknown=!Array.isArray(versions) || !Array.isArray(ranges) || versions.some(v=>typeof v!=='string');
    if(Array.isArray(ranges)) for(const range of ranges) {
      const result=affectedByRange(range,version);
      if(result===true)return true;
      if(result===null)unknown=true;
    }
    return unknown || !versions.length && !ranges.length ? null : false;
  }
  function findingDetails(index, entry) {
    const catalog = index.advisories;
    const details = object(catalog) && Object.hasOwn(catalog,entry.id) && object(catalog[entry.id])
      ? catalog[entry.id] : {};
    const text = key => typeof details[key] === 'string' ? details[key] : typeof entry[key] === 'string' ? entry[key] : '';
    const aliases = Array.isArray(details.aliases) ? details.aliases : entry.aliases;
    return {
      id: entry.id,
      source: 'OSV',
      href: 'https://osv.dev/vulnerability/' + encodeURIComponent(entry.id),
      summary: text('summary').slice(0,1200),
      published: text('published'),
      modified: text('modified'),
      aliases: Array.isArray(aliases) ? aliases.filter(alias => typeof alias === 'string') : [],
      ...LabSeverity.rating({database_specific:{severity:typeof entry.severity==='string'?entry.severity:undefined},
        severity:entry.severityScores ?? entry.severity}),
    };
  }
  async function checkAsync(index,rows,records,signal) {
    const worker=workers.get(index);
    if(!worker)return check(index,rows,records,signal);
    const inputs=rows.map(({name,version,localOnly,publicOrigin})=>({name,version,localOnly,publicOrigin}));
    const {checked,findings}=await worker.request({inputs,english:Lab.t(false,true)},signal);
    signal?.throwIfAborted();
    const expired=index.fresh ? '' : expiredReason(Lab.t);
    for(const [i, row] of rows.entries()) {
      const {reason,...result}=checked[i];
      if(reason===undefined)delete row.reason;
      else row.reason=reason;
      Object.assign(row,result);
      if(expired && row.lookedUp) {
        row.lookedUp=false;
        row.state='unknown';
        row.reason=reason ? expired+' '+reason : expired;
      }
    }
    for(const [id,finding] of findings) {
      const prior=records.get(id);
      records.set(id,prior?LabSeverity.sorted([prior,finding])[0]:finding);
    }
  }

  function check(index,rows,records,signal) {
    if(!known.has(index))throw Error('HOSTED_SNAPSHOT');
    signal?.throwIfAborted();
    for(const _ of checkRows(index,rows,records,Lab.t))signal?.throwIfAborted();
  }

  function* checkRows(index,rows,records,t) {
    for(const row of rows) {
      yield;
      row.ids=[];row.state='unknown';row.lookedUp=false;delete row.reason;
      if(row.localOnly || typeof row.name!=='string' || !row.name || typeof row.version!=='string' || !treeSemver.valid(row.version)) {
        row.reason=t('Нужны имя и точная версия пакета npm.','An npm package name and exact registry version are required.');continue;
      }
      const entries=Object.hasOwn(index.packages,row.name)?index.packages[row.name]:[];
      const matched=new Set(), unresolved=new Set();
      for(const entry of entries) {
        yield;
        if(!object(entry) || typeof entry.id!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9.:_-]{0,159}$/.test(entry.id)) {
          unresolved.add(null);continue;
        }
        if(entry.withdrawn || index.advisories?.[entry.id]?.withdrawn)continue;
        const result=match(entry,row.version);
        if(result===null){unresolved.add(entry.id);continue;}
        if(!result)continue;
        matched.add(entry.id);
        const finding=findingDetails(index,entry);
        const prior=records.get(entry.id);
        records.set(entry.id,prior?LabSeverity.sorted([prior,finding])[0]:finding);
      }
      for(const id of matched)unresolved.delete(id);
      row.ids=[...matched];
      row.lookedUp=index.fresh;
      if(!row.lookedUp)row.reason=expiredReason(t);
      else if(unresolved.size)row.reason=t('Для части записей OSV не удалось проверить диапазон версий.','Some OSV version ranges could not be evaluated.');
      else if(matched.size)row.state='found';
      else if(row.publicOrigin===true)row.state='empty';
      else row.reason=t('В публичном снимке нет совпадения. Происхождение пакета не подтверждено.','The public snapshot returned no match. The package’s public identity is unconfirmed.');
    }
  }
  if(typeof WorkerGlobalScope!=='undefined' && self instanceof WorkerGlobalScope) {
    self.window=self;
    importScripts('vendor/semver.js','vendor/cvss4.js','severity.js');
    let snapshot;
    const operations=new Map();
    self.onmessage=async({data:{id,body,archive,rangeBytes,inputs,english,cancel}})=>{
      if(cancel) {
        operations.get(cancel)?.abort();
        return;
      }
      try {
        let result;
        if(body) {
          snapshot=trust(validate(await readJson(body,archive,new AbortController().signal,rangeBytes),now()));
          result={published:snapshot.published,expires:snapshot.expires};
        } else if(inputs) {
          if(!snapshot)throw Error('HOSTED_SNAPSHOT');
          const controller=new AbortController();
          operations.set(id,controller);
          const records=new Map();
          const translate=(ru,en)=>english ? en : ru;
          let sliceEnd=performance.now()+8;
          for(const _ of checkRows(snapshot,inputs,records,translate)) {
            if(performance.now()<sliceEnd)continue;
            await new Promise(resolve=>setTimeout(resolve,0));
            if(controller.signal.aborted)return;
            sliceEnd=performance.now()+8;
          }
          result={checked:inputs.map(({state,lookedUp,reason,ids})=>({state,lookedUp,reason,ids})),findings:[...records]};
        }
        self.postMessage({id,result});
      } catch(error) {self.postMessage({id,error:error.message || 'HOSTED_SNAPSHOT'});}
      finally {operations.delete(id);}
    };
  } else {
    window.LabHostedAudit={load,check:(index,...args)=>workers.has(index)?checkAsync(index,...args):check(index,...args)};
  }
})();
