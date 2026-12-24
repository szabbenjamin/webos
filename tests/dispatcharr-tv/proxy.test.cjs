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

async function proxy(t, peer = '127.0.0.1') {
  const calls = [];
  const client = {
    catalogue: async () => { calls.push('guide'); return { channels, entries }; },
    open: async id => { calls.push(id); return { url: 'https://stream.test/' + calls.length }; }
  };
  const server = http.createServer(handler(client, { key, origin, peer }));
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
