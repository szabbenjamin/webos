// Device login and media selection use simulated SWEET.TV responses. No subscription or TV needed.
'use strict';
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../../tools/dispatcharr-tv/webos');
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { if (browser) await browser.close(); });

async function app(t, options = {}) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const state = { page, calls: [], leases: [], errors: [], refreshes: 0 };
  page.on('pageerror', e => state.errors.push(e.message));
  t.after(() => assert.deepEqual(state.errors, []));
  await page.clock.install();
  await page.addInitScript(opts => {
    if (opts.signedIn) localStorage.setItem('sweetTV.session', JSON.stringify({
      access: 'first', refresh: 'private', device: { uuid: 'lg' }, until: Date.now() + 600000
    }));
    if (opts.last) localStorage.setItem('lastChannel', opts.last);
    const media = HTMLMediaElement.prototype;
    for (const prototype of [media, HTMLSourceElement.prototype]) {
      Object.defineProperty(prototype, 'src', {
        get() { return this.dataset.source || ''; },
        set(value) { this.dataset.source = value; }
      });
    }
    // Chromium automatically selects a source on insertion, even when load() is stubbed.
    document.addEventListener('error', event => {
      if (event.target instanceof HTMLSourceElement && event.isTrusted) event.stopImmediatePropagation();
    }, true);
    media.load = function () {};
    media.play = function () { return Promise.resolve(); };
    window.dashCalls = [];
    navigator.requestMediaKeySystemAccess = () => Promise.reject(new Error('Unexpected real EME request'));
    function MediaPlayer() {
      return { create: () => ({
        on() {}, initialize() {},
        setProtectionData(data) { dashCalls.push(data); },
        attachSource(src) { dashCalls.push(src); },
        reset() { dashCalls.push('reset'); }
      }) };
    }
    MediaPlayer.events = { ERROR: 'error' };
    window.dashjs = { MediaPlayer };
  }, options);
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    const json = body => route.fulfill({ json: body });
    if (url.hostname === 'api.sweet.tv') {
      const file = url.pathname;
      state.calls.push({ file, data: req.postDataJSON(), token: req.headers().authorization });
      const now = Math.floor(Date.now() / 1000);
      switch (file) {
        case '/SigninService/Start.json': return json({ result: 'OK', auth_code: '12345' });
        case '/SigninService/GetStatus.json':
          if (options.tempError && !state.failed) {
            state.failed = true;
            return route.fulfill({ status: 500, json: { code: 13 } });
          }
          return json({ result: 'COMPLETED', access_token: 'first', refresh_token: 'private' });
        case '/SigninService/Logout.json': return json({ result: 'OK' });
        case '/AuthenticationService/Token.json':
          state.refreshes++;
          return json({ access_token: 'second', refresh_token: 'rotated', expires_in: 3600 });
        case '/TvService/GetChannels.json':
          if (options.unavailable) return route.abort();
          if (options.expired && req.headers().authorization === 'Bearer first') return json({ status: 'NoAuth' });
          return json({ status: 'OK', list: [
            { id: 8, name: 'RTL', available: true, epg: [
              { id: 51, time_start: now - 60, time_stop: now + 60, text: 'Now' },
              { id: 52, time_start: now + 60, time_stop: now + 120, text: 'Next' }
            ] },
            { id: 7, name: 'Not subscribed', available: false },
            { id: 8, name: 'Repeated' },
            { id: 9, name: 'TV2' },
            { id: 11, name: 'Unavailable' }
          ] });
        case '/TvService/OpenStream.json': {
          const id = req.postDataJSON().channel_id;
          if (id === 11) return json({ result: 'NotAllowed' });
          const reply = () => json({ result: 'OK',
            http_stream: { host: { address: 'cdn.test' }, url: id === 8 ? '/stream/opaque' : '/b.mpd' },
            ...(options.unknownDrm ? { scheme: 'HTTP_DASH', drm_type: 'UNSUPPORTED' }
              : id === 8 ? { scheme: 'HTTP_HLS' } : { scheme: 'HTTP_DASH',
              drm_type: 'DRM_WIDEVINE', license_server: 'https://license.test/provider' }) });
          if (options.hold && id === 8) { state.reply = reply; return; }
          return reply();
        }
      }
      return route.abort();
    }
    if (url.pathname.startsWith('/api/') && options.offline) return route.abort();
    switch (url.pathname) {
      case '/index.html':
      case '/tv.css':
      case '/sweet.js':
      case '/tv.js': return route.fulfill({ path: root + url.pathname });
      case '/config.js': return route.fulfill({ contentType: 'text/javascript', body: 'window.IPTV_CONFIG={}' });
      case '/api/accounts/token/': return json({ access: 'dispatch' });
      case '/api/channels/channels/': return json([{ id: 8, name: 'Normal', uuid: 'original' }]);
      case '/api/channels/recordings/':
      case '/api/epg/epgdata/': return json([]);
      case '/api/accounts/users/me/app-data/lg_dispatcharr_timeshift_req/':
        state.leases.push(req.postDataJSON().tvs.lg.uuid);
        return json({});
      default: return route.abort();
    }
  });
  await page.goto('http://tv.test/index.html');
  if (!options.last && !options.offline) await page.waitForSelector('#channels [data-channel="8"]');
  return state;
}

test('device code, entire entitled list, now/next, HLS, Widevine and no Dispatcharr recording', async t => {
  const s = await app(t);
  const { page } = s;
  await page.click('#sweet-tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#sweet-code');
  assert.equal(await page.textContent('#sweet-code'), '12345');
  await page.clock.fastForward(3100);
  await page.waitForSelector('#detail [data-program="52"]');
  assert.deepEqual(await page.locator('#channels button').allTextContents(), ['1   RTL', '2   TV2', '3   Unavailable']);
  assert.match(await page.textContent('#detail'), /Now.*Next/);
  assert.equal(await page.locator('#manual').count(), 0);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => video.firstElementChild?.src === 'https://cdn.test/stream/opaque');
  assert.equal(await page.getAttribute('video source', 'type'), 'application/x-mpegURL');
  assert.equal(await page.isVisible('#record'), false);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  assert.equal(await page.evaluate(() => localStorage.lastChannel), 'sweet-8');
  await page.keyboard.press('PageUp');
  await page.waitForFunction(() => dashCalls.length === 2);
  assert.equal(await page.locator('video source').count(), 0);
  assert.deepEqual(await page.evaluate(() => dashCalls), [
    { 'com.widevine.alpha': { serverURL: 'https://license.test/provider' } }, 'https://cdn.test/b.mpd'
  ]);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.clock.fastForward(21000);
  await page.keyboard.press('Escape');
  assert.equal(await page.isVisible('.mini-player'), true);
  await page.keyboard.press('3');
  await page.waitForFunction(() => document.getElementById('message').textContent.includes('engedélyezte'));
  assert.equal(await page.evaluate(() => dashCalls.at(-1)), 'reset');
  assert.deepEqual(s.leases, []);
  assert.equal(await page.evaluate(() => localStorage.lastChannel), 'sweet-9');
  await page.click('#live-tab');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('player-title').textContent.includes('Normal'));
  assert.deepEqual(s.leases, ['original']);
});

test('leaving sign-in cancels polling and restores the original list', async t => {
  const { page, calls } = await app(t);
  await page.click('#sweet-tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#sweet-code');
  await page.keyboard.press('Escape');
  await page.clock.fastForward(8000);
  assert.deepEqual(calls.map(c => c.file), ['/SigninService/Start.json']);
  assert.match(await page.textContent('#channels'), /Normal/);
});

test('a provider 500 after confirmation retries the existing code and keeps a stable TV identity', async t => {
  const { page, calls } = await app(t, { tempError: true });
  await page.click('#sweet-tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#sweet-code');
  await page.click('#detail button');
  await page.waitForSelector('#sweet-code');
  const attempts = calls.filter(c => c.file.endsWith('/Start.json'));
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0].data.device, attempts[1].data.device);
  assert.match(attempts[0].data.device.mac, /^02(:[0-9a-f]{2}){5}$/);
  await page.clock.runFor(7000);
  await page.waitForSelector('#channels [data-channel="sweet-8"]');
  assert.deepEqual(calls.filter(c => c.file.endsWith('/GetStatus.json')).map(c => c.data.auth_code), ['12345', '12345']);
});

test('startup renews a rejected session, tunes the last SWEET channel even offline from Dispatcharr and allows logout', async t => {
  const s = await app(t, { signedIn: true, last: 'sweet-8', offline: true, expired: true });
  const { page } = s;
  await page.waitForFunction(() => video.firstElementChild?.src === 'https://cdn.test/stream/opaque');
  assert.equal(s.refreshes, 1);
  assert.equal(s.calls.at(-1).token, 'Bearer second');
  await page.keyboard.press('Escape');
  await page.click('#sweet-account');
  await page.getByText('Kijelentkezés', { exact: true }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('sweetTV.session')), null);
  assert.equal(await page.evaluate(() => localStorage.getItem('lastChannel')), null);
  assert.equal(await page.isVisible('#player'), false);
});

test('late response to the previous tune cannot replace the new channel', async t => {
  const s = await app(t, { signedIn: true, hold: true });
  const { page } = s;
  await page.click('#sweet-tab');
  await page.click('#channels [data-channel="sweet-8"]');
  await page.keyboard.press('PageUp');
  await page.waitForFunction(() => dashCalls.length === 2);
  const previous = page.waitForResponse(r => r.url().endsWith('OpenStream.json'));
  await s.reply();
  await (await previous).finished();
  await page.clock.fastForward(100);
  assert.equal(await page.evaluate(() => video.src), '');
  assert.equal(await page.locator('video source').count(), 0);
  assert.match(await page.textContent('#player-title'), /TV2/);
});

test('unsupported protection stays on the channel list and never starts the buffer', async t => {
  const { page, leases } = await app(t, { signedIn: true, unknownDrm: true });
  await page.click('#sweet-tab');
  await page.click('#channels [data-channel="sweet-8"]');
  await page.waitForFunction(() => document.getElementById('message').textContent.includes('védett'));
  assert.equal(await page.isVisible('#player'), false);
  assert.equal(await page.evaluate(() => video.src), '');
  assert.deepEqual(leases, []);
});

test('a failed native HLS source releases the player and cannot affect a subsequent tune', async t => {
  const { page, leases } = await app(t, { signedIn: true, last: 'sweet-8' });
  await page.waitForSelector('video source', { state: 'attached' });
  await page.evaluate(() => {
    window.failedSource = video.firstElementChild;
    failedSource.dispatchEvent(new Event('error'));
  });
  assert.equal(await page.isVisible('#player'), false);
  assert.equal(await page.locator('video source').count(), 0);
  assert.match(await page.textContent('#message'), /SWEET.TV/);
  await page.keyboard.press('2');
  await page.waitForFunction(() => dashCalls.length === 2);
  await page.evaluate(() => failedSource.dispatchEvent(new Event('error')));
  assert.equal(await page.isVisible('#player'), true);
  assert.deepEqual(leases, []);
});

test('catalogue outage leaves Dispatcharr available without signing out', async t => {
  const { page } = await app(t, { signedIn: true, unavailable: true });
  await page.click('#sweet-tab');
  await page.getByText('Újrapróbálás').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => SweetTV.connected()), true);
  assert.match(await page.textContent('#channels'), /Normal/);
});

test('mini-player restores the right list and focus after opening account settings', async t => {
  const { page } = await app(t, { signedIn: true, last: 'sweet-8' });
  await page.waitForFunction(() => video.firstElementChild?.src === 'https://cdn.test/stream/opaque');
  await page.keyboard.press('Escape');
  await page.click('#sweet-account');
  await page.click('#video');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.channel), 'sweet-8');
  await page.keyboard.press('PageUp');
  await page.waitForFunction(() => dashCalls.length === 2);
});
