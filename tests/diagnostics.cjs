'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const docs = path.resolve(__dirname, '../docs');

async function run() {
  const { reports } = JSON.parse(await fs.readFile(path.join(__dirname, 'fixtures/diagnostics/source-contract.json'), 'utf8'));
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname.replace(/^\/lab\//, '/');
    const file = path.resolve(docs, '.' + pathname);
    if (!file.startsWith(docs + path.sep)) return res.writeHead(404).end();
    try {
      const content = await fs.readFile(file);
      res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html;charset=utf-8', '.js': 'text/javascript',
        '.css': 'text/css', '.svg': 'image/svg+xml' })[path.extname(file)] || 'application/octet-stream' });
      res.end(content);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  let browser, context;
  try {
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      args: ['--no-proxy-server'] });
    context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const requests = [], errors = [];
    page.on('request', request => requests.push(request.url()));
    page.on('pageerror', error => errors.push(error.message));
    await context.route(/^https?:/, route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    const visit = lang => page.goto(base + '/lab/diagnostics.html?lang=' + lang, { waitUntil: 'networkidle' });
    const state = () => page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
    async function importReport(report, name = 'diagnostic.json') {
      await page.locator('#diagnostic-file').setInputFiles({ name, mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(report)) });
      await page.locator('#diagnostic-report:not([hidden])').waitFor();
    }
    await visit('en');
    assert.equal(await page.locator('h1').textContent(), 'DepLoom diagnostics');
    assert.equal(await page.locator('script[src="project.js"]').count(), 0);
    assert.equal(await page.locator('#shared-lock').count(), 0);
    const storageBefore = await state();
    const before = requests.length;
    for (const [name, report] of Object.entries(reports)) {
      await importReport(report, name + '.json');
      assert.equal(await page.locator('#diagnostic-summary .diagnostic-status').textContent(), report.status, name);
      for (const [source, original] of Object.entries(report.sources)) {
        const card = page.locator('.diagnostic-source').filter({ has: page.locator('h3', { hasText: new RegExp('^' + source + '$') }) });
        assert.equal(await card.locator('.diagnostic-status').textContent(), original.status, name + '/' + source);
        const content = await card.textContent();
        if (original.reason) assert.ok(content.includes(original.reason), name + '/reason');
        if (original.diagnosis?.code) assert.ok(content.includes(original.diagnosis.code), name + '/diagnosis');
        for (const [axis, value] of Object.entries(original.dimensions || {})) {
          assert.equal(await card.locator('[data-dimension="' + axis + '"] dd').textContent(), value, name + '/' + axis);
        }
        const times = await card.locator('.diagnostic-source-times').textContent();
        for (const key of ['issuedAt', 'expiresAt', 'publishedAt', 'checkedAt']) {
          if (original[key] !== undefined && original[key] !== null) {
            assert.ok(times.includes(String(original[key])), name + '/' + key);
            if (typeof original[key] === 'number') assert.ok(times.includes(new Date(original[key] * 1000).toISOString()), name + '/' + key + '/UTC');
          }
        }
        const coverage = await card.locator('.diagnostic-source-coverage').textContent();
        if (original.coverage) {
          for (const key of ['packages', 'recipientVerification', 'nativePlatformCoverage', 'browserCoverage']) {
            if (original.coverage[key] !== undefined) assert.ok(coverage.includes(String(original.coverage[key])), name + '/' + key);
          }
          for (const manager of original.coverage.declaredManagers || []) assert.ok(coverage.includes(manager));
          for (const [level, count] of Object.entries(original.coverage.evidenceLevels || {})) assert.ok(coverage.includes(level + ': ' + count));
        }
      }
      for (const action of report.nextActions || []) {
        assert.ok((await page.locator('#diagnostic-actions').textContent()).includes(action.action), name + '/nextAction');
      }
    }
    const genericSource = structuredClone(reports.signed_fresh);
    genericSource.sources.knowledgeV4 = genericSource.sources.knowledgeV2;
    delete genericSource.sources.knowledgeV2;
    await importReport(genericSource);
    assert.equal(await page.locator('.diagnostic-source[data-source="knowledgeV4"] .diagnostic-status').textContent(), 'READY');
    assert.ok((await page.locator('.diagnostic-source[data-source="knowledgeV4"] .diagnostic-source-coverage').textContent()).includes('NOT_INFERRED'));
    await importReport(reports.transport_history);
    const history = page.locator('.diagnostic-source[data-source="knowledgeV2"] .diagnostic-history');
    await history.locator('summary').click();
    assert.ok((await history.textContent()).includes('UNKNOWN'));
    assert.ok((await history.textContent()).includes('HTTP 200'));
    assert.ok((await history.textContent()).includes('HTTP 304'));
    assert.ok((await history.textContent()).includes('503'));
    assert.equal(await page.locator('.diagnostic-source[data-source="knowledgeV2"] .diagnostic-status').textContent(), 'READY');
    assert.ok((await page.locator('#diagnostic-runtime').textContent()).includes('CONTRACT_TEST_FIXTURE'));
    assert.ok((await page.locator('#diagnostic-skill').textContent()).includes('NOT_OBSERVED'));
    const hostile = structuredClone(reports.healthy);
    const markup = '<img src="https://report.example.invalid/leak" onerror="window.reportExecuted=true">';
    hostile.sources.knowledgeV2.diagnosis.explanation = markup;
    hostile.sources.knowledgeV2.url = 'https://report.example.invalid/private-url-canary';
    hostile.runtime.pythonExecutable = '/private/path-canary/python';
    hostile.runtime.installOrigin.url = 'https://report.example.invalid/private-url-canary';
    await importReport(hostile);
    assert.ok((await page.locator('#diagnostic-report').textContent()).includes(markup));
    assert.equal(await page.locator('#diagnostic-report img, #diagnostic-report a').count(), 0);
    assert.equal(await page.evaluate(() => window.reportExecuted), undefined);
    assert.ok(!(await page.locator('#diagnostic-report').textContent()).includes('path-canary'));
    assert.ok(!(await page.locator('#diagnostic-report').textContent()).includes('private-url-canary'));
    assert.equal(await state(), storageBefore, 'File import must not persist the report');
    assert.equal(requests.length, before, 'File import and rendering must not make any request');
    await page.locator('#diagnostic-clear').click();
    assert.equal(await page.locator('#diagnostic-report').textContent(), '');
    assert.equal(await page.locator('#diagnostic-report').isVisible(), false);
    assert.equal(await page.locator('#diagnostic-file').inputValue(), '');
    assert.equal(await state(), storageBefore);
    for (const [name, buffer, message] of [
      ['oversize.json', Buffer.alloc(131073, 32), 'exceeds 128 KiB'],
      ['invalid.json', Buffer.from('{'), 'not valid JSON'],
      ['future.json', Buffer.from(JSON.stringify({ ...reports.healthy, schemaVersion: 2 })), 'version is unsupported'],
      ['unsafe.json', Buffer.from(JSON.stringify(reports.healthy).replace('"sources":{', '"sources":{"__proto__":{"polluted":true},')), 'structure are unsupported'],
    ]) {
      await importReport(reports.healthy);
      await page.locator('#diagnostic-file').setInputFiles({ name, mimeType: 'application/json', buffer });
      await page.locator('#diagnostic-message[data-error="true"]').waitFor();
      assert.ok((await page.locator('#diagnostic-message').textContent()).includes(message), name);
      assert.equal(await page.locator('#diagnostic-report').textContent(), '', name + ': no stale verdict');
    }
    assert.equal(requests.length, before, 'Rejected imports must not make requests');
    assert.equal(await page.evaluate(() => ({}).polluted), undefined);
    await page.setViewportSize({ width: 390, height: 844 });
    await visit('ru');
    await importReport(reports.signed_expired);
    assert.equal(await page.locator('h1').textContent(), 'Диагностика DepLoom');
    assert.ok((await page.locator('#diagnostic-sources').textContent()).includes('Срок действия'));
    assert.ok((await page.locator('#diagnostic-actions').textContent()).includes('Следующие действия из отчёта'));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'Mobile view must not overflow');
    await page.getByRole('combobox', { name: 'Язык' }).selectOption('en');
    await page.getByRole('combobox', { name: 'Language' }).waitFor();
    assert.equal(await page.locator('#diagnostic-report').textContent(), '', 'Navigation must not retain an imported report');
    const nav = page.locator('header nav');
    await nav.locator('summary').filter({ hasText: /^Tools$/ }).click();
    assert.equal(await nav.getByRole('link', { name: 'DepLoom diagnostics', exact: true }).getAttribute('aria-current'), 'page');
    await nav.getByRole('link', { name: 'Overview', exact: true }).click();
    await page.waitForURL(url => url.pathname.endsWith('/index.html') && url.searchParams.get('lang') === 'en');
    const link = page.getByRole('link', { name: 'Read a local DepLoom diagnostic', exact: true });
    await link.waitFor();
    assert.equal(new URL(await link.getAttribute('href')).searchParams.get('lang'), 'en');
    await link.click();
    await page.waitForURL(url => url.pathname.endsWith('/diagnostics.html') && url.searchParams.get('lang') === 'en');
    await page.locator('#diagnostic-file').waitFor();
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ status: 'PASS', reports: Object.keys(reports).length,
      browser: browser.version(), playwright: require((process.env.PLAYWRIGHT_MODULE || 'playwright') + '/package.json').version,
      browserSelection: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? 'EXPLICIT_EXECUTABLE_DEV_CHECK' : 'PINNED_PLAYWRIGHT_BROWSER',
      checks: ['source-verdict-parity', 'independent-dimensions', 'reported-times-and-coverage', 'generic-source-name', 'http-history', 'no-import-requests', 'no-report-storage',
        'text-only-rendering', 'private-field-omission', 'rejected-input-clears-verdict', 'en-ru', 'mobile', 'navigation'] }));
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
