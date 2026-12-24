// Run with node --test. Requires Playwright Chromium and FFmpeg with libvpx and libx264.
// The browser plays a real clip. Only Dispatcharr and the clock are simulated.
'use strict';
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../tools/dispatcharr-tv/webos');
const mime = { '/index.html': 'text/html', '/tv.js': 'text/javascript', '/channels.js': 'text/javascript', '/sweet.js': 'text/javascript', '/tv.css': 'text/css' };
const recording = '/api/channels/recordings/23/';
let browser, clip;
const hls = new Map();

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvr-replay-'));
  const name = path.join(dir, 'sample.webm');
  try {
    const input = ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=400x240:r=8'];
    execFileSync('ffmpeg', [...input, '-t', '90', '-c:v', 'libvpx', '-speed', '8', '-deadline',
      'realtime', '-g', '8', '-b:v', '450k', name]);
    clip = fs.readFileSync(name);
    execFileSync('ffmpeg', [...input, '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast',
      '-g', '16', '-hls_time', '2', '-hls_playlist_type', 'vod', path.join(dir, 'index.m3u8')]);
    for (const file of fs.readdirSync(dir)) {
      if (file.startsWith('index')) hls.set(recording + 'hls/' + file, fs.readFileSync(path.join(dir, file)));
    }
  } finally {
    for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
    fs.rmdirSync(dir);
  }
  browser = await chromium.launch();
});
after(async () => { if (browser) await browser.close(); });

async function openRecording(t, capturing = false) {
  const state = { capturing, refreshes: 0, reject: [], denied: [], sources: [] };
  let onRefresh;
  state.pendingRefresh = new Promise(resolve => { onRefresh = resolve; });
  const page = await browser.newPage();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://example.test');
    function send(type, value) {
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
      res.end(value);
    }
    function json(value) { send('application/json', JSON.stringify(value)); }
    if (hls.has(url.pathname)) {
      const playlist = url.pathname.endsWith('.m3u8');
      if (playlist) state.sources.push(url.searchParams.get('token'));
      res.writeHead(200, { 'Content-Type': playlist ? 'application/vnd.apple.mpegurl' : 'video/mp2t' });
      return res.end(hls.get(url.pathname));
    }
    switch (url.pathname) {
      case '/config.js': return send('text/javascript', 'window.IPTV_CONFIG={playlist:"/playlist"};');
      case '/playlist': return send('text/plain', '#EXTM3U');
      case '/api/accounts/token/': return json({ access: 'a0', refresh: 'refresh' });
      case '/api/accounts/token/refresh/': {
        const access = 'a' + ++state.refreshes;
        if (state.holdRefresh) onRefresh(() => json({ access }));
        else json({ access });
        return;
      }
      case '/api/channels/channels/': return json([{ name: 'Test', id: 1, uuid: 'test-channel' }]);
      case '/api/epg/epgdata/': return json([]);
      case '/api/channels/recordings/':
        res.setHeader('X-Access', req.headers.authorization);
        return json([{ id: 23, channel: 1, start_time: '2026-01-01T10:00:00Z', custom_properties: {
          title: 'Test recording', status: state.capturing ? 'recording' : 'completed',
          file_url: recording + (state.capturing ? 'hls/index.m3u8' : 'file/')
        } }]);
      case recording + 'file/': {
        const token = url.searchParams.get('token');
        const start = Number((req.headers.range || '').match(/bytes=(\d+)/)?.[1] || 0);
        if (start === 0) state.sources.push(token);
        if (state.reject.includes(token)) {
          state.denied.push(token);
          res.writeHead(403);
          res.end();
          return;
        }
        res.writeHead(206, { 'Cache-Control': 'no-store', 'Content-Type': 'video/webm',
          'Accept-Ranges': 'bytes', 'Content-Range': 'bytes ' + start + '-' + (clip.length - 1) + '/' + clip.length,
          'Content-Length': clip.length - start });
        // Leave the initial read open. Skipping 30 seconds must trigger a new range request.
        if (start === 0 && token === 'a0' && state.sources.length === 1) res.write(clip.subarray(0, 480000));
        else res.end(clip.subarray(start));
        return;
      }
    }
    if (mime[url.pathname]) return send(mime[url.pathname], fs.readFileSync(root + url.pathname));
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await page.close();
    server.closeAllConnections();
    server.close();
  });
  page.setDefaultTimeout(7000);
  await page.clock.install();
  await page.goto('http://127.0.0.1:' + server.address().port + '/index.html');
  await page.click('#dvr-tab');
  await page.click('[data-recording="23"]');
  await page.waitForFunction(() => video.currentTime > 0.1);
  await page.keyboard.press('Enter');
  await page.evaluate(() => { video.currentTime = 3; });
  await page.waitForFunction(() => video.paused && !video.seeking && video.currentTime === 3);
  return { page, state };
}

async function longPause(page, state) {
  const refreshed = page.waitForResponse(r => r.headers()['x-access'] === 'Bearer a1');
  await page.clock.fastForward(26 * 60000);
  await refreshed;
  await page.clock.fastForward(13 * 60000);
  state.reject.push('a0');
  assert.deepEqual(state.sources, ['a0']);
  assert.ok(await page.evaluate(() => video.paused && video.currentTime === 3));
}

async function checkPlayback(page, seconds, paused, source = '/file/?token=a1') {
  await page.waitForFunction(({ seconds, paused, source }) =>
    !player.hidden && video.src.endsWith(source) && !video.seeking && video.readyState >= 2 &&
    video.paused === paused && (paused ? video.currentTime === seconds : video.currentTime > seconds),
  { seconds, paused, source });
  assert.ok(await page.evaluate(() => video.currentTime) < seconds + 1);
  assert.equal(await page.textContent('#message'), '');
}

test('short pause keeps the native player and URL', async t => {
  const { page, state } = await openRecording(t);
  await page.keyboard.press('Enter');
  await checkPlayback(page, 3, false, '/file/?token=a0');
  assert.deepEqual(state.sources, ['a0']);
  assert.equal(state.refreshes, 0);
});

test('resume after a background refresh restores the absolute position', async t => {
  const { page, state } = await openRecording(t);
  await longPause(page, state);
  await page.keyboard.press('Enter');
  await checkPlayback(page, 3, false);
  assert.deepEqual(state.denied, []);
  assert.equal(state.refreshes, 1);
});

test('a seek while paused refreshes the URL and stays paused', async t => {
  const { page, state } = await openRecording(t);
  await longPause(page, state);
  await page.keyboard.press('ArrowRight');
  await checkPlayback(page, 33, true);
  await page.keyboard.press('Enter');
  await checkPlayback(page, 33, false);
  assert.deepEqual(state.denied, []);
});

test('resume and immediately skip forward while renewal is pending', { timeout: 15000 }, async t => {
  const { page, state } = await openRecording(t);
  state.holdRefresh = true;
  await page.clock.setFixedTime(new Date(Date.now() + 40 * 60000));
  await page.keyboard.press('Enter');
  const release = await state.pendingRefresh;
  await page.keyboard.press('ArrowRight');
  release();
  await checkPlayback(page, 33, false);
  assert.equal(state.refreshes, 1);
});

for (const paused of [true, false]) {
  test('unexpected 403 during a seek restores the target while ' + (paused ? 'paused' : 'playing'), async t => {
    const { page, state } = await openRecording(t);
    state.reject.push('a0');
    if (!paused) await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowRight');
    await checkPlayback(page, 33, paused);
    assert.ok(state.denied.includes('a0'));
    assert.equal(state.refreshes, 1);
  });
}

test('a later expiry can be recovered in the same recording', async t => {
  const { page, state } = await openRecording(t);
  await longPause(page, state);
  await page.keyboard.press('ArrowRight');
  await checkPlayback(page, 33, true);
  const refreshed = page.waitForResponse(r => r.headers()['x-access'] === 'Bearer a2');
  await page.clock.fastForward(32 * 60000);
  await refreshed;
  await page.keyboard.press('Enter');
  await checkPlayback(page, 33, false, '/file/?token=a2');
  assert.equal(state.refreshes, 2);
});

test('when capture ends before expiry, continue on the completed file', async t => {
  const { page, state } = await openRecording(t, true);
  assert.ok(await page.evaluate(() => video.src.includes('/hls/')));
  state.capturing = false;
  const poll = page.waitForResponse('**/channels/recordings/');
  await page.clock.fastForward(6000);
  await (await poll).finished();
  await page.keyboard.press('Enter');
  await checkPlayback(page, 3, false, '/file/?token=a0');
  assert.equal(state.refreshes, 0);
});

test('a second refusal stops recovery instead of looping', async t => {
  const { page, state } = await openRecording(t);
  state.reject.push('a0', 'a1');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => player.hidden);
  assert.match(await page.textContent('#message'), /felvétel/i);
  assert.ok(state.denied.includes('a1'));
  assert.equal(state.refreshes, 1);
});

test('Back cancels a renewal in progress', { timeout: 15000 }, async t => {
  const { page, state } = await openRecording(t);
  state.holdRefresh = true;
  state.reject.push('a0');
  await page.keyboard.press('ArrowRight');
  const release = await state.pendingRefresh;
  await page.keyboard.press('Escape');
  const response = page.waitForResponse('**/token/refresh/');
  release();
  await (await response).finished();
  await page.clock.fastForward(6000);
  assert.ok(await page.evaluate(() => player.hidden && !video.hasAttribute('src')));
  assert.deepEqual(state.sources, ['a0']);
});
