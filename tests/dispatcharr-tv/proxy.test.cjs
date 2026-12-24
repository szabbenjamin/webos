'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { handler, playlist, xmltv } = require('../../tools/dispatcharr-tv/proxy/proxy.cjs');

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
  const server = http.createServer(handler(client, { key, origin, peer, request }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  function get(path, secret = key) {
    return fetch('http://127.0.0.1:' + server.address().port + '/' + secret + '/' + path,
      { redirect: 'manual', headers: { 'X-Forwarded-For': peer } });
  }
  return { get, calls, client };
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
