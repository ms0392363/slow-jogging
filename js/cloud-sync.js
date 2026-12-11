(function (global) {
  'use strict';

  var SlowJog = (global.SlowJog = global.SlowJog || {});
  var Storage = SlowJog.Storage;

  var PAIR_PREFIX = 'SJPAIR:';
  var pushTimer = null;
  var syncInFlight = false;
  var queuedPush = false;
  var lastPullAttemptAt = 0;
  var currentSyncStatus = 'unconfigured'; // 'unconfigured' | 'idle' | 'syncing' | 'synced' | 'offline' | 'error'
  var lastSyncError = '';
  var statusListeners = [];

  function notifyStatus(status, errMsg) {
    currentSyncStatus = status;
    lastSyncError = errMsg || '';
    statusListeners.forEach(function (fn) {
      try {
        fn(currentSyncStatus, lastSyncError);
      } catch (e) {}
    });
  }

  function onStatusChange(fn) {
    if (typeof fn === 'function') {
      statusListeners.push(fn);
    }
  }

  function parseIsoMs(iso) {
    if (!iso) return 0;
    var ms = Date.parse(String(iso));
    return isNaN(ms) ? 0 : ms;
  }

  function normalizeWorkerUrl(url) {
    var s = String(url || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) {
      s = 'https://' + s;
    }
    return s.replace(/\/+$/, '');
  }

  function getConfig(state) {
    var cfg = (state && state.settings && state.settings.cloudSync) || {};
    return {
      workerUrl: normalizeWorkerUrl(cfg.workerUrl),
      token: String(cfg.token || '').trim(),
      autoSync: cfg.autoSync !== false,
      lastSyncAt: String(cfg.lastSyncAt || '')
    };
  }

  function isConfigured(state) {
    var cfg = getConfig(state);
    return Boolean(cfg.workerUrl);
  }

  function buildHeaders(cfg) {
    var headers = { 'Content-Type': 'application/json' };
    if (cfg && cfg.token) {
      headers['X-Couple-Token'] = cfg.token;
    }
    return headers;
  }

  function stripSecretsForUpload(state) {
    var copy = JSON.parse(JSON.stringify(state));
    if (copy.settings && copy.settings.cloudSync) {
      delete copy.settings.cloudSync;
    }
    return copy;
  }

  function mergeTombstoneMap(a, b) {
    var out = {};
    var srcA = a && typeof a === 'object' ? a : {};
    var srcB = b && typeof b === 'object' ? b : {};
    Object.keys(srcA).forEach(function (k) {
      out[k] = String(srcA[k] || '');
    });
    Object.keys(srcB).forEach(function (k) {
      var tb = String(srcB[k] || '');
      if (!out[k] || parseIsoMs(tb) >= parseIsoMs(out[k])) {
        out[k] = tb;
      }
    });
    return out;
  }

  function mergeEntityList(localList, remoteList, deletedMap, timeField, sortDesc) {
    var map = {};
    function addItem(item, preferOnTie) {
      if (!item || typeof item !== 'object' || !item.id) return;
      var id = String(item.id);
      var prev = map[id];
      var itemMs = parseIsoMs(item.updatedAt || item[timeField]);
      if (!prev) {
        map[id] = item;
        return;
      }
      var prevMs = parseIsoMs(prev.updatedAt || prev[timeField]);
      if (itemMs > prevMs || (itemMs === prevMs && preferOnTie)) {
        map[id] = item;
      }
    }

    if (Array.isArray(remoteList)) {
      remoteList.forEach(function (item) {
        addItem(item, false);
      });
    }
    if (Array.isArray(localList)) {
      localList.forEach(function (item) {
        addItem(item, true);
      });
    }

    var result = [];
    Object.keys(map).forEach(function (id) {
      var item = map[id];
      var delIso = deletedMap && deletedMap[id];
      if (delIso) {
        var delMs = parseIsoMs(delIso);
        var itemMs = parseIsoMs(item.updatedAt || item[timeField]);
        if (delMs >= itemMs) return;
      }
      result.push(item);
    });

    result.sort(function (a, b) {
      var ta = parseIsoMs(a[timeField] || a.updatedAt);
      var tb = parseIsoMs(b[timeField] || b.updatedAt);
      if (tb !== ta) return sortDesc ? tb - ta : ta - tb;
      return String(b.id).localeCompare(String(a.id));
    });

    return result;
  }

  /**
   * Smart record-level merge between local state and remote cloud state.
   * Never drops unsynced runs/rewards from either device and always preserves local cloudSync credentials.
   */
  function mergeStates(localRaw, remoteRaw) {
    var local = Storage.hydrateState(localRaw);
    var localCloudCfg = JSON.parse(JSON.stringify(local.settings.cloudSync));

    if (!remoteRaw || typeof remoteRaw !== 'object') {
      local.settings.cloudSync = localCloudCfg;
      return local;
    }

    var remote = Storage.hydrateState(remoteRaw);
    var mergedDeletedIds = {
      records: mergeTombstoneMap(local.deletedIds && local.deletedIds.records, remote.deletedIds && remote.deletedIds.records),
      customRewards: mergeTombstoneMap(local.deletedIds && local.deletedIds.customRewards, remote.deletedIds && remote.deletedIds.customRewards),
      redeemedRewards: mergeTombstoneMap(local.deletedIds && local.deletedIds.redeemedRewards, remote.deletedIds && remote.deletedIds.redeemedRewards)
    };

    var mergedRecords = mergeEntityList(local.records, remote.records, mergedDeletedIds.records, 'createdAt', true);
    var mergedCustomRewards = mergeEntityList(local.customRewards, remote.customRewards, mergedDeletedIds.customRewards, 'createdAt', false);
    var mergedRedeemedRewards = mergeEntityList(local.redeemedRewards, remote.redeemedRewards, mergedDeletedIds.redeemedRewards, 'redeemedAt', true);

    var localSetMs = parseIsoMs(local.settingsUpdatedAt || local.updatedAt);
    var remoteSetMs = parseIsoMs(remote.settingsUpdatedAt || remote.updatedAt);
    var useRemoteSettings = remoteSetMs > localSetMs;

    var localMetMs = parseIsoMs(local.metronomeUpdatedAt || local.updatedAt);
    var remoteMetMs = parseIsoMs(remote.metronomeUpdatedAt || remote.updatedAt);
    var useRemoteMetronome = remoteMetMs > localMetMs;

    var localPreMs = parseIsoMs(local.presetsUpdatedAt || local.updatedAt);
    var remotePreMs = parseIsoMs(remote.presetsUpdatedAt || remote.updatedAt);
    var useRemotePresets = remotePreMs > localPreMs;

    var mergedSettings = useRemoteSettings
      ? Object.assign({}, local.settings, remote.settings)
      : Object.assign({}, remote.settings, local.settings);
    mergedSettings.cloudSync = localCloudCfg;

    var latestMs = Math.max(parseIsoMs(local.updatedAt), parseIsoMs(remote.updatedAt));

    var combined = {
      version: Math.max(local.version || 2, remote.version || 2),
      updatedAt: latestMs > 0 ? new Date(latestMs).toISOString() : new Date().toISOString(),
      settingsUpdatedAt: useRemoteSettings
        ? (remote.settingsUpdatedAt || remote.updatedAt || '')
        : (local.settingsUpdatedAt || local.updatedAt || ''),
      metronomeUpdatedAt: useRemoteMetronome
        ? (remote.metronomeUpdatedAt || remote.updatedAt || '')
        : (local.metronomeUpdatedAt || local.updatedAt || ''),
      presetsUpdatedAt: useRemotePresets
        ? (remote.presetsUpdatedAt || remote.updatedAt || '')
        : (local.presetsUpdatedAt || local.updatedAt || ''),
      settings: mergedSettings,
      metronome: useRemoteMetronome ? remote.metronome : local.metronome,
      presets: useRemotePresets ? remote.presets : local.presets,
      records: mergedRecords,
      customRewards: mergedCustomRewards,
      redeemedRewards: mergedRedeemedRewards,
      deletedIds: mergedDeletedIds
    };

    return Storage.hydrateState(combined);
  }

  function stateContentSignature(state) {
    var clean = stripSecretsForUpload(state);
    delete clean.updatedAt;
    return JSON.stringify(clean);
  }

  function fetchWithTimeout(url, options, timeoutMs) {
    var ms = timeoutMs || 12000;
    if (typeof AbortController === 'function') {
      var ctrl = new AbortController();
      var timer = global.setTimeout(function () {
        ctrl.abort();
      }, ms);
      var opts = Object.assign({}, options, { signal: ctrl.signal });
      return fetch(url, opts).finally(function () {
        global.clearTimeout(timer);
      });
    }
    return fetch(url, options);
  }

  function testConnection(workerUrl, token) {
    var cleanUrl = normalizeWorkerUrl(workerUrl);
    if (!cleanUrl) {
      return Promise.reject(new Error('請先輸入 Cloudflare Worker 網址'));
    }
    return fetchWithTimeout(
      cleanUrl + '/api/health',
      {
        method: 'GET',
        headers: buildHeaders({ token: String(token || '').trim() })
      },
      10000
    ).then(function (res) {
      return res
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          if (!res.ok || !data.ok) {
            throw new Error((data && data.error) || '連線失敗（HTTP ' + res.status + '）');
          }
          return data;
        });
    });
  }

  /**
   * Two-way atomic sync:
   * - If pushFirst or local has pending edits / unsynced items -> PUT /api/sync (server merges & returns canonical state)
   * - Otherwise -> GET /api/sync, smart-merge locally, and if local had extra data remote lacks, follow up with PUT /api/sync
   */
  function syncNow(localState, options) {
    var opts = options || {};
    var cfg = getConfig(localState);
    if (!cfg.workerUrl) {
      notifyStatus('unconfigured');
      return Promise.reject(new Error('尚未設定雲端同步網址'));
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      notifyStatus('offline', '目前離線，資料已安全存在本機');
      return Promise.reject(new Error('目前無網路連線，稍後連上網路會自動同步'));
    }

    var shouldPushDirect = Boolean(opts.pushFirst || Storage.hasPendingSync());
    var beforeSig = stateContentSignature(localState);
    notifyStatus('syncing');

    function doPut(stateToUpload) {
      var payload = stripSecretsForUpload(stateToUpload);
      return fetchWithTimeout(
        cfg.workerUrl + '/api/sync',
        {
          method: 'PUT',
          headers: buildHeaders(cfg),
          body: JSON.stringify({ state: payload })
        },
        15000
      ).then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (!res.ok || !data.ok) {
              throw new Error((data && data.error) || '雲端同步失敗（HTTP ' + res.status + '）');
            }
            var merged = mergeStates(stateToUpload, data.state || null);
            merged.settings.cloudSync.lastSyncAt = new Date().toISOString();
            Storage.setPendingSync(false);
            notifyStatus('synced');
            return {
              state: merged,
              changed: stateContentSignature(merged) !== beforeSig,
              recordCount: merged.records.length,
              direction: 'push_merge'
            };
          });
      });
    }

    if (shouldPushDirect) {
      return doPut(localState).catch(function (err) {
        var offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        notifyStatus(offline ? 'offline' : 'error', err && err.message ? err.message : '雲端同步失敗');
        throw err;
      });
    }

    return fetchWithTimeout(
      cfg.workerUrl + '/api/sync',
      {
        method: 'GET',
        headers: buildHeaders(cfg)
      },
      12000
    )
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (!res.ok || !data.ok) {
              throw new Error((data && data.error) || '雲端讀取失敗（HTTP ' + res.status + '）');
            }
            var remoteState = data.state || null;
            var merged = mergeStates(localState, remoteState);

            // If remote was empty or lacked records/rewards that exist locally, push merged state up!
            var remoteMissingLocalData =
              !remoteState ||
              stateContentSignature(merged) !== stateContentSignature(Storage.hydrateState(remoteState));

            if (remoteMissingLocalData && (merged.records.length > 0 || merged.redeemedRewards.length > 0 || merged.customRewards.length > 0 || merged.updatedAt)) {
              return doPut(merged);
            }

            merged.settings.cloudSync.lastSyncAt = new Date().toISOString();
            Storage.setPendingSync(false);
            notifyStatus('synced');
            return {
              state: merged,
              changed: stateContentSignature(merged) !== beforeSig,
              recordCount: merged.records.length,
              direction: 'pull'
            };
          });
      })
      .catch(function (err) {
        var offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        notifyStatus(offline ? 'offline' : 'error', err && err.message ? err.message : '雲端讀取失敗');
        throw err;
      });
  }

  function scheduleSync(getStateFn, applyMergedStateFn, options) {
    var opts = options || {};
    var st = getStateFn();
    var cfg = getConfig(st);
    if (!cfg.workerUrl) {
      notifyStatus('unconfigured');
      return;
    }

    if (opts.markPending !== false) {
      Storage.setPendingSync(true);
    }

    if (!cfg.autoSync && !opts.force) {
      return;
    }

    if (pushTimer) {
      global.clearTimeout(pushTimer);
      pushTimer = null;
    }

    var delay = opts.immediate ? 80 : 1200;
    pushTimer = global.setTimeout(function () {
      pushTimer = null;
      runQueuedSync(getStateFn, applyMergedStateFn, { pushFirst: Boolean(opts.pushFirst !== false) });
    }, delay);
  }

  function runQueuedSync(getStateFn, applyMergedStateFn, opts) {
    if (syncInFlight) {
      queuedPush = true;
      return Promise.resolve(null);
    }
    syncInFlight = true;
    return syncNow(getStateFn(), opts)
      .then(function (result) {
        if (result && result.state && typeof applyMergedStateFn === 'function') {
          applyMergedStateFn(result);
        }
        return result;
      })
      .catch(function () {
        return null;
      })
      .finally(function () {
        syncInFlight = false;
        if (queuedPush) {
          queuedPush = false;
          runQueuedSync(getStateFn, applyMergedStateFn, { pushFirst: true });
        }
      });
  }

  function pullOnForeground(getStateFn, applyMergedStateFn, minCooldownMs) {
    var st = getStateFn();
    var cfg = getConfig(st);
    if (!cfg.workerUrl || !cfg.autoSync) return;
    var now = Date.now();
    var cooldown = minCooldownMs != null ? minCooldownMs : 6000;
    if (!Storage.hasPendingSync() && now - lastPullAttemptAt < cooldown) {
      return;
    }
    lastPullAttemptAt = now;
    runQueuedSync(getStateFn, applyMergedStateFn, { pushFirst: Storage.hasPendingSync() });
  }

  // ==================== Pairing Code & URL Helpers ====================
  function toBase64Url(str) {
    var utf8 = unescape(encodeURIComponent(str));
    return global.btoa(utf8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(b64) {
    var norm = String(b64 || '').replace(/-/g, '+').replace(/_/g, '/');
    while (norm.length % 4 !== 0) norm += '=';
    var bin = global.atob(norm);
    return decodeURIComponent(escape(bin));
  }

  function encodePairingPayload(workerUrl, token) {
    var cleanUrl = normalizeWorkerUrl(workerUrl);
    if (!cleanUrl) throw new Error('請先填寫 Worker 網址');
    var payload = JSON.stringify({ u: cleanUrl, t: String(token || '').trim() });
    return toBase64Url(payload);
  }

  function buildPairingCode(workerUrl, token) {
    return PAIR_PREFIX + encodePairingPayload(workerUrl, token);
  }

  function buildPairingUrl(workerUrl, token) {
    var encoded = encodePairingPayload(workerUrl, token);
    var base =
      global.location && global.location.origin && global.location.origin !== 'null'
        ? global.location.origin + global.location.pathname
        : 'index.html';
    return base + '#pair=' + encoded;
  }

  function decodePairingInput(rawInput) {
    var text = String(rawInput || '').trim();
    if (!text) return null;

    // Accept full URL with #pair=... or ?pair=...
    var hashMatch = text.match(/[#?&]pair=([A-Za-z0-9\-_=]+)/);
    if (hashMatch && hashMatch[1]) {
      text = hashMatch[1];
    } else if (text.indexOf(PAIR_PREFIX) === 0) {
      text = text.slice(PAIR_PREFIX.length).trim();
    }

    // Try raw JSON first
    if (text.charAt(0) === '{') {
      try {
        var obj = JSON.parse(text);
        var u = normalizeWorkerUrl(obj.u || obj.workerUrl);
        if (u) return { workerUrl: u, token: String(obj.t || obj.token || '').trim() };
      } catch (e) {}
    }

    try {
      var decoded = JSON.parse(fromBase64Url(text));
      var url = normalizeWorkerUrl(decoded.u || decoded.workerUrl);
      if (!url) return null;
      return {
        workerUrl: url,
        token: String(decoded.t || decoded.token || '').trim()
      };
    } catch (e) {
      return null;
    }
  }

  function consumePairingFromUrl() {
    if (!global.location) return null;
    var hash = global.location.hash || '';
    var search = global.location.search || '';
    var combined = hash.indexOf('pair=') >= 0 ? hash : search.indexOf('pair=') >= 0 ? search : '';
    if (!combined) return null;

    var parsed = decodePairingInput(combined);
    if (parsed && global.history && typeof global.history.replaceState === 'function') {
      try {
        var cleanUrl = global.location.pathname;
        if (search && search.indexOf('pair=') < 0) {
          cleanUrl += search;
        }
        global.history.replaceState(null, '', cleanUrl);
      } catch (e) {}
    }
    return parsed;
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    if (
      global.location &&
      global.location.protocol !== 'https:' &&
      global.location.hostname !== 'localhost' &&
      global.location.hostname !== '127.0.0.1'
    ) {
      return Promise.resolve(null);
    }
    return navigator.serviceWorker
      .register('./sw.js')
      .catch(function () {
        return null;
      });
  }

  SlowJog.Cloud = {
    getConfig: getConfig,
    isConfigured: isConfigured,
    normalizeWorkerUrl: normalizeWorkerUrl,
    mergeStates: mergeStates,
    testConnection: testConnection,
    syncNow: syncNow,
    scheduleSync: scheduleSync,
    pullOnForeground: pullOnForeground,
    buildPairingCode: buildPairingCode,
    buildPairingUrl: buildPairingUrl,
    decodePairingInput: decodePairingInput,
    consumePairingFromUrl: consumePairingFromUrl,
    registerServiceWorker: registerServiceWorker,
    onStatusChange: onStatusChange,
    getStatus: function () {
      return { status: currentSyncStatus, error: lastSyncError };
    }
  };
})(window);
