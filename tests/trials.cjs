'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const {example} = require('../docs/trials-model.js');

async function run() {
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  try {
    const page = await browser.newPage({viewport:{width:1280, height:850}, offline:true});
    page.setDefaultTimeout(4500);
    const requests = [], errors = [];
    page.on('request', r => requests.push(r.url()));
    page.on('pageerror', e => errors.push(e.message));
    const visit = lang => page.goto(pathToFileURL(path.resolve(__dirname, '../docs/trials.html')).href + '?lang=' + lang);
    const select = data => page.locator('#files').setInputFiles(data.map((body,i) => ({
      name:'private-' + i + '.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(body))
    })));
    const state = () => page.evaluate(() => JSON.stringify([{...localStorage},{...sessionStorage}]));
    await visit('en');
    assert.equal(await page.locator('h1').textContent(), 'Compare migrations');
    assert.equal(await page.locator('#verdict').textContent(), 'Review option 2 first');
    assert.equal(await page.locator('script[src="project.js"]').count(), 0);
    assert.equal(await page.locator('.trial-card').count(), 2);
    const before = await state(), count = requests.length;
    const files = example();
    files[0].note = '<img src="https://invalid.example/private">';
    await select(files.slice().reverse());
    await page.getByText('Local files', {exact:true}).waitFor();
    await page.locator('.trial-card summary').click();
    assert.match(await page.locator('.trial-card details').innerText(), /src\/cart.tsx:12:8/);
    assert.doesNotMatch(await page.locator('main').innerText(), /private/);
    files[2].review.sourceKey = '1'.repeat(32);
    await select(files);
    await page.getByText(/Different baselines/).waitFor();
    assert.equal(await page.locator('.trial-card').count(), 0);
    await select([{bad:'<script>alert(1)</script>'}]);
    await page.getByText(/Reports do not match/).waitFor();
    await select(['a'.repeat(4 * 1024 ** 2)]);
    await page.getByText(/Up to 9 files/).waitFor();
    assert.equal(requests.length, count);
    assert.equal(await state(), before);
    await page.setViewportSize({width:390,height:844});
    await visit('ru');
    assert.equal(await page.locator('#origin').textContent(), 'Учебный пример');
    assert.match(await page.locator('#reason').textContent(), /0 против 3/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.locator('#partial').click();
    assert.equal(await page.locator('.preferred').count(), 0);
    assert.match(await page.locator('#reason').textContent(), /вариант 2/);
    await page.locator('#clear').click();
    assert.equal(await page.locator('#result').isHidden(), true);
    assert.equal(await page.locator('#result').textContent().then(s => s.includes('cart.tsx')), false);
    assert.deepEqual(errors, []);
    assert.deepEqual(requests.filter(url => /^https?:/.test(url)), []);
  } finally { await browser.close(); }
}
run().catch(error => {console.error(error); process.exitCode = 1;});
