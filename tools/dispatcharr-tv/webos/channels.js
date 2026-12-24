// One row per station. Keep the provider ID for replay and every server
// ID for existing recordings, even when two rows have the same name.
function mergeChannels(rows, paired) {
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
  var byNumber = Object.create(null);
  var channels = [];
  var proxies = [];
  var number = 0;
  function add(row, id, n) {
    var key = station(row.name || String(id));
    var channel = byName[key];
    if (!channel) {
      channel = { id: id, number: n || ++number, name: row.name, servers: [] };
      byName[key] = channel;
      channels.push(channel);
    }
    byNumber[n || channel.number] = channel;
    byId[id] = channel;
    return channel;
  }

  rows.forEach(function (row) {
    if (/^sweet-\d+$/.test(row.tvg_id)) proxies.push(row);
    else add(row, row.id, ++number).servers.push(row);
  });
  // The proxy's fixed order is stable across TV logins. Its numeric ID
  // is needed by the DVR, its UUID by the live buffer worker.
  proxies.sort(function (a, b) { return a.channel_number - b.channel_number; });
  proxies.forEach(function (row) {
    var channel = add(row, row.tvg_id);
    byId[row.id] = channel;
    channel.proxy = row;
    channel.servers.push(row);
  });
  paired.forEach(function (row) {
    var channel = byId[row.id] || add(row, row.id);
    channel.sweet = row.sweet;
    channel.replayDays = row.replayDays;
    channel.noForward = row.noForward;
  });
  return { channels: channels, byId: byId, byNumber: byNumber, maxNumber: number };
}

if (typeof module !== 'undefined' && module.exports) module.exports = mergeChannels;
