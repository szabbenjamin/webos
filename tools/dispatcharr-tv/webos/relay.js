// The private TV server returns channel data and opaque local HLS paths.
// A missing relay leaves the Dispatcharr guide, buffer and DVR available.
function createRelay(base) {
  'use strict';
  var guide;
  function get(path, timeout) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', base + '/' + path);
      xhr.timeout = timeout || 8000;
      xhr.onload = function () {
        if (xhr.status === 200) {
          try { resolve(JSON.parse(xhr.responseText)); return; } catch (ignore) {}
        }
        reject(new Error('A tévészerver nem tudta betölteni az adást.'));
      };
      xhr.onerror = xhr.ontimeout = function () {
        reject(new Error('A tévészerver nem érhető el.'));
      };
      xhr.send();
    });
  }

  function catalogue() {
    if (guide && Date.now() < guide.until) return guide.request;
    var next = { until: Date.now() + 60000 };
    guide = next;
    next.request = get('catalogue', 3500).catch(function (error) {
      if (guide === next) guide = null;
      throw error;
    });
    return next.request;
  }

  function schedule(id) { return get('schedule/' + id); }

  function history(id) {
    return schedule(id).then(function (entries) {
      return entries.filter(function (entry) {
        return entry.replay && Date.parse(entry.start_time) <= Date.now();
      }).sort(function (a, b) { return Date.parse(b.start_time) - Date.parse(a.start_time); });
    });
  }

  function open(id, programme) {
    return get('open/' + id + (programme ? '/' + programme.id : '')).then(function (data) {
      function local(path) {
        if (!/^[a-f0-9]{32}$/.test(data.id) || !/^[1-9]\d*\.m3u8$/.test(path)) {
          throw new Error('Érvénytelen szerveres lejátszási cím.');
        }
        return base + '/' + data.id + '/' + path;
      }
      var panel;
      try { panel = JSON.parse((window.webOSSystem || window.PalmSystem).deviceInfo); } catch (ignore) {}
      var variants = data.variants.filter(function (item) {
        return !panel || !(panel.screenWidth && panel.screenHeight) ||
          (item.width <= panel.screenWidth && item.height <= panel.screenHeight);
      }).map(function (item) { return local(item.path); });
      return { url: local(data.url), variants: variants };
    });
  }

  return { catalogue: catalogue, schedule: schedule, history: history, open: open };
}
