// Exercise the webOS player's source selection and timers without a TV or a live feed.
'use strict';
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../tools/dispatcharr-tv/webos');
const primary = 'https://stream.test/preferred.m3u8?quality=hd';
const imported = 'https://stream.test/imported.m3u8';
const playlist = '#EXTM3U\n#EXTINF:-1 tvg-id="a",First\n' + imported;
const buffer = '/logos/lg-dispatcharr-ts/' + 'a'.repeat(32) + '/index.m3u8';
let browser;

before(async () => { browser = await chromium.launch(); });
after(async () => { if (browser) await browser.close(); });

async function live(t, { streams = [99, 1], url = primary, noPlaylist = false, ready = false } = {}) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.addInitScript(() => {
    // Let each test decide when the native decoder produces its first frame.
    const media = HTMLMediaElement.prototype;
    Object.defineProperty(media, 'src', {
      get() { return this.dataset.source || ''; },
      set(value) { this.dataset.source = value; }
    });
    media.load = function () {};
    media.play = function () { return Promise.resolve(); };
  });
  const leases = [];
  const config = { playlist: noPlaylist ? undefined : '/playlist', directStreams: { 99: url } };
  await page.route('**/*', route => {
    const req = route.request();
    const file = new URL(req.url()).pathname;
    const json = body => route.fulfill({ json: body });
    switch (file) {
      case '/index.html':
      case '/tv.css':
      case '/channels.js':
      case '/sweet.js':
      case '/tv.js': return route.fulfill({ path: root + file });
      case '/config.js': return route.fulfill({ contentType: 'text/javascript',
        body: 'window.IPTV_CONFIG=' + JSON.stringify(config) });
      case '/playlist': return route.fulfill({ body: playlist });
      case '/api/accounts/token/': return json({ access: 'test' });
      case '/api/channels/channels/': return json([
        { id: 20, uuid: 'b', name: 'Second', tvg_id: 'b', streams: [2] },
        { id: 10, uuid: 'a', name: 'First', tvg_id: 'a', streams }
      ]);
      case '/api/channels/recordings/':
      case '/api/epg/epgdata/': return json([]);
      case '/api/accounts/users/me/app-data/lg_dispatcharr_timeshift_req/':
        leases.push(req.postDataJSON().tvs.lg.uuid);
        return json({});
      case '/api/accounts/users/me/app-data/lg_dispatcharr_timeshift/':
        return json({ buffers: { a: { ready, url: buffer }, b: { ready, url: buffer } } });
      default: return route.abort();
    }
  });
  await page.goto('http://tv.test/index.html');
  await page.click('[data-channel="10"]');
  return { page, leases };
}

async function start(page, src) {
  await page.waitForFunction(url => video.src === url, src);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
}

test('preferred stream starts directly even without the source M3U and preserves import order', async t => {
  const { page, leases } = await live(t, { noPlaylist: true });
  assert.match(await page.textContent('[data-channel="10"]'), /^1\s+First/);
  assert.equal(await page.evaluate(() => localStorage.lastChannel), undefined);
  await start(page, primary);
  await page.clock.fastForward(25000);
  assert.equal(await page.evaluate(() => localStorage.lastChannel), '10');
  assert.equal(await page.isVisible('#player'), true);
  assert.equal(leases[0], 'a');
});

test('a configured replacement takes precedence over the stale playlist', async t => {
  const { page } = await live(t);
  await start(page, primary);
  assert.equal(await page.evaluate(() => localStorage.lastChannel), '10');
});

test('single imported stream keeps its fast direct start', async t => {
  const { page } = await live(t, { streams: [1] });
  await start(page, imported);
});

test('reordered sources and invalid links stay on the Dispatcharr buffer', async t => {
  for (const options of [{ streams: [1, 99] }, { url: 'file:///bad.m3u8' }]) {
    const { page } = await live(t, { ...options, ready: true });
    await start(page, buffer);
    assert.equal(await page.evaluate(() => localStorage.lastChannel), '10');
  }
});

test('a stalled direct start switches to a ready buffer and cancels the startup deadline', async t => {
  const { page } = await live(t, { ready: true });
  assert.equal(await page.evaluate(() => video.src), primary);
  await page.clock.fastForward(8500);
  assert.equal(await page.isVisible('#transport'), true);
  await start(page, buffer);
  await page.clock.fastForward(25000);
  assert.equal(await page.isVisible('#player'), true);
  assert.equal(await page.textContent('#message'), '');
});

test('no frames after tuning releases the buffer and leaves the last working channel intact', async t => {
  for (const ready of [true, false]) {
    const { page, leases } = await live(t, { ready });
    await start(page, primary);
    const tuning = page.waitForResponse(response => {
      const req = response.request();
      return req.method() === 'PUT' && req.postDataJSON().tvs.lg.uuid === 'b';
    });
    await page.keyboard.press('PageUp');
    await tuning;
    if (ready) await page.waitForFunction(url => video.src === url, buffer);
    const released = page.waitForRequest(req => req.method() === 'PUT' && req.postDataJSON().tvs.lg.uuid === null);
    await page.clock.fastForward(21000);
    await released;
    assert.equal(await page.isVisible('#player'), false);
    assert.match(await page.textContent('#message'), /Nem indult el az élő adás/);
    assert.equal(await page.evaluate(() => localStorage.lastChannel), '10');
    assert.deepEqual(leases.slice(0, 3), ['a', null, 'b']);
  }
});

test('switching away from a loading channel cannot close the next channel', async t => {
  const { page } = await live(t, { ready: true });
  await page.keyboard.press('PageUp');
  await start(page, buffer);
  await page.clock.fastForward(25000);
  assert.equal(await page.evaluate(() => localStorage.lastChannel), '20');
  assert.equal(await page.isVisible('#player'), true);
});
