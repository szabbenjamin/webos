'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { service } = require('../../tools/dispatcharr-tv/proxy/proxy.cjs');
const createSweetTV = require('../../tools/dispatcharr-tv/proxy/sweet.js');

const key = 'b'.repeat(64), tvKey = 'a'.repeat(64);
const master = [
  '#EXTM3U',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",LANGUAGE="hu",DEFAULT=YES,URI="/audio/hu.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720,AUDIO="sound"',
  'sd.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,AUDIO="sound"',
  'https://edge.test/video/hd.m3u8?signature=secret'
].join('\n');
const playlist = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\npart.ts?token=private\n';

async function server(t, options = {}) {
  const values = new Map([['sweetTV.session', JSON.stringify({
    access: 'first', refresh: 'private', device: { uuid: 'server' }, until: Date.now() + 600000
  })]]);
  const store = {
    getItem: name => values.get(name) || null,
    setItem: (name, value) => values.set(name, value),
    removeItem: name => values.delete(name)
  };
  const opens = [], reads = [], calls = [];
  const peer = '127.0.0.1';
  async function request(url, settings) {
    reads.push({ url, settings });
    if (url.endsWith('master')) return new Response(options.master || master);
    if (url.includes('.m3u8')) return new Response(options.playlist || playlist);
    if (options.redirect) return Response.redirect('https://outside.test/');
    return new Response('video', { status: 206, headers: { 'Content-Range': 'bytes 0-4/10' } });
  }
  const proxy = service(store, { key, origin: 'http://192.0.2.1:19218', peer, request,
    tvKey, tvPeer: options.tvPeer || peer }, async (path, body, access) => {
    calls.push({ path, access, body });
    if (path === 'AuthenticationService/Token') return { access_token: 'second', refresh_token: 'new' };
    if (path === 'TvService/GetChannels') {
      const now = Math.floor(Date.now() / 1000);
      if (options.renew && access === 'first') return { status: 'NoAuth' };
      return { status: 'OK', list: [
        { id: 8, name: 'RTL', catchup: true, catchup_duration: 7, epg: [
          { id: 1, time_start: now - 60, time_stop: now, available: true },
          { id: 2, time_start: now - 90, time_stop: now, available: false },
          { id: 3, time_start: now + 60, time_stop: now + 120, available: true },
          { id: 4, time_start: now - 8 * 86400, time_stop: now, available: true }
        ] },
        { id: 9, name: 'Denied', available: false }
      ] };
    }
    assert.equal(path, 'TvService/OpenStream');
    opens.push(body);
    return { result: 'OK', scheme: options.scheme || 'HTTP_HLS', drm_type: options.drm,
      http_stream: { host: { address: 'cdn.test' }, url: '/master' } };
  });
  const instance = http.createServer(proxy.handle);
  await new Promise(resolve => instance.listen(0, peer, resolve));
  t.after(() => instance.close());
  const base = 'http://' + peer + ':' + instance.address().port + '/';
  const get = (path, init = {}) => fetch(base + path, { redirect: 'manual', ...init });
  const tv = (path, init) => get('tv/' + tvKey + '/' + path, init);
  return { tv, get, opens, reads, calls, store, renew: proxy.renew };
}

test('the TV and Dispatcharr require independent keys and allowed peers', async t => {
  const { get, tv, calls } = await server(t);
  for (const path of ['tv/' + key + '/catalogue', tvKey + '/playlist.m3u', 'tv/' + tvKey + '/live/8.m3u8',
    'tv/' + tvKey + '/open/8?url=https://outside.test']) assert.equal((await get(path)).status, 404);
  assert.equal((await tv('catalogue', { method: 'POST' })).status, 405);
  const other = await server(t, { tvPeer: '192.0.2.2' });
  assert.equal((await other.tv('catalogue', { headers: { 'X-Forwarded-For': '192.0.2.2' } })).status, 404);
  assert.deepEqual([...calls, ...other.calls], []);
});

test('one server login serves the guide, live tune and matching rewind worker', async t => {
  const { tv, get, calls, opens } = await server(t, { renew: true });
  const catalogue = await (await tv('catalogue')).json();
  assert.deepEqual(catalogue.channels.map(c => c.sweet), [8]);
  assert.equal((await tv('open/9')).status, 404);
  assert.equal((await tv('open/8')).status, 200);
  assert.equal((await get(key + '/live/8.m3u8')).status, 200);
  assert.equal(opens.length, 1);
  assert.equal(calls.filter(c => c.path === 'AuthenticationService/Token').length, 1);
  assert.equal(calls.find(c => c.path === 'TvService/OpenStream').access, 'second');
  await get(key + '/live/8.m3u8');
  assert.equal(opens.length, 2);
});

test('every playlist, audio track, segment and range request stays on the server', async t => {
  const { tv, reads } = await server(t);
  const info = await (await tv('open/8')).json();
  assert.doesNotMatch(JSON.stringify(info), /https?:|private|secret/);
  const read = (part, init) => tv(info.id + '/' + part, init);
  const top = await (await read(info.url)).text();
  assert.doesNotMatch(top, /https?:|private|secret|\.test/);
  assert.deepEqual(info.variants.map(item => item.width), [1920, 1280]);
  const audio = top.match(/URI="(\d+\.m3u8)"/)[1];
  for (const path of [audio, info.variants[0].path]) {
    const list = await (await read(path)).text();
    assert.doesNotMatch(list, /private|\.test/);
    const segment = list.trim().split('\n').at(-1);
    const response = await read(segment, { headers: { Range: 'bytes=0-4', Authorization: 'Bearer from-tv', Cookie: 'untrusted' } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), 'bytes 0-4/10');
    assert.equal(await response.text(), 'video');
    assert.deepEqual(reads.at(-1).settings.headers, { Range: 'bytes=0-4' });
  }
  assert.ok(reads.some(r => r.url === 'https://edge.test/video/part.ts?token=private'));
  assert.ok(reads.every(r => r.settings.redirect === 'error'));
  assert.equal((await read('5989.ts')).status, 404);
});

test('provider replay is authorized by the server schedule and never starts a live buffer', async t => {
  const { tv, get, opens } = await server(t);
  assert.equal((await tv('schedule/8')).status, 200);
  for (const id of [2, 3, 4, 5]) assert.equal((await tv('open/8/' + id)).status, 404);
  assert.equal((await tv('open/8/1')).status, 200);
  assert.deepEqual(opens, [{ channel_id: 8, epg_id: 1, multistream: true }]);
  await get(key + '/live/8.m3u8');
  assert.equal(opens[1].epg_id, undefined);
});

test('external redirects and unsupported HLS references cannot reach the TV', async t => {
  for (const unsafe of ['#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.test/key"',
    '#EXT-X-PART:URI="//cdn.test/x"', '#EXTINF:4,\nhttp://outside.test/segment']) {
    const { tv } = await server(t, { master: '#EXTM3U\n' + unsafe });
    const res = await tv('open/8');
    assert.equal(res.status, 502);
    assert.equal(res.headers.get('location'), null);
  }
  const { tv } = await server(t, { redirect: true });
  const { id, variants } = await (await tv('open/8')).json();
  const part = (await (await tv(id + '/' + variants[0].path)).text()).trim().split('\n').at(-1);
  const res = await tv(id + '/' + part);
  assert.equal(res.status, 502);
  assert.equal(res.headers.get('location'), null);
});

test('DASH and license-bearing streams never issue a TV playback URL', async t => {
  for (const options of [{ scheme: 'HTTP_DASH' }, { drm: 'DRM_WIDEVINE' }]) {
    const { tv, reads } = await server(t, options);
    assert.equal((await tv('open/8')).status, 502);
    assert.deepEqual(reads, []);
  }
});

test('sessions are bounded, expire when idle and stop serving an unpaired account', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { tv, store } = await server(t);
  const start = async () => {
    const info = await (await tv('open/8')).json();
    return info.id + '/' + info.url;
  };
  const first = await start();
  for (let i = 0; i < 5; i++) await start();
  const last = await start();
  assert.equal((await tv(first)).status, 404);
  assert.equal((await tv(last)).status, 200);
  t.mock.timers.tick(7200001);
  assert.equal((await tv(last)).status, 404);
  store.removeItem('sweetTV.session');
  assert.equal((await tv('catalogue')).status, 503);
});

test('server pairing retries a transient status error with the same installation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const values = new Map();
  const store = { getItem: name => values.get(name), setItem: (name, value) => values.set(name, value) };
  const attempts = [];
  const client = createSweetTV(store, async (path, body) => {
    if (path === 'SigninService/Start') return { auth_code: 'code' };
    assert.equal(path, 'SigninService/GetStatus');
    attempts.push(body.auth_code);
    if (attempts.length === 1) throw Object.assign(Error(), { transient: true });
    return { result: 'COMPLETED', access_token: 'first', refresh_token: 'private' };
  });
  const done = Promise.withResolvers();
  client.connect(code => assert.equal(code, 'code'), done.resolve, done.reject);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(3000);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(3000);
  await done.promise;
  assert.deepEqual(attempts, ['code', 'code']);
  assert.equal(JSON.parse(values.get('sweetTV.session')).device.uuid, values.get('sweetTV.device'));
});

test('renewal keeps an active TV playlist valid but a new server login invalidates it', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { tv, store, renew } = await server(t);
  const info = await (await tv('open/8')).json();
  const path = info.id + '/' + info.url;
  t.mock.timers.tick(600001);
  await renew();
  assert.equal((await tv(path)).status, 200);
  store.setItem('sweetTV.session', JSON.stringify({
    access: 'another', refresh: 'different', device: { uuid: 'server' }, until: Date.now() + 600000
  }));
  assert.equal((await tv(path)).status, 404);
});

test('one-minute TV guides stay small after a full Dispatcharr XMLTV import', async t => {
  const { tv, get, calls } = await server(t);
  assert.equal((await get(key + '/epg.xml')).status, 200);
  assert.equal((await tv('catalogue')).status, 200);
  assert.equal((await tv('catalogue')).status, 200);
  assert.deepEqual(calls.map(c => c.body.epg_limit_next), [100, 3]);
});
