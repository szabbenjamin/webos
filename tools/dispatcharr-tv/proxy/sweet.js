'use strict';

// The only provider login belongs to the server.
function createSweetTV(store, transport) {
  var key = 'sweetTV.session';
  // Match the device-code protocol used by the community Kodi client.
  var protocolVersion = '3.7.1';
  var expired = 'A szerveren meg kell újítani a SWEET.TV-bejelentkezést.';
  var account;
  var refreshing;
  var guide;
  var pairing;
  try { account = JSON.parse(store.getItem(key)); } catch (ignore) {}

  function post(path, data, token) {
    return transport(path, data, token, '1;22;0;2;' + protocolVersion);
  }

  function uuid() {
    var bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    return Array.prototype.map.call(bytes, function (n, i) {
      return ([4, 6, 8, 10].indexOf(i) < 0 ? '' : '-') + ('0' + n.toString(16)).slice(-2);
    }).join('');
  }

  function profile() {
    // Keep an installation ID across retries. The API also expects a MAC-shaped
    // device ID. Use a locally administered address, never the TV's network MAC.
    var id = store.getItem('sweetTV.device') || uuid();
    store.setItem('sweetTV.device', id);
    return { type: 'DT_AndroidTV', uuid: id, vendor: 'unknown',
      mac: '02:' + id.slice(-10).match(/../g).join(':'), sub_type: 'DST_Unknown',
      guid: '', system: '', advertisingId: id,
      system_info: { network_connection_type: 'NCT_Unknown', os_version: '23', total_memory: 2, hardware: '' },
      firmware: { versionCode: 1301, versionString: protocolVersion, modules: [] },
      application: { type: 'AT_SWEET_TV_Player' },
      screen_info: { width: 1920, height: 1080, aspectRatio: 'AR_16_9' },
      supported_drm: { widevineModular: true, widevineClassic: false, playReady: false, fairPlay: false, aes128: false }
    };
  }

  function save(device, result, refresh) {
    if (!result.access_token) throw new Error(expired);
    var next = { device: device, access: result.access_token, refresh: result.refresh_token || refresh,
      until: Date.now() + (Number(result.expires_in) || 3600) * 900 };
    store.setItem(key, JSON.stringify(next));
    account = next;
    return next;
  }

  function cancel() {
    if (pairing) clearTimeout(pairing.timer);
    pairing = null;
  }

  function connect(showCode, done, failed) {
    cancel();
    var attempt = { device: profile(), deadline: Date.now() + 300000, failures: 0 };
    pairing = attempt;
    function fail(error) {
      if (pairing !== attempt) return;
      cancel();
      failed(error);
    }
    function check() {
      if (Date.now() >= attempt.deadline) return fail(new Error('Lejárt a kód. Kérj újat.'));
      post('SigninService/GetStatus', { auth_code: attempt.code }).then(function (data) {
        if (pairing !== attempt) return;
        attempt.failures = 0;
        if (data.result === 'COMPLETED') {
          save(attempt.device, data);
          cancel();
          done();
        } else if (data.result === 'STARTED') attempt.timer = setTimeout(check, 3000);
        else fail(new Error('A párosítás megszakadt. Kérj új kódot.'));
      }).catch(function (error) {
        if (pairing !== attempt) return;
        if (error.transient && ++attempt.failures <= 3) {
          attempt.timer = setTimeout(check, attempt.failures * 3000);
        } else fail(error);
      });
    }
    post('SigninService/Start', { device: attempt.device }).then(function (data) {
      if (pairing !== attempt) return;
      if (!data.auth_code) throw new Error('Nem sikerült párosítókódot kérni.');
      attempt.code = data.auth_code;
      showCode(attempt.code);
      attempt.timer = setTimeout(check, 3000);
    }).catch(fail);
  }

  function clearSession() {
    cancel();
    store.removeItem(key);
    account = refreshing = guide = null;
  }

  function disconnect() {
    var old = account;
    clearSession();
    if (old && old.refresh) post('SigninService/Logout', { refresh_token: old.refresh }).catch(function () {});
  }

  function noAuth(data) {
    return data.status === 'NoAuth' || data.result === 'NoAuth' || data.code === 16;
  }

  function session(force) {
    if (!account) return Promise.reject(new Error(expired));
    if (refreshing) return refreshing;
    var old = account;
    if (!force && Date.now() < old.until) return Promise.resolve(old);
    var request = post('AuthenticationService/Token', { device: old.device, refresh_token: old.refresh })
      .then(function (data) {
        if (old !== account) throw new Error(expired);
        if (!data.access_token) {
          // Renewal runs at 90% of the lifetime. Let the next API call
          // check the existing access token. A rejection there forces
          // another refresh immediately, bypassing this short backoff.
          if (!force) {
            old.until = Date.now() + 30000;
            return old;
          }
          if (!noAuth(data)) throw new Error('Nem sikerült megújítani a SWEET.TV-bejelentkezést.');
          // Only an explicit sign-out should revoke the device remotely.
          clearSession();
          throw new Error(expired);
        }
        return save(old.device, data, old.refresh);
      });
    refreshing = request;
    function clear() { if (refreshing === request) refreshing = null; }
    request.then(clear, clear);
    return request;
  }

  function tv(path, body) {
    function send(auth, retry) {
      return post('TvService/' + path, body, auth.access).then(function (data) {
        if (!account || account.device !== auth.device) throw new Error(expired);
        if (!noAuth(data)) return data;
        if (!retry) throw new Error(expired);
        return session(account === auth).then(function (renewed) { return send(renewed, false); });
      });
    }
    return session().then(function (auth) { return send(auth, true); });
  }

  function getChannels(channelId, future) {
    var request = {
      epg_current_time: Math.floor(Date.now() / 1000),
      need_list: true, need_epg: true, need_categories: false, need_offsets: false,
      need_icons: false, need_big_icons: false, need_hash: false
    };
    if (channelId) request.channels = [channelId];
    else {
      request.epg_limit_prev = 1;
      request.epg_limit_next = future || 3;
    }
    return tv('GetChannels', request).then(function (data) {
      if (data.status !== 'OK' || !Array.isArray(data.list)) throw new Error('Nem érhető el a SWEET.TV csatornalistája.');
      var channels = [];
      var entries = [];
      var seen = Object.create(null);
      data.list.forEach(function (item) {
        var id = 'sweet-' + item.id;
        if (seen[id] || item.available === false || !/^[1-9]\d*$/.test(item.id)) return;
        seen[id] = true;
        if (channelId && Number(item.id) !== channelId) return;
        var days = item.catchup ? Number(item.catchup_duration) || 0 : 0;
        channels.push({ id: id, uuid: id, sweet: Number(item.id), name: item.name || id,
          number: channels.length + 1, replayDays: days, noForward: !!item.fast_forward_disabled });
        (item.epg || []).forEach(function (ep) {
          if (!ep.time_start || !ep.time_stop) return;
          entries.push({ tvg_id: id, id: ep.id || ep.time_start, title: ep.text || ep.title,
            replay: days > 0 && !!ep.id && ep.available === true && ep.time_start * 1000 >= Date.now() - days * 86400000,
            description: ep.description, start_time: new Date(ep.time_start * 1000).toISOString(),
            end_time: new Date(ep.time_stop * 1000).toISOString() });
        });
      });
      return { channels: channels, entries: entries };
    });
  }

  function catalogue(force, future) {
    if (!force && guide && guide.future === future && Date.now() < guide.until) return guide.request;
    var next = { future: future, until: Date.now() + 60000 };
    guide = next;
    next.request = getChannels(null, future).catch(function (error) {
      if (guide === next) guide = null;
      throw error;
    });
    return next.request;
  }

  function schedule(id) {
    return getChannels(id).then(function (data) { return data.entries; });
  }

  function history(id) {
    return schedule(id).then(function (entries) {
      return entries.filter(function (entry) {
        return entry.replay && Date.parse(entry.start_time) <= Date.now();
      }).sort(function (a, b) { return Date.parse(b.start_time) - Date.parse(a.start_time); });
    });
  }

  function open(id, programme) {
    var request = { channel_id: id, multistream: true };
    if (programme) {
      if (!programme.replay || programme.tvg_id !== 'sweet-' + id || Date.parse(programme.start_time) > Date.now()) {
        return Promise.reject(new Error('Ez a műsor nem nézhető vissza.'));
      }
      request.epg_id = Number(programme.id);
    }
    return tv('OpenStream', request).then(function (data) {
      if (data.result !== 'OK') throw new Error('A SWEET.TV nem engedélyezte a csatorna lejátszását.');
      var stream = data.http_stream || {};
      var host = stream.host && stream.host.address;
      if (!host || !/^[a-z0-9.-]+(:\d+)?$/i.test(host) || !/^\//.test(stream.url)) {
        throw new Error('Érvénytelen SWEET.TV-adáscím.');
      }
      if (data.scheme === 'HTTP_HLS' && !data.drm_type) return { url: 'https://' + host + stream.url };
      throw new Error('A szerver csak védelem nélküli HLS-adást tud lejátszani.');
    });
  }

  return { connected: function () { return !!account; }, connect: connect, cancel: cancel,
    disconnect: disconnect, catalogue: catalogue, schedule: schedule, history: history, open: open };
}

// The native webOS 4 player can stay on the first (480p) rendition even
// with a high starting bitrate. Rank only explicit video variants.
function rankedVariants(text, base) {
  var lines = text.split(/\r?\n/);
  var list = [];
  if (lines[0].trim() !== '#EXTM3U') return [];
  lines.forEach(function (line, i) {
    if (line.indexOf('#EXT-X-STREAM-INF:') !== 0 || !lines[i + 1]) return;
    var attrs = line.replace(/"[^"]*"/g, '');
    var size = /[:,]\s*RESOLUTION=(\d+)x(\d+)\s*(?:,|$)/.exec(attrs);
    var rate = /[:,]\s*BANDWIDTH=(\d+)\s*(?:,|$)/.exec(attrs);
    var path = lines[i + 1].trim();
    if (!size || !rate || !path || path[0] === '#') return;
    var width = Number(size[1]), height = Number(size[2]);
    if (!width || !height || !Number(rate[1])) return;
    try {
      var url = new URL(path, base);
      if (url.protocol !== 'https:' || url.username || url.password || url.href === base) return;
      list.push({ url: url.href, info: line, width, height, pixels: width * height, bitrate: Number(rate[1]) });
    } catch (ignore) {}
  });
  list.sort(function (a, b) { return b.pixels - a.pixels || b.bitrate - a.bitrate; });
  return list;
}

module.exports = createSweetTV;
module.exports.rankedVariants = rankedVariants;
