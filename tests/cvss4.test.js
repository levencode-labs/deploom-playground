'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const cvss4=require('../docs/vendor/cvss4.js');
const fixture=require('./fixtures/cvss4-reference.json');
const base='CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:H/SI:H/SA:H';

test('CVSS 4.0 agrees with all FIRST MacroVectors and the retained diverse reference subset',()=>{
  assert.equal(fixture.cases.length,336);
  for(const entry of fixture.cases) {
    assert.equal(cvss4.score(entry.vector),entry.score,entry.source+':'+entry.line+' '+entry.vector);
  }
});

test('CVSS 4.0 validates metric presence, values, order and uniqueness before scoring',()=>{
  const invalid=[null,{},[],4,'','CVSS:4.0','CVSS:4.0/invalid',base+'/',base+'\n',' '+base,
    base.replace('CVSS:4.0','CVSS:4.1'),base.replace('/AT:N',''),base.replace('/SA:H',''),
    base.replace('AV:N','AV:X'),base.replace('UI:N','UI:R'),base.replace('SI:H','SI:S'),
    base.replace('AV:N/AC:L','AC:L/AV:N'),base.replace('UI:N','ui:N'),base.replace('AV:N','AV:N:extra'),
    base+'/E:A/E:U',base+'/CR:L/E:P',base+'/unknown:N',base+'/__proto__:N',base+'/constructor:N',
    base+'/S:?',base+'/U:RED',base+'/U:Green/E:A',base+' '.repeat(513)];
  for(const value of invalid) {
    assert.equal(cvss4.score(value),null,String(value));
    assert.equal(cvss4.nomenclature(value),null,String(value));
  }
});

test('threat and environmental metrics affect the score while supplemental metrics do not',()=>{
  assert.equal(cvss4.score(base),10);
  assert.equal(cvss4.score(base+'/E:P'),9.3);
  assert.equal(cvss4.score(base+'/E:U'),9.1);
  assert.equal(cvss4.score(base+'/E:X/CR:X/IR:X/AR:X'),10);
  assert.equal(cvss4.score(base+'/MVC:N/MVI:N/MVA:N/MSC:N/MSI:N/MSA:N'),0);
  assert.equal(cvss4.score(base+'/S:P/AU:Y/R:I/V:C/RE:H/U:Red'),10);
  for(const [suffix,expected] of [['','CVSS-B'],['/E:U','CVSS-BT'],['/CR:L','CVSS-BE'],
    ['/E:U/CR:L','CVSS-BTE'],['/E:X/CR:X/IR:X/AR:X','CVSS-B'],['/S:P','CVSS-B']]) {
    assert.equal(cvss4.nomenclature(base+suffix),expected);
  }
});

test('browser scorer is isolated and does not leave upstream temporary globals behind',()=>{
  const context=vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../docs/vendor/cvss4.js'),'utf8'),context);
  for(const entry of fixture.cases)assert.equal(context.LabCvss4.score(entry.vector),entry.score);
  assert.deepEqual(Object.keys(context),['LabCvss4']);
  assert.equal(Object.isFrozen(context.LabCvss4),true);
});
