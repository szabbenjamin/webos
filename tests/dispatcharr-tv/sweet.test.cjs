// Browser requests are restricted to the two local server APIs. No subscription or TV needed.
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
  const state = { page, recordings: options.recordings || [], calls: [], leases: [], errors: [] };
  page.on('pageerror', e => state.errors.push(e.message));
  t.after(() => assert.deepEqual(state.errors, []));
  await page.clock.install({ time: options.time });
  await page.addInitScript(opts => {
    if (opts.panel) window.PalmSystem = { deviceInfo: JSON.stringify(opts.panel) };
    if (opts.legacy) {
      localStorage.setItem('sweetTV.session', JSON.stringify({ access: 'old', refresh: 'private' }));
      localStorage.setItem('sweetTV.device', 'oldDevice');
    }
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
  }, options);
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    const json = body => route.fulfill({ json: body });
    if (url.hostname !== 'tv.test') {
      state.errors.push('Unexpected request to ' + url.hostname);
      return route.abort();
    }
    if (url.pathname.startsWith('/relay/')) {
      assert.equal(req.headers().authorization, undefined);
      const [, , action, channel, epg] = url.pathname.split('/');
      const id = Number(channel);
      if (action === 'open') {
        state.calls.push({ data: { channel_id: id, epg_id: Number(epg) || undefined } });
        if (id === 11 || options.unsupported) return route.fulfill({ status: 415 });
        const reply = () => json({ id: streamId, url: options.badURL || (id === 8 ? '1.m3u8' : '2.m3u8'),
          variants: options.master || [] });
        if (options.hold && id === 8) { state.reply = reply; return; }
        return reply();
      }
      if (options.unavailable) return route.abort();
      const now = Math.floor(Date.now() / 1000);
      const entries = guideEntries(options.epg || [
        { id: 48, time_start: now - 8000, time_stop: now - 4000, text: 'Restricted', available: false },
        { id: 49, time_start: now - 4000, time_stop: now - 600, text: 'Earlier', available: true },
        { id: 51, time_start: now - 600, time_stop: now + 60, text: 'Now', available: true },
        { id: 52, time_start: now + 60, time_stop: now + 120, text: 'Next', available: true }
      ]);
      if (options.liveOnly) entries.forEach(entry => { entry.replay = false; });
      if (action === 'schedule') {
        state.calls.push({ data: { channels: [id] } });
        return json(entries);
      }
      if (action !== 'catalogue') return route.abort();
      return json({ channels: options.channels || [
        { id: 'sweet-8', sweet: 8, name: 'RTL', replayDays: options.liveOnly ? 0 : 7, noForward: !!options.noForward },
        { id: 'sweet-9', sweet: 9, name: 'TV2' },
        { id: 'sweet-11', sweet: 11, name: 'Unavailable' }
      ], entries });
    }
    if (url.pathname.startsWith('/api/') && options.offline) return route.abort();
    switch (url.pathname) {
      case '/index.html':
      case '/tv.css':
      case '/channels.js':
      case '/relay.js':
      case '/tv.js': return route.fulfill({ path: root + url.pathname });
      case '/config.js': return route.fulfill({ contentType: 'text/javascript', body: 'window.IPTV_CONFIG=' + JSON.stringify({ relay: options.relay ? '/relay' : '', ...options.config }) });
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
  await page.waitForFunction(() => document.getElementById('channels').children.length ||
    document.getElementById('message').textContent.includes('Nem érhető el SWEET.TV-csatorna'));
  return state;
}

const panel = { screenWidth: 3840, screenHeight: 2160 };

function guideEntries(epg) {
  return epg.map(e => ({ tvg_id: e.tvg_id || 'sweet-8', id: e.id, replay: e.available, title: e.text,
    description: e.description, start_time: new Date(e.time_start * 1000).toISOString(),
    end_time: new Date(e.time_stop * 1000).toISOString() }));
}

const streamId = 'c'.repeat(32);
const source = '/relay/' + streamId + '/';
const master = [
  { path: '3.m3u8', width: 3840, height: 2160 },
  { path: '4.m3u8', width: 1920, height: 1080 },
  { path: '5.m3u8', width: 1920, height: 1080 }
];
const adaptive = source + '1.m3u8';
const second = source + '2.m3u8';
const fullHD = source + '4.m3u8';
const uhd = source + '3.m3u8';
const currentSource = page => page.locator('video source').evaluate(source => source.src);

test('server channels start without pairing, remove obsolete credentials and never renew them', async t => {
  const { page, calls } = await app(t, { relay: true, legacy: true, last: 'sweet-8' });
  assert.equal(await currentSource(page), adaptive);
  assert.equal(await page.locator('#account-tab, #sweet-code').count(), 0);
  assert.deepEqual(await page.evaluate(() => [localStorage.getItem('sweetTV.session'),
    localStorage.getItem('sweetTV.device'), typeof window.SweetTV]), [null, null, 'undefined']);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  assert.equal(await page.evaluate(() => localStorage.lastChannel), 'sweet-8');
  assert.equal(await page.getAttribute('video source', 'type'), 'application/x-mpegURL');
  assert.equal(await page.isVisible('#record'), false);
  await page.clock.fastForward(7200000);
  assert.equal(calls.filter(c => c.data.channel_id).length, 1);
});

test('screen size and quality fallback use only local relay variants', async t => {
  const { page } = await app(t, { relay: true, last: 'sweet-8', master, panel });
  assert.equal(await currentSource(page), uhd);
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
  assert.equal(await currentSource(page), source + '5.m3u8');
  await page.reload();
  assert.equal(await currentSource(page), uhd);
  const fhd = await app(t, { relay: true, last: 'sweet-8', master, panel: { screenWidth: 1920, screenHeight: 1080 } });
  assert.equal(await currentSource(fhd.page), fullHD);
});

test('missing in-band audio or a startup timeout falls back to native HLS, with a bounded deadline', async t => {
  const { page } = await app(t, { relay: true, last: 'sweet-8', panel, master });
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
  const { page, calls } = await app(t, { relay: true, last: 'sweet-8', panel, master });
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

test('a provider URL in a relay response is never given to the browser or the decoder', async t => {
  for (const badURL of ['https://cdn.test/foreign.m3u8', '//cdn.test/x', '../x.m3u8']) {
    const { page } = await app(t, { relay: true, last: 'sweet-8', badURL });
    await page.getByText('Érvénytelen szerveres lejátszási cím.').waitFor();
    assert.equal(await page.locator('video source').count(), 0);
  }
});

test('only eligible past and current programmes open replay and Live returns to the same channel', async t => {
  const { page, calls, leases } = await app(t, { relay: true, noForward: true });
  await page.keyboard.press('Escape');
  await page.click('#history');
  await page.waitForSelector('[data-program="49"]');
  assert.deepEqual(await page.locator('#detail [data-program]').evaluateAll(list => list.map(e => e.dataset.program)), ['51', '49']);
  assert.deepEqual(calls.at(-1).data.channels, [8]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('player-title').textContent.includes('Earlier') && video.firstElementChild);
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
  const { page, calls } = await app(t, { relay: true, last: 'sweet-8' });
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
  const { page, calls } = await app(t, { relay: true, last: 'sweet-8' });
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
  const { page, calls, leases } = await app(t, { relay: true, last: 'sweet-8' });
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

test('late response to the previous tune cannot replace the new channel', async t => {
  const s = await app(t, { relay: true, hold: true });
  const { page } = s;
  await page.keyboard.press('PageUp');
  await page.waitForFunction(url => video.firstElementChild?.src === url, second);
  const previous = page.waitForResponse(r => r.url().endsWith('/relay/open/8'));
  await s.reply();
  await (await previous).finished();
  await page.clock.fastForward(100);
  assert.equal(await page.evaluate(() => video.src), '');
  assert.equal(await currentSource(page), second);
  assert.match(await page.textContent('#player-title'), /TV2/);
});

test('unsupported protection stays on the channel list and never starts the buffer', async t => {
  const { page, leases } = await app(t, { relay: true, unsupported: true });
  await page.waitForFunction(() => document.getElementById('message').textContent.includes('tévészerver'));
  assert.equal(await page.isVisible('#player'), false);
  assert.equal(await page.evaluate(() => video.src), '');
  assert.deepEqual(leases, []);
});

test('a failed native HLS source releases the player and cannot affect a subsequent tune', async t => {
  const { page, leases } = await app(t, { relay: true, last: 'sweet-8' });
  await page.waitForSelector('video source', { state: 'attached' });
  await page.evaluate(() => {
    window.failedSource = video.firstElementChild;
    failedSource.dispatchEvent(new Event('error'));
  });
  assert.equal(await page.isVisible('#player'), false);
  assert.equal(await page.locator('video source').count(), 0);
  assert.match(await page.textContent('#message'), /SWEET.TV/);
  await page.keyboard.press('2');
  await page.waitForFunction(url => video.firstElementChild?.src === url, second);
  await page.evaluate(() => failedSource.dispatchEvent(new Event('error')));
  assert.equal(await page.isVisible('#player'), true);
  assert.deepEqual(leases, []);
});

test('relay outage keeps the Dispatcharr buffer available without any provider connection', async t => {
  const { page } = await app(t, { relay: true, unavailable: true, rows: mergedRows,
    last: 'sweet-8', buffers: { first: { ready: true, url: buffer } } });
  await page.waitForFunction(url => video.src === url, buffer);
  assert.equal(await page.locator('#account-tab').count(), 0);
  assert.match(await page.textContent('#channels'), /RTL/);
});

test('mini-player restores the right list and focus after opening the guide', async t => {
  const { page } = await app(t, { relay: true, last: 'sweet-8' });
  await page.waitForFunction(url => video.firstElementChild?.src === url, adaptive);
  await page.keyboard.press('Escape');
  await page.click('#guide-tab');
  await page.click('#video');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.channel), 'sweet-8');
  await page.keyboard.press('PageUp');
  await page.waitForFunction(url => video.firstElementChild?.src === url, second);
});

test('zero toggles the last two playing stations, independent of list focus and key repeat', async t => {
  const { page } = await app(t, { relay: true });
  const playing = () => page.evaluate(() => video.dispatchEvent(new Event('playing')));
  assert.equal(await currentSource(page), adaptive);
  await playing();
  await page.keyboard.press('0');
  assert.equal(await page.isVisible('#channel-entry'), false);
  assert.equal(await currentSource(page), adaptive);

  await page.keyboard.press('PageUp');
  assert.equal(await currentSource(page), second);
  await playing();
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.channel), 'sweet-11');
  await page.keyboard.down('0');
  assert.equal(await currentSource(page), adaptive);
  await playing();
  await page.keyboard.down('0');
  await page.keyboard.up('0');
  assert.equal(await currentSource(page), adaptive);
  assert.equal(await page.isVisible('#library'), true);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.channel), 'sweet-8');

  await page.reload();
  assert.equal(await currentSource(page), adaptive);
  await playing();
  await page.click('#restart');
  assert.equal(await currentSource(page), adaptive);
  await playing();
  await page.keyboard.press('0');
  assert.equal(await currentSource(page), second);
  assert.equal(await page.isVisible('#library'), false);
});

test('zero returns from a failed tune without adding it to channel history', async t => {
  const { page } = await app(t, { relay: true });
  assert.equal(await currentSource(page), adaptive);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.keyboard.press('2');
  assert.equal(await currentSource(page), second);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.keyboard.press('3');
  await page.waitForSelector('#player', { state: 'hidden' });
  await page.keyboard.press('0');
  assert.equal(await currentSource(page), second);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.keyboard.press('0');
  assert.equal(await currentSource(page), adaptive);
});

test('zero remains a digit inside multi-digit channel numbers', async t => {
  const channels = Array.from({ length: 99 }, (_, i) =>
    ({ id: 'sweet-' + (i + 100), sweet: i + 100, name: 'Station ' + (i + 1) }));
  channels.push({ id: 'sweet-8', sweet: 8, name: 'RTL' });
  const { page } = await app(t, { relay: true, channels });
  assert.equal(await currentSource(page), second);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.keyboard.press('1');
  await page.keyboard.press('0');
  assert.equal(await page.textContent('#channel-entry'), '10');
  await page.keyboard.press('0');
  assert.equal(await currentSource(page), adaptive);
  assert.match(await page.textContent('#player-title'), /^100\s+RTL/);
  assert.equal(await page.isVisible('#channel-entry'), false);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.keyboard.press('1');
  await page.keyboard.press('0');
  await page.keyboard.press('Enter');
  assert.match(await page.textContent('#player-title'), /^10\s+Station 10$/);
});

const mergedRows = [
  { id: 8, uuid: 'mixed', name: 'RTL', streams: [41, 1], tvg_id: 'a' },
  { id: 15, uuid: 'old', name: 'RTL Klub', streams: [1], tvg_id: 'old' },
  { id: 22, uuid: 'first', name: 'RTL HD', streams: [41], tvg_id: 'sweet-8', channel_number: 1001 },
  { id: 23, uuid: 'second', name: 'TV2 HD', streams: [42], tvg_id: 'sweet-9', channel_number: 1002 }
];
const buffer = '/logos/lg-dispatcharr-ts/' + 'a'.repeat(32) + '/index.m3u8';
const playlist = count => '#EXTM3U\n' + Array.from({ length: count }, (_, n) =>
  '#EXTINF:4.000000,\nseg_' + n + '.ts\n').join('');

test('old recording IDs map to provider stations without reserving channel numbers', () => {
  const merge = require(path.join(root, 'channels.js'));
  const names = ['M4 Sport', 'Duna World / M4 Sport+', 'M2 / Petőfi TV', 'Film Mania', 'Film+', 'France 24'];
  const more = ['M4 SPORT HD', 'DUNA WORLD HD', 'M2 HD', 'Film Mánia HD', 'Film + HD', 'France 24 English HD'];
  const rows = names.map((name, i) => ({ id: i + 1, name }));
  const mapped = merge(rows, more.map((name, i) => ({ id: 'sweet-' + (i + 1), sweet: i + 1, name })));
  assert.equal(mapped.channels.length, 6);
  for (let i = 1; i < 6; i++) assert.equal(mapped.byId[i], mapped.byNumber[i]);
  assert.equal(mapped.byId[6], undefined);
  const rtl = merge(mergedRows, null);
  assert.equal(rtl.channels.length, 2);
  assert.equal(rtl.byNumber[1].proxy.uuid, 'first');
  assert.equal(rtl.byId['sweet-8'], rtl.byId[15]);
  assert.equal(rtl.byId[22], rtl.byId[8]);
  assert.equal(rtl.byNumber[2].id, 'sweet-9');
  assert.equal(rtl.maxNumber, 2);
});

test('duplicate names keep distinct provider IDs and ambiguous names do not migrate history', () => {
  const merge = require(path.join(root, 'channels.js'));
  const one = { id: 'sweet-1', sweet: 1, name: 'Same' };
  const two = { id: 'sweet-2', sweet: 2, name: 'Same HD' };
  const result = merge([{ id: 33, name: 'Same' }], [one, one, two, { id: 'other', name: 'Other' }]);
  assert.deepEqual(result.channels.map(c => c.id), ['sweet-1', 'sweet-2']);
  assert.equal(result.byId[33], undefined);
});

test('the live list and guide use provider order, ignoring old IDs and stale proxy rows', async t => {
  const rows = [{ id: 33, name: 'Unused', uuid: 'other', streams: [17] }, ...mergedRows];
  const channels = [{ id: 'sweet-9', sweet: 9, name: 'TV2' }, { id: 'sweet-14', sweet: 14, name: 'New' }];
  const { page, calls, leases } = await app(t, { relay: true, last: '33', rows, channels,
    config: { channelOrder: [33, 8, 15, 22] } });
  assert.equal(await currentSource(page), second);
  assert.match(await page.textContent('#player-title'), /^1 +TV2$/);
  await page.evaluate(() => {
    localStorage.previousChannel = '33';
    video.dispatchEvent(new Event('playing'));
  });
  await page.keyboard.press('0');
  await page.keyboard.press('Escape');
  const list = () => page.locator('#channels button').allTextContents();
  assert.deepEqual(await list(), ['1   TV2', '2   New']);
  await page.click('#guide-tab');
  assert.deepEqual(await list(), ['1   TV2', '2   New']);
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => document.getElementById('player-title').textContent.includes('New') && video.firstElementChild);
  await page.keyboard.press('PageUp');
  assert.equal(await currentSource(page), second);
  assert.deepEqual(calls.map(c => c.data.channel_id), [9, 14, 9]);
  assert.deepEqual(leases.filter(Boolean), ['second']);
});

test('a saved SWEET.TV ID wins over an old number on startup and foreground resume', async t => {
  const { page, calls } = await app(t, { relay: true, last: '8', lastSweet: 'sweet-9', rows: mergedRows });
  assert.equal(await currentSource(page), second);
  await page.evaluate(() => {
    video.dispatchEvent(new Event('playing'));
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('webOSRelaunch'));
  });
  assert.equal(await currentSource(page), second);
  assert.deepEqual(calls.map(c => c.data.channel_id), [9, 9]);
  assert.equal(await page.evaluate(() => localStorage.lastChannel), 'sweet-9');
});

test('no legacy station starts when the provider list is empty or unavailable', async t => {
  for (const options of [{ channels: [], rows: mergedRows }, { unavailable: true, rows: mergedRows.slice(0, 2) }]) {
    const { page, calls, leases } = await app(t, { ...options, relay: true, last: '8' });
    await page.getByText(/Nem érhető el SWEET.TV-csatorna/).waitFor();
    assert.equal(await page.locator('#channels button').count(), 0);
    assert.equal(await page.isVisible('#player'), false);
    assert.deepEqual(calls, []);
    assert.deepEqual(leases, []);
  }
});

test('a relay failure never tries a same-name legacy stream or a mixed proxy', async t => {
  const rows = [mergedRows[0], mergedRows[1], { ...mergedRows[2], streams: [41, 1] }];
  const { page, leases } = await app(t, { rows, relay: true, unsupported: true });
  await page.getByText(/tévészerver nem tudta/).waitFor();
  assert.equal(await page.isVisible('#player'), false);
  assert.deepEqual(leases, []);
});

test('failed relay and proxy return to the list without attempting legacy backups', async t => {
  const { page, leases, calls } = await app(t, { rows: mergedRows, relay: true, unsupported: true });
  await page.getByText('SWEET.TV-puffer indítása…').waitFor();
  const release = page.waitForRequest(r => r.method() === 'PUT' && r.postDataJSON().tvs.lg.uuid === null);
  await page.clock.fastForward(36000);
  await release;
  assert.equal(await page.isVisible('#player'), false);
  assert.equal(await page.evaluate(() => localStorage.lastChannel), undefined);
  assert.deepEqual(calls.map(c => c.data.channel_id), [8]);
  assert.deepEqual([...new Set(leases)], ['first', null]);
});

test('one live row and one guide row use the SWEET.TV proxy for timed and one-touch recordings', async t => {
  const now = Date.now();
  const guide = [{ id: 700, title: 'Guide item', tvg_id: 'sweet-8',
    start_time: new Date(now + 600000).toISOString(), end_time: new Date(now + 900000).toISOString() }];
  const s = await app(t, { relay: true, rows: mergedRows, guide });
  const { page } = s;
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.locator('#channels button').allTextContents(), ['1   RTL', '2   TV2', '3   Unavailable']);
  await page.click('#guide-tab');
  await page.click('[data-program="700"]');
  await page.click('#confirm');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.equal(s.recordings.length, 1);
  assert.equal(s.recordings[0].channel, 22);
  assert.equal(s.recordings[0].start_time, guide[0].start_time);
  await page.click('#live-tab');
  await page.click('#channels [data-channel="sweet-8"]');
  await page.waitForSelector('#restart', { state: 'visible' });
  await page.evaluate(() => {
    video.dispatchEvent(new Event('playing'));
    document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 416 }));
  });
  await page.waitForFunction(() => document.getElementById('record-status').textContent.includes('fogadta'));
  assert.equal(s.recordings[1].channel, 22);
  assert.equal(s.recordings[1].custom_properties.program.title, 'Now');
  assert.equal(await page.evaluate(() => localStorage.lastChannel), 'sweet-8');
  await page.click('#record');
  await page.click('#confirm');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.equal(s.recordings.length, 2);
});

test('a late native request falls back only to the SWEET.TV proxy', async t => {
  const s = await app(t, { relay: true, hold: true, rows: mergedRows, last: 'sweet-8',
    buffers: { first: { ready: true, url: buffer } } });
  const { page } = s;
  await page.waitForSelector('#restart');
  await page.clock.fastForward(8100);
  await page.waitForFunction(url => video.src === url, buffer);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  const previous = page.waitForResponse(r => r.url().endsWith('/relay/open/8'));
  await s.reply();
  await (await previous).finished();
  await page.clock.fastForward(23000);
  assert.equal(await page.evaluate(() => video.src), buffer);
  assert.equal(await page.locator('video source').count(), 0);
  assert.equal(await page.evaluate(() => localStorage.lastChannel), 'sweet-8');
  assert.equal(s.leases[0], 'first');
  assert.equal(await page.isVisible('#record'), true);
});

test('a proxy-only station has server rewind and a numeric DVR target even without the relay', async t => {
  const s = await app(t, { rows: mergedRows, last: 'sweet-9', buffers: { second: { ready: true, url: buffer } } });
  const { page } = s;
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

test('Relayed TV2 plays immediately while its buffer waits for RTL to release the single slot', async t => {
  const s = await relayLive(t, { holdRelease: true,
    buffers: { second: { ready: true, url: buffer } } });
  const { page, leases } = s;
  await page.keyboard.press('PageUp');
  await page.waitForFunction(url => video.firstElementChild?.src === url, second);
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
  assert.equal(await currentSource(page), second);
  await page.clock.fastForward(3000);
  await page.waitForFunction(url => video.src === url, buffer);
  assert.deepEqual(leases, ['first', null, 'second']);
});

test('rewind during the proxy handover uses the TV immediately and leaves the new buffer scheduled', async t => {
  const { page, leases } = await relayLive(t, { allHls: true });
  const released = page.waitForResponse(r => r.request().method() === 'PUT' && r.request().postDataJSON().tvs.lg.uuid === null);
  await page.keyboard.press('PageUp');
  await (await released).finished();
  await page.waitForFunction(url => video.firstElementChild?.src === url, second);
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

test('rapid Dispatcharr switches cancel a pending buffer and keep the original channel usable', async t => {
  const { page, leases } = await app(t, { rows: mergedRows, buffers: {
    first: { ready: true, url: buffer }, second: { ready: true, url: buffer }
  } });
  await page.waitForFunction(url => video.src === url, buffer);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  const released = page.waitForResponse(r => r.request().method() === 'PUT' && r.request().postDataJSON().tvs.lg.uuid === null);
  await page.keyboard.press('PageUp');
  await (await released).finished();
  await page.clock.fastForward(3000);
  assert.deepEqual(leases, ['first', null]);
  assert.equal(await page.textContent('#position'), 'Betöltés…');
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
  const { page } = await app(t, { rows: mergedRows, relay: true, last: '22', recordings });
  await page.waitForSelector('#restart');
  await page.waitForSelector('#recording-start');
  assert.match(await page.textContent('#player-title'), /1\s+RTL/);
  await page.click('#record');
  await page.click('#confirm');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.equal(recordings.length, 1);
  assert.match(await page.textContent('#record-status'), /már elindult/);
});

function upcomingGuide(now) {
  const entry = (id, offset, text) => ({
    id, text, time_start: now + offset, time_stop: now + offset + 1800, available: offset < 0
  });
  return [
    entry(54, 3660, 'Third'), entry(51, -1740, 'Now'), entry(52, 60, 'First'), entry(55, 5460, 'Fourth'),
    entry(53, 1860, 'Second'), entry(56, 1860, 'Duplicate'), entry(50, -3540, 'Earlier'),
    { ...entry(60, 120, 'Other station'), tvg_id: 'sweet-9' }
  ];
}

test('Back shows the current programme and three upcoming shows above the preview, even with long titles', async t => {
  const epg = upcomingGuide(Math.floor(Date.now() / 1000));
  epg.forEach(e => { e.text += ' · Hosszú műsorcím'.repeat(7); });
  const { page, calls } = await app(t, { relay: true, rows: mergedRows, epg });
  await page.waitForSelector('#restart');
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 461 })));
  await page.waitForSelector('#detail [data-program="54"]');
  const programmes = page.locator('#detail [data-program]');
  assert.deepEqual(await programmes.evaluateAll(rows => rows.map(row => row.dataset.program)), ['51', '52', '53', '54']);
  assert.match(await programmes.first().textContent(), /Most adásban/);
  for (const [width, height] of [[1920, 1080], [1280, 720]]) {
    await page.setViewportSize({ width, height });
    const covered = await page.evaluate(() => {
      const preview = document.getElementById('player').getBoundingClientRect();
      const detail = document.getElementById('detail').getBoundingClientRect();
      return [...document.querySelectorAll('#detail button:not([hidden])')].filter(button => {
        const rect = button.getBoundingClientRect();
        return rect.top < detail.top || rect.bottom > detail.bottom ||
          (rect.right > preview.left && rect.bottom > preview.top);
      }).map(button => button.id || button.dataset.program);
    });
    assert.deepEqual(covered, []);
  }
  await page.keyboard.press('ArrowDown');
  await page.waitForSelector('#detail [data-program="60"]');
  assert.deepEqual(await programmes.evaluateAll(rows => rows.map(row => row.dataset.program)), ['60']);
  assert.match(await page.textContent('#detail'), /Nincs adat az aktuális műsorról/);
  await page.keyboard.press('Escape');
  assert.equal(await page.isVisible('#library'), false);
  assert.deepEqual(calls.map(c => c.data.channel_id), [8]);
});

test('the third upcoming show can be scheduled across a guide refresh without moving the selection', async t => {
  const now = Math.floor(Date.now() / 1000);
  const epg = upcomingGuide(now);
  const { page, recordings } = await app(t, { relay: true, rows: mergedRows, epg });
  assert.equal(await currentSource(page), adaptive);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.keyboard.press('Escape');
  await page.waitForSelector('#detail [data-program="54"]');
  await page.keyboard.press('ArrowRight');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.textContent('#schedule-title'), 'Third');
  await page.clock.fastForward(61000);
  await page.waitForSelector('#detail [data-program="55"]');
  assert.equal(await page.getAttribute('#detail .on-air', 'data-program'), '52');
  await page.click('#confirm');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement.dataset.program), '54');
  assert.equal(recordings.length, 1);
  assert.equal(recordings[0].channel, 22);
  assert.equal(recordings[0].custom_properties.program.id, 54);
  assert.equal(Date.parse(recordings[0].start_time), (now + 3660) * 1000);
  assert.equal(await page.isVisible('[data-program="54"] .recording-badge[data-state="scheduled"]'), true);
  assert.equal(await currentSource(page), adaptive);
});

test('after midnight the upcoming rows lose the tomorrow label and keep focus', async t => {
  const time = new Date(2027, 0, 1, 23, 45).getTime();
  const { page } = await app(t, { time, relay: true, epg: upcomingGuide(time / 1000) });
  assert.equal(await currentSource(page), adaptive);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.keyboard.press('Escape');
  const later = page.locator('#detail [data-program="53"]');
  await later.focus();
  assert.match(await later.textContent(), /Holnap/);
  await page.clock.fastForward(61000);
  await page.waitForSelector('#detail [data-program="55"]');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.program), '53');
  await page.clock.fastForward(15 * 60000);
  await page.waitForFunction(() => !document.getElementById('detail').textContent.includes('Holnap'));
  assert.equal(await page.evaluate(() => document.activeElement.dataset.program), '53');
  await page.keyboard.press('Enter');
  assert.equal(await page.textContent('#message'), 'Second');
  assert.equal(await currentSource(page), adaptive);
});

test('a short preview refills from the next catalogue without waiting for the current show to end', async t => {
  const now = Math.floor(Date.now() / 1000);
  const epg = upcomingGuide(now - 120).filter(e => [52, 53].includes(e.id));
  const { page, calls } = await app(t, { relay: true, epg });
  assert.equal(await currentSource(page), adaptive);
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.keyboard.press('Escape');
  await page.waitForSelector('#detail [data-program="53"]');
  const programmes = page.locator('#detail [data-program]');
  assert.equal(await programmes.count(), 2);
  epg.push(...upcomingGuide(now - 120).filter(e => [54, 55].includes(e.id)));
  await page.clock.fastForward(61000);
  await page.waitForSelector('#detail [data-program="55"]');
  assert.deepEqual(await programmes.evaluateAll(rows => rows.map(row => row.dataset.program)), ['52', '53', '54', '55']);
  assert.deepEqual(calls.map(c => c.data.channel_id), [8]);
});

test('the full guide still scrolls focused rows above the preview', async t => {
  const guide = guideEntries(upcomingGuide(Math.floor(Date.now() / 1000)));
  const { page } = await app(t, { relay: true, rows: mergedRows, guide });
  await page.keyboard.press('Escape');
  await page.click('#guide-tab');
  await page.waitForSelector('[data-program="54"]');
  const overlay = await page.evaluate(() => {
    const rect = id => document.getElementById(id).getBoundingClientRect();
    const row = document.querySelector('[data-program="54"]');
    const before = row.getBoundingClientRect().bottom > rect('player').top;
    row.focus();
    return [before, row.getBoundingClientRect().bottom < rect('player').top, rect('player').left > rect('channels').right];
  });
  assert.deepEqual(overlay, [true, true, true]);
});

test('live-only native HLS switches to the registered rolling buffer and releases it on exit', async t => {
  const { page, leases } = await app(t, { relay: true, rows: mergedRows, liveOnly: true, last: 'sweet-8',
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
async function relayLive(t, options) {
  const state = await app(t, { relay: true, rows: mergedRows, last: 'sweet-8', ...options });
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

test('Relayed catch-up channels accumulate rewinds across the native window and a programme boundary', async t => {
  const buffers = {};
  const { page, calls, leases } = await relayLive(t, { buffers, master, panel: { screenWidth: 1920, screenHeight: 1080 } });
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
  const { page } = await relayLive(t, { epg: playerGuide(), buffers: { first: { ready: true, url: buffer } } });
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
  const { page, calls } = await relayLive(t, { epg: playerGuide(), refused: { first: 'busy' } });
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => video.currentTime < 11);
  assert.equal(await page.textContent('#programme-title'), 'Earlier');
  await page.click('#restart');
  await page.waitForSelector('video source', { state: 'attached' });
  assert.equal(calls.filter(c => c.data.epg_id).at(-1).data.epg_id, 49);
});

test('a deeper rewind loads older schedule data once, including shows without replay', async t => {
  const epg = playerGuide();
  const { page } = await relayLive(t, { epg: epg.slice(1), buffers: { first: { ready: true, url: buffer } } });
  let requests = 0;
  await page.route('**/relay/schedule/8', route => {
    requests++;
    return route.fulfill({ json: guideEntries(epg) });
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
  const { page, calls } = await relayLive(t, { buffers: { first: { ready: true, url: buffer } } });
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
  const { page, calls } = await relayLive(t, { buffers: { first: { ready: true, url: buffer } } });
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
  const { page, leases, calls } = await relayLive(t, { noForward: true, rows: mergedRows.slice(2),
    buffers: { first: { ready: true, url: buffer } } });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('position').textContent.startsWith('Puffer · Szünet'));
  assert.equal(leases[0], 'first');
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

test('a legacy replacement is ignored for both rewind and new recordings', async t => {
  const rows = [{ ...mergedRows[0], streams: [77, 41, 1] }, ...mergedRows.slice(1)];
  const direct = 'https://test.invalid/replacement.m3u8';
  const { page, leases, recordings } = await app(t, {
    relay: true, last: '8', rows, config: { directStreams: { 77: direct } },
    buffers: { first: { ready: true, url: buffer } }
  });
  await page.waitForSelector('video source', { state: 'attached' });
  await page.evaluate(() => video.dispatchEvent(new Event('playing')));
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(url => video.src === url, buffer);
  assert.deepEqual(leases, ['first']);
  await page.click('#record');
  await page.click('#confirm');
  await page.waitForSelector('#modal', { state: 'hidden' });
  assert.equal(recordings[0].channel, 22);
});

test('a refused Dispatcharr buffer still rewinds within the native window and can be retried', async t => {
  const buffers = {};
  const { page, calls } = await relayLive(t, { buffers, refused: { first: 'low disk space' } });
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
  const { page, calls } = await relayLive(t, options);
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
  const { page } = await relayLive(t, { buffers: { first: { ready: true, url: buffer } }, manifest });
  await page.evaluate(() => { video.currentTime = 20; });
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => video.currentTime === 0 || !video.firstElementChild);
  assert.equal(await currentSource(page), adaptive);
  assert.match(await page.textContent('#position'), /puffer eleje.*0:48 elérhető/);
});

test('another rewind cannot push playback ahead when the rolling TV range passes the frame', async t => {
  const { page } = await relayLive(t, { buffers: { first: { ready: true, url: buffer } }, manifest: playlist(2) });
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
  const { page, leases, recordings } = await relayLive(t, { buffers: { first: { ready: true, url: buffer } } });
  const now = await page.evaluate(() => Date.now());
  const timer = { id: 100, channel: 22, start_time: new Date(now + 10000).toISOString(),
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
  const { page } = await relayLive(t, { buffers });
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
  const { page, leases, calls } = await relayLive(t, { buffers });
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
  const { page, calls } = await relayLive(t, { buffers: { first: worker }, manifest });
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
  const { page } = await relayLive(t, { buffers });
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
  const { page } = await relayLive(t, { buffers: { first: { ready: true, url: buffer } }, holdPlaylist: true });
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
  const { page } = await relayLive(t, { holdState: true });
  await page.evaluate(() => { video.seekable = { length: 0 }; });
  await page.keyboard.press('ArrowLeft');
  await page.clock.fastForward(39000);
  assert.match(await page.textContent('#position'), /Puffer betöltése/);
  await page.clock.fastForward(1100);
  assert.match(await page.textContent('#position'), /nem indult el időben/);
});

test('a playlist with no complete segment times out without discarding the paused frame', async t => {
  const { page } = await relayLive(t, { buffers: { first: { ready: true, url: buffer } }, manifest: '#EXTM3U\n#EXTINF:4,\n' });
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
    const s = await relayLive(t, { buffers, holdState, holdPlaylist: !holdState });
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
  const { page, calls } = await app(t, { rows: mergedRows, relay: true, recordings });
  await page.keyboard.press('Escape');
  await page.click('#dvr-tab');
  const failed = page.locator('[data-recording="76"]');
  assert.match(await failed.textContent(), /Sikertelen.*Visszanézés/);
  await failed.click();
  await page.waitForFunction(() => document.getElementById('player-title').textContent.includes('Earlier') && video.firstElementChild);
  assert.deepEqual(calls.filter(c => c.data.channel_id).map(c => c.data.epg_id), [undefined, 49]);
});

test('numeric last station resumes through the relay when Dispatcharr is down', async t => {
  const { page } = await app(t, { relay: true, last: '22', lastSweet: 'sweet-8', offline: true });
  await page.waitForSelector('video source', { state: 'attached' });
  assert.match(await page.textContent('#player-title'), /RTL/);
  assert.equal(await page.isVisible('#record'), false);
});

test('failed relay playback falls back to Dispatcharr and ignores configured external URLs', async t => {
  const direct = 'https://test.invalid/local.m3u8';
  const { page, leases } = await app(t, {
    relay: true, last: '8', rows: mergedRows, config: { directStreams: { 41: direct } },
    buffers: { first: { ready: true, url: buffer } }
  });
  await page.waitForSelector('video source', { state: 'attached' });
  await page.evaluate(() => video.firstElementChild.dispatchEvent(new Event('error')));
  await page.waitForFunction(url => video.src === url, buffer);
  assert.deepEqual(leases, ['first']);
  assert.match(await page.textContent('#player-title'), /1\s+RTL/);
});

test('an active recording without a playlist offers the same programme after the startup grace period', async t => {
  const now = Date.now();
  const recordings = [{ id: 88, channel: 15, start_time: new Date(now - 10000), end_time: new Date(now + 50000),
    custom_properties: { status: 'recording', file_url: '/api/channels/recordings/88/hls/index.m3u8' } }];
  const { page, calls } = await app(t, { relay: true, rows: mergedRows, recordings, last: '8' });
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
