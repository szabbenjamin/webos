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
  const state = { page, recordings: options.recordings || [], calls: [], leases: [], errors: [], refreshes: 0 };
  page.on('pageerror', e => state.errors.push(e.message));
  t.after(() => assert.deepEqual(state.errors, []));
  await page.clock.install();
  await page.addInitScript(opts => {
    if (opts.panel) window.PalmSystem = { deviceInfo: JSON.stringify(opts.panel) };
    if (opts.signedIn && !localStorage.getItem('sweetTV.session')) localStorage.setItem('sweetTV.session', JSON.stringify({
      access: 'first', refresh: 'private', device: { uuid: 'lg', screen_info: { width: 1920, height: 1080 } },
      until: Date.now() + 600000
    }));
    if (opts.last) localStorage.setItem('lastChannel', opts.last);
    if (opts.lastSweet) localStorage.setItem('lastSweetChannel', opts.lastSweet);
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
        updateSettings(data) { window.dashSettings = data; },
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
    if (url.hostname === 'cdn.test') {
      state.cdnAuth = req.headers().authorization;
      if (options.holdMaster) { state.masterRequest = route; return; }
      if (!options.master) return route.abort();
      return route.fulfill({ contentType: 'application/vnd.apple.mpegurl', body: options.master,
        headers: { 'Access-Control-Allow-Origin': '*' } });
    }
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
          if (options.rejectRefresh) return json({ status: 'NoAuth' });
          return json({ access_token: 'second', refresh_token: 'rotated', expires_in: 3600 });
        case '/TvService/GetChannels.json':
          if (options.unavailable) return route.abort();
          if (options.expired && req.headers().authorization === 'Bearer first') return json({ status: 'NoAuth' });
          return json({ status: 'OK', list: [
            { id: 8, name: 'RTL', available: true, catchup: !options.liveOnly, catchup_duration: 7,
              fast_forward_disabled: !!options.noForward, epg: options.epg || [
              { id: 47, time_start: now - 8 * 86400, time_stop: now - 8000, text: 'Expired', available: true },
              { id: 48, time_start: now - 8000, time_stop: now - 4000, text: 'Restricted', available: false },
              { id: 49, time_start: now - 4000, time_stop: now - 600, text: 'Earlier', available: true },
              { id: 51, time_start: now - 600, time_stop: now + 60, text: 'Now', available: true },
              { id: 52, time_start: now + 60, time_stop: now + 120, text: 'Next', available: true }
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
              : id === 8 || options.allHls ? { scheme: 'HTTP_HLS' } : { scheme: 'HTTP_DASH',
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
      case '/channels.js':
      case '/sweet.js':
      case '/tv.js': return route.fulfill({ path: root + url.pathname });
      case '/config.js': return route.fulfill({ contentType: 'text/javascript', body: 'window.IPTV_CONFIG=' + JSON.stringify(options.config || {}) });
      case '/api/accounts/token/': return json({ access: 'dispatch' });
      case '/api/channels/channels/': return json(options.rows || [{ id: 8, name: 'Normal', uuid: 'original' }]);
      case '/api/channels/recordings/':
        if (req.method() === 'POST') state.recordings.push({ id: 123, ...req.postDataJSON() });
        return json(req.method() === 'POST' ? state.recordings.at(-1) : state.recordings);
      case '/api/channels/recordings/88/hls/index.m3u8':
        return route.fulfill({ status: 404 });
      case '/api/epg/grid/': return json({ data: options.guide || [] });
      case '/api/accounts/users/me/app-data/lg_dispatcharr_timeshift/':
        if (options.holdState) { state.bufferRequest = route; return; }
        return json({ buffers: options.buffers || {}, refused: options.refused });
      case buffer:
        if (options.holdPlaylist) { state.playlistRequest = route; return; }
        return route.fulfill({ contentType: 'application/vnd.apple.mpegurl', body: options.manifest ?? playlist(50) });
      case '/api/epg/epgdata/': return json([]);
      case '/api/accounts/users/me/app-data/lg_dispatcharr_timeshift_req/':
        state.leases.push(req.postDataJSON().tvs.lg.uuid);
        if (options.holdRelease && state.leases.at(-1) === null) {
          state.release = () => json({});
          return;
        }
        return json({});
      default: return route.abort();
    }
  });
  await page.goto('http://tv.test/index.html');
  if (!options.last && !options.offline) await page.waitForSelector('#channels [data-channel="8"]');
  return state;
}

const panel = { screenWidth: 3840, screenHeight: 2160 };

test('device code, merged list, now/next, HLS, Widevine and no DVR for device-only rows', async t => {
  const s = await app(t, { panel });
  const { page } = s;
  await page.click('#account-tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#sweet-code');
  assert.equal(await page.textContent('#sweet-code'), '12345');
  assert.deepEqual(s.calls[0].data.device.screen_info, { width: 3840, height: 2160, aspectRatio: 'AR_16_9' });
  await page.clock.fastForward(3100);
  await page.waitForSelector('#channels [data-channel="sweet-8"]');
  await page.keyboard.press('ArrowDown');
  await page.waitForSelector('#detail [data-program="52"]');
  assert.deepEqual(await page.locator('#channels button').allTextContents(), ['1   Normal', '2   RTL', '3   TV2', '4   Unavailable']);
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
  assert.equal(await page.evaluate(() => dashSettings.streaming.abr.initialRepresentationRatio.video), 1);
  assert.deepEqual(await page.evaluate(() => dashCalls), [
    { 'com.widevine.alpha': { serverURL: 'https://license.test/provider' } }, 'https://cdn.test/b.mpd'
  ]);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.clock.fastForward(21000);
  await page.keyboard.press('Escape');
  assert.equal(await page.isVisible('.mini-player'), true);
  await page.keyboard.press('4');
  await page.waitForFunction(() => document.getElementById('message').textContent.includes('engedélyezte'));
  assert.equal(await page.evaluate(() => dashCalls.at(-1)), 'reset');
  assert.deepEqual(s.leases, []);
  assert.equal(await page.evaluate(() => localStorage.lastChannel), 'sweet-9');
  await page.click('#channels [data-channel="8"]');
  await page.waitForFunction(() => document.getElementById('player-title').textContent.includes('Normal'));
  assert.deepEqual(s.leases, ['original']);
});

const master = [
  '#EXTM3U',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",DEFAULT=YES,URI="sound.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=1450000,RESOLUTION=854x480,AUDIO="audio"',
  'sd.m3u8',
  '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=4200000,BANDWIDTH=6500000,CODECS="avc1.64002a,mp4a.40.2",RESOLUTION=1920x1080',
  '../full.m3u8?signature=test%2B1',
  '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=3840x2160',
  'https://other.test/uhd.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=5500000,AVERAGE-BANDWIDTH=5200000,RESOLUTION=1920x1080',
  '/lighter.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=22000000,RESOLUTION=1280x720',
  'hd.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=35000000,RESOLUTION=7680x4320',
  '8k.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=40000000,RESOLUTION=3840x2160',
  'http://insecure.test/video',
  '#EXT-X-STREAM-INF:BANDWIDTH=44000000,CODECS="mp4a.40.2"',
  'audio-only.m3u8'
].join('\r\n');
const adaptive = 'https://cdn.test/stream/opaque';
const fullHD = 'https://cdn.test/full.m3u8?signature=test%2B1';
const uhd = 'https://other.test/uhd.m3u8';
const currentSource = page => page.locator('video source').evaluate(source => source.src);

test('paired UHD panel upgrades once, ranks HLS by pixels then peak bitrate and shows decoded size', async t => {
  const s = await app(t, { signedIn: true, last: 'sweet-8', master, panel });
  const { page } = s;
  assert.equal(await currentSource(page), uhd);
  assert.equal(s.cdnAuth, undefined);
  assert.equal(s.refreshes, 1);
  const device = s.calls.find(c => c.file.endsWith('/Token.json')).data.device;
  assert.equal(device.uuid, 'lg');
  assert.deepEqual(device.screen_info, { width: 3840, height: 2160, aspectRatio: 'AR_16_9' });
  assert.equal(await page.textContent('#resolution'), '');
  await page.evaluate(() => {
    Object.defineProperties(video, {
      readyState: { value: 4 }, videoWidth: { value: 1920, writable: true }, videoHeight: { value: 1080, writable: true }
    });
    video.dispatchEvent(new Event('playing'));
  });
  assert.equal(await page.textContent('#resolution'), '1920×1080');
  await page.evaluate(() => {
    video.videoWidth = 3840;
    video.videoHeight = 2160;
    video.dispatchEvent(new Event('resize'));
  });
  assert.equal(await page.textContent('#resolution'), '3840×2160');
  await page.evaluate(() => {
    window.oldVariant = video.firstElementChild;
    oldVariant.dispatchEvent(new Event('error'));
    oldVariant.dispatchEvent(new Event('error'));
  });
  assert.equal(await currentSource(page), fullHD);
  assert.equal(await page.textContent('#resolution'), '');
  await page.evaluate(() => video.firstElementChild.dispatchEvent(new Event('error')));
  assert.equal(await currentSource(page), 'https://cdn.test/lighter.m3u8');
  await page.reload();
  assert.equal(await currentSource(page), uhd);
  assert.equal(s.refreshes, 1);
});

test('FHD screens skip UHD and a failed early UHD refresh keeps the current login usable', async t => {
  const fhd = await app(t, { signedIn: true, last: 'sweet-8', master, panel: { screenWidth: 1920, screenHeight: 1080 } });
  assert.equal(await currentSource(fhd.page), fullHD);
  assert.equal(fhd.refreshes, 0);
  const old = await app(t, { signedIn: true, last: 'sweet-8', panel, master, rejectRefresh: true });
  assert.equal(await currentSource(old.page), uhd);
  assert.equal(old.refreshes, 1);
  assert.equal(old.calls.at(-1).token, 'Bearer first');
});

test('missing in-band audio or a startup timeout falls back to native HLS, with a bounded deadline', async t => {
  const { page } = await app(t, { signedIn: true, last: 'sweet-8', panel, master });
  assert.equal(await currentSource(page), uhd);
  await page.evaluate(() => {
    Object.defineProperty(video, 'audioTracks', { value: [] });
    Object.defineProperty(video, 'paused', { value: false });
    video.dispatchEvent(new Event('playing'));
  });
  await page.clock.runFor(3100);
  assert.equal(await currentSource(page), adaptive);
  await page.clock.runFor(8100);
  assert.equal(await page.isVisible('#player'), false);
  await page.click('[data-channel="sweet-8"]');
  assert.equal(await currentSource(page), uhd);
  await page.clock.runFor(20100);
  assert.equal(await currentSource(page), adaptive);
});

test('replay survives a quality drop at the current offset and ignores pauses and seeks', async t => {
  const { page, calls } = await app(t, { signedIn: true, last: 'sweet-8', panel, master });
  assert.equal(await currentSource(page), uhd);
  await page.click('#restart');
  assert.equal(await currentSource(page), uhd);
  await page.evaluate(() => {
    Object.defineProperties(video, {
      seekable: { value: { length: 1, start: () => 10, end: () => 610 } },
      currentTime: { value: 605, writable: true }, readyState: { value: 4 },
      paused: { value: true, writable: true }, seeking: { value: false, writable: true },
      audioTracks: { value: [{ enabled: true }] }
    });
    video.dispatchEvent(new Event('playing'));
    video.currentTime = 113;
    video.dispatchEvent(new Event('timeupdate'));
  });
  await page.clock.runFor(9100);
  await page.evaluate(() => { video.paused = false; video.seeking = true; });
  await page.clock.runFor(9100);
  assert.equal(await currentSource(page), uhd);
  await page.evaluate(() => { video.seeking = false; });
  await page.clock.runFor(9100);
  assert.equal(await currentSource(page), fullHD);
  assert.equal(await page.evaluate(() => {
    video.currentTime = 606;
    video.dispatchEvent(new Event('playing'));
    return video.currentTime;
  }), 113);
  assert.deepEqual(calls.filter(c => c.data.epg_id).map(c => c.data.epg_id), [51]);
});

test('unranked media and a slow master stay native and late results cannot change the tune', async t => {
  const single = await app(t, { signedIn: true, last: 'sweet-8', master: '#EXTM3U\n#EXTINF:4,\nsegment.ts\n' });
  assert.equal(await currentSource(single.page), adaptive);
  const s = await app(t, { signedIn: true, last: 'sweet-8', holdMaster: true });
  await s.page.waitForSelector('#restart');
  assert.equal(await currentSource(s.page), adaptive);
  await s.page.keyboard.press('PageUp');
  await s.page.waitForFunction(() => dashCalls.length === 2);
  await s.masterRequest.fulfill({ body: master });
  assert.equal(await s.page.locator('video source').count(), 0);
});

test('leaving sign-in cancels polling and restores the original list', async t => {
  const { page, calls } = await app(t);
  await page.click('#account-tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#sweet-code');
  await page.keyboard.press('Escape');
  await page.clock.fastForward(8000);
  assert.deepEqual(calls.map(c => c.file), ['/SigninService/Start.json']);
  assert.match(await page.textContent('#channels'), /Normal/);
  assert.equal(await page.locator('#channels button').count(), 1);
});

test('only eligible past and current programmes open replay and Live returns to the same channel', async t => {
  const { page, calls, leases } = await app(t, { signedIn: true, noForward: true });
  await page.keyboard.press('ArrowDown');
  await page.click('#history');
  await page.waitForSelector('[data-program="49"]');
  assert.deepEqual(await page.locator('#detail [data-program]').evaluateAll(list => list.map(e => e.dataset.program)), ['51', '49']);
  assert.deepEqual(calls.at(-1).data.channels, [8]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForSelector('video source', { state: 'attached' });
  assert.equal(calls.at(-1).data.epg_id, 49);
  assert.match(await page.textContent('#player-title'), /Earlier/);
  assert.equal(await page.isDisabled('#forward'), true);
  await page.click('#edge');
  await page.waitForSelector('video source', { state: 'attached' });
  assert.equal(calls.at(-1).data.epg_id, undefined);
  assert.equal(calls.at(-1).data.channel_id, 8);
  assert.equal(await page.isDisabled('#forward'), false);
  assert.deepEqual(leases, []);
});

test('restart works from the player, and unavailable channels do not promise replay', async t => {
  const { page, calls } = await app(t, { signedIn: true, last: 'sweet-8' });
  await page.click('#restart');
  await page.waitForSelector('video source', { state: 'attached' });
  assert.equal(calls.at(-1).data.epg_id, 51);
  const positions = await page.evaluate(() => {
    Object.defineProperties(video, {
      seekable: { value: { length: 1, start: () => 0, end: () => 605 } },
      currentTime: { value: 602, writable: true },
      readyState: { value: 4 }
    });
    video.dispatchEvent(new Event('playing'));
    var started = video.currentTime;
    video.currentTime = 5;
    video.dispatchEvent(new Event('playing'));
    return [started, video.currentTime];
  });
  assert.deepEqual(positions, [0, 5]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator('#history').count(), 0);
  assert.equal(await page.locator('#detail-restart').count(), 0);
});

test('a failed archive source is reopened once for the same programme', async t => {
  const { page, calls } = await app(t, { signedIn: true, last: 'sweet-8' });
  await page.click('#restart');
  for (let i = 0; i < 2; i++) {
    await page.waitForSelector('video source', { state: 'attached' });
    await page.evaluate(() => video.firstElementChild.dispatchEvent(new Event('error')));
  }
  assert.deepEqual(calls.filter(c => c.data.epg_id).map(c => c.data.epg_id), [51, 51]);
  assert.equal(await page.isVisible('#player'), false);
  assert.match(await page.textContent('#message'), /visszajátszása/);
});

test('rewinding past the live window opens the provider programme at the requested offset', async t => {
  const { page, calls, leases } = await app(t, { signedIn: true, last: 'sweet-8' });
  await page.waitForSelector('#restart');
  await page.evaluate(() => {
    let end = 48;
    Object.defineProperties(video, {
      seekable: { value: { length: 1, start: () => 0, end: () => end } },
      currentTime: { value: 18, writable: true },
      readyState: { value: 4 }
    });
    window.setReplayDuration = () => { end = 660; };
  });
  await page.keyboard.press('ArrowLeft');
  await page.waitForSelector('video source', { state: 'attached' });
  assert.equal(calls.at(-1).data.epg_id, 51);
  const offset = await page.evaluate(() => {
    setReplayDuration();
    video.dispatchEvent(new Event('playing'));
    video.dispatchEvent(new Event('loadeddata'));
    return video.currentTime;
  });
  assert.ok(Math.abs(offset - 540) < 3, String(offset));
  assert.deepEqual(leases, []);
});

test('a provider 500 after confirmation retries the existing code and keeps a stable TV identity', async t => {
  const { page, calls } = await app(t, { tempError: true });
  await page.click('#account-tab');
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
  await page.click('#account-tab');
  await page.getByText('Kijelentkezés', { exact: true }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('sweetTV.session')), null);
  assert.equal(await page.evaluate(() => localStorage.getItem('lastChannel')), null);
  assert.equal(await page.isVisible('#player'), false);
});

test('a running TV renews the pairing while idle without a live programme guide or a stream', async t => {
  const s = await app(t, { signedIn: true });
  const { page } = s;
  await page.click('#account-tab');
  await page.clock.fastForward(540000);
  assert.equal(s.refreshes, 0);
  await page.clock.fastForward(65000);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('sweetTV.session')).access === 'second');
  assert.equal(s.refreshes, 1);
  assert.equal(s.calls.filter(c => c.file.endsWith('/OpenStream.json')).length, 0);
  assert.deepEqual(s.leases, []);
});

test('late response to the previous tune cannot replace the new channel', async t => {
  const s = await app(t, { signedIn: true, hold: true });
  const { page } = s;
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
  await page.keyboard.press('3');
  await page.waitForFunction(() => dashCalls.length === 2);
  await page.evaluate(() => failedSource.dispatchEvent(new Event('error')));
  assert.equal(await page.isVisible('#player'), true);
  assert.deepEqual(leases, []);
});

test('catalogue outage leaves Dispatcharr available without signing out', async t => {
  const { page } = await app(t, { signedIn: true, unavailable: true });
  await page.click('#account-tab');
  await page.getByText('Újrapróbálás').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => SweetTV.connected()), true);
  assert.match(await page.textContent('#channels'), /Normal/);
});

test('mini-player restores the right list and focus after opening account settings', async t => {
  const { page } = await app(t, { signedIn: true, last: 'sweet-8' });
  await page.waitForFunction(() => video.firstElementChild?.src === 'https://cdn.test/stream/opaque');
  await page.keyboard.press('Escape');
  await page.click('#account-tab');
  await page.click('#video');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.channel), 'sweet-8');
  await page.keyboard.press('PageUp');
  await page.waitForFunction(() => dashCalls.length === 2);
});

const mergedRows = [
  { id: 8, uuid: 'first', name: 'RTL', streams: [41, 1], tvg_id: 'a' },
  { id: 15, uuid: 'old', name: 'RTL Klub', streams: [1], tvg_id: 'old' },
  { id: 22, uuid: 'proxy', name: 'RTL HD', streams: [41], tvg_id: 'sweet-8', channel_number: 1001 },
  { id: 23, uuid: 'second', name: 'TV2 HD', streams: [42], tvg_id: 'sweet-9', channel_number: 1002 }
];
const buffer = '/logos/lg-dispatcharr-ts/' + 'a'.repeat(32) + '/index.m3u8';
const playlist = count => '#EXTM3U\n' + Array.from({ length: count }, (_, n) =>
  '#EXTINF:4.000000,\nseg_' + n + '.ts\n').join('');

test('station matching preserves old numbers without combining different feeds', () => {
  const merge = require(path.join(root, 'channels.js'));
  const names = ['M4 Sport', 'Duna World / M4 Sport+', 'M2 / Petőfi TV', 'Film Mania', 'Film+', 'France 24'];
  const more = ['M4 SPORT HD', 'DUNA WORLD HD', 'M2 HD', 'Film Mánia HD', 'Film + HD', 'France 24 English HD'];
  const rows = names.map((name, i) => ({ id: i + 1, name }));
  const mapped = merge(rows, more.map((name, i) => ({ id: 'sweet-' + (i + 1), sweet: i + 1, name })));
  assert.equal(mapped.channels.length, 7);
  for (let i = 1; i < 6; i++) assert.equal(mapped.byNumber[i].sweet, i);
  assert.equal(mapped.byNumber[6].sweet, undefined);
  const rtl = merge(mergedRows, []);
  assert.equal(rtl.channels.length, 2);
  assert.equal(rtl.byNumber[2], rtl.byNumber[1]);
  assert.equal(rtl.byId['sweet-8'], rtl.byId[15]);
  assert.equal(rtl.byId[22], rtl.byId[8]);
  assert.equal(rtl.byNumber[3].id, 'sweet-9');
});

test('one live row and one guide row use the linked channel for timed and one-touch recordings', async t => {
  const now = Date.now();
  const guide = [{ id: 700, title: 'Guide item', tvg_id: 'sweet-8',
    start_time: new Date(now + 600000).toISOString(), end_time: new Date(now + 900000).toISOString() }];
  const s = await app(t, { signedIn: true, rows: mergedRows, guide });
  const { page } = s;
  assert.deepEqual(await page.locator('#channels button').allTextContents(), ['1   RTL', '3   TV2 HD', '4   Unavailable']);
  await page.click('#guide-tab');
  await page.click('[data-program="700"]');
  await page.click('#confirm');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.equal(s.recordings.length, 1);
  assert.equal(s.recordings[0].channel, 8);
  assert.equal(s.recordings[0].start_time, guide[0].start_time);
  await page.click('#live-tab');
  await page.keyboard.press('2');
  await page.waitForSelector('#restart', { state: 'visible' });
  await page.evaluate(() => {
    video.dispatchEvent(new Event('playing'));
    document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 416 }));
  });
  await page.waitForFunction(() => document.getElementById('record-status').textContent.includes('fogadta'));
  assert.equal(s.recordings[1].channel, 8);
  assert.equal(s.recordings[1].custom_properties.program.title, 'Now');
  assert.equal(await page.evaluate(() => localStorage.lastChannel), '8');
  await page.click('#record');
  await page.click('#confirm');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.equal(s.recordings.length, 2);
});

test('a late native request falls back to the linked server buffer without a second channel', async t => {
  const s = await app(t, { signedIn: true, hold: true, rows: mergedRows, last: 'sweet-8',
    buffers: { first: { ready: true, url: buffer } } });
  const { page } = s;
  await page.waitForSelector('#restart');
  await page.clock.fastForward(8100);
  await page.waitForFunction(url => video.src === url, buffer);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  const previous = page.waitForResponse(r => r.url().endsWith('OpenStream.json'));
  await s.reply();
  await (await previous).finished();
  await page.clock.fastForward(23000);
  assert.equal(await page.evaluate(() => video.src), buffer);
  assert.equal(await page.locator('video source').count(), 0);
  assert.equal(await page.evaluate(() => localStorage.lastChannel), '8');
  assert.equal(s.leases[0], 'first');
  assert.equal(await page.isVisible('#record'), true);
});

test('a proxy-only station has server rewind and a numeric DVR target even when the TV is unpaired', async t => {
  const s = await app(t, { rows: mergedRows, buffers: { second: { ready: true, url: buffer } } });
  const { page } = s;
  await page.click('[data-channel="sweet-9"]');
  await page.waitForFunction(url => video.src === url, buffer);
  await page.evaluate(() => {
    Object.defineProperties(video, {
      seekable: { value: { length: 1, start: () => 0, end: () => 120 } },
      currentTime: { value: 110, writable: true }, readyState: { value: 4 }
    });
    video.dispatchEvent(new Event('playing'));
  });
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.evaluate(() => video.currentTime), 80);
  await page.click('#record');
  await page.fill('#minutes', '15');
  await page.click('#confirm');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.equal(s.recordings[0].channel, 23);
  assert.equal(Date.parse(s.recordings[0].end_time) - Date.parse(s.recordings[0].start_time), 900000);
  assert.equal(s.leases[0], 'second');
});

test('paired TV2 plays immediately while its buffer waits for RTL to release the single slot', async t => {
  const s = await pairedLive(t, { allHls: true, holdRelease: true,
    buffers: { second: { ready: true, url: buffer } } });
  const { page, leases } = s;
  await page.keyboard.press('PageUp');
  await page.waitForFunction(() => video.firstElementChild?.src === 'https://cdn.test/b.mpd');
  await page.evaluate(() => {
    bufferReady(0, 48);
    video.play();
    video.dispatchEvent(new Event('playing'));
  });
  assert.match(await page.textContent('#player-title'), /TV2/);
  // A stale ready flag must not satisfy a resume before the new lease.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.clock.fastForward(7100);
  assert.deepEqual(leases, ['first', null]);
  const released = page.waitForResponse(r => r.request().method() === 'PUT');
  await s.release();
  await (await released).finished();
  await page.clock.fastForward(4000);
  assert.deepEqual(leases, ['first', null]);
  assert.equal(await currentSource(page), 'https://cdn.test/b.mpd');
  await page.clock.fastForward(3000);
  await page.waitForFunction(url => video.src === url, buffer);
  assert.deepEqual(leases, ['first', null, 'second']);
});

test('rewind during the proxy handover uses the TV immediately and leaves the new buffer scheduled', async t => {
  const { page, leases } = await pairedLive(t, { allHls: true });
  const released = page.waitForResponse(r => r.request().method() === 'PUT' && r.request().postDataJSON().tvs.lg.uuid === null);
  await page.keyboard.press('PageUp');
  await (await released).finished();
  await page.waitForFunction(() => video.firstElementChild?.src === 'https://cdn.test/b.mpd');
  await page.evaluate(() => {
    bufferReady(0, 48);
    video.play();
    video.dispatchEvent(new Event('playing'));
  });
  await page.keyboard.press('ArrowLeft');
  assert.ok(Math.abs((await page.evaluate(() => video.currentTime)) - 15) < 1);
  assert.match(await page.textContent('#position'), /0:48 elérhető/);
  assert.deepEqual(leases, ['first', null]);
  const started = page.waitForResponse(r => r.request().method() === 'PUT' && r.request().postDataJSON().tvs.lg.uuid === 'second');
  await page.clock.fastForward(7000);
  await started;
  assert.deepEqual(leases, ['first', null, 'second']);
});

test('server-only TV2 starts after RTL releases the single slot', async t => {
  const { page, leases } = await app(t, { rows: mergedRows, buffers: {
    first: { ready: true, url: buffer }, second: { ready: true, url: buffer }
  } });
  await page.click('[data-channel="8"]');
  await page.waitForFunction(url => video.src === url, buffer);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  const released = page.waitForResponse(r => r.request().method() === 'PUT' && r.request().postDataJSON().tvs.lg.uuid === null);
  await page.keyboard.press('PageUp');
  await (await released).finished();
  await page.clock.fastForward(5000);
  assert.deepEqual(leases, ['first', null]);
  const started = page.waitForResponse(r => r.request().method() === 'PUT' && r.request().postDataJSON().tvs.lg.uuid === 'second');
  await page.clock.fastForward(2000);
  await started;
  await page.waitForFunction(url => video.src === url, buffer);
  assert.deepEqual(leases, ['first', null, 'second']);
  assert.match(await page.textContent('#player-title'), /TV2/);
});

test('rapid unpaired switches cancel a pending buffer and keep the original channel usable', async t => {
  const { page, leases } = await app(t, { rows: mergedRows, buffers: {
    first: { ready: true, url: buffer }, second: { ready: true, url: buffer }
  } });
  await page.click('[data-channel="8"]');
  await page.waitForFunction(url => video.src === url, buffer);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  const released = page.waitForResponse(r => r.request().method() === 'PUT' && r.request().postDataJSON().tvs.lg.uuid === null);
  await page.keyboard.press('PageUp');
  await (await released).finished();
  await page.clock.fastForward(3000);
  assert.deepEqual(leases, ['first', null]);
  assert.match(await page.textContent('#position'), /SWEET.TV-fiók/);
  // Both mock URLs are identical. Wait for the retune before observing
  // the next PUT, otherwise the retune itself can look like a heartbeat.
  const resumed = page.waitForResponse(r => r.request().method() === 'PUT' && r.request().postDataJSON().tvs.lg.uuid === 'first');
  await page.keyboard.press('PageDown');
  await resumed;
  await page.waitForFunction(url => video.src === url, buffer);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  const heartbeat = page.waitForResponse(r => r.request().method() === 'PUT' && r.request().postDataJSON().tvs.lg.uuid === 'first');
  await page.clock.fastForward(17000);
  await heartbeat;
  assert.deepEqual(leases, ['first', null, 'first', 'first']);
  assert.match(await page.textContent('#player-title'), /RTL/);
});

test('old and proxy recording IDs share badges and cannot create a duplicate', async t => {
  const now = Date.now();
  const recordings = [{ id: 88, channel: 15, start_time: new Date(now - 10000), end_time: new Date(now + 50000),
    custom_properties: { program: { id: 4051 }, status: 'recording', file_url: '/api/channels/recordings/88/hls/index.m3u8' } }];
  const { page } = await app(t, { rows: mergedRows, signedIn: true, last: '22', recordings });
  await page.waitForSelector('#restart');
  await page.waitForSelector('#recording-start');
  assert.match(await page.textContent('#player-title'), /1\s+RTL/);
  await page.click('#record');
  await page.click('#confirm');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.equal(recordings.length, 1);
  assert.match(await page.textContent('#record-status'), /már elindult/);
});

test('the preview overlaps the lower part of the guide and the focused row scrolls above it', async t => {
  const { page } = await app(t, { signedIn: true, rows: mergedRows, last: 'sweet-8' });
  await page.waitForSelector('#restart');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#manual');
  const overlay = await page.evaluate(() => {
    const rect = id => document.getElementById(id).getBoundingClientRect();
    const before = rect('manual').bottom > rect('player').top;
    document.getElementById('manual').focus();
    return [before, rect('manual').bottom < rect('player').top, rect('player').left > rect('channels').right];
  });
  assert.deepEqual(overlay, [true, true, true]);
});

test('live-only native HLS switches to the registered rolling buffer and releases it on exit', async t => {
  const { page, leases } = await app(t, { signedIn: true, rows: mergedRows, liveOnly: true, last: 'sweet-8',
    buffers: { first: { ready: true, url: buffer } } });
  await page.waitForSelector('video source', { state: 'attached' });
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(url => video.src === url, buffer);
  assert.equal(await page.locator('video source').count(), 0);
  assert.equal(await page.isVisible('#restart'), false);
  assert.equal(leases[0], 'first');
  const release = page.waitForRequest(r => r.method() === 'PUT' && r.postDataJSON().tvs.lg.uuid === null);
  await page.keyboard.press('PageUp');
  await release;
});

// Independent clocks, as on webOS. Loading the server playlist discards
// the short native seek range until the new decoder reports metadata.
async function pairedLive(t, options) {
  const state = await app(t, { signedIn: true, rows: mergedRows, last: 'sweet-8', ...options });
  const { page } = state;
  await page.waitForSelector('#restart');
  await page.waitForSelector('video source', { state: 'attached' });
  await page.evaluate(() => {
    Object.defineProperties(video, {
      seekable: { value: { length: 1, start: () => 0, end: () => 48 }, writable: true },
      currentTime: { value: 40, writable: true }, paused: { value: false, writable: true },
      readyState: { value: 4, writable: true }
    });
    video.play = () => { video.paused = false; };
    video.pause = () => { video.paused = true; };
    video.load = () => {
      video.seekable = { length: 0 };
      video.readyState = 0;
      video.paused = true;
    };
    window.bufferReady = (start, end) => {
      video.seekable = { length: 1, start: () => start, end: () => end };
      video.readyState = 4;
      video.currentTime = end - 3;
      video.dispatchEvent(new Event('loadeddata'));
      return [video.currentTime, video.paused];
    };
    video.dispatchEvent(new Event('playing'));
  });
  return state;
}

test('paired catch-up channels accumulate rewinds across the native window and a programme boundary', async t => {
  const buffers = {};
  const { page, calls, leases } = await pairedLive(t, { buffers, master, panel: { screenWidth: 1920, screenHeight: 1080 } });
  assert.equal(await currentSource(page), fullHD);
  await page.clock.fastForward(65000);
  await page.waitForFunction(() => document.getElementById('programme-title').textContent === 'Next');
  assert.equal(leases[0], 'first');
  const poll = page.waitForResponse('**/lg_dispatcharr_timeshift/');
  await page.evaluate(() => document.addEventListener('keydown', () => { window.pressedAt = Date.now(); }, { once: true }));
  await page.keyboard.press('ArrowLeft');
  await poll;
  await page.keyboard.press('ArrowLeft');
  buffers.first = { ready: true, url: buffer };
  await page.clock.fastForward(1800);
  await page.waitForFunction(url => video.src === url, buffer);
  await page.keyboard.press('ArrowLeft');
  const [time, paused, waited] = await page.evaluate(() => [...bufferReady(100, 300), (Date.now() - pressedAt) / 1000]);
  // The fake clock advances with wall time while Chromium delivers the playlist too.
  assert.ok(waited >= 1.8);
  assert.ok(Math.abs(time - (300 - 8 - 90 - waited)) < 0.1, String(time));
  assert.equal(paused, false);
  assert.match(await page.textContent('#position'), /Puffer.*az élő adástól.*3:20 elérhető/);
  assert.equal(await page.textContent('#programme-title'), 'Now');
  assert.equal(await page.textContent('#programme-elapsed'), 'Eltelt 9 / 11 perc');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.evaluate(() => video.currentTime), time - 30);
  assert.equal(calls.some(c => c.data.epg_id), false);
  assert.equal(await page.locator('video source').count(), 0);
  assert.equal(await page.isVisible('#restart'), true);
});

function playerGuide() {
  const now = Math.floor(Date.now() / 1000);
  return [
    { id: 45, time_start: now - 1215, time_stop: now - 405, text: 'Older', available: false },
    { id: 49, time_start: now - 405, time_stop: now - 15, text: 'Earlier', description: 'Earlier story', available: true },
    { id: 51, time_start: now - 15, time_stop: now + 600, text: 'Live', description: 'Live story', available: true }
  ];
}

test('the buffered programme follows the frame through pause and playback, while REC targets live', async t => {
  const { page } = await pairedLive(t, { epg: playerGuide(), buffers: { first: { ready: true, url: buffer } } });
  const start = await page.textContent('#programme-start');
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(url => video.src === url, buffer);
  await page.evaluate(() => bufferReady(100, 300));
  assert.equal(await page.textContent('#programme-title'), 'Earlier');
  assert.equal(await page.textContent('#programme-description'), 'Earlier story');
  assert.equal(await page.textContent('#programme-end'), start);
  assert.equal(await page.textContent('#programme-elapsed'), 'Eltelt 6 / 7 perc');
  const progress = () => page.evaluate(() => document.getElementById('programme-timeline').value);
  const before = await progress();
  assert.ok(before > 93 && before < 96);
  await page.keyboard.press('Enter');
  await page.clock.fastForward(70000);
  await page.evaluate(() => { video.seekable.end = () => 372; });
  await page.clock.runFor(1200);
  assert.equal(await page.textContent('#programme-title'), 'Earlier');
  await page.click('#record');
  assert.equal(await page.textContent('#schedule-title'), 'Live');
  await page.click('#cancel');
  assert.equal(await progress(), before);
  await page.focus('video');
  await page.keyboard.press('Enter');
  await page.evaluate(() => {
    video.currentTime += 30;
    video.seekable.end = () => 402;
    video.dispatchEvent(new Event('timeupdate'));
  });
  assert.equal(await page.textContent('#programme-title'), 'Live');
  assert.equal(await page.textContent('#programme-description'), 'Live story');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.textContent('#programme-title'), 'Earlier');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.textContent('#programme-title'), 'Live');
});

test('native rewind updates the programme and Restart opens the viewed show', async t => {
  const { page, calls } = await pairedLive(t, { epg: playerGuide(), refused: { first: 'busy' } });
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => video.currentTime < 11);
  assert.equal(await page.textContent('#programme-title'), 'Earlier');
  await page.click('#restart');
  await page.waitForSelector('video source', { state: 'attached' });
  assert.equal(calls.filter(c => c.data.epg_id).at(-1).data.epg_id, 49);
});

test('a deeper rewind loads older schedule data once, including shows without replay', async t => {
  const epg = playerGuide();
  const { page } = await pairedLive(t, { epg: epg.slice(1), buffers: { first: { ready: true, url: buffer } } });
  let requests = 0;
  await page.route('**/TvService/GetChannels.json', route => {
    assert.deepEqual(route.request().postDataJSON().channels, [8]);
    requests++;
    return route.fulfill({ json: { status: 'OK', list: [{ id: 8, name: 'RTL', epg }] } });
  });
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(url => video.src === url, buffer);
  await page.evaluate(() => {
    bufferReady(10, 810);
    video.currentTime = 310;
    video.dispatchEvent(new Event('seeked'));
  });
  await page.waitForFunction(() => document.getElementById('programme-title').textContent === 'Older');
  assert.equal(await page.isVisible('#restart'), false);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.textContent('#programme-title'), 'Older');
  assert.equal(requests, 1);
  await page.click('#edge');
  assert.equal(await page.textContent('#programme-title'), 'Live');
  assert.equal(await page.isVisible('#restart'), true);
});

test('a late older Dispatcharr guide cannot replace live and remains available on the next seek', async t => {
  const now = Date.now();
  const entry = (title, start, end) => ({ tvg_id: 'sweet-8', id: title, title,
    start_time: new Date(now + start).toISOString(), end_time: new Date(now + end).toISOString() });
  const { page } = await app(t, { rows: mergedRows, last: '8', guide: [entry('On air', -15000, 600000)],
    buffers: { first: { ready: true, url: buffer } } });
  await page.waitForFunction(url => video.src === url, buffer);
  await page.waitForFunction(() => document.getElementById('programme-title').textContent === 'On air');
  await page.evaluate(() => {
    Object.defineProperties(video, {
      seekable: { value: { length: 1, start: () => 0, end: () => 400 } },
      currentTime: { value: 397, writable: true }, paused: { value: false }, readyState: { value: 4 }
    });
    video.dispatchEvent(new Event('playing'));
  });
  const pending = Promise.withResolvers();
  await page.route('**/api/epg/grid/**', route => pending.resolve(route));
  await page.keyboard.press('ArrowLeft');
  const route = await pending.promise;
  assert.ok(Date.parse(new URL(route.request().url()).searchParams.get('start')) < now - 3600000);
  assert.equal(await page.isVisible('#programme'), false);
  await page.click('#edge');
  await route.fulfill({ json: { data: [entry('Previous', -600000, -15000)] } });
  await page.clock.runFor(1200);
  assert.equal(await page.textContent('#programme-title'), 'On air');
  await page.focus('video');
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.getElementById('programme-title').textContent === 'Previous');
  assert.equal(await page.isVisible('#restart'), false);
});

test('three remote presses, a long pause and a rewind to the oldest LG frame stay on one buffer', async t => {
  const { page, calls } = await pairedLive(t, { buffers: { first: { ready: true, url: buffer } } });
  await page.evaluate(() => {
    for (let i = 0; i < 3; i++) document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 37 }));
  });
  await page.waitForFunction(url => video.src === url, buffer);
  const [time, paused] = await page.evaluate(() => bufferReady(0, 116));
  assert.ok(Math.abs(time - 18) < 2, String(time));
  assert.equal(paused, false);
  await page.evaluate(() => {
    video.currentTime = 28.421;
    video.seekable.end = () => 124;
  });
  await page.keyboard.press('Enter');
  assert.match(await page.textContent('#position'), /1:36.*2:04/);
  await page.clock.fastForward(65000);
  await page.evaluate(() => { video.seekable.end = () => 192; });
  await page.clock.runFor(1100);
  assert.match(await page.textContent('#position'), /2:44.*3:12/);
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [28.421, true]);
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [28.421, false]);
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [0, true]);
  assert.match(await page.textContent('#position'), /A puffer eleje/);
  await page.click('#edge');
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [189, false]);
  assert.equal(calls.some(c => c.data.epg_id), false);
});

test('three rapid rewinds from live on an existing LG buffer seek 90 seconds without reloading', async t => {
  const { page, calls } = await pairedLive(t, { buffers: { first: { ready: true, url: buffer } } });
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(url => video.src === url, buffer);
  const reloads = await page.evaluate(() => {
    bufferReady(0, 128);
    video.currentTime = 127.617;
    const load = video.load;
    let count = 0;
    video.load = () => { count++; load.call(video); };
    const left = () => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 37 }));
    left();
    // The second and third keys arrive before webOS finishes the first seek.
    Object.defineProperty(video, 'seeking', { value: true, writable: true });
    left();
    left();
    video.seeking = false;
    video.dispatchEvent(new Event('seeked'));
    video.load = load;
    return count;
  });
  assert.equal(reloads, 0);
  assert.ok(Math.abs(await page.evaluate(() => video.currentTime) - 37.617) < 0.001);
  assert.match(await page.textContent('#position'), /Puffer.*1:30.*2:08/);
  assert.deepEqual(await page.evaluate(() => [video.src, video.paused, video.muted]), [buffer, false, false]);
  assert.equal(calls.some(c => c.data.epg_id), false);
});

test('pause on a replay-restricted channel holds the frame, resumes in Dispatcharr and Live unpauses', async t => {
  const { page, leases, calls } = await pairedLive(t, { noForward: true, rows: mergedRows.slice(2),
    buffers: { proxy: { ready: true, url: buffer } } });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('position').textContent.startsWith('Puffer · Szünet'));
  assert.equal(leases[0], 'proxy');
  const before = await page.evaluate(() => document.getElementById('programme-timeline').value);
  await page.clock.fastForward(65000);
  assert.equal(await page.textContent('#programme-title'), 'Now');
  assert.equal(await page.evaluate(() => document.getElementById('programme-timeline').value), before);
  assert.equal(await currentSource(page), adaptive);
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [40, true]);
  await page.keyboard.press('Enter');
  await page.waitForFunction(url => video.src === url, buffer);
  const [time, paused] = await page.evaluate(() => bufferReady(10, 160));
  assert.ok(Math.abs(time - 87) < 2, String(time));
  assert.equal(paused, false);
  assert.equal(await page.textContent('#programme-title'), 'Now');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [time - 30, true]);
  await page.click('#edge');
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [157, false]);
  assert.equal(await page.textContent('#programme-title'), 'Next');
  assert.equal(calls.some(c => c.data.epg_id), false);
  const release = page.waitForRequest(r => r.method() === 'PUT' && r.postDataJSON().tvs.lg.uuid === null);
  await page.click('#restart');
  await release;
  await page.waitForSelector('video source', { state: 'attached' });
  assert.equal(calls.at(-1).data.epg_id, 52);
  assert.equal(await page.isDisabled('#forward'), true);
  assert.equal(leases.at(-1), null);
});

test('a failed replacement buffers the paired feed on its own UUID and keeps the original timer ID', async t => {
  const rows = [{ ...mergedRows[0], streams: [77, 41, 1] }, ...mergedRows.slice(1)];
  const direct = 'https://test.invalid/replacement.m3u8';
  const { page, leases, recordings } = await app(t, {
    signedIn: true, last: '8', rows, config: { directStreams: { 77: direct } },
    buffers: { proxy: { ready: true, url: buffer } }
  });
  await page.waitForFunction(url => video.src === url, direct);
  await page.clock.fastForward(8200);
  await page.waitForSelector('video source', { state: 'attached' });
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(url => video.src === url, buffer);
  assert.deepEqual(leases, ['first', null, 'proxy']);
  await page.click('#record');
  await page.click('#confirm');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.equal(recordings[0].channel, 8);
});

test('a refused Dispatcharr buffer still rewinds within the native window and can be retried', async t => {
  const buffers = {};
  const { page, calls } = await pairedLive(t, { buffers, refused: { first: 'low disk space' } });
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.getElementById('position').textContent.includes('nem érhető el'));
  const fallback = await page.evaluate(() => video.currentTime);
  assert.ok(Math.abs(fallback - 10) < 1, String(fallback));
  buffers.first = { ready: true, url: buffer };
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(url => video.src === url, buffer);
  assert.deepEqual(await page.evaluate(() => bufferReady(20, 40)), [20, false]);
  assert.equal(calls.some(c => c.data.epg_id), false);
});

test('a short server buffer never replaces a longer rewindable native window', async t => {
  const options = { buffers: { first: { ready: true, url: buffer } }, manifest: playlist(2) };
  const { page, calls } = await pairedLive(t, options);
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.getElementById('position').textContent.includes('épül'));
  assert.ok(Math.abs((await page.evaluate(() => video.currentTime)) - 10) < 1);
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.getElementById('position').textContent.includes('puffer eleje'));
  assert.equal(await page.evaluate(() => video.currentTime), 0);
  assert.equal(await currentSource(page), adaptive);
  assert.equal(calls.some(c => c.data.epg_id), false);
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => video.currentTime), 30);
  await page.click('#edge');
  assert.equal(await page.evaluate(() => video.currentTime), 45);
  assert.doesNotMatch(await page.textContent('#position'), /épül|puffer eleje/);
});

test('the LG reserves three live segments, so a 52s playlist cannot replace a 48s native rewind', async t => {
  const manifest = playlist(13).replace('#EXTM3U', '#EXTM3U\n#EXT-X-TARGETDURATION:4');
  const { page } = await pairedLive(t, { buffers: { first: { ready: true, url: buffer } }, manifest });
  await page.evaluate(() => { video.currentTime = 20; });
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => video.currentTime === 0 || !video.firstElementChild);
  assert.equal(await currentSource(page), adaptive);
  assert.match(await page.textContent('#position'), /puffer eleje.*0:48 elérhető/);
});

test('another rewind cannot push playback ahead when the rolling TV range passes the frame', async t => {
  const { page } = await pairedLive(t, { buffers: { first: { ready: true, url: buffer } }, manifest: playlist(2) });
  await page.evaluate(() => {
    video.seekable = { length: 1, start: () => 24, end: () => 72 };
    video.currentTime = 22.137;
  });
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.getElementById('position').textContent.includes('puffer eleje'));
  assert.equal(await page.evaluate(() => video.currentTime), 22.137);
  await page.evaluate(() => {
    video.currentTime = 30;
    video.dispatchEvent(new Event('timeupdate'));
  });
  assert.doesNotMatch(await page.textContent('#position'), /puffer eleje/);
});

test('a different scheduled proxy channel takes the background slot while the native picture stays usable', async t => {
  const { page, leases, recordings } = await pairedLive(t, { buffers: { first: { ready: true, url: buffer } } });
  const now = await page.evaluate(() => Date.now());
  const timer = { id: 100, channel: 8, start_time: new Date(now + 10000).toISOString(),
    end_time: new Date(now + 65000).toISOString(), custom_properties: { status: 'scheduled' } };
  recordings.push(timer);
  const polled = page.waitForResponse('**/channels/recordings/');
  await page.clock.fastForward(5100);
  await (await polled).finished();
  assert.deepEqual(leases, ['first']);
  const release = page.waitForRequest(r => r.method() === 'PUT' && r.postDataJSON().tvs.lg.uuid === null);
  timer.channel = 23;
  await page.clock.fastForward(5100);
  await release;
  await page.keyboard.press('ArrowLeft');
  assert.match(await page.textContent('#position'), /Felvétel miatt/);
  assert.ok(Math.abs((await page.evaluate(() => video.currentTime)) - 10) < 1);
  assert.equal(await currentSource(page), adaptive);
  assert.equal(leases.at(-1), null);
  const resumed = page.waitForRequest(r => r.method() === 'PUT' && r.postDataJSON().tvs.lg.uuid === 'first');
  timer.custom_properties.status = 'completed';
  await page.clock.fastForward(5100);
  await resumed;
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(url => video.src === url, buffer);
  assert.deepEqual(leases, ['first', null, 'first']);
});

test('paused webOS buffer updates without media events and a restarted worker retains pause', async t => {
  const buffers = { first: { ready: true, url: buffer } };
  const { page } = await pairedLive(t, { buffers });
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(url => video.src === url, buffer);
  await page.evaluate(() => bufferReady(0, 120));
  await page.keyboard.press('Enter');
  await page.evaluate(() => {
    video.currentTime = 18.284;
    video.seekable.end = () => 816;
  });
  await page.clock.runFor(1200);
  assert.match(await page.textContent('#position'), /13:18.*13:36/);
  assert.ok(Math.abs(await page.evaluate(() => timeline.value) - 100 * 18.284 / 816) < 0.1);
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [18.284, true]);
  const restarted = buffer.replace('a'.repeat(32), 'b'.repeat(32));
  buffers.first.url = restarted;
  await page.clock.fastForward(1800);
  await page.waitForFunction(url => video.src === url, restarted);
  assert.deepEqual(await page.evaluate(() => bufferReady(50, 70)), [50, true]);
  assert.match(await page.textContent('#position'), /puffer eleje/);
  await page.click('#edge');
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [67, false]);
});

test('a long-running worker without media uses the LG window on the first reply and retries on the next press', async t => {
  const buffers = { first: { ready: false, started_at: Date.now() / 1000 - 2765 } };
  const { page, leases, calls } = await pairedLive(t, { buffers });
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
  const poll = page.waitForResponse('**/lg_dispatcharr_timeshift/');
  await page.keyboard.press('ArrowLeft');
  await (await poll).finished();
  await page.waitForFunction(() => video.currentTime === 10, null, { polling: 20 });
  assert.match(await page.textContent('#position'), /tévé.*0:48 elérhető/);
  assert.equal(await currentSource(page), adaptive);
  assert.deepEqual(leases, ['first']);
  buffers.first = { ready: true, url: buffer };
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(url => video.src === url, buffer, { polling: 20 });
  assert.deepEqual(await page.evaluate(() => bufferReady(0, 200)), [132, false]);
  assert.equal(calls.some(c => c.data.epg_id), false);
});

test('resume after server recovery uses timestamped Dispatcharr segments beyond the paused LG window', async t => {
  const worker = { ready: false, started_at: Date.now() / 1000 - 2765 };
  // Dispatcharr places a time tag between the duration and each segment.
  const manifest = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n' + Array.from({ length: 36 }, (_, i) =>
    '#EXTINF:4.000000,\n#EXT-X-PROGRAM-DATE-TIME:' + new Date(i * 4000).toISOString() + '\nseg_' + i + '.ts\n').join('');
  const { page, calls } = await pairedLive(t, { buffers: { first: worker }, manifest });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('position').textContent.includes('Csak a tévé'));
  await page.clock.fastForward(90000);
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [40, true]);
  await page.evaluate(() => { video.seekable = { length: 1, start: () => 90, end: () => 138 }; });
  Object.assign(worker, { ready: true, url: buffer });
  await page.keyboard.press('Enter');
  await page.waitForFunction(url => video.src === url, buffer);
  const [time, paused] = await page.evaluate(() => bufferReady(0, 132));
  assert.ok(Math.abs(time - (132 - 8 - 90)) < 1, String(time));
  assert.equal(paused, false);
  assert.equal(calls.some(c => c.data.epg_id), false);
});

test('a delayed reply cannot take over after a short native fallback and retry uses the recovered buffer', async t => {
  const buffers = {};
  const { page } = await pairedLive(t, { buffers });
  const first = page.waitForResponse('**/lg_dispatcharr_timeshift/');
  await page.keyboard.press('ArrowLeft');
  await first;
  const late = page.waitForRequest('**/lg_dispatcharr_timeshift/');
  let finish;
  await page.route('**/lg_dispatcharr_timeshift/', route => {
    finish = () => route.fulfill({ json: { buffers: { first: { ready: true, url: buffer } } } });
  }, { times: 1 });
  await page.clock.fastForward(2000);
  await late;
  await page.clock.fastForward(600);
  assert.match(await page.textContent('#position'), /tévé.*0:48 elérhető/);
  const native = await page.evaluate(() => video.currentTime);
  assert.ok(Math.abs(native - 7.4) < 1, String(native));
  await finish();
  await page.clock.fastForward(2200);
  assert.equal(await currentSource(page), adaptive);
  buffers.first = { ready: true, url: buffer };
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(url => video.src === url, buffer);
  const [time] = await page.evaluate(() => bufferReady(0, 200));
  assert.ok(Math.abs(time - (200 - (48 - native) - 30)) < 1, String(time));
});

test('a held pause gets a short native resume deadline even when a playlist request stalls', async t => {
  const { page } = await pairedLive(t, { buffers: { first: { ready: true, url: buffer } }, holdPlaylist: true });
  const pending = page.waitForRequest('**/index.m3u8');
  await page.keyboard.press('Enter');
  await pending;
  await page.clock.fastForward(5000);
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [40, true]);
  await page.evaluate(() => { video.seekable.end = () => 53; });
  await page.keyboard.press('Enter');
  await page.clock.fastForward(2600);
  assert.equal(await page.evaluate(() => video.paused), false);
  assert.match(await page.textContent('#position'), /tévé/);
});

test('without any native range a delayed worker still gets the full startup deadline', async t => {
  const { page } = await pairedLive(t, { holdState: true });
  await page.evaluate(() => { video.seekable = { length: 0 }; });
  await page.keyboard.press('ArrowLeft');
  await page.clock.fastForward(39000);
  assert.match(await page.textContent('#position'), /Puffer betöltése/);
  await page.clock.fastForward(1100);
  assert.match(await page.textContent('#position'), /nem indult el időben/);
});

test('a playlist with no complete segment times out without discarding the paused frame', async t => {
  const { page } = await pairedLive(t, { buffers: { first: { ready: true, url: buffer } }, manifest: '#EXTM3U\n#EXTINF:4,\n' });
  const checked = page.waitForResponse('**/index.m3u8');
  await page.keyboard.press('Enter');
  await checked;
  await page.clock.fastForward(41000);
  assert.equal(await currentSource(page), adaptive);
  assert.match(await page.textContent('#position'), /nem indult el időben/);
  assert.deepEqual(await page.evaluate(() => [video.currentTime, video.paused]), [40, true]);
});

test('a delayed worker or playlist cannot take over after Live or a retune', async t => {
  for (const holdState of [true, false]) {
    const buffers = { first: { ready: true, url: buffer } };
    const s = await pairedLive(t, { buffers, holdState, holdPlaylist: !holdState });
    const { page } = s;
    const pattern = holdState ? '**/lg_dispatcharr_timeshift/' : '**/index.m3u8';
    const pending = page.waitForRequest(pattern);
    await page.keyboard.press('ArrowLeft');
    await pending;
    if (holdState) await page.keyboard.press('PageUp');
    else await page.click('#edge');
    const reply = page.waitForResponse(pattern);
    if (holdState) await s.bufferRequest.fulfill({ json: { buffers } });
    else await s.playlistRequest.fulfill({ body: playlist(30) });
    await reply;
    await page.clock.fastForward(3000);
    if (holdState) assert.match(await page.textContent('#player-title'), /TV2/);
    else assert.equal(await currentSource(page), adaptive);
    assert.notEqual(await page.evaluate(() => video.src), buffer);
  }
});

test('a failed recording offers the authorized replay for its time slot, never live TV', async t => {
  const now = Date.now();
  const recordings = [{ id: 76, channel: 15, start_time: new Date(now - 3000000), end_time: new Date(now - 1500000),
    custom_properties: { status: 'interrupted', file_url: '/recordings/76/file/', bytes_written: 0 } }];
  const { page, calls } = await app(t, { rows: mergedRows, signedIn: true, recordings });
  await page.click('#dvr-tab');
  const failed = page.locator('[data-recording="76"]');
  assert.match(await failed.textContent(), /Sikertelen.*Visszanézés/);
  await failed.click();
  await page.waitForSelector('video source', { state: 'attached' });
  assert.equal(calls.at(-1).data.epg_id, 49);
});

test('a numeric last station can still resume on the paired TV during a server outage', async t => {
  const { page } = await app(t, { signedIn: true, last: '22', lastSweet: 'sweet-8', offline: true });
  await page.waitForSelector('video source', { state: 'attached' });
  assert.match(await page.textContent('#player-title'), /RTL/);
  assert.equal(await page.isVisible('#record'), false);
});

test('both direct paths can fail and leave the linked server buffer as a final source', async t => {
  const direct = 'https://test.invalid/local.m3u8';
  const { page, leases } = await app(t, {
    signedIn: true, last: '8', rows: mergedRows, config: { directStreams: { 41: direct } },
    buffers: { first: { ready: true, url: buffer } }
  });
  await page.waitForFunction(url => video.src === url, direct);
  await page.clock.fastForward(8200);
  await page.waitForSelector('video source', { state: 'attached' });
  await page.evaluate(() => video.firstElementChild.dispatchEvent(new Event('error')));
  await page.waitForFunction(url => video.src === url, buffer);
  assert.deepEqual(leases, ['first', null, 'first']);
  assert.match(await page.textContent('#player-title'), /1\s+RTL/);
});

test('an active recording without a playlist offers the same programme after the startup grace period', async t => {
  const now = Date.now();
  const recordings = [{ id: 88, channel: 15, start_time: new Date(now - 10000), end_time: new Date(now + 50000),
    custom_properties: { status: 'recording', file_url: '/api/channels/recordings/88/hls/index.m3u8' } }];
  const { page, calls } = await app(t, { signedIn: true, rows: mergedRows, recordings, last: '8' });
  await page.waitForSelector('#restart');
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  const response = page.waitForResponse('**/recordings/88/hls/index.m3u8');
  await page.click('#recording-start');
  await response;
  await page.waitForFunction(() => document.getElementById('record-status').textContent.includes('betöltése'));
  await page.clock.fastForward(16000);
  await page.clock.runFor(1300);
  await page.waitForFunction(() => document.getElementById('player-title').textContent.includes('Now'));
  await page.waitForSelector('video source', { state: 'attached' });
  assert.equal(calls.at(-1).data.epg_id, 51);
});
