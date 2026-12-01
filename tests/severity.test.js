'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {rating,sorted}=require('../docs/severity.js');
test('advisory ranking uses published severity or CVSS base score and puts unknown last',()=>{
  const critical=rating({severity:[{score:'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'}]});
  assert.deepEqual(critical,{level:'Critical',score:9.8});
  const medium=rating({database_specific:{severity:'MODERATE'}});
  const unknown=rating({severity:[{score:'CVSS:4.0/invalid'}]});
  assert.deepEqual(sorted([{id:'a',...medium},{id:'b',...unknown},{id:'c',...critical}]).map(r=>r.id),['c','a','b']);
});

test('CVSS 4.0 findings retain the vector and metric groups used for their numeric score',()=>{
  const vector='CVSS:4.0/AV:N/AC:L/AT:P/PR:N/UI:N/VC:N/VI:N/VA:L/SC:N/SI:N/SA:N';
  assert.deepEqual(rating({severity:[{type:'CVSS_V4',score:vector}]}),{
    level:'Medium',score:6.3,scoreVector:vector,scoreVersion:'4.0',scoreNomenclature:'CVSS-B',
  });
  const mixed=rating({severity:[{type:'CVSS_V4',score:vector},{type:'CVSS_V3',score:'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'}]});
  assert.deepEqual(mixed,{level:'Critical',score:9.8});
  const published=rating({database_specific:{severity:'HIGH'},severity:[{type:'CVSS_V4',score:vector}]});
  assert.equal(published.level,'High');assert.equal(published.score,6.3);
  assert.deepEqual(rating({severity:[{type:'CVSS_V4',score:vector+'/E:A/E:U'}]}),{level:'Unknown',score:null});
});
