/* global IPTV_CONFIG, SweetTV, mergeChannels */
(function () {
  'use strict';

  var cfg = window.IPTV_CONFIG || {};
  var base = (cfg.base || '').replace(/\/$/, '');
  var userData = '/api/accounts/users/me/app-data/';
  var requestKey = userData + 'lg_dispatcharr_timeshift_req/';
  var bufferKey = userData + 'lg_dispatcharr_timeshift/';
  var recordings = '/api/channels/recordings/';
  var $ = function (id) { return document.getElementById(id); };
  var video = $('video');
  var dispatchChannels = [];
  var sweetChannels = [];
  var catalogue = mergeChannels([], []);
  var channels = catalogue.channels;
  var sweetError;
  var dispatchError;
  var epgById = {};
  var currentChannel;
  var tab = 'live';
  var day = 0;
  var generation = 0;
  var liveGuide;
  var liveGuideTimer;
  var playSession;
  var overlayTimer;
  var scheduleRequest;
  var previousFocus;
  var accessToken;
  var accessUntil = 0;
  var loginPending;
  var leaseWrite = Promise.resolve();
  var releasedProxy;
  var bufferStarting = 'A szerverpuffer még épül. A tévé pufferét használjuk.';
  var nativeOnly = 'Csak a tévé puffere érhető el.';
  var recordingList = [];
  var recordingsByChannel = Object.create(null);
  var recordingsPending;
  var savePending = false;
  var channelDigits = '';
  var digitTimer;

  function http(method, path, body, token) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open(method, base + path);
      xhr.timeout = 14000;
      if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
      if (body !== undefined) xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          try { resolve(xhr.responseText ? JSON.parse(xhr.responseText) : null); }
          catch (error) { reject(new Error('Érvénytelen szerverválasz.')); }
          return;
        }
        var error = new Error('A Dispatcharr válasza: ' + xhr.status + '.');
        error.status = xhr.status;
        reject(error);
      };
      xhr.onerror = xhr.ontimeout = function () { reject(new Error('A Dispatcharr nem érhető el.')); };
      xhr.send(body === undefined ? null : JSON.stringify(body));
    });
  }

  function token() {
    if (accessToken && Date.now() < accessUntil) return Promise.resolve(accessToken);
    if (loginPending) return loginPending;
    var refresh = localStorage.getItem('dispatcharrRefresh');
    function login() {
      return http('POST', '/api/accounts/token/', { username: cfg.username, password: cfg.password });
    }
    loginPending = (refresh ? http('POST', '/api/accounts/token/refresh/', { refresh: refresh })
      .catch(function (error) { if (error.status === 401) return login(); throw error; }) : login())
      .then(function (data) {
        if (data.refresh) localStorage.setItem('dispatcharrRefresh', data.refresh);
        accessToken = data.access;
        accessUntil = Date.now() + 25 * 60000;
        loginPending = null;
        return accessToken;
      }, function (error) { loginPending = null; throw error; });
    return loginPending;
  }

  function api(method, path, body) {
    return token().then(function (value) {
      return http(method, path, body, value).catch(function (error) {
        if (error.status !== 401) throw error;
        accessUntil = 0;
        return token().then(function (newValue) { return http(method, path, body, newValue); });
      });
    });
  }

  function allRows(path) {
    return api('GET', path).then(function (data) {
      if (Array.isArray(data)) return data;
      if (!data.next) return data.results;
      var next = document.createElement('a');
      next.href = data.next;
      return allRows(next.pathname + next.search).then(function (rest) { return data.results.concat(rest); });
    });
  }

  function recordingChannel(recording) {
    var channel = catalogue.byId[recording.channel];
    return channel ? channel.id : recording.channel;
  }

  function applyRecordings(list) {
    recordingList = list;
    recordingsByChannel = Object.create(null);
    var now = Date.now();
    list.forEach(function (recording) {
      var meta = recording.custom_properties || {};
      var end = Date.parse(recording.end_time);
      var state = meta.status;
      if ((!state || state === 'scheduled') && !meta.file_url && end > now) state = 'scheduled';
      else if (state !== 'recording') return;
      var channel = recordingChannel(recording);
      if (!recordingsByChannel[channel]) recordingsByChannel[channel] = [];
      recordingsByChannel[channel].push({
        recording: recording,
        state: state,
        programme: meta.program || {},
        start: Date.parse(recording.start_time),
        end: end
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-channel]'), function (element) {
      markChannelRecording(element, element.getAttribute('data-channel'));
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-program]'), function (element) {
      markProgrammeRecording(element, currentChannel.id, element.programme);
    });
    var shortcut = $('detail-recording-start');
    if (shortcut && shortcut.channel) updateRecordingStart(shortcut, shortcut.channel, shortcut.programme);
    markPlayerRecordings();
    if (playSession && playSession.direct && playSession.sweet && playSession.started) {
      updateSweetLease(playSession);
    }
  }

  function loadRecordings() {
    if (recordingsPending) return recordingsPending;
    recordingsPending = allRows(recordings).then(function (list) {
      recordingsPending = null;
      applyRecordings(list);
      return list;
    }, function (error) {
      recordingsPending = null;
      throw error;
    });
    return recordingsPending;
  }

  function pollRecordings() {
    if (!document.hidden && !savePending) loadRecordings().catch(function () {});
  }

  function setRecordingBadge(element, state) {
    var badge = element.querySelector('.recording-badge');
    if (!state) {
      if (badge) element.removeChild(badge);
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'recording-badge';
      badge.setAttribute('role', 'img');
      element.insertBefore(badge, element.firstChild);
    }
    if (badge.getAttribute('data-state') !== state) {
      badge.setAttribute('data-state', state);
      badge.setAttribute('aria-label', state === 'recording' ? 'Felvétel folyamatban' : 'Felvétel ütemezve');
    }
  }

  function markChannelRecording(element, channelId) {
    var active = (recordingsByChannel[channelId] || []).some(function (recording) {
      return recording.state === 'recording';
    });
    setRecordingBadge(element, active ? 'recording' : '');
  }

  function sameProgramme(saved, programme) {
    if (Date.parse(saved.start_time) === Date.parse(programme.start_time) &&
        Date.parse(saved.end_time) === Date.parse(programme.end_time)) return true;
    return saved.id != null && String(saved.id) === String(programme.id) &&
      (!saved.tvg_id || !programme.tvg_id || saved.tvg_id === programme.tvg_id);
  }

  function programmeRecordingState(recording, programme, now) {
    var start = Date.parse(programme.start_time);
    var end = Date.parse(programme.end_time);
    var saved = recording.programme;
    if (sameProgramme(saved, programme)) return recording.state;
    // Timed recordings can acquire a different provider's programme ID
    // without programme times. Match their recording interval in that case.
    if ((saved.id == null || !saved.start_time || !saved.end_time) && recording.start < end && recording.end > start) {
      return recording.state === 'recording' && start <= now && now < end ? 'recording' : 'scheduled';
    }
    return '';
  }

  function markProgrammeRecording(element, channelId, programme) {
    var state = '';
    if (programme) {
      var now = Date.now();
      (recordingsByChannel[channelId] || []).some(function (recording) {
        state = programmeRecordingState(recording, programme, now) || state;
        return state === 'recording';
      });
    }
    setRecordingBadge(element, state);
  }

  function recordingTitle(recording, fallback) {
    var meta = recording.custom_properties || {};
    return meta.title || (meta.program || {}).title || fallback;
  }

  function playerRecordingMessage(text) {
    $('record-status').hidden = !text;
    $('record-status').textContent = text;
  }

  function openRecordingStart(button, recording, title) {
    if (button.recordingPending) return;
    var session = playSession;
    var minimized = session && session.minimized;
    var started = Date.now();
    var status = button.id === 'recording-start' ? playerRecordingMessage : message;
    button.recordingPending = true;
    status('Felvétel betöltése…');

    function active() {
      return playSession === session && (!session || session.minimized === minimized) &&
        document.body.contains(button) && $('modal').hidden;
    }

    function check() {
      if (!active()) { button.recordingPending = false; return; }
      api('HEAD', recordings + recording.id + '/hls/index.m3u8').then(function () {
        button.recordingPending = false;
        if (active()) {
          status('');
          playRecording(recording, title, true);
        }
      }, function (error) {
        if (active() && error.status === 404 && Date.now() - started < 15000) {
          setTimeout(check, 1000);
          return;
        }
        button.recordingPending = false;
        if (!active()) return;
        var station = replayStation(recording);
        if (error.status === 404 && station) findReplay(station, recording, active, status);
        else status(error.status === 404 ? 'A felvétel még nem játszható le.' : error.message);
      });
    }

    check();
  }

  function updateRecordingStart(button, channel, programme) {
    var now = Date.now();
    var match;
    (recordingsByChannel[channel.id] || []).forEach(function (item) {
      if (item.state !== 'recording' || !(item.recording.custom_properties || {}).file_url) return;
      if (programme && programmeRecordingState(item, programme, now) !== 'recording') return;
      if (!match || item.start < match.start) match = item;
    });
    var wasFocused = document.activeElement === button;
    button.hidden = !match;
    button.onclick = match ? function () {
      var title = recordingTitle(match.recording, (programme && programme.title) || channel.name);
      openRecordingStart(button, match.recording, title);
    } : null;
    if (!match && wasFocused) {
      focus(button.id === 'recording-start' ? $('record') : $('detail').querySelector('[data-program]') || $('manual'));
    }
  }

  function markPlayerRecordings() {
    if (!playSession || !playSession.channel) return;
    var programme = playSession.programme && playSession.programme.entry;
    markChannelRecording($('player-title'), playSession.channel);
    markChannelRecording($('record'), playSession.channel);
    markProgrammeRecording($('programme-title'), playSession.channel, programme);
    updateRecordingStart($('recording-start'), playSession.liveChannel, programme);
  }

  function isHlsUrl(url) {
    return typeof url === 'string' && /^https?:\/\/[^\s]+\.m3u8(?:[?#][^\s]*)?$/i.test(url);
  }

  function loadSources() {
    if (!cfg.playlist) return Promise.resolve(Object.create(null));
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', cfg.playlist);
      xhr.timeout = 3500;
      var sources = Object.create(null);
      xhr.onload = function () {
        if (xhr.status === 200) {
          var source;
          xhr.responseText.split(/\r?\n/).forEach(function (line, index) {
            line = line.trim();
            if (line.indexOf('#EXTINF:') === 0) {
              var match = /\btvg-id="([^"]+)"/i.exec(line);
              source = match && !sources[match[1]] ? { index: index } : null;
              if (source) sources[match[1]] = source;
            } else if (line && line.charAt(0) !== '#') {
              if (source && isHlsUrl(line)) source.url = line;
              source = null;
            }
          });
        }
        resolve(sources);
      };
      xhr.onerror = xhr.ontimeout = function () { resolve(sources); };
      xhr.send();
    });
  }

  function orderChannels(list, sources) {
    function sourceIndex(channel) {
      var source = sources[channel.tvg_id];
      return source ? source.index : Infinity;
    }
    // A replacement added later can lead the stream list without moving the channel.
    function importId(channel) { return Math.min.apply(null, channel.streams || []); }
    list.sort(function (a, b) {
      return sourceIndex(a) - sourceIndex(b) || importId(a) - importId(b) || a.channel_number - b.channel_number;
    });
    list.forEach(function (channel) {
      var source = sources[channel.tvg_id];
      var streams = channel.streams || [];
      // Only use a private direct link while Dispatcharr still prefers that stream.
      var preferred = cfg.directStreams && cfg.directStreams[streams[0]];
      if (streams.length && isHlsUrl(preferred)) channel.directUrl = preferred;
      else if (source && streams.length === 1) channel.directUrl = source.url;
    });
    return list;
  }

  function message(text) { $('message').textContent = text || ''; }
  function errorMessage(error) { message(error.message); }
  function row(parent, title, caption, action) {
    var button = document.createElement('button');
    button.className = 'row';
    button.textContent = title;
    if (caption) {
      var small = document.createElement('small');
      small.textContent = caption;
      button.appendChild(small);
    }
    button.onclick = action;
    parent.appendChild(button);
    return button;
  }

  function focus(element) { if (element && !element.hidden) element.focus(); }
  function startOfDay(offset) {
    var date = new Date();
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() + offset);
    return date;
  }

  function dateLabel(date, options) { return date.toLocaleString('hu-HU', options); }
  function clock(date) { return dateLabel(new Date(date), { hour: '2-digit', minute: '2-digit' }); }
  function programTime(program) { return clock(program.start_time) + ' – ' + clock(program.end_time); }
  function programmeGrid(from, to) {
    var path = '/api/epg/grid/?start=' + encodeURIComponent(from.toISOString()) + '&end=' + encodeURIComponent(to.toISOString());
    return api('GET', path).then(function (result) { return result.data; });
  }

  function serverEpgId(channel) {
    var server = channel.proxy || channel.servers[0];
    return server && (epgById[server.effective_epg_data_id || server.epg_data_id] || server.tvg_id);
  }

  function channelEpgId(channel) {
    return channel.sweet ? 'sweet-' + channel.sweet : serverEpgId(channel);
  }

  function serverGuide() {
    var now = Date.now();
    if (liveGuide && now < liveGuide.expires) return liveGuide.entries;
    var guide = { expires: now + 60000 };
    liveGuide = guide;
    guide.entries = programmeGrid(new Date(now), new Date(now + 4 * 3600000)).catch(function (error) {
      if (liveGuide === guide) liveGuide = null;
      throw error;
    });
    return guide.entries;
  }

  function liveProgrammeGrid(channel, past) {
    function dispatchGuide() {
      if (!past) return serverGuide();
      var now = Date.now();
      return programmeGrid(new Date(Math.min(past, now - 2 * 3600000)), new Date(now));
    }
    if (!channel.sweet) return dispatchGuide();
    function fallback(error) {
      var id = serverEpgId(channel);
      if (!id) throw error;
      return dispatchGuide().then(function (entries) {
        return entries.filter(function (entry) { return entry.tvg_id === id; }).map(function (entry) {
          return Object.assign({}, entry, { tvg_id: channelEpgId(channel), replay: false });
        });
      });
    }
    if (past) {
      // The short catalogue only includes one previous show. The schedule
      // also covers programmes that are not available for archive replay.
      return SweetTV.schedule(channel.sweet).then(function (entries) {
        if (serverEpgId(channel) && !currentProgramme(entries, channelEpgId(channel), past)) return fallback();
        return entries;
      }, fallback);
    }
    return SweetTV.catalogue().then(function (data) { return data.entries; }, fallback);
  }

  function currentProgramme(entries, epgId, now) {
    var programme;
    entries.forEach(function (entry) {
      if (entry.tvg_id !== epgId) return;
      var start = Date.parse(entry.start_time);
      var end = Date.parse(entry.end_time);
      if (start <= now && now < end && (!programme || start > programme.start)) {
        programme = { entry: entry, start: start, end: end };
      }
    });
    return programme;
  }

  function programmeRow(container, programme, caption, channel, action) {
    var button = row(container, programme.title || 'Műsor', caption, action);
    button.setAttribute('data-program', programme.id);
    button.programme = programme;
    markProgrammeRecording(button, channel.id, programme);
    return button;
  }

  function renderLiveGuide(channel, container, shortcut, request) {
    var epgId = channelEpgId(channel);
    function updateShortcut(programme) {
      if (!shortcut) return;
      shortcut.channel = channel;
      shortcut.programme = programme;
      updateRecordingStart(shortcut, channel, programme);
    }
    if (!epgId) {
      container.textContent = 'Ehhez a csatornához nincs műsoradat.';
      updateShortcut();
      return;
    }

    function refreshAfter(delay) {
      if ($('library').hidden || document.hidden) return;
      liveGuideTimer = setTimeout(function () { renderLiveGuide(channel, container, shortcut, request); }, delay);
    }

    liveProgrammeGrid(channel).then(function (entries) {
      if (request !== generation) return;
      var now = Date.now();
      var current = currentProgramme(entries, epgId, now);
      var next;
      var nextStart = Infinity;
      entries.forEach(function (entry) {
        if (entry.tvg_id !== epgId) return;
        var start = Date.parse(entry.start_time);
        if (start > now && start < nextStart) { next = entry; nextStart = start; }
      });
      var savedFocus = scheduleRequest && container.contains(scheduleRequest.focus);
      var active = savedFocus ? scheduleRequest.focus : document.activeElement;
      var restoreFocus = container.contains(active);
      container.textContent = '';
      var currentRow;
      var nextRow;
      if (current) {
        currentRow = programmeRow(container, current.entry, 'Most adásban · ' + programTime(current.entry), channel,
          function () { playLive(channel); });
        if (channel.sweet && current.entry.replay) {
          row(container, 'Műsor indítása az elejéről', '', function () {
            playLive(channel, false, current.entry);
          }).id = 'detail-restart';
        }
      } else container.textContent = 'Nincs adat az aktuális műsorról.';
      if (next) {
        nextRow = programmeRow(container, next, 'Következik · ' + programTime(next), channel,
          function () {
            if (!channel.servers.length) message(next.description || next.title);
            else openSchedule(channel, next);
          });
      }
      updateShortcut(current && current.entry);
      if (restoreFocus) {
        var target = (nextRow && active.programme && active.programme.id === next.id ? nextRow : currentRow) || nextRow || $('manual') || $('account-tab');
        if (savedFocus) scheduleRequest.focus = target;
        else focus(target);
      }
      var boundary = current ? Math.min(current.end, nextStart) : Math.min(now + 60000, nextStart);
      refreshAfter(Math.max(1000, boundary - now));
    }).catch(function () {
      if (request !== generation) return;
      container.textContent = 'A műsoradat nem érhető el.';
      updateShortcut();
      refreshAfter(60000);
    });
  }
  function header(text) {
    var heading = document.createElement('h1');
    heading.textContent = text;
    $('detail').appendChild(heading);
    return heading;
  }

  function renderChannels(focusChannel) {
    var container = $('channels');
    container.textContent = '';
    var selected;
    channels.forEach(function (channel) {
      var button = row(container, channel.number + '   ' + channel.name, '', function () {
        if (tab === 'live') playLive(channel);
        else {
          markChannel(channel);
          renderDetail(false);
        }
      });
      button.onfocus = function () {
        if (tab !== 'live' || currentChannel === channel) return;
        markChannel(channel);
        renderDetail(false);
      };
      button.setAttribute('data-channel', channel.id);
      markChannelRecording(button, channel.id);
      if (currentChannel === channel) { button.classList.add('selected'); selected = button; }
    });
    if (focusChannel) focus(selected || container.firstChild);
  }

  function markChannel(channel) {
    currentChannel = channel;
    var selected;
    Array.prototype.forEach.call($('channels').children, function (item) {
      var match = item.getAttribute('data-channel') === String(channel.id);
      item.classList.toggle('selected', match);
      if (match) selected = item;
    });
    return selected;
  }

  function selectTab(next, focusChannel) {
    clearNumber();
    SweetTV.cancel();
    channels = next === 'account' ? [] : catalogue.channels;
    if (channels.length && channels.indexOf(currentChannel) < 0) currentChannel = lastChannel() || channels[0];
    tab = next;
    ['live', 'guide', 'dvr', 'account'].forEach(function (name) {
      $(name + '-tab').classList.toggle('selected', name === next);
    });
    $('channels').hidden = next === 'dvr' || !channels.length;
    renderDetail(next === 'dvr');
    if (focusChannel && next !== 'dvr') renderChannels(true);
    if (focusChannel && !channels.length) focus($(next + '-tab'));
    if (next === 'live' && dispatchError) errorMessage(dispatchError);
  }

  function sweetPanel(text) {
    selectTab('account');
    $('channels').textContent = '';
    header('SWEET.TV');
    var info = document.createElement('p');
    $('detail').appendChild(info);
    info.textContent = text;
    focus($('account-tab'));
    return info;
  }

  function sweetSignIn(text) {
    var info = sweetPanel(text || 'A saját előfizetésed csatornáit itt nézheted élőben.');
    var button = row($('detail'), 'Párosítókód kérése', '', function () {
      info.textContent = 'Kód kérése…';
      button.textContent = 'Új kód kérése';
      SweetTV.connect(function (code) {
        info.textContent = 'Jelentkezz be a telefonodon a sweet.tv/addDevice oldalon, majd add meg ezt a kódot.';
        var label = document.createElement('strong');
        label.id = 'sweet-code';
        label.textContent = code;
        info.appendChild(label);
      }, reloadSweet, function (error) { info.textContent = error.message; });
    });
    focus(button);
  }

  function sweetDisconnect() {
    if (playSession && playSession.sweet) closePlayer();
    SweetTV.disconnect();
    sweetChannels = [];
    sweetError = null;
    rebuildChannels();
    localStorage.removeItem('lastSweetChannel');
    if (/^sweet-/.test(localStorage.getItem('lastChannel'))) localStorage.removeItem('lastChannel');
    sweetSignIn('Kijelentkeztél a tévén. A Dispatcharr saját kapcsolata továbbra is működhet.');
  }

  function sweetAccount() {
    if (!SweetTV.connected()) return sweetSignIn();
    sweetPanel(sweetError ? sweetError.message : 'A párosított csatornák az Élő TV listájában vannak.');
    var refresh = row($('detail'), sweetError ? 'Újrapróbálás' : 'Csatornák frissítése', '', reloadSweet);
    focus(refresh);
    row($('detail'), 'Kijelentkezés', '', sweetDisconnect);
  }

  function closeHistory() {
    renderDetail(false);
    focus($('history'));
  }

  function openHistory(channel) {
    var request = ++generation;
    clearTimeout(liveGuideTimer);
    var section = $('detail');
    section.textContent = '';
    header(channel.name + ' · Visszanézés');
    var back = row(section, 'Vissza a csatornához', '', closeHistory);
    back.id = 'history-back';
    focus(back);
    message('Visszanézhető műsorok betöltése…');
    SweetTV.history(channel.sweet).then(function (entries) {
      if (request !== generation) return;
      message(entries.length ? '' : 'Jelenleg nincs visszanézhető műsor.');
      var first;
      entries.forEach(function (entry) {
        var date = dateLabel(new Date(entry.start_time), { month: 'short', day: 'numeric', weekday: 'short' });
        var caption = date + ' · ' + programTime(entry);
        if (Date.parse(entry.end_time) > Date.now()) caption += ' · Most adásban';
        var button = programmeRow(section, entry, caption, channel, function () { playLive(channel, false, entry); });
        if (!first) first = button;
      });
      if (first && document.activeElement === back) focus(first);
    }).catch(function (error) { if (request === generation) errorMessage(error); });
  }

  function rebuildChannels() {
    catalogue = mergeChannels(dispatchChannels, sweetChannels);
    currentChannel = currentChannel && catalogue.byId[currentChannel.id];
    applyRecordings(recordingList);
  }

  function loadSweet() {
    if (!SweetTV.connected()) return Promise.resolve([]);
    return SweetTV.catalogue(true).then(function (data) {
      if (!data.channels.length) throw new Error('Nincs elérhető csatorna ebben az előfizetésben.');
      return data.channels;
    });
  }

  function reloadSweet() {
    sweetPanel('Csatornák betöltése…');
    var request = generation;
    loadSweet().then(function (list) {
      if (request !== generation) return;
      sweetChannels = list;
      sweetError = null;
      rebuildChannels();
      selectTab('live', true);
    }).catch(function (error) {
      if (request !== generation) return;
      sweetError = error;
      sweetAccount();
    });
  }

  function replayStation(recording) {
    var station = catalogue.byId[recording.channel];
    var start = Date.parse(recording.start_time);
    return station && station.sweet && station.replayDays && start <= Date.now() &&
      start >= Date.now() - station.replayDays * 86400000 ? station : null;
  }

  function findReplay(channel, recording, active, status) {
    var start = Date.parse(recording.start_time);
    status('A felvétel nem érhető el. Visszanézhető műsor keresése…');
    SweetTV.history(channel.sweet).then(function (entries) {
      if (!active()) return;
      var entry = entries.find(function (item) {
        return Date.parse(item.start_time) <= start && start < Date.parse(item.end_time);
      });
      if (entry) playLive(channel, false, entry);
      else status('A műsor nem érhető el a szolgáltató visszanézhető adásai között.');
    }).catch(function (error) { if (active()) status(error.message); });
  }

  function renderDetail(focusFirst) {
    var section = $('detail');
    var request = ++generation;
    clearTimeout(liveGuideTimer);
    section.textContent = '';
    section.scrollTop = 0;
    message('');
    if (tab === 'dvr') {
      header('Felvételek');
      loadRecordings().then(function (list) {
        if (request !== generation) return;
        if (!list.length) { message('Még nincs felvétel.'); return; }
        list.sort(function (a, b) { return new Date(b.start_time) - new Date(a.start_time); });
        list.forEach(function (rec) {
          var meta = rec.custom_properties || {};
          var title = recordingTitle(rec, 'Felvétel');
          var failed = meta.status === 'failed' || meta.status === 'interrupted';
          var playable = meta.file_url && !(failed && meta.bytes_written === 0);
          var state = { completed: 'Visszanézhető', recording: 'Felvétel folyamatban', failed: 'Sikertelen',
            interrupted: 'Megszakadt', cancelled: 'Lemondva', stopped: 'Leállítva' };
          var label = state[meta.status] || (playable ? 'Visszanézhető' : 'Ütemezve');
          var retry = failed && !playable && replayStation(rec);
          if (retry) label = 'Sikertelen felvétel · Visszanézés keresése';
          var button = row(section, title, dateLabel(new Date(rec.start_time)) + '  ·  ' + label, function () {
            if (playable && meta.status === 'recording' && replayStation(rec)) openRecordingStart(button, rec, title);
            else if (playable) playRecording(rec, title);
            else if (retry) findReplay(retry, rec, function () {
              return request === generation && (!playSession || playSession.minimized);
            }, message);
            else message(label + '.');
          });
          button.setAttribute('data-recording', rec.id);
        });
        if (focusFirst && !document.hidden) focus(section.querySelector('button'));
      }).catch(function (error) { if (request === generation) errorMessage(error); });
      return;
    }
    if (!currentChannel || tab === 'account') return;
    var channel = currentChannel;
    var title = header(channel.name);
    title.setAttribute('data-channel', channel.id);
    markChannelRecording(title, channel.id);
    var liveGuidePanel;
    var shortcut;
    if (tab === 'live') {
      liveGuidePanel = document.createElement('div');
      liveGuidePanel.textContent = 'Műsoradat betöltése…';
      section.appendChild(liveGuidePanel);
      if (channel.replayDays) {
        row(section, 'Visszanézés · ' + channel.replayDays + ' nap', '', function () {
          openHistory(channel);
        }).id = 'history';
      }
      if (!channel.servers.length) {
        renderLiveGuide(channel, liveGuidePanel, null, request);
        return;
      }
      shortcut = row(section, 'Ugrás a felvétel elejére', '', null);
      shortcut.id = 'detail-recording-start';
      shortcut.hidden = true;
      row(section, 'Műsorújság megnyitása', '', function () { selectTab('guide'); focus(section.querySelector('button')); });
    } else {
      var daybar = document.createElement('div');
      daybar.className = 'daybar';
      section.appendChild(daybar);
      if (day > 0) row(daybar, 'Előző nap', '', function () { day--; renderDetail(true); }).className = '';
      if (day < 6) row(daybar, 'Következő nap', '', function () { day++; renderDetail(true); }).className = '';
      var date = document.createElement('p');
      date.textContent = (day === 0 ? 'Ma · ' : '') + dateLabel(startOfDay(day), { month: 'long', day: 'numeric', weekday: 'long' });
      section.appendChild(date);
    }
    if (!channel.servers.length) {
      message('A felvételhez a csatornát a Dispatcharrban is be kell állítani.');
      return;
    }
    var manual = row(section, 'Felvétel időpont szerint', '', function () { openSchedule(channel); });
    manual.id = 'manual';
    if (focusFirst) focus(section.querySelector('button'));
    if (liveGuidePanel) {
      renderLiveGuide(channel, liveGuidePanel, shortcut, request);
      return;
    }
    var now = new Date();
    var from = day === 0 ? now : startOfDay(day);
    var to = startOfDay(day + 1);
    if (from >= to) return;
    var epgId = serverEpgId(channel);
    if (!epgId) { message('Ehhez a csatornához nincs műsorújság.'); return; }
    programmeGrid(from, to).then(function (entries) {
      if (request !== generation) return;
      var programs = entries.filter(function (program) {
        return program.tvg_id === epgId && new Date(program.end_time) > now;
      });
      programs.sort(function (a, b) { return new Date(a.start_time) - new Date(b.start_time); });
      programs.forEach(function (program) {
        programmeRow(section, program, programTime(program), channel, function () { openSchedule(channel, program); });
      });
      if (!programs.length) message('Erre a napra nincs műsoradat.');
    }).catch(function (error) { if (request === generation) errorMessage(error); });
  }

  function openSchedule(channel, program, player) {
    if (!channel.servers.length) return;
    var server = player && player.server || recordingServer(channel);
    scheduleRequest = { channel: server.id, station: channel.id, program: program, player: player, focus: document.activeElement };
    $('schedule-title').textContent = program ? (program.title || 'Műsor') : channel.name;
    $('schedule-description').textContent = program ?
      channel.name + ' · ' + (player ? 'Mostantól ' + clock(program.end_time) + '-ig' : programTime(program)) : '';
    $('schedule-error').textContent = '';
    $('manual-fields').hidden = Boolean(program);
    $('manual-start').hidden = Boolean(player);
    var action = player ? 'Felvétel indítása' : 'Felvétel ütemezése';
    $('modal').setAttribute('aria-label', action);
    $('confirm').textContent = action;
    if (!program) {
      if (!player) {
        var start = new Date(Date.now() + 120000);
        $('start').value = new Date(start.getTime() - start.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      }
      $('minutes').value = '60';
    }
    $('modal').hidden = false;
    focus(program ? $('confirm') : $(player ? 'minutes' : 'start'));
  }

  function closeSchedule() {
    if (savePending || !scheduleRequest) return;
    var request = scheduleRequest;
    scheduleRequest = null;
    $('modal').hidden = true;
    if (!request.player || request.player === playSession) {
      if (request.player) showTransport();
      focus(request.focus);
    }
  }

  $('schedule').onsubmit = function (event) {
    event.preventDefault();
    if (savePending || !scheduleRequest) return;
    var request = scheduleRequest;
    var program = request.program;
    var start = request.player ? new Date() : new Date(program ? program.start_time : $('start').value);
    var duration = Number($('minutes').value);
    var end = new Date(program ? program.end_time : start.getTime() + duration * 60000);
    if (!isFinite(start.getTime()) || !isFinite(end.getTime()) || end <= new Date() || (!program && (duration < 1 || duration > 480))) {
      $('schedule-error').textContent = 'Adj meg érvényes kezdést és időtartamot.';
      return;
    }
    var payload = { channel: request.channel, start_time: start.toISOString(), end_time: end.toISOString() };
    if (program) payload.custom_properties = { program: program };
    savePending = true;
    $('confirm').disabled = true;
    function finish() { savePending = false; $('confirm').disabled = false; }
    loadRecordings().then(function (list) {
      if (request.player && (recordingsByChannel[request.station] || []).some(function (recording) {
        return recording.state === 'recording' || (recording.start <= start.getTime() && recording.end > start.getTime());
      })) return 'A csatorna felvétele már elindult vagy ütemezve van.';
      var duplicate = list.some(function (rec) {
        var meta = rec.custom_properties || {};
        if (recordingChannel(rec) !== request.station ||
            ['failed', 'interrupted', 'cancelled', 'stopped'].indexOf(meta.status) >= 0) return false;
        if (program && meta.program && sameProgramme(meta.program, program)) return true;
        return Date.parse(rec.start_time) === start.getTime() && Date.parse(rec.end_time) === end.getTime();
      });
      return duplicate ? 'Ez a felvétel már szerepel a listában.' : api('POST', recordings, payload).then(function (recording) {
        applyRecordings(recordingList.concat(recording));
        return request.player ? 'A Dispatcharr fogadta a felvételi kérést.' : 'A felvételt a Dispatcharr ütemezte.';
      });
    }).then(function (text) {
      finish();
      closeSchedule();
      if (request.player && playSession === request.player) playerRecordingMessage(text);
      else message(text);
    }, function (error) {
      finish();
      $('schedule-error').textContent = error.message;
      focus($('confirm'));
    });
  };
  $('cancel').onclick = closeSchedule;

  function writeLease(uuid) {
    var value = { tvs: { lg: { uuid: uuid, at: Date.now() } } };
    leaseWrite = leaseWrite.catch(function () {}).then(function () { return api('PUT', requestKey, value); });
    return leaseWrite;
  }

  function setPlayerView(minimized) {
    playSession.minimized = minimized;
    document.body.classList.toggle('mini-player', minimized);
    $('library').hidden = !minimized;
  }

  // Let the preview overlap the guide, keeping the remote's selection visible.
  $('detail').addEventListener('focus', function (event) {
    if (!playSession || !playSession.minimized) return;
    var overlap = event.target.getBoundingClientRect().bottom - $('player').getBoundingClientRect().top;
    if (overlap > -12) $('detail').scrollTop += overlap + 12;
  }, true);

  function expandPlayer() {
    if (playSession.minimized) {
      setPlayerView(false);
      focus(video);
    }
    showTransport();
  }

  function showChannel(channel, returning) {
    if (tab !== 'live' || !channels.length) selectTab('live', true);
    // The mini-player can outlive a catalogue refresh.
    channel = channels.find(function (item) { return item.id === channel.id; }) || channel;
    if (returning || currentChannel !== channel) {
      var selected = markChannel(channel);
      renderDetail(false);
      focus(selected);
    }
  }

  function backFromPlayer() {
    if (!playSession) return;
    if (!playSession.uuid) {
      closePlayer();
      return;
    }
    setPlayerView(true);
    clearTimeout(overlayTimer);
    playSession.showProgramme = false;
    $('transport').hidden = true;
    $('programme').hidden = true;
    showChannel(playSession.liveChannel, true);
  }

  function beginPlayer(title, channel, minimized, source) {
    previousFocus = document.activeElement;
    playSession = { channel: channel && channel.id, liveChannel: channel };
    if (source) {
      playSession.sweet = source.sweet;
      playSession.server = source.server;
      playSession.uuid = source.server ? source.server.uuid : channel.id;
    }
    setPlayerView(Boolean(minimized));
    $('player').hidden = false;
    $('player-title').textContent = title;
    $('programme').hidden = true;
    $('recording-start').hidden = true;
    markPlayerRecordings();
    $('position').textContent = 'Betöltés…';
    $('timeline').hidden = false;
    $('edge').hidden = !channel;
    $('restart').hidden = true;
    $('forward').disabled = false;
    $('record').hidden = !channel || !channel.servers.length;
    playerRecordingMessage('');
    $('pause').disabled = true;
    $('timeline').value = 0;
    $('transport').hidden = Boolean(minimized);
    if (!minimized) {
      showTransport();
      focus(video);
    }
    return playSession;
  }

  function closePlayer() {
    var ended = playSession;
    playSession = null;
    if (!ended) return;
    stopBufferWatch(ended);
    releaseBuffer(ended);
    clearInterval(ended.qualityTimer);
    clearTimeout(ended.startTimer);
    clearTimeout(ended.directTimer);
    clearTimeout(ended.seekTimer);
    clearInterval(ended.programmeClock);
    clearTimeout(ended.programmeRefresh);
    clearTimeout(overlayTimer);
    if (ended.dash) ended.dash.reset();
    video.pause();
    if (ended.source) video.removeChild(ended.source);
    video.removeAttribute('src');
    video.load();
    $('resolution').textContent = '';
    document.body.classList.remove('mini-player');
    $('player').hidden = true;
    $('library').hidden = false;
    if (scheduleRequest && scheduleRequest.player === ended) closeSchedule();
    if (!ended.minimized) focus(previousFocus);
  }

  function playerError(session, text) {
    if (playSession !== session) return;
    if (session.alternatives && session.alternatives.length) {
      playLive(session.liveChannel, session.minimized, null, null, session.alternatives);
      return;
    }
    closePlayer();
    message(text);
  }

  function watchStartup(session, limit) {
    clearTimeout(session.startTimer);
    session.startTimer = setTimeout(function () {
      if (!lowerQuality(session, true)) {
        playerError(session, 'Nem indult el az élő adás. Próbáld újra később, vagy válassz másik csatornát.');
      }
    }, limit);
  }

  function lowerQuality(session, useMaster) {
    if (session !== playSession || !session.source || !session.hlsFallbacks.length) return false;
    clearInterval(session.qualityTimer);
    // Keep the programme and its position, including when a decoder failure
    // has already emptied the native seekable range.
    if (session.replay && session.replayOffset === undefined) session.replayOffset = session.replayTime || 0;
    session.started = false;
    video.removeChild(session.source);
    session.source = null;
    session.url = null;
    if (useMaster) session.hlsFallbacks = session.hlsFallbacks.slice(-1);
    watchStartup(session, 8000);
    loadMedia(session, session.hlsFallbacks.shift());
    return true;
  }

  function watchQuality(session) {
    if (!session.source || !session.hlsFallbacks.length) return;
    clearInterval(session.qualityTimer);
    var last = video.currentTime;
    var stalled = 0;
    session.qualityTimer = setInterval(function () {
      if (video.paused || video.seeking || session.bufferSeek) {
        stalled = 0;
        return;
      }
      // Some providers carry audio only in a separate rendition. In that
      // case the master is needed to combine it with video.
      if (video.audioTracks && !video.audioTracks.length) return lowerQuality(session, true);
      if (video.currentTime !== last) stalled = 0;
      else if (++stalled >= 2) lowerQuality(session);
      last = video.currentTime;
    }, 3000);
  }

  function loadMedia(session, url) {
    if (playSession !== session || session.url === url) return;
    session.url = url;
    session.programmeOrigin = null;
    $('resolution').textContent = '';
    $('pause').disabled = true;
    var pendingSeek = session.bufferSeek;
    clearTimeout(session.seekTimer);
    if (pendingSeek) {
      pendingSeek.target = undefined;
      session.seekTimer = setTimeout(function () {
        if (playSession === session && session.bufferSeek) bufferPlaybackError(session);
      }, 12000);
    }
    video.autoplay = !pendingSeek;
    if (session.sweet) {
      // webOS 4.x cannot infer HLS from SWEET.TV's extensionless URLs.
      var source = document.createElement('source');
      source.type = 'application/x-mpegURL';
      source.src = url;
      source.onerror = function () {
        if (playSession !== session || session.source !== source) return;
        if (lowerQuality(session)) return;
        if (session.replay && !session.started && !session.retried) {
          session.retried = true;
          session.source = null;
          session.url = null;
          video.removeChild(source);
          video.load();
          startSweet(session);
          return;
        }
        playerError(session, session.replay ? 'A műsor visszajátszása nem indult el.' : 'Nem érhető el a SWEET.TV élő adása.');
      };
      session.source = source;
      video.appendChild(source);
    } else video.src = url;
    video.load();
    if (!pendingSeek) playVideo();
  }

  function playVideo() {
    var playback = video.play();
    if (playback && playback.catch) playback.catch(function () {});
  }

  function playbackPaused(session) {
    return session.bufferSeek ? session.bufferSeek.paused : video.paused;
  }

  function startDirect(session) {
    clearTimeout(session.directTimer);
    clearTimeout(session.seekTimer);
    stopBufferWatch(session);
    session.url = null;
    session.bufferSeek = null;
    session.bufferError = '';
    session.direct = true;
    session.pausedAt = null;
    $('timeline').hidden = true;
    $('position').textContent = 'Betöltés…';
    session.directTimer = setTimeout(function () { fallBackToBuffer(session); }, 8000);
    loadMedia(session, session.directUrl);
  }

  function fallBackToBuffer(session) {
    if (playSession !== session || !session.direct) return;
    clearTimeout(session.directTimer);
    if (session.alternatives.length && session.alternatives[0].sweet) {
      return playerError(session, 'A közvetlen adás nem érhető el.');
    }
    session.direct = false;
    session.directUrl = null;
    session.url = null;
    if (session.bufferSeek) session.bufferSeek.hold = false;
    video.removeAttribute('src');
    video.load();
    $('position').textContent = 'Kapcsolódás az adáshoz a szerveren keresztül…';
    watchBuffer(session);
  }

  function bufferPlaybackError(session) {
    if (session.directUrl && !playbackPaused(session)) {
      startDirect(session);
      session.bufferError = 'A visszatekerési puffer lejátszása megszakadt.';
      showTransport();
    } else playerError(session, 'A tévé nem tudta lejátszani ezt a videót.');
  }

  function bufferLag(request) {
    return request.behind + (request.at ? Math.max(0, Date.now() - request.at) / 1000 : 0);
  }

  function bufferTarget(request, limits) {
    // The upstream and the buffer have independent media timelines.
    return Math.max(limits[0], limits[1] - bufferLag(request));
  }

  function stopBufferWatch(session) {
    clearInterval(session.poll);
    clearTimeout(session.bufferTimeout);
    clearTimeout(session.nativeTimeout);
    session.poll = session.pollNow = session.bufferTimeout = session.nativeTimeout = null;
  }

  function keepNative(session, text) {
    stopBufferWatch(session);
    var request = session.bufferSeek;
    session.bufferSeek = null;
    // Keep the frame on pause. A failed or short buffer must not make
    // rewind jump ahead of the current frame on the native timeline.
    if (request && !request.hold) {
      var limits = range();
      if (limits) {
        var target = bufferTarget(request, limits);
        // webOS may still be playing an older frame after the seekable
        // range has advanced. Seeking to its new start would jump ahead.
        if (request.rewind) target = Math.min(video.currentTime, target);
        if (target !== video.currentTime) video.currentTime = target;
      }
      session.pausedAt = request.paused ? Date.now() : null;
      if (request.paused) session.pauseLag = directLag();
      else if (video.paused) playVideo();
    }
    session.bufferError = text;
    showTransport();
  }

  function bufferDuration(url) {
    // A worker can report ready while its old URL is disappearing. Check
    // the actual segments before discarding the direct decoder and frame.
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url);
      xhr.timeout = 3500;
      xhr.onload = function () {
        var seconds = 0;
        var target = 0;
        if (xhr.status === 200 && xhr.responseText.indexOf('#EXTM3U') === 0) {
          var targetTag = /^#EXT-X-TARGETDURATION:(\d+)/m.exec(xhr.responseText);
          if (targetTag && !/^#EXT-X-ENDLIST/m.test(xhr.responseText)) target = Number(targetTag[1]);
          var duration = 0;
          xhr.responseText.split(/\r?\n/).forEach(function (line) {
            var match = /^#EXTINF:(\d+(?:\.\d+)?),/.exec(line);
            if (match) duration = Number(match[1]);
            else if (line.trim() && line[0] !== '#') {
              seconds += duration;
              duration = 0;
            }
          });
        }
        // The LG holds back three target durations from the live edge.
        // A valid but very short playlist can have no seekable span yet.
        resolve(seconds ? Math.max(0, seconds - 3 * target) : null);
      };
      xhr.onerror = xhr.ontimeout = function () { resolve(null); };
      xhr.send();
    });
  }

  function prepareBuffer(session, url) {
    if (session.url === url) return;
    if (!session.direct && session.url && !session.bufferSeek) {
      // A restarted worker has a new URL and an independent time origin.
      session.bufferSeek = { behind: directLag(), paused: video.paused };
    }
    clearTimeout(session.directTimer);
    session.direct = false;
    session.pausedAt = null;
    if (session.sweet && session.source) {
      clearInterval(session.qualityTimer);
      var source = session.source;
      session.source = null;
      session.sweet = null;
      video.removeChild(source);
    }
    loadMedia(session, url);
  }

  function watchBuffer(session) {
    if (session.poll) return session.pollNow();
    var waiting = false;
    var timer = setInterval(poll, 1700);
    session.poll = timer;
    session.pollNow = function () {
      if (session.direct) deadline();
      poll();
    };
    function active() { return playSession === session && session.poll === timer; }
    function fail(text) {
      if (session.direct) return keepNative(session, text);
      if (session.directUrl && !playbackPaused(session)) {
        startDirect(session);
        session.bufferError = text;
        showTransport();
      } else playerError(session, text);
    }
    function nativeAvailable() {
      return session.direct && session.sweet && !session.pendingLease && video.seekable.length;
    }
    function deadline() {
      // The background worker may have been trying a dead source since
      // tuning. Allow one more poll, but keep the moving LG window usable
      // even if the state or playlist request never comes back.
      if (nativeAvailable() && !session.bufferSeek.hold && !session.nativeTimeout) {
        session.nativeTimeout = setTimeout(function () {
          if (active() && nativeAvailable()) keepNative(session, nativeOnly);
        }, 2500);
      }
      if (session.bufferTimeout) return;
      session.bufferTimeout = setTimeout(function () {
        if (active()) fail('A visszatekerési puffer nem indult el időben.');
      }, 40000);
    }
    function ready() {
      clearTimeout(session.bufferTimeout);
      clearTimeout(session.nativeTimeout);
      session.bufferTimeout = session.nativeTimeout = null;
    }
    function poll() {
      if (waiting || !active() || session.pendingLease) return;
      waiting = true;
      api('GET', bufferKey).then(function (state) {
        if (!active()) return;
        var buffer = (state.buffers || {})[session.uuid];
        if (!buffer || !buffer.ready || !/^\/logos\/lg-dispatcharr-ts\/[a-f0-9]{32}\/index\.m3u8$/.test(buffer.url)) {
          if ((state.refused || {})[session.uuid]) return fail('A visszatekerési puffer nem érhető el.');
          if (session.direct) {
            if (nativeAvailable() && buffer && buffer.started_at > 0 && Date.now() - buffer.started_at * 1000 >= 40000) {
              return keepNative(session, nativeOnly);
            }
            session.bufferSeek.duration = 0;
            deadline();
          }
          return;
        }
        var url = base + buffer.url;
        if (!session.direct) {
          ready();
          return prepareBuffer(session, url);
        }
        var request = session.bufferSeek;
        if (request.hold && request.manifest === url && Date.now() - request.checkedAt < 4000) return;
        return bufferDuration(url).then(function (duration) {
          if (!active() || session.bufferSeek !== request) return;
          request.duration = duration;
          if (duration === null) return deadline();
          var limits = range();
          if (!request.hold && limits) {
            var earliest = request.rewind ? Math.min(video.currentTime, limits[0]) : limits[0];
            if (duration < Math.min(bufferLag(request), limits[1] - earliest)) return keepNative(session, bufferStarting);
          }
          if (!duration) return deadline();
          ready();
          if (request.hold) {
            request.manifest = url;
            request.checkedAt = Date.now();
            return updatePosition();
          }
          prepareBuffer(session, url);
        });
      }).catch(function () {
        // A temporary API outage need not interrupt an already playing HLS URL.
        if (active() && session.direct) deadline();
      }).then(function () { waiting = false; });
    }
    deadline();
    poll();
  }

  function programmeTime(session) {
    var now = Date.now();
    if (!session.started || !video.seekable.length) return now;
    var edge = video.seekable.end(video.seekable.length - 1);
    var live = edge - video.currentTime <= 8;
    if (live && !video.paused) {
      session.programmeOrigin = null;
      return now;
    }
    // HLS advances the edge in whole segments. Anchor once per media
    // timeline and follow the frame, even when paused across a boundary.
    if (session.programmeOrigin == null) {
      session.programmeOrigin = now - (live ? video.currentTime : edge) * 1000;
    }
    return session.programmeOrigin + video.currentTime * 1000;
  }

  function earlierProgramme(session, at) {
    var found = currentProgramme(session.pastEntries || [], session.epgId, at);
    if (found || Date.now() < session.retryGuideAt) return found;
    session.retryGuideAt = Date.now() + 60000;
    liveProgrammeGrid(session.liveChannel, at).then(function (entries) {
      if (playSession !== session) return;
      var now = Date.now();
      var from = Math.min(at, now - 2 * 3600000);
      session.pastEntries = entries.filter(function (entry) {
        return entry.tvg_id === session.epgId && Date.parse(entry.end_time) > from && Date.parse(entry.start_time) <= now;
      });
      // A seek or Live may have changed the requested time during the fetch.
      updateProgramme();
    }).catch(function () {});
  }

  function updateProgramme() {
    var session = playSession;
    if (!session || !session.epgId || (session.bufferSeek && !session.bufferSeek.hold)) return;
    var at = programmeTime(session);
    if (!session.entries) return;
    var programme = currentProgramme(session.entries, session.epgId, at);
    if (!programme && at < Date.now() - 8000) programme = earlierProgramme(session, at);
    if ((programme && programme.entry) !== (session.programme && session.programme.entry)) {
      var previous = session.programme;
      session.programme = programme;
      $('restart').hidden = !(session.liveChannel.sweet && programme && programme.entry.replay);
      $('programme').hidden = !programme || !session.showProgramme;
      if (programme) {
        var entry = programme.entry;
        if (!previous || previous.entry.id !== entry.id || previous.entry.title !== entry.title ||
            previous.entry.sub_title !== entry.sub_title || previous.entry.description !== entry.description) {
          $('programme-title').textContent = entry.title || entry.sub_title || 'Műsor';
          $('programme-description').textContent = (entry.description || entry.sub_title || '').replace(/(?:\\r)?\\n/g, '\n');
          $('programme-description').hidden = !$('programme-description').textContent;
          $('programme-description').scrollTop = 0;
        }
        $('programme-start').textContent = clock(programme.start);
        $('programme-end').textContent = clock(programme.end);
      }
      markPlayerRecordings();
    }
    if (!programme || $('programme').hidden) return;
    var total = programme.end - programme.start;
    var elapsed = at - programme.start;
    $('programme-timeline').value = 100 * elapsed / total;
    $('programme-elapsed').textContent = 'Eltelt ' + Math.floor(elapsed / 60000) + ' / ' + Math.ceil(total / 60000) + ' perc';
  }

  function refreshProgramme(session) {
    var now = new Date();
    var grid = session.liveChannel.sweet ? liveProgrammeGrid(session.liveChannel) : programmeGrid(now, new Date(now.getTime() + 60000));
    grid.then(function (entries) {
      if (playSession !== session) return;
      session.entries = entries.filter(function (entry) { return entry.tvg_id === session.epgId; });
    }).catch(function () {
      // Keep using valid cached entries during a temporary guide outage.
      if (!session.entries) session.entries = [];
    }).then(function () {
      if (playSession !== session) return;
      updateProgramme();
      var live = currentProgramme(session.entries, session.epgId, Date.now());
      var delay = live ? Math.max(1000, live.end - Date.now()) : 60000;
      session.programmeRefresh = setTimeout(function () { refreshProgramme(session); }, Math.min(delay, 60000));
    });
  }

  function startSweet(session) {
    SweetTV.open(session.sweet, session.replay).then(function (media) {
      if (playSession !== session) return;
      if (!media.dash) {
        // Catch-up is a separate programme player. Pause and rewind on
        // registered live HLS always use Dispatcharr, even across shows.
        if (!session.replay && session.server && session.server.uuid) {
          // A linked local replacement may have just failed. Buffer the
          // matching SWEET.TV feed without changing the DVR channel ID.
          var proxy = session.liveChannel.proxy;
          if (proxy && (proxy.streams || []).indexOf((session.server.streams || [])[0]) < 0) {
            session.uuid = proxy.uuid;
          }
          session.direct = true;
          session.pausedAt = null;
        }
        // Keep the original adaptive URL as the last option for this tune.
        session.hlsFallbacks = (media.variants || []).concat(media.url);
        return loadMedia(session, session.hlsFallbacks.shift());
      }
      if (!window.dashjs || (media.license && !navigator.requestMediaKeySystemAccess)) {
        throw new Error('A tévén nem érhető el a szükséges DASH-lejátszó vagy a Widevine.');
      }
      var dash = window.dashjs.MediaPlayer().create();
      session.dash = dash;
      dash.on(window.dashjs.MediaPlayer.events.ERROR, function () {
        playerError(session, 'Az adás vagy a SWEET.TV lejátszási licence nem érhető el.');
      });
      dash.initialize(video, null, true);
      dash.updateSettings({ streaming: { abr: { initialRepresentationRatio: { video: 1 } } } });
      if (media.license) dash.setProtectionData({ 'com.widevine.alpha': { serverURL: media.license } });
      dash.attachSource(media.url);
    }).catch(function (error) { playerError(session, error.message); });
  }

  function recordingServer(channel) {
    // When streams have been linked, the original ID keeps the guide,
    // timers and server-side backups. Otherwise prefer the registered proxy.
    var first = channel.servers[0];
    var proxy = channel.proxy;
    if (!proxy || first.directUrl) return first;
    var linked = (proxy.streams || []).some(function (id) { return (first.streams || []).indexOf(id) >= 0; });
    return linked ? first : proxy;
  }

  function liveSources(channel, replay) {
    var sources = [];
    if (channel.sweet) sources.push({ sweet: channel.sweet, server: recordingServer(channel) });
    if (replay) return sources;
    // Keep known working local replacements fast. A registered channel
    // with an ordered stream list already covers all of its linked backups.
    var covered = [];
    channel.servers.forEach(function (row) {
      var streams = row.streams || [];
      if (streams.length && streams.every(function (id) { return covered.indexOf(id) >= 0; })) return;
      covered = covered.concat(streams);
      if (row.directUrl && streams.length > 1 && channel.sweet) {
        sources.unshift({ server: row });
        sources.push({ server: row, bufferOnly: true });
      } else sources.push({ server: row });
    });
    return sources;
  }

  function usesProxy(channel, server) {
    return channel.proxy && server && (server.uuid === channel.proxy.uuid ||
      (channel.proxy.streams || []).indexOf((server.streams || [])[0]) >= 0);
  }

  function proxyBuffer(session) {
    var channel = session.liveChannel;
    return channel.proxy && (session.uuid === channel.proxy.uuid || usesProxy(channel, session.server));
  }

  function releaseBuffer(session) {
    if (session.pendingLease) {
      clearTimeout(session.pendingLease.timer);
      session.pendingLease = null;
    }
    if (!session.heartbeat) return;
    clearInterval(session.heartbeat);
    session.heartbeat = null;
    var released = writeLease(null).catch(function () {});
    if (proxyBuffer(session)) {
      // The PUT only clears the request. The worker polls every 300 ms,
      // allows FFmpeg 2 s to exit and the TS proxy may not notice until
      // the next 4 s segment. Avoid sending the new UUID into failover.
      releasedProxy = { uuid: session.uuid, readyAt: released.then(function () { return Date.now() + 6500; }) };
    }
  }

  function leaseBuffer(session) {
    if (session.pendingLease || session.heartbeat) return;
    if (!releasedProxy || releasedProxy.uuid === session.uuid || !proxyBuffer(session)) {
      return startLease(session);
    }
    // Direct playback continues independently. Retuning during this
    // interval must not start a stale buffer or reset the release time.
    var pending = {};
    session.pendingLease = pending;
    releasedProxy.readyAt.then(function (at) {
      if (session.pendingLease !== pending) return;
      function start() {
        if (playSession !== session || session.pendingLease !== pending) return;
        session.pendingLease = null;
        startLease(session);
      }
      var remaining = at - Date.now();
      if (remaining > 0) pending.timer = setTimeout(start, remaining);
      else start();
    });
  }

  function startLease(session) {
    if (proxyBuffer(session)) releasedProxy = null;
    writeLease(session.uuid).then(function () {
      if (playSession !== session || !session.heartbeat) return;
      if (session.direct && session.bufferSeek) watchBuffer(session);
      else if (!session.direct && !session.sweet) watchBuffer(session);
    }, function (error) {
      if (!session.direct && !session.sweet && !session.url) playerError(session, error.message);
    });
    session.heartbeat = setInterval(function () { writeLease(session.uuid).catch(function () {}); }, 15000);
  }

  function updateSweetLease(session) {
    // The proxy has one slot. Yield a background buffer to a timer on a
    // different UUID before Dispatcharr tries to open its preferred stream.
    // A recorder on our own UUID can share the running TS stream.
    var now = Date.now();
    var reserved = session.liveChannel.proxy && Object.keys(recordingsByChannel).some(function (id) {
      var station = catalogue.byId[id];
      if (!station || !station.proxy) return false;
      return recordingsByChannel[id].some(function (rec) {
        if (rec.end <= now || rec.start > now + 15000) return false;
        var target = station.servers.find(function (row) { return row.id === rec.recording.channel; });
        return usesProxy(station, target) && target.uuid !== session.uuid;
      });
    });
    if (reserved) {
      releaseBuffer(session);
      if (session.bufferSeek) keepNative(session, 'Felvétel miatt csak a tévé puffere érhető el.');
    } else if (!session.heartbeat && !session.pendingLease) {
      session.bufferError = '';
      leaseBuffer(session);
    }
  }

  function playLive(channel, minimized, replay, offset, alternatives) {
    if (!alternatives && playSession && playSession.channel === channel.id && !playSession.replay && !replay) {
      if (!minimized) expandPlayer();
      return;
    }
    if (playSession) closePlayer();
    showChannel(channel);
    var sources = alternatives || liveSources(channel, replay);
    var source = sources.shift();
    var title = channel.number + '   ' + channel.name;
    var session = beginPlayer(replay ? title + ' · ' + replay.title : title, channel, minimized, source);
    session.alternatives = sources;
    if (replay) {
      session.replay = replay;
      session.replayOffset = offset || 0;
      $('forward').disabled = channel.noForward;
      $('record').hidden = true;
    }
    if (alternatives) $('position').textContent = 'Másik forrás indítása…';
    // Each attempt has a fresh session. Late API, media and buffer events
    // from a failed source cannot replace the next source or its deadline.
    var startupLimit = channel.proxy ? 35000 : 20000;
    if (session.sweet) startupLimit = sources.length ? 8000 : 20000;
    watchStartup(session, startupLimit);
    if (session.sweet) startSweet(session);
    else {
      if (!source.bufferOnly) session.directUrl = source.server.directUrl;
      if (session.directUrl) startDirect(session);
      else if (proxyBuffer(session) && !SweetTV.connected()) {
        $('position').textContent = 'Szerveres indítás… A gyorsabb váltáshoz jelentkezz be a SWEET.TV-fiók menüben.';
      }
      leaseBuffer(session);
    }
    if (!replay) {
      session.epgId = channelEpgId(channel);
      if (session.epgId) refreshProgramme(session);
      session.programmeClock = setInterval(function () {
        updateProgramme();
        // On webOS the seekable window grows without progress events during pause.
        if (playSession === session && video.paused && !$('transport').hidden) updatePosition();
      }, 1000);
    }
  }

  function recordingPath(rec) {
    // A recording can finish while the native player still has its HLS URL.
    rec = recordingList.find(function (item) { return item.id === rec.id; }) || rec;
    var meta = rec.custom_properties || {};
    var suffix = meta.status === 'recording' || /\/hls\//.test(meta.file_url) ? '/hls/index.m3u8' : '/file/';
    return recordings + rec.id + suffix;
  }

  function loadRecording(session) {
    session.loadingRecording = true;
    clearTimeout(session.seekTimer);
    $('pause').disabled = true;
    $('position').textContent = 'Felvétel betöltése…';
    video.pause();
    token().then(function (value) {
      if (playSession !== session) return;
      session.recordingPath = recordingPath(session.recording);
      session.mediaToken = value;
      session.loadingRecording = false;
      var url = base + session.recordingPath + '?token=' + encodeURIComponent(value);
      if (session.url === url) throw new Error('A felvétel lejátszását nem sikerült folytatni.');
      loadMedia(session, url);
    }).catch(function (error) { playerError(session, error.message); });
  }

  function playRecording(rec, title, fromStart) {
    if (playSession) closePlayer();
    var session = beginPlayer(title, null);
    session.recording = rec;
    session.recordingTime = 0;
    session.recordingPaused = false;
    if (fromStart) session.bufferSeek = { position: 0, paused: false };
    loadRecording(session);
  }

  function refreshRecording(session, failed) {
    // API refreshes don't change the token embedded in the native video URL.
    var stale = session.mediaToken !== accessToken || Date.now() >= accessUntil ||
      session.recordingPath !== recordingPath(session.recording);
    if (!stale) {
      // webOS doesn't expose the HTTP status of a failed media request.
      if (!failed || session.recordingRetried) return false;
      accessUntil = 0;
    }
    session.recordingRetried = true;
    if (!session.bufferSeek) {
      session.bufferSeek = { position: session.recordingTime, paused: session.recordingPaused };
    }
    loadRecording(session);
    return true;
  }

  function range() {
    if (video.seekable.length) return [video.seekable.start(0), video.seekable.end(video.seekable.length - 1)];
    if (isFinite(video.duration) && video.duration > 0) return [0, video.duration];
    return null;
  }

  function durationLabel(seconds) {
    var total = Math.max(0, Math.round(seconds));
    var min = Math.floor(total / 60);
    var sec = total % 60;
    return min + ':' + (sec < 10 ? '0' : '') + sec;
  }

  function updatePosition() {
    var session = playSession;
    if (!session || session.loadingRecording || video.error || video.readyState < 1) return;
    var size = video.videoWidth && video.videoHeight ? video.videoWidth + '×' + video.videoHeight : '';
    if ($('resolution').textContent !== size) $('resolution').textContent = size;
    $('timeline').hidden = session.direct === true;
    if (session.direct) {
      $('pause').textContent = playbackPaused(session) ? 'Folytatás' : 'Szünet';
      $('pause').disabled = false;
      var pending = session.bufferSeek;
      var status = session.bufferError || (video.paused ? 'Élő adás szünetel' : 'Élő adás');
      if (session.bufferError && video.seekable.length) {
        var native = range();
        if (video.paused) status += ' · Szünet';
        if (video.currentTime <= native[0] + 1) status += ' · A puffer eleje';
        if (directLag() >= 8) status += ' · −' + durationLabel(directLag());
        status += ' · ' + durationLabel(native[1] - native[0]) + ' elérhető';
      }
      if (pending) {
        status = 'Puffer betöltése…';
        if (pending.hold && pending.duration) {
          status = 'Puffer · Szünet · −' + durationLabel(bufferLag(pending)) + ' az élő adástól · ' +
            durationLabel(pending.duration) + ' elérhető';
          $('timeline').hidden = false;
          $('timeline').value = 100 * Math.max(0, 1 - bufferLag(pending) / pending.duration);
        }
      }
      $('position').textContent = status;
      return;
    }
    var limits = range();
    if (session.replay && session.started && limits && session.replayOffset !== undefined && video.readyState >= 2) {
      // webOS starts an in-progress archive at the live edge. Seek only once
      // the new timeline is playing, including an explicit seek to zero.
      var offset = session.liveChannel.noForward ? 0 : session.replayOffset;
      session.replayOffset = undefined;
      var target = Math.min(limits[1], limits[0] + offset);
      if (Math.abs(video.currentTime - target) > 0.5) video.currentTime = target;
    }
    var request = session.bufferSeek;
    if (request && limits && (session.recording || video.seekable.length)) {
      if (request.target === undefined) {
        if (session.recording) request.target = Math.max(limits[0], Math.min(limits[1], request.position));
        else request.target = bufferTarget(request, limits);
        video.currentTime = request.target;
      }
      if (!video.seeking && video.readyState >= 2) {
        clearTimeout(session.seekTimer);
        session.bufferSeek = null;
        if (session.recording) session.recordingPaused = request.paused;
        if (!request.paused) playVideo();
        else if (!video.paused) video.pause();
      }
    }
    if (session.bufferSeek) return;
    if (session.recording && !video.seeking) session.recordingTime = video.currentTime;
    $('pause').textContent = video.paused ? 'Folytatás' : 'Szünet';
    $('pause').disabled = false;
    if (session.sweet) {
      $('timeline').hidden = !limits;
      $('position').textContent = session.replay ? 'SWEET.TV · Visszanézés' : 'SWEET.TV · Élő adás';
    }
    if (!limits) return;
    var behind = Math.max(0, limits[1] - video.currentTime);
    $('timeline').value = limits[1] > limits[0] ? 100 * (video.currentTime - limits[0]) / (limits[1] - limits[0]) : 0;
    if (session.replay) {
      if (session.started && !video.seeking) session.replayTime = Math.max(0, video.currentTime - limits[0]);
      $('position').textContent = 'Visszanézés · ' + durationLabel(Math.max(0, video.currentTime - limits[0])) +
        ' / ' + durationLabel(limits[1] - limits[0]) + (session.liveChannel.noForward ? ' · Előretekerés letiltva' : '');
      return;
    }
    var position = behind < 8 ? 'Élő adás' : '−' + durationLabel(behind) + ' az élő adástól';
    if (!session.uuid) position = durationLabel(video.currentTime) + ' / ' + durationLabel(limits[1]);
    else if (session.sweet) position = 'SWEET.TV · ' + position;
    else {
      if (video.currentTime <= limits[0] + 1) position = 'A puffer eleje · −' + durationLabel(behind);
      position = 'Puffer · ' + position + ' · ' + durationLabel(limits[1] - limits[0]) + ' elérhető';
    }
    $('position').textContent = position;
  }

  function showTransport() {
    if (!playSession || playSession.minimized) return;
    $('transport').hidden = false;
    clearTimeout(overlayTimer);
    if (playSession.uuid) {
      playSession.showProgramme = true;
      $('programme').hidden = !playSession.programme;
      overlayTimer = setTimeout(function () {
        playSession.showProgramme = false;
        $('programme').hidden = true;
        if (playSession.started && !video.paused && !$('controls').contains(document.activeElement)) {
          $('transport').hidden = true;
        }
      }, 5000);
    } else if (!video.paused && !$('controls').contains(document.activeElement)) {
      overlayTimer = setTimeout(function () { $('transport').hidden = true; }, 9000);
    }
    updatePosition();
    updateProgramme();
  }

  function directLag() {
    var limits = range();
    return limits ? Math.max(0, limits[1] - video.currentTime) : 0;
  }

  function requestBuffer(session, behind, paused, at, hold) {
    session.bufferError = '';
    session.bufferSeek = {
      behind: Math.max(3, behind), paused: paused, at: at || Date.now(), hold: hold, rewind: !hold
    };
    if (session.sweet) {
      updateSweetLease(session);
      if (!session.bufferSeek) return;
      // The old channel still owns the server slot. Use the already
      // playable TV window without cancelling the queued background lease.
      if (session.pendingLease && !hold && video.seekable.length) {
        return keepNative(session, bufferStarting);
      }
    }
    $('position').textContent = 'Puffer betöltése…';
    watchBuffer(session);
  }

  function seek(delta, live) {
    var session = playSession;
    if (!session) return;
    if (live) session.programmeOrigin = null;
    if (session.replay && live) return playLive(session.liveChannel, session.minimized);
    if (session.replay && delta > 0 && session.liveChannel.noForward) return showTransport();
    if (live && session.sweet && session.direct) {
      session.bufferSeek = null;
      session.pausedAt = null;
      session.bufferError = '';
      stopBufferWatch(session);
      var edge = range();
      if (edge) video.currentTime = Math.max(edge[0], edge[1] - 3);
      playVideo();
    } else if (live && session.directUrl) {
      if (!session.direct || video.paused || session.bufferSeek) startDirect(session);
    } else if (session.direct) {
      var pending = session.bufferSeek;
      if (pending) {
        pending.behind = Math.max(3, bufferLag(pending) - delta);
        pending.at = Date.now();
        pending.hold = false;
        pending.rewind = delta < 0;
        watchBuffer(session);
      } else if (delta < 0) {
        var paused = session.pausedAt !== null;
        requestBuffer(session, (paused ? session.pauseLag : directLag()) - delta, video.paused, session.pausedAt);
      } else if (delta > 0) {
        var nativeRange = range();
        if (nativeRange && video.currentTime < nativeRange[1] - 3) {
          video.currentTime = Math.min(nativeRange[1] - 3, video.currentTime + delta);
          session.bufferError = '';
          if (video.paused) {
            session.pauseLag = directLag();
            session.pausedAt = Date.now();
          }
        }
      }
    } else if (session.bufferSeek) {
      var request = session.bufferSeek;
      if (session.recording) request.position = Math.max(0, request.position + delta);
      else {
        request.behind = live ? 3 : Math.max(3, request.behind - delta);
        if (live) {
          request.at = null;
          request.paused = false;
        }
      }
      request.target = undefined;
      updatePosition();
    } else {
      var limits = range();
      if (limits) {
        if (session.sweet && !session.replay && delta < 0 && video.currentTime + delta < limits[0] &&
            session.programme && session.programme.entry.replay && !session.liveChannel.noForward) {
          var offset = (Date.now() - session.programme.start) / 1000 - directLag() + delta;
          if (offset > video.currentTime - limits[0]) {
            return playLive(session.liveChannel, session.minimized, session.programme.entry, offset);
          }
        }
        var end = session.uuid && !session.replay ? limits[1] - 3 : limits[1];
        var target = Math.max(limits[0], Math.min(end, live ? end : video.currentTime + delta));
        if (session.recording) {
          session.recordingTime = target;
          session.recordingPaused = video.paused;
        }
        if (!session.recording || !refreshRecording(session)) video.currentTime = target;
        if (live && video.paused) playVideo();
      }
    }
    showTransport();
  }

  function togglePause() {
    var session = playSession;
    if (!session) return;
    if (!session.direct && session.bufferSeek) {
      session.bufferSeek.paused = !session.bufferSeek.paused;
    } else if (video.readyState >= 1) {
      if (session.recording) {
        session.recordingPaused = !video.paused;
        session.recordingTime = video.currentTime;
        if (session.recordingPaused) video.pause();
        else if (!refreshRecording(session)) playVideo();
      } else if (video.paused) {
        if (session.direct && session.pausedAt !== null) {
          if (session.bufferSeek) {
            session.bufferSeek.paused = !session.bufferSeek.paused;
            session.bufferSeek.hold = false;
            watchBuffer(session);
          } else requestBuffer(session, session.pauseLag, false, session.pausedAt);
        } else playVideo();
      } else {
        video.pause();
        if (session.direct) {
          session.pauseLag = directLag();
          session.pausedAt = Date.now();
          if (session.bufferSeek) {
            session.bufferSeek.paused = true;
          } else requestBuffer(session, session.pauseLag, true, session.pausedAt, true);
        }
      }
    }
    showTransport();
  }

  ['loadedmetadata', 'loadeddata', 'canplay', 'timeupdate', 'progress', 'seeked', 'resize'].forEach(function (event) {
    video.addEventListener(event, function () {
      updatePosition();
      updateProgramme();
    });
  });
  ['playing', 'pause'].forEach(function (event) {
    video.addEventListener(event, function () {
      if (!playSession) return;
      if (event === 'playing') {
        clearTimeout(playSession.directTimer);
        if (playSession.uuid && !playSession.started) {
          playSession.started = true;
          clearTimeout(playSession.startTimer);
          // Start filling at the first frame, before the first remote
          // command. Failed starts and quality switches need no extra lease.
          if (playSession.direct && playSession.sweet) updateSweetLease(playSession);
          watchQuality(playSession);
          localStorage.setItem('lastChannel', String(playSession.channel));
          if (playSession.liveChannel.sweet) localStorage.setItem('lastSweetChannel', 'sweet-' + playSession.liveChannel.sweet);
          else localStorage.removeItem('lastSweetChannel');
          showTransport();
        }
      }
      if (playSession.uuid) updatePosition();
      else showTransport();
    });
  });
  video.addEventListener('ended', function () {
    if (playSession && playSession.replay && video.ended) {
      var channel = playSession.liveChannel;
      closePlayer();
      showChannel(channel, true);
      return;
    }
    if (playSession && playSession.recording && !playSession.loadingRecording && video.ended) closePlayer();
    else if (playSession && playSession.uuid && video.ended && !lowerQuality(playSession)) playerError(playSession, 'Az élő adás megszakadt.');
  });
  video.addEventListener('error', function () {
    var session = playSession;
    if (!session || session.loadingRecording || !video.error) return;
    if (session.sweet) {
      if (!lowerQuality(session)) playerError(session, 'A tévé nem tudta lejátszani ezt a SWEET.TV-adást.');
    } else if (session.direct) fallBackToBuffer(session);
    else if (session.recording) {
      if (!refreshRecording(session, true)) {
        playerError(session, 'A felvétel lejátszását nem sikerült folytatni.');
      }
    } else bufferPlaybackError(session);
  });
  $('rewind').onclick = function () { seek(-30); };
  $('forward').onclick = function () { seek(30); };
  $('pause').onclick = togglePause;
  $('edge').onclick = function () { seek(0, true); };
  $('restart').onclick = function () {
    if (playSession && playSession.liveChannel && playSession.liveChannel.sweet && playSession.programme && playSession.programme.entry.replay) {
      playLive(playSession.liveChannel, false, playSession.programme.entry);
    }
  };
  $('record').onclick = function () {
    if (!playSession || !playSession.uuid || $('record').hidden) return;
    // REC starts now even when the viewer is watching an earlier show.
    var live = currentProgramme(playSession.entries || [], playSession.epgId, Date.now());
    openSchedule(playSession.liveChannel, live && live.entry, playSession);
  };
  $('leave').onclick = backFromPlayer;
  $('live-tab').onclick = function () { selectTab('live', true); };
  $('account-tab').onclick = sweetAccount;
  $('guide-tab').onclick = function () { selectTab('guide', true); };
  $('dvr-tab').onclick = function () { selectTab('dvr'); };
  $('player').onmousemove = function () { if ($('transport').hidden) showTransport(); };
  $('video').onclick = function () {
    if (playSession && playSession.minimized) {
      expandPlayer();
      return;
    }
    focus(video);
    if (playSession && playSession.uuid) togglePause();
    else showTransport();
  };

  function buttons(parent) {
    return Array.prototype.filter.call(parent.querySelectorAll('button, input'), function (item) {
      return item.offsetWidth && !item.disabled;
    });
  }

  function step(list, active, offset) {
    var index = list.indexOf(active);
    focus(list[Math.max(0, Math.min(list.length - 1, index + offset))]);
  }

  function clearNumber() {
    clearTimeout(digitTimer);
    channelDigits = '';
    $('channel-entry').hidden = true;
  }

  function tuneNumber() {
    var number = Number(channelDigits);
    clearNumber();
    var channel = catalogue.byNumber[number];
    if (channel) playLive(channel, playSession && playSession.minimized);
    else {
      var feedback = $('channel-entry');
      feedback.textContent = 'Nincs ' + number + '. csatorna';
      feedback.hidden = false;
      digitTimer = setTimeout(clearNumber, 1300);
    }
  }

  function enterDigit(digit) {
    clearTimeout(digitTimer);
    channelDigits += digit;
    $('channel-entry').textContent = channelDigits;
    $('channel-entry').hidden = false;
    if (channelDigits.length >= String(catalogue.maxNumber).length || Number(channelDigits) * 10 > catalogue.maxNumber) tuneNumber();
    else digitTimer = setTimeout(tuneNumber, 1250);
  }

  document.addEventListener('keydown', function (event) {
    var key = event.keyCode;
    var direction = key === 37 || key === 38 ? -1 : 1;
    var active = document.activeElement;
    var digit = key >= 48 && key <= 57 ? key - 48 : (key >= 96 && key <= 105 ? key - 96 : null);
    if (key === 461 || key === 27) {
      if (event.repeat) { event.preventDefault(); return; }
      if (channelDigits) clearNumber();
      else if (!$('modal').hidden) closeSchedule();
      else if (playSession && !playSession.minimized) backFromPlayer();
      else if ($('history-back')) closeHistory();
      else if (tab !== 'live') selectTab('live', true);
      else if (playSession) expandPlayer();
      else if (window.webOS && window.webOS.platformBack) window.webOS.platformBack();
      else return;
    } else if (!$('modal').hidden) {
      if (active.tagName === 'INPUT' && key !== 38 && key !== 40) return;
      if (key >= 37 && key <= 40) step(buttons($('modal')), active, direction);
      else if (key === 13 && active.tagName === 'BUTTON') active.click();
      else return;
    } else if ((key === 33 || key === 34) && channels.length) {
      // webOS 4.4 delivers the remote's P+ and P− as Page Up and Page Down.
      if (!event.repeat) {
        clearNumber();
        var channelStep = key === 33 ? 1 : -1;
        var channel = playSession && channels.find(function (item) { return item.id === playSession.channel; });
        if (!channel) channel = currentChannel;
        var index = (channels.indexOf(channel) + channelStep + channels.length) % channels.length;
        playLive(channels[index], playSession && playSession.minimized);
      }
    } else if (digit !== null && channels.length) {
      if (!event.repeat) enterDigit(digit);
    } else if (key === 13 && channelDigits) {
      tuneNumber();
    } else if (playSession && !playSession.minimized) {
      if ($('controls').contains(active) && (key === 37 || key === 39)) {
        step(buttons($('controls')), active, direction);
      } else if (key === 13) {
        if (!event.repeat) {
          if ($('controls').contains(active)) active.click();
          else togglePause();
        }
      } else if (key === 37 || key === 227 || key === 412) seek(-30);
      else if (key === 39 || key === 228 || key === 417) seek(30);
      else if (key === 179 || (key === 19 && !playbackPaused(playSession)) ||
        (key === 415 && playbackPaused(playSession))) togglePause();
      else if (key === 38 || key === 40) {
        if ($('controls').contains(active)) focus(video);
        else {
          $('transport').hidden = false;
          focus($('pause').disabled ? $('leave') : $('pause'));
        }
        showTransport();
      }
      else if (key === 416 && !$('record').hidden) {
        if (!event.repeat && !savePending) {
          $('record').click();
          if (scheduleRequest) $('confirm').click();
        }
      }
      else if (key === 413) closePlayer();
      else return;
    } else if (key === 13 && active.tagName === 'BUTTON') {
      active.click();
    } else if (key >= 37 && key <= 40) {
      var nav = $('navigation');
      var list = $('channels');
      var detail = $('detail');
      if (nav.contains(active)) {
        if (key === 40) focus(list.hidden ? buttons(detail)[0] : list.querySelector('.selected'));
        else if (key === 37 || key === 39) step(buttons(nav), active, direction);
      } else if (list.contains(active)) {
        if (key === 39) focus(buttons(detail)[0]);
        else if (key === 37 || (key === 38 && active === list.firstElementChild)) focus($(tab + '-tab'));
        else step(buttons(list), active, direction);
      } else if (detail.contains(active)) {
        var items = buttons(detail);
        if (key === 37) focus(list.hidden ? $(tab + '-tab') : list.querySelector('.selected'));
        else if (key === 38 && active === items[0]) focus($(tab + '-tab'));
        else step(items, active, direction);
      } else focus($(tab + '-tab'));
    } else return;
    event.preventDefault();
  });

  function lastChannel() {
    var id = localStorage.getItem('lastChannel');
    if (!id) return null;
    return catalogue.byId[id] || catalogue.byId[localStorage.getItem('lastSweetChannel')];
  }

  function resumeApp() {
    if (document.hidden || !channels.length) return;
    pollRecordings();
    var channel = lastChannel();
    if (!playSession && channel && $('modal').hidden) playLive(channel);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      clearNumber();
      if (playSession) closePlayer();
    } else resumeApp();
  });
  document.addEventListener('webOSRelaunch', resumeApp);
  window.addEventListener('pagehide', function () { if (playSession) closePlayer(); });
  window.addEventListener('pageshow', resumeApp);
  message('Csatornák betöltése…');
  var dispatch = Promise.all([allRows('/api/channels/channels/?page_size=250'),
    allRows('/api/epg/epgdata/').catch(function () { return []; }), loadSources()]).then(function (result) {
    result[1].forEach(function (entry) { epgById[entry.id] = entry.tvg_id; });
    setInterval(pollRecordings, 5000);
    return orderChannels(result[0], result[2]);
  }).catch(function (error) {
    dispatchError = error;
    return [];
  });
  Promise.all([dispatch, loadSweet().catch(function (error) {
    sweetError = error;
    return [];
  })]).then(function (lists) {
    dispatchChannels = lists[0];
    sweetChannels = lists[1];
    rebuildChannels();
    if (tab === 'account') return;
    selectTab('live', true);
    if (!channels.length) focus($('account-tab'));
    resumeApp();
  });
}());
