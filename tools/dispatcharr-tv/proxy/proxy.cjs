'use strict';

const fs = require('node:fs');
const http = require('node:http');
const { timingSafeEqual } = require('node:crypto');
const createSweetTV = require('./sweet.js');
const relay = require('./relay.cjs');

const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
const stamp = date => date.slice(0, 19).replace(/[-T:]/g, '') + ' +0000';

function playlist(channels, root) {
  const lines = ['#EXTM3U'];
  for (const c of channels) {
    const name = c.name.replace(/[\r\n"]/g, ' ');
    lines.push('#EXTINF:-1 tvg-id="' + c.id + '" tvg-chno="' + (1000 + c.number) +
      '" group-title="SWEET.TV",' + name, root + '/live/' + c.sweet + '.m3u8');
  }
  return lines.join('\n') + '\n';
}

function xmltv({ channels, entries }) {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<tv>'];
  for (const c of channels) {
    lines.push('<channel id="' + c.id + '"><display-name>' + xml(c.name) + '</display-name></channel>');
  }
  for (const p of entries) {
    lines.push('<programme channel="' + p.tvg_id + '" start="' + stamp(p.start_time) +
      '" stop="' + stamp(p.end_time) + '"><title lang="hu">' + xml(p.title || 'Műsor') + '</title>' +
      (p.description ? '<desc lang="hu">' + xml(p.description) + '</desc>' : '') + '</programme>');
  }
  return lines.concat('</tv>').join('\n');
}

function storage(dir) {
  function file(key) {
    if (!['sweetTV.session', 'sweetTV.device'].includes(key)) throw Error('Unknown key');
    return dir + '/' + key;
  }
  return {
    getItem(key) {
      try { return fs.readFileSync(file(key), 'utf8'); }
      catch (err) { if (err.code === 'ENOENT') return null; throw err; }
    },
    setItem(key, value) {
      const dest = file(key);
      fs.writeFileSync(dest + '.tmp', value, { mode: 0o600 });
      fs.renameSync(dest + '.tmp', dest);
    },
    removeItem(key) { fs.rmSync(file(key), { force: true }); }
  };
}

async function post(path, body, token, device) {
  const headers = { 'Content-Type': 'application/json', 'Accept-Language': 'hu', 'X-Device': device };
  if (token) headers.Authorization = 'Bearer ' + token;
  const reply = await fetch('https://api.sweet.tv/' + path + '.json', {
    method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20000), redirect: 'error'
  });
  if (reply.status === 401) return { status: 'NoAuth' };
  if (!reply.ok) {
    const error = Error('SWEET.TV HTTP ' + reply.status);
    error.transient = reply.status >= 500;
    throw error;
  }
  return reply.json();
}

// FFmpeg probes every rendition of a master before writing its first TS
// packet. Keep the highest ranked video and its matching audio group. Pass
// unfamiliar playlists through unchanged via the original signed URL.
function bufferPlaylist(text, base) {
  const lines = text.split(/\r?\n/);
  if (lines.some(l => l.startsWith('#EXT') &&
      !/^#(?:EXTM3U$|EXT-X-(?:VERSION:\d+$|INDEPENDENT-SEGMENTS$|MEDIA:TYPE=AUDIO,|STREAM-INF:))/.test(l))) return;
  const [best] = createSweetTV.rankedVariants(text, base);
  if (!best || /,(?:VIDEO|SUBTITLES|CLOSED-CAPTIONS)=/.test(best.info)) return;
  const keep = lines.filter(l => /^#(?:EXTM3U$|EXT-X-(?:VERSION:|INDEPENDENT-SEGMENTS))/.test(l));
  const group = /,AUDIO="([^"]+)"/.exec(best.info);
  if (group) {
    const audio = lines.filter(l => l.startsWith('#EXT-X-MEDIA:') && /,GROUP-ID="([^"]+)"/.exec(l)?.[1] === group[1]);
    let track = audio.find(l => /,LANGUAGE="(?:hu|hun)(?:-[^"]+)?"/i.test(l)) ||
      audio.find(l => /,DEFAULT=YES(?:,|$)/.test(l)) || audio[0];
    if (!track) return;
    const uri = /,URI="([^"]+)"/.exec(track);
    if (uri) {
      const url = new URL(uri[1], base);
      if (url.protocol !== 'https:' || url.username || url.password || url.href === base) return;
      track = track.replace(uri[0], () => ',URI="' + url.href + '"');
    }
    keep.push(track.replace(',DEFAULT=NO', ',DEFAULT=YES').replace(',AUTOSELECT=NO', ',AUTOSELECT=YES'));
  } else if (lines.some(l => l.startsWith('#EXT-X-MEDIA:'))) return;
  return keep.concat(best.info, best.url, '').join('\n');
}

async function loadPlaylist(url, request) {
  try {
    // Send no credentials or provider API headers to the CDN.
    const response = await request(url, { signal: AbortSignal.timeout(1500), redirect: 'error' });
    if (response.ok) return bufferPlaylist(await response.text(), url);
  } catch {
    // The master can still be accessible from the Dispatcharr host.
  }
}

function handler(source, options) {
  const { origin, key, peer, request = fetch, tvKey, tvPeer } = options;
  if (!/^[a-f0-9]{64}$/.test(key) || !peer || !/^http:\/\/[0-9.]+:\d+$/.test(origin)) {
    throw Error('Set proxy origin, private key and Dispatcharr address');
  }
  // Restrict both the source IP and path. Never trust forwarded headers or the Host header.
  const root = origin + '/' + key;
  const current = typeof source === 'function' ? source : () => source;
  // The TV starts first. Its Dispatcharr rewind worker can reuse this
  // same live open once without asking the provider for a second stream.
  let live;
  if (tvKey && tvKey === key) throw Error('Use separate TV and Dispatcharr keys');
  const tv = (tvKey || tvPeer) && relay(options, current, (client, id, media) => {
    live = { client, id, media, until: Date.now() + 30000 };
  });
  let cache;
  function catalogue(client) {
    if (!cache || cache.client !== client || Date.now() >= cache.until) {
      const request = client.catalogue(true, 100).then(data => {
        if (!data.channels.length) throw Error('Empty catalogue');
        return data;
      });
      cache = { client, request, until: Date.now() + 300000 };
      request.catch(() => { if (cache?.request === request) cache = null; });
    }
    return cache.request;
  }
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const deny = code => { res.writeHead(code); res.end(); };
    if (tv && req.url.startsWith('/tv/')) return tv(req, res);
    const parts = /^\/([a-f0-9]{64})\/(playlist\.m3u|epg\.xml|live\/([1-9]\d*)\.m3u8)$/.exec(req.url);
    if (req.socket.remoteAddress !== peer || !parts || !timingSafeEqual(Buffer.from(parts[1]), Buffer.from(key))) return deny(404);
    if (!['GET', 'HEAD'].includes(req.method)) return deny(405);
    let client;
    try {
      client = current();
      const data = await catalogue(client);
      if (parts[3]) {
        const channel = data.channels.find(c => String(c.sweet) === parts[3]);
        if (!channel) return deny(404);
        let media;
        if (live && live.client === client && live.id === channel.sweet && Date.now() < live.until) {
          media = live.media;
          live = null;
        } else media = await client.open(channel.sweet);
        if (media.dash || media.license || !media.url.startsWith('https://')) return deny(415);
        const master = await loadPlaylist(media.url, request);
        if (master) {
          res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
          return res.end(master);
        }
        res.writeHead(302, { Location: media.url });
        res.end();
      } else {
        const epg = parts[2] === 'epg.xml';
        res.setHeader('Content-Type', epg ? 'application/xml; charset=utf-8' : 'application/x-mpegURL; charset=utf-8');
        res.end(epg ? xmltv(data) : playlist(data.channels, root));
      }
    } catch {
      console.error(client && !client.connected() ? 'SWEET.TV pairing required' : 'SWEET.TV request failed');
      deny(502);
    }
  };
}

// Pairing writes the session from a separate process. Keep a single client
// for concurrent refreshes, but never serve a previous login's cached guide.
function service(store, options, send = post) {
  let saved, client;
  function currentClient() {
    const current = store.getItem('sweetTV.session');
    if (!client || current !== saved) {
      saved = current;
      // A token rotation belongs to the same login. Preserve its playing
      // sessions, but invalidate them when pairing replaces the file.
      client = createSweetTV({
        ...store,
        setItem(name, value) {
          store.setItem(name, value);
          if (name === 'sweetTV.session') saved = value;
        }
      }, send);
    }
    return client;
  }
  return {
    handle: handler(currentClient, options),
    async renew() {
      if (!currentClient().connected() || Date.now() < JSON.parse(saved).until) return;
      // The client schedules renewal at 90% of the token lifetime. Exercise
      // its normal refresh path while idle, without opening a stream.
      await client.catalogue(true, 1);
    }
  };
}

if (require.main === module) {
  const store = storage('/state');
  // Pairing is interactive. The server never prints codes, account tokens or stream URLs.
  if (process.argv[2] === 'pair') {
    const client = createSweetTV(store, post);
    if (client.connected()) throw Error('Account already connected');
    client.connect(code => process.stdout.write(code + '\n'), () => console.log('Connected'),
      err => { console.error(err.message); process.exitCode = 1; });
  } else {
    const proxy = service(store, {
      origin: process.env.PROXY_ORIGIN, key: process.env.PROXY_KEY, peer: process.env.DISPATCHARR_IP,
      tvKey: process.env.TV_KEY, tvPeer: process.env.TV_IP
    });
    const renew = () => proxy.renew().catch(() => console.error('SWEET.TV session renewal failed'));
    renew();
    setInterval(renew, 60000).unref();
    http.createServer(proxy.handle).listen(8080, '0.0.0.0');
  }
}

module.exports = { handler, playlist, xmltv, storage, bufferPlaylist, service };
