'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');

test('disposable Playground regression gate control', () => {
  assert.fail('Intentional control failure. This test is disposable.');
});
