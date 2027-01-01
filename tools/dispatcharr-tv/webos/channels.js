// Only SWEET.TV stations can be tuned. Numeric Dispatcharr IDs are
// aliases for old timers and viewing history, never extra live sources.
function mergeChannels(rows, relay) {
  'use strict';
  var aliases = {
    rtlklub: 'rtl', atvspirit: 'atvextra', 'ewtn/bonumtv': 'ewtn',
    'm2/petofitv': 'm2', dunatv: 'duna', 'dunaworld/m4sport+': 'dunaworld',
    discoverychannel: 'discovery', nationalgeographicwild: 'natgeowild'
  };
  function station(name) {
    // Preserve +, regional/language suffixes, and channel numbers.
    var key = name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+(?:sd|hd|full hd|uhd|4k)$/, '').replace(/\s+/g, '');
    return Object.prototype.hasOwnProperty.call(aliases, key) ? aliases[key] : key;
  }

  var byName = Object.create(null);
  var byId = Object.create(null);
  var byStream = Object.create(null);
  var byNumber = Object.create(null);
  var channels = [];
  var proxies = Object.create(null);
  rows.forEach(function (row) {
    // Mixed rows can silently fail over to another provider on the server.
    if (/^sweet-[1-9]\d*$/.test(row.tvg_id) && row.uuid && Array.isArray(row.streams) && row.streams.length === 1) {
      proxies[row.tvg_id] = row;
    }
  });

  function add(id, name, provider) {
    if (byId[id]) return;
    var proxy = proxies[id];
    var channel = { id: id, number: channels.length + 1, name: name || id, proxy: proxy };
    if (provider) {
      channel.sweet = provider.sweet;
      channel.replayDays = provider.replayDays;
      channel.noForward = provider.noForward;
    }
    channels.push(channel);
    byId[id] = byNumber[channel.number] = channel;
    if (proxy) byStream[proxy.streams[0]] = channel;
    // A name alone cannot distinguish two separate provider IDs.
    var key = station(channel.name);
    byName[key] = byName[key] === undefined ? channel : null;
  }

  if (relay) {
    // A successful catalogue, even an empty one, overrides stale imports.
    relay.forEach(function (row) {
      if (/^sweet-[1-9]\d*$/.test(row.id) && row.id === 'sweet-' + row.sweet) {
        add(row.id, row.name, row);
      }
    });
  } else {
    Object.keys(proxies).map(function (id) { return proxies[id]; })
      .sort(function (a, b) { return a.channel_number - b.channel_number; })
      .forEach(function (row) { add(row.tvg_id, row.name); });
  }

  rows.forEach(function (row) {
    var channel;
    if (/^sweet-/.test(row.tvg_id)) channel = byId[row.tvg_id];
    else {
      var stream = (row.streams || []).find(function (id) { return byStream[id]; });
      channel = byStream[stream] || byName[station(row.name || '')];
    }
    if (channel) byId[row.id] = channel;
  });
  return { channels: channels, byId: byId, byNumber: byNumber, maxNumber: channels.length };
}

if (typeof module !== 'undefined' && module.exports) module.exports = mergeChannels;
