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
  const unexpected = [];
  t.after(() => assert.deepEqual(unexpected, []));
  const config = { channelOrder: [20, 10], playlist: noPlaylist ? undefined : '/playlist', directStreams: { 99: url } };
  await page.route('**/*', route => {
    const req = route.request();
    const parsed = new URL(req.url());
    const file = parsed.pathname;
    if (parsed.hostname !== 'tv.test' || file === '/playlist') unexpected.push(req.url());
    const json = body => route.fulfill({ json: body });
    switch (file) {
      case '/index.html':
      case '/tv.css':
      case '/channels.js':
      case '/relay.js':
      case '/tv.js': return route.fulfill({ path: root + file });
      case '/config.js': return route.fulfill({ contentType: 'text/javascript',
        body: 'window.IPTV_CONFIG=' + JSON.stringify(config) });
      case '/playlist': return route.fulfill({ body: playlist });
      case '/api/accounts/token/': return json({ access: 'test' });
      case '/api/channels/channels/': return json([
        { id: 20, uuid: 'b', name: 'Second', tvg_id: 'sweet-20', channel_number: 1002, streams: [2] },
        { id: 10, uuid: 'a', name: 'First', tvg_id: 'sweet-10', channel_number: 1001, streams: [3] },
        { id: 30, uuid: 'other', name: 'First', tvg_id: 'a', streams },
        { id: 40, uuid: 'old', name: 'Other', tvg_id: 'b', streams: [4] }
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
  await page.waitForSelector('#player');
  return { page, leases };
}

async function start(page, src) {
  await page.waitForFunction(url => video.src === url, src);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
}

test('only SWEET.TV proxies can autoplay without a relay, regardless of old stream preferences', async t => {
  for (const options of [{}, { streams: [1] }, { noPlaylist: true }, { streams: [1, 99] }]) {
    const { page, leases } = await live(t, { ...options, ready: true });
    assert.deepEqual(await page.locator('#channels button').allTextContents(), ['1   First', '2   Second']);
    assert.equal(await page.evaluate(() => localStorage.lastChannel), undefined);
    await start(page, buffer);
    await page.clock.fastForward(36000);
    assert.equal(await page.evaluate(() => localStorage.lastChannel), 'sweet-10');
    assert.equal(await page.isVisible('#player'), true);
    assert.equal(leases[0], 'a');
  }
});

test('a stalled server never opens a configured external link', async t => {
  const { page, leases } = await live(t);
  await page.clock.fastForward(1800);
  assert.equal(await page.evaluate(() => video.src), '');
  await page.clock.fastForward(36000);
  assert.equal(await page.isVisible('#player'), false);
  await page.waitForFunction(() => document.getElementById('message').textContent.includes('Nem indult'));
  assert.equal(leases[0], 'a');
});

test('no frames after tuning releases the buffer and leaves the last working channel intact', async t => {
  for (const ready of [true, false]) {
    const { page, leases } = await live(t, { ready });
    if (ready) await start(page, buffer);
    else await page.evaluate(() => localStorage.setItem('lastChannel', 'sweet-10'));
    const release = page.waitForResponse(r => r.request().method() === 'PUT' && r.request().postDataJSON().tvs.lg.uuid === null);
    const tuning = page.waitForResponse(response => {
      const req = response.request();
      return req.method() === 'PUT' && req.postDataJSON().tvs.lg.uuid === 'b';
    });
    await page.keyboard.press('PageUp');
    await (await release).finished();
    await page.clock.fastForward(7000);
    await tuning;
    if (ready) await page.waitForFunction(url => video.src === url, buffer);
    const released = page.waitForRequest(req => req.method() === 'PUT' && req.postDataJSON().tvs.lg.uuid === null);
    await page.clock.fastForward(36000);
    await released;
    assert.equal(await page.isVisible('#player'), false);
    assert.match(await page.textContent('#message'), /Nem indult el az élő adás/);
    assert.equal(await page.evaluate(() => localStorage.lastChannel), 'sweet-10');
    assert.deepEqual(leases.slice(0, 3), ['a', null, 'b']);
  }
});

test('switching away from a loading channel cannot close the next channel', async t => {
  const { page } = await live(t, { ready: true });
  const release = page.waitForResponse(r => r.request().method() === 'PUT' && r.request().postDataJSON().tvs.lg.uuid === null);
  await page.keyboard.press('PageUp');
  await (await release).finished();
  await page.clock.fastForward(7000);
  await page.waitForFunction(() => document.getElementById('player-title').textContent.includes('Second'));
  await start(page, buffer);
  await page.clock.fastForward(36000);
  assert.equal(await page.evaluate(() => localStorage.lastChannel), 'sweet-20');
  assert.equal(await page.isVisible('#player'), true);
});
