'use strict';

const { randomBytes, timingSafeEqual } = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { rankedVariants } = require('./sweet.js');

// The TV can only fetch resources discovered by the server in a provider
// manifest. No user-supplied upstream URLs, cookies, headers or redirects.
function stream(request, master) {
  const id = randomBytes(16).toString('hex');
  const links = new Map(), paths = new Map();
  let next = 0;
  function link(url, playlist) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.username || target.password) throw Error('Invalid HLS URL');
    const key = (playlist ? 'list:' : 'media:') + target.href;
    if (paths.has(key)) return paths.get(key);
    const path = ++next + (playlist ? '.m3u8' : '.ts');
    links.set(path, { url: target.href, playlist, key });
    paths.set(key, path);
    // Keep playlist identifiers stable on long-running live channels.
    if (links.size > 16384) {
      for (const [name, old] of links) {
        if (!old.playlist) {
          paths.delete(old.key);
          links.delete(name);
          break;
        }
      }
      if (links.size > 16384) throw Error('Too many HLS playlists');
    }
    return path;
  }

  function rewrite(text, base) {
    const lines = text.split(/\r?\n/);
    if (lines[0].trim() !== '#EXTM3U') throw Error('Expected HLS');
    let variant = false;
    return lines.map(line => {
      line = line.trim();
      if (!line) return '';
      if (!line.startsWith('#')) {
        const path = link(new URL(line, base), variant);
        variant = false;
        return path;
      }
      if (/^#EXT-X-STREAM-INF:/.test(line)) variant = true;
      if (/^#EXT-X-(?:IMAGE-STREAM-INF|I-FRAME-STREAM-INF|SESSION-DATA):/.test(line)) return '';
      if (/^#EXT-X-(?:KEY|SESSION-KEY|CONTENT-STEERING|DEFINE):/.test(line)) throw Error('Unsupported HLS');
      const list = line.startsWith('#EXT-X-MEDIA:');
      if (list || line.startsWith('#EXT-X-MAP:')) {
        line = line.replace(/\bURI="([^"]+)"/g, (_, value) => 'URI="' + link(new URL(value, base), list) + '"');
      }
      // Reject unfamiliar URI-bearing extensions instead of passing them
      // to the native player, which would otherwise contact the CDN itself.
      if (/URI\s*=/i.test(line.replace(/\bURI="\d+\.(m3u8|ts)"/g, '')) || /https?:\/\//i.test(line)) {
        throw Error('Unsupported HLS reference');
      }
      return line;
    }).join('\n');
  }

  async function fetchMedia(url, range) {
    const headers = {};
    if (range && /^bytes=\d+-\d*$/.test(range)) headers.Range = range;
    const result = await request(url, { headers, signal: AbortSignal.timeout(15000), redirect: 'error' });
    if (!result.ok || result.redirected) throw Error('Media unavailable');
    return result;
  }

  return {
    id,
    async start() {
      const url = link(master, true);
      const text = await (await fetchMedia(master)).text();
      const manifest = rewrite(text, master);
      if (text.includes('#EXT-X-STREAM-INF:')) links.get(url).manifest = manifest;
      const variants = rankedVariants(text, master).map(item => ({
        path: link(item.url, true), width: item.width, height: item.height
      }));
      return { id, url, variants };
    },
    async send(path, req, res) {
      const part = links.get(path);
      if (!part) return res.writeHead(404).end();
      if (part.playlist) {
        const body = part.manifest || rewrite(await (await fetchMedia(part.url)).text(), part.url);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        return res.end(body);
      }
      const result = await fetchMedia(part.url, req.headers.range);
      const type = result.headers.get('content-type') || 'video/mp2t';
      if (/mpegurl|text\/html/i.test(type)) {
        await result.body.cancel();
        throw Error('Expected media');
      }
      res.statusCode = result.status;
      res.setHeader('Content-Type', type);
      for (const header of ['content-range', 'accept-ranges', 'content-length']) {
        const value = result.headers.get(header);
        if (value && !result.headers.has('content-encoding')) res.setHeader(header, value);
      }
      if (req.method === 'HEAD') {
        await result.body.cancel();
        return res.end();
      }
      await pipeline(Readable.fromWeb(result.body), res);
    }
  };
}

function relay({ tvKey, tvPeer, request = fetch }, currentClient, shareLive) {
  if (!tvPeer || !/^[a-f0-9]{64}$/.test(tvKey)) throw Error('Set the TV address and a dedicated TV key');
  const sessions = new Map();
  let owner;
  return async (req, res) => {
    const deny = code => res.writeHead(code).end();
    const parts = /^\/tv\/([a-f0-9]{64})\/(.+)$/.exec(req.url);
    if (req.socket.remoteAddress !== tvPeer || !parts ||
        !timingSafeEqual(Buffer.from(parts[1]), Buffer.from(tvKey))) return deny(404);
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(405);
    res.setHeader('Access-Control-Allow-Origin', '*');
    const now = Date.now();
    for (const [id, session] of sessions) {
      if (session.last < now - 2 * 3600000) sessions.delete(id);
    }
    try {
      const client = currentClient();
      if (client !== owner) {
        sessions.clear();
        owner = client;
      }
      if (!client.connected()) return deny(503);
      const media = /^([a-f0-9]{32})\/(\d+\.(?:m3u8|ts))$/.exec(parts[2]);
      if (media) {
        const session = sessions.get(media[1]);
        if (!session) return deny(404);
        session.last = now;
        return await session.send(media[2], req, res);
      }
      const json = body => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
      };
      if (parts[2] === 'catalogue') return json(await client.catalogue());
      const route = /^(schedule|open)\/([1-9]\d*)(?:\/([1-9]\d*))?$/.exec(parts[2]);
      if (!route || (route[1] === 'schedule' && route[3])) return deny(404);
      const id = Number(route[2]);
      if (!(await client.catalogue()).channels.some(c => c.sweet === id)) return deny(404);
      if (route[1] === 'schedule') return json(await client.schedule(id));
      let programme;
      if (route[3]) {
        programme = (await client.history(id)).find(p => String(p.id) === route[3]);
        if (!programme) return deny(404);
      }
      const source = await client.open(id, programme);
      if (source.dash || source.license) return deny(415);
      const session = stream(request, source.url);
      const result = await session.start();
      if (client !== currentClient() || !client.connected()) return deny(503);
      if (!programme) shareLive(client, id, source);
      session.last = Date.now();
      if (sessions.size >= 6) sessions.delete(sessions.keys().next().value);
      sessions.set(session.id, session);
      json(result);
    } catch {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else deny(502);
    }
  };
}

module.exports = relay;
