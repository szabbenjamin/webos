'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { handler, playlist, xmltv, service } = require('../../tools/dispatcharr-tv/proxy/proxy.cjs');

const key = 'f'.repeat(64);
const origin = 'http://192.0.2.1:19218';
const channels = [{ number: 1, id: 'sweet-11', sweet: 11, name: 'A & B\nHD' }];
const entries = [{ tvg_id: 'sweet-11', title: 'R&B <1>', description: 'A\0B',
  start_time: '2026-01-01T22:30:00.000Z', end_time: '2026-01-02T00:05:00.000Z' }];

async function proxy(t, peer = '127.0.0.1', request = async () => new Response('', { status: 503 })) {
  const calls = [];
  const client = {
    catalogue: async () => { calls.push('guide'); return { channels, entries }; },
    open: async id => { calls.push(id); return { url: 'https://stream.test/' + calls.length }; }
  };
  const get = await serve(t, handler(client, { key, origin, peer, request }), peer);
  return { get, calls, client };
}

async function serve(t, handle, peer = '127.0.0.1') {
  const server = http.createServer(handle);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return function get(path, secret = key) {
    return fetch('http://127.0.0.1:' + server.address().port + '/' + secret + '/' + path,
      { redirect: 'manual', headers: { 'X-Forwarded-For': peer } });
  };
}

test('stable channel ids, provider order and UTC XMLTV times with escaped metadata', () => {
  const list = playlist(channels, origin);
  assert.match(list, /tvg-id="sweet-11" tvg-chno="1001" group-title="SWEET.TV",A & B HD/);
  assert.ok(list.includes(origin + '/live/11.m3u8'));
  const guide = xmltv({ channels, entries });
  assert.match(guide, /channel="sweet-11" start="20260101223000 \+0000" stop="20260102000500 \+0000"/);
  assert.ok(guide.includes('R&amp;B &lt;1&gt;'));
  assert.ok(guide.includes('>AB</desc>'));
});

test('both the network peer and the key are required before contacting the provider', async t => {
  const wrongPeer = await proxy(t, '192.0.2.2');
  assert.equal((await wrongPeer.get('playlist.m3u')).status, 404);
  assert.deepEqual(wrongPeer.calls, []);
  const { get, calls } = await proxy(t);
  assert.equal((await get('playlist.m3u', 'a'.repeat(64))).status, 404);
  assert.equal((await get('epg.xml?url=unsafe')).status, 404);
  assert.deepEqual(calls, []);
});

test('cache only the schedule and resolve fresh HLS addresses on each tune', async t => {
  const { get, calls, client } = await proxy(t);
  const items = await Promise.all([get('playlist.m3u'), get('epg.xml')]);
  assert.ok((await items[0].text()).includes(origin + '/' + key + '/live/11.m3u8'));
  assert.ok((await items[1].text()).includes('sweet-11'));
  assert.equal((await get('live/12.m3u8')).status, 404);
  for (const n of [2, 3]) {
    const r = await get('live/11.m3u8');
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('Location'), 'https://stream.test/' + n);
    assert.equal(r.headers.get('Cache-Control'), 'no-store');
  }
  assert.deepEqual(calls, ['guide', 11, 11]);
  client.open = async () => ({ dash: true, url: 'https://stream.test/protected' });
  assert.equal((await get('live/11.m3u8')).status, 415);
});

function pairedStore() {
  const saved = new Map();
  const store = {
    getItem: name => saved.get(name) || null,
    setItem: (name, value) => saved.set(name, value),
    removeItem: name => saved.delete(name)
  };
  const pair = (access, until) => store.setItem('sweetTV.session', JSON.stringify({
    access, refresh: 'original', device: { uuid: 'proxy' }, until
  }));
  pair('first', Date.now() - 1);
  return { store, pair };
}

test('an idle proxy renews when due, retries network failures and picks up a new pairing', async t => {
  const { store, pair } = pairedStore();
  const calls = [];
  const send = async (path, data, access) => {
    calls.push(path);
    if (path === 'AuthenticationService/Token') {
      assert.equal(data.refresh_token, 'original');
      if (calls.length === 1) throw Error('offline');
      return { access_token: 'second', refresh_token: 'rotated', expires_in: 3600 };
    }
    assert.equal(path, 'TvService/GetChannels');
    return { status: 'OK', list: [{ id: 11, name: access === 'second' ? 'RTL' : 'TV2' }] };
  };
  const proxy = service(store, { key, origin, peer: '127.0.0.1' }, send);
  await assert.rejects(proxy.renew(), /offline/);
  await proxy.renew();
  assert.equal(JSON.parse(store.getItem('sweetTV.session')).refresh, 'rotated');
  const count = calls.length;
  await proxy.renew();
  assert.equal(calls.length, count);
  const get = await serve(t, proxy.handle);
  const list = () => get('playlist.m3u');
  assert.match(await (await list()).text(), /,RTL\n/);
  store.removeItem('sweetTV.session');
  assert.equal((await list()).status, 502);
  pair('third', Date.now() + 600000);
  assert.match(await (await list()).text(), /,TV2\n/);
});

test('successive idle renewals use the rotated credentials on the next live tune', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { store } = pairedStore();
  const refreshes = [], guides = [], streams = [];
  const proxy = service(store, {
    key, origin, peer: '127.0.0.1', request: async () => new Response('', { status: 503 })
  }, async (path, data, access) => {
    if (path === 'AuthenticationService/Token') {
      refreshes.push(data.refresh_token);
      return { access_token: 'access-' + refreshes.length, refresh_token: 'refresh-' + refreshes.length, expires_in: 10800 };
    }
    if (path === 'TvService/GetChannels') {
      guides.push(access);
      return { status: 'OK', list: [{ id: 11, name: 'TV2 HD' }] };
    }
    assert.equal(path, 'TvService/OpenStream');
    streams.push(access);
    return { result: 'OK', scheme: 'HTTP_HLS', http_stream: { host: { address: 'stream.test' }, url: '/live' } };
  });
  await proxy.renew();
  // The three-hour session renews after 162 minutes.
  t.mock.timers.tick(161 * 60000);
  await proxy.renew();
  assert.deepEqual(refreshes, ['original']);
  t.mock.timers.tick(60000);
  await proxy.renew();
  assert.deepEqual(refreshes, ['original', 'refresh-1']);
  assert.deepEqual(guides, ['access-1', 'access-2']);
  assert.deepEqual(streams, []);
  const get = await serve(t, proxy.handle);
  assert.equal((await get('live/11.m3u8')).status, 302);
  assert.deepEqual(streams, ['access-2']);
});

test('a concurrent tune and idle renewal use one refresh and open just the requested stream', async t => {
  const { store } = pairedStore();
  const started = Promise.withResolvers();
  const token = Promise.withResolvers();
  let refreshes = 0, opens = 0;
  const proxy = service(store, {
    key, origin, peer: '127.0.0.1', request: async () => new Response('', { status: 503 })
  }, async (path, data, access) => {
    if (path === 'AuthenticationService/Token') {
      refreshes++;
      started.resolve();
      return token.promise;
    }
    assert.equal(access, 'second');
    if (path === 'TvService/GetChannels') return { status: 'OK', list: [{ id: 11, name: 'RTL' }] };
    assert.equal(path, 'TvService/OpenStream');
    assert.equal(data.channel_id, 11);
    opens++;
    return { result: 'OK', scheme: 'HTTP_HLS', http_stream: { host: { address: 'stream.test' }, url: '/live' } };
  });
  const get = await serve(t, proxy.handle);
  const tune = get('live/11.m3u8');
  await Promise.race([started.promise, tune.then(() => assert.fail('tune skipped refresh'))]);
  const renew = proxy.renew();
  token.resolve({ access_token: 'second', refresh_token: 'rotated', expires_in: 3600 });
  await renew;
  assert.equal((await tune).status, 302);
  assert.equal(refreshes, 1);
  assert.equal(opens, 1);
});

test('one rejected early renewal does not log out a working proxy and the next renewal can recover', async t => {
  const { store } = pairedStore();
  const calls = [];
  let accept = false;
  const proxy = service(store, { key, origin, peer: '127.0.0.1' }, async (path, data, access) => {
    calls.push(path);
    if (path === 'AuthenticationService/Token') {
      assert.equal(data.refresh_token, 'original');
      return accept ? { access_token: 'second', refresh_token: 'rotated' } : { status: 'NoAuth' };
    }
    assert.equal(path, 'TvService/GetChannels');
    assert.equal(access, accept ? 'second' : 'first');
    return { status: 'OK', list: [{ id: 11, name: 'RTL' }] };
  });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await proxy.renew();
  assert.equal(JSON.parse(store.getItem('sweetTV.session')).refresh, 'original');
  accept = true;
  t.mock.timers.tick(60001);
  await proxy.renew();
  assert.equal(JSON.parse(store.getItem('sweetTV.session')).refresh, 'rotated');
  assert.deepEqual(calls, ['AuthenticationService/Token', 'TvService/GetChannels',
    'AuthenticationService/Token', 'TvService/GetChannels']);
});

test('an incomplete renewal reply keeps the pairing even if the old access is rejected', async () => {
  const { store } = pairedStore();
  const proxy = service(store, { key, origin, peer: '127.0.0.1' }, async path =>
    path === 'TvService/GetChannels' ? { code: 16 } : { code: 13 });
  await assert.rejects(proxy.renew());
  assert.equal(JSON.parse(store.getItem('sweetTV.session')).refresh, 'original');
});

test('a rejected API call bypasses the early renewal backoff and retries with the new token', async () => {
  const { store } = pairedStore();
  const tokens = [];
  let renewals = 0;
  const proxy = service(store, { key, origin, peer: '127.0.0.1' }, async (path, data, access) => {
    if (path === 'AuthenticationService/Token') {
      return ++renewals === 1 ? { status: 'NoAuth' } : { access_token: 'second', refresh_token: 'new' };
    }
    assert.equal(path, 'TvService/GetChannels');
    tokens.push(access);
    return access === 'first' ? { result: 'NoAuth' } : { status: 'OK', list: [] };
  });
  await proxy.renew();
  assert.deepEqual(tokens, ['first', 'second']);
  assert.equal(renewals, 2);
  assert.equal(JSON.parse(store.getItem('sweetTV.session')).refresh, 'new');
});

test('confirmed rejection of both credentials allows pairing again without a remote logout', async () => {
  const { store } = pairedStore();
  const calls = [];
  const proxy = service(store, { key, origin, peer: '127.0.0.1' }, async path => {
    calls.push(path);
    return { status: 'NoAuth' };
  });
  await assert.rejects(proxy.renew());
  assert.equal(store.getItem('sweetTV.session'), null);
  assert.deepEqual(calls, ['AuthenticationService/Token', 'TvService/GetChannels', 'AuthenticationService/Token']);
});

const high = '#EXT-X-STREAM-INF:BANDWIDTH=6000000,CODECS="avc1,mp4a",RESOLUTION=1920x1080';
const low = '#EXT-X-STREAM-INF:BANDWIDTH=6200000,RESOLUTION=1280x720';

test('Dispatcharr gets one HD variant and the matching Hungarian audio with absolute signed URLs', async t => {
  const master = ['#EXTM3U', '#EXT-X-VERSION:3',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="other",LANGUAGE="hu",URI="wrong.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",LANGUAGE="df",DEFAULT=YES,URI="/default"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",LANGUAGE="hu",DEFAULT=NO,URI="sound?sig=a%2Bb"',
    low, 'low.m3u8', high + ',AUDIO="main"', '/video?sig=b%2Bc'].join('\r\n');
  const { get } = await proxy(t, undefined, async (url, opts) => {
    assert.equal(url, 'https://stream.test/2');
    assert.equal(opts.headers, undefined);
    assert.equal(opts.redirect, 'error');
    return new Response(master);
  });
  const r = await get('live/11.m3u8');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('content-type'), 'application/vnd.apple.mpegurl');
  assert.equal(await r.text(), ['#EXTM3U', '#EXT-X-VERSION:3',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",LANGUAGE="hu",DEFAULT=YES,URI="https://stream.test/sound?sig=a%2Bb"',
    high + ',AUDIO="main"', 'https://stream.test/video?sig=b%2Bc', ''].join('\n'));
});

test('muxed audio stays in-band and non-Hungarian groups retain their default track', async t => {
  let master = ['#EXTM3U', low, 'low', high, 'high'].join('\n');
  const { get } = await proxy(t, undefined, async () => new Response(master));
  assert.equal(await (await get('live/11.m3u8')).text(), ['#EXTM3U', high, 'https://stream.test/high', ''].join('\n'));
  master = ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="first"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",DEFAULT=YES,URI="second"', high + ',AUDIO="a"', 'high'].join('\n');
  const body = await (await get('live/11.m3u8')).text();
  assert.match(body, /URI="https:\/\/stream.test\/second"/);
  assert.doesNotMatch(body, /first/);
});

test('slow, unsupported or incomplete manifests keep the original provider path', async t => {
  let master;
  const { get } = await proxy(t, undefined, async () => {
    if (!master) throw Error('timeout');
    return new Response(master);
  });
  for (const [i, body] of [null, '#EXTINF:4,\nseg.ts', high + ',AUDIO="missing"\nvideo',
    '#EXT-X-SESSION-KEY:METHOD=AES-128\n' + high + '\nvideo',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="http://bad.test/sound"\n' + high + ',AUDIO="a"\nvideo'
  ].entries()) {
    master = body && '#EXTM3U\n' + body;
    const r = await get('live/11.m3u8');
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), 'https://stream.test/' + (i + 2));
  }
});
