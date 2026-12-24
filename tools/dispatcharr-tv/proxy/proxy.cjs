'use strict';

const fs = require('node:fs');
const http = require('node:http');
const { timingSafeEqual } = require('node:crypto');
const createSweetTV = require('../webos/sweet.js');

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

function handler(client, { origin, key, peer }) {
  if (!/^[a-f0-9]{64}$/.test(key) || !peer || !/^http:\/\/[0-9.]+:\d+$/.test(origin)) {
    throw Error('Set proxy origin, private key and Dispatcharr address');
  }
  // Restrict both the source IP and path. Never trust forwarded headers or the Host header.
  const root = origin + '/' + key;
  let cache;
  function catalogue() {
    if (!cache || Date.now() >= cache.until) {
      const request = client.catalogue(true, 100).then(data => {
        if (!data.channels.length) throw Error('Empty catalogue');
        return data;
      });
      cache = { request, until: Date.now() + 300000 };
      request.catch(() => { if (cache?.request === request) cache = null; });
    }
    return cache.request;
  }
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const deny = code => { res.writeHead(code); res.end(); };
    const parts = /^\/([a-f0-9]{64})\/(playlist\.m3u|epg\.xml|live\/([1-9]\d*)\.m3u8)$/.exec(req.url);
    if (req.socket.remoteAddress !== peer || !parts || !timingSafeEqual(Buffer.from(parts[1]), Buffer.from(key))) return deny(404);
    if (!['GET', 'HEAD'].includes(req.method)) return deny(405);
    try {
      const data = await catalogue();
      if (parts[3]) {
        const channel = data.channels.find(c => String(c.sweet) === parts[3]);
        if (!channel) return deny(404);
        const media = await client.open(channel.sweet);
        if (media.dash || media.license || !media.url.startsWith('https://')) return deny(415);
        res.writeHead(302, { Location: media.url });
        res.end();
      } else {
        const epg = parts[2] === 'epg.xml';
        res.setHeader('Content-Type', epg ? 'application/xml; charset=utf-8' : 'application/x-mpegURL; charset=utf-8');
        res.end(epg ? xmltv(data) : playlist(data.channels, root));
      }
    } catch {
      console.error(client.connected() ? 'SWEET.TV request failed' : 'SWEET.TV pairing required');
      deny(502);
    }
  };
}

if (require.main === module) {
  const store = storage('/state');
  // Pairing is interactive. The server never prints codes, account tokens or stream URLs.
  const client = createSweetTV(store, post);
  if (process.argv[2] === 'pair') {
    if (client.connected()) throw Error('Account already connected');
    client.connect(code => process.stdout.write(code + '\n'), () => console.log('Connected'),
      err => { console.error(err.message); process.exitCode = 1; });
  } else {
    http.createServer(handler(client, {
      origin: process.env.PROXY_ORIGIN, key: process.env.PROXY_KEY, peer: process.env.DISPATCHARR_IP
    })).listen(8080, '0.0.0.0');
  }
}

module.exports = { handler, playlist, xmltv, storage };
