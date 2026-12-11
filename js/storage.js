(function (global) {
  'use strict';

  var SlowJog = (global.SlowJog = global.SlowJog || {});
  var DATA = SlowJog.DATA;

  var ACTIVE_SESSION_KEY = DATA.STORAGE_KEY + '_active_session';
  var PENDING_SYNC_KEY = DATA.STORAGE_KEY + '_pending_sync';

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatLocalDateKey(dateInput) {
    var d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (isNaN(d.getTime())) {
      d = new Date();
    }
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function parseLocalDateKey(key) {
    var parts = String(key || '').split('-');
    if (parts.length !== 3) return new Date();
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  }

  function clamp(val, min, max) {
    var n = Number(val);
    if (isNaN(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function normalizeDeletedMap(rawMap) {
    var out = {};
    if (!rawMap || typeof rawMap !== 'object') return out;
    Object.keys(rawMap).forEach(function (k) {
      if (k && rawMap[k]) {
        out[String(k)] = String(rawMap[k]);
      }
    });
    return out;
  }

  function hydrateState(raw) {
    var base = clone(DATA.DEFAULT_STATE);
    base.presets = clone(DATA.DEFAULT_PRESETS);

    if (!raw || typeof raw !== 'object') {
      return base;
    }

    base.version = Math.max(2, Number(raw.version) || 2);
    base.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : '';
    base.settingsUpdatedAt = typeof raw.settingsUpdatedAt === 'string' ? raw.settingsUpdatedAt : '';
    base.metronomeUpdatedAt = typeof raw.metronomeUpdatedAt === 'string' ? raw.metronomeUpdatedAt : '';
    base.presetsUpdatedAt = typeof raw.presetsUpdatedAt === 'string' ? raw.presetsUpdatedAt : '';

    if (raw.settings && typeof raw.settings === 'object') {
      var rawCloud = raw.settings.cloudSync;
      Object.assign(base.settings, raw.settings);
      base.settings.nickname = String(base.settings.nickname || '寶貝老婆').trim() || '寶貝老婆';
      base.settings.weeklyGoalRuns = clamp(base.settings.weeklyGoalRuns, 1, 7);
      base.settings.weightKg = clamp(base.settings.weightKg, 30, 150);
      base.settings.age = clamp(base.settings.age, 15, 85);
      base.settings.runnerPhotoIndex = clamp(
        base.settings.runnerPhotoIndex,
        0,
        Math.max(0, DATA.RUNNER_PHOTOS.length - 1)
      );
      var validStyle = (DATA.RUNNER_STYLES || []).some(function (s) {
        return s.id === base.settings.runnerStyle;
      });
      base.settings.runnerStyle = validStyle
        ? base.settings.runnerStyle
        : (DATA.RUNNER_STYLES && DATA.RUNNER_STYLES[0] ? DATA.RUNNER_STYLES[0].id : 'real');
      if (!Array.isArray(base.settings.customBannerQuotes)) {
        base.settings.customBannerQuotes = [];
      }
      base.settings.cloudSync = Object.assign(
        {
          workerUrl: '',
          token: '',
          autoSync: true,
          lastSyncAt: ''
        },
        rawCloud && typeof rawCloud === 'object' ? rawCloud : {}
      );
      base.settings.cloudSync.workerUrl = String(base.settings.cloudSync.workerUrl || '').trim().replace(/\/+$/, '');
      base.settings.cloudSync.token = String(base.settings.cloudSync.token || '').trim();
      base.settings.cloudSync.autoSync = base.settings.cloudSync.autoSync !== false;
      base.settings.cloudSync.lastSyncAt = String(base.settings.cloudSync.lastSyncAt || '');
    }

    if (raw.metronome && typeof raw.metronome === 'object') {
      var seg = raw.metronome.segmentConfig;
      Object.assign(base.metronome, raw.metronome);
      base.metronome.bpm = clamp(base.metronome.bpm, 100, 200);
      base.metronome.beatsPerGroup = clamp(base.metronome.beatsPerGroup, 2, 4);
      var rawVol = raw.metronome.volume;
      base.metronome.volume = clamp(rawVol != null && rawVol !== '' ? rawVol : 0.85, 0, 1);
      base.metronome.countdownMinutes = clamp(base.metronome.countdownMinutes, 1, 120);
      if (seg && typeof seg === 'object') {
        Object.assign(base.metronome.segmentConfig, seg);
        base.metronome.segmentConfig.warmupMin = clamp(base.metronome.segmentConfig.warmupMin, 0, 30);
        base.metronome.segmentConfig.warmupBpm = clamp(base.metronome.segmentConfig.warmupBpm, 100, 200);
        base.metronome.segmentConfig.mainMin = clamp(base.metronome.segmentConfig.mainMin, 1, 90);
        base.metronome.segmentConfig.mainBpm = clamp(base.metronome.segmentConfig.mainBpm, 100, 200);
        base.metronome.segmentConfig.cooldownMin = clamp(base.metronome.segmentConfig.cooldownMin, 0, 30);
        base.metronome.segmentConfig.cooldownBpm = clamp(base.metronome.segmentConfig.cooldownBpm, 100, 200);
      }
    }

    if (Array.isArray(raw.presets) && raw.presets.length > 0) {
      base.presets = raw.presets;
    }

    if (Array.isArray(raw.records)) {
      base.records = raw.records
        .filter(function (rec) {
          return rec && typeof rec === 'object';
        })
        .map(function (rec, idx) {
          var copy = clone(rec);
          if (!copy.id) {
            copy.id = 'run_legacy_' + idx + '_' + (copy.createdAt || Date.now());
          }
          if (!copy.createdAt) {
            copy.createdAt = new Date().toISOString();
          }
          if (!copy.updatedAt) {
            copy.updatedAt = copy.createdAt;
          }
          if (!copy.dateKey) {
            copy.dateKey = formatLocalDateKey(copy.createdAt);
          }
          copy.durationSeconds = Math.max(1, Math.round(Number(copy.durationSeconds) || 0));
          copy.steps = Math.max(0, Math.round(Number(copy.steps) || 0));
          copy.avgBpm = clamp(copy.avgBpm || 180, 100, 200);
          copy.estimatedCalories = Math.max(0, Math.round(Number(copy.estimatedCalories) || 0));
          copy.watchCalories = copy.watchCalories ? Math.max(0, Math.round(Number(copy.watchCalories))) : null;
          copy.watchHr = copy.watchHr ? clamp(Math.round(Number(copy.watchHr)), 40, 220) : null;
          copy.watchDistance = copy.watchDistance ? Math.max(0, Math.round(Number(copy.watchDistance) * 100) / 100) : null;
          copy.hasWatchData = Boolean(copy.watchCalories || copy.watchHr || copy.watchDistance);
          return copy;
        });
    }

    if (Array.isArray(raw.customRewards)) {
      base.customRewards = raw.customRewards
        .filter(function (c) {
          return c && typeof c === 'object' && c.title;
        })
        .map(function (c, idx) {
          var copy = clone(c);
          if (!copy.id) copy.id = 'custom_m_legacy_' + idx;
          if (!copy.createdAt) copy.createdAt = '2026-01-01T00:00:00.000Z';
          if (!copy.updatedAt) copy.updatedAt = copy.createdAt;
          return copy;
        });
    }

    if (Array.isArray(raw.redeemedRewards)) {
      base.redeemedRewards = raw.redeemedRewards
        .filter(function (r) {
          return r && typeof r === 'object';
        })
        .map(function (r, idx) {
          var copy = clone(r);
          if (!copy.id) copy.id = 'red_legacy_' + idx + '_' + (copy.redeemedAt || Date.now());
          if (!copy.updatedAt) copy.updatedAt = copy.redeemedAt || new Date().toISOString();
          return copy;
        });
    }

    if (raw.deletedIds && typeof raw.deletedIds === 'object') {
      base.deletedIds = {
        records: normalizeDeletedMap(raw.deletedIds.records),
        customRewards: normalizeDeletedMap(raw.deletedIds.customRewards),
        redeemedRewards: normalizeDeletedMap(raw.deletedIds.redeemedRewards)
      };
    }

    return base;
  }

  function touchState(state, scope) {
    if (!state || typeof state !== 'object') return;
    var nowIso = new Date().toISOString();
    state.updatedAt = nowIso;
    if (scope === 'settings' || scope === 'all') {
      state.settingsUpdatedAt = nowIso;
    }
    if (scope === 'metronome' || scope === 'all') {
      state.metronomeUpdatedAt = nowIso;
    }
    if (scope === 'presets' || scope === 'all') {
      state.presetsUpdatedAt = nowIso;
    }
  }

  function markDeleted(state, bucket, id, existingItem) {
    if (!state || !bucket || !id) return;
    if (!state.deletedIds || typeof state.deletedIds !== 'object') {
      state.deletedIds = { records: {}, customRewards: {}, redeemedRewards: {} };
    }
    if (!state.deletedIds[bucket] || typeof state.deletedIds[bucket] !== 'object') {
      state.deletedIds[bucket] = {};
    }
    var itemMs = 0;
    if (existingItem && typeof existingItem === 'object') {
      var ts = existingItem.updatedAt || existingItem.createdAt || existingItem.redeemedAt;
      if (ts) {
        var parsed = Date.parse(String(ts));
        if (!isNaN(parsed)) itemMs = parsed;
      }
    }
    var delMs = Math.max(Date.now(), itemMs + 1000);
    var delIso = new Date(delMs).toISOString();
    state.deletedIds[bucket][String(id)] = delIso;
    state.updatedAt = new Date().toISOString();
  }

  function load() {
    try {
      var text = global.localStorage.getItem(DATA.STORAGE_KEY);
      if (!text) return hydrateState(null);
      return hydrateState(JSON.parse(text));
    } catch (e) {
      return hydrateState(null);
    }
  }

  function save(state) {
    try {
      global.localStorage.setItem(DATA.STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      return false;
    }
  }

  function saveActiveSession(session) {
    try {
      global.localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(session));
      return true;
    } catch (e) {
      return false;
    }
  }

  function loadActiveSession() {
    try {
      var text = global.localStorage.getItem(ACTIVE_SESSION_KEY);
      if (!text) return null;
      var parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object') return null;
      if (!parsed.elapsedMs || parsed.elapsedMs < 5000) return null;
      // Ignore stale sessions older than 18 hours
      if (parsed.savedAt && Date.now() - Number(parsed.savedAt) > 18 * 3600 * 1000) {
        clearActiveSession();
        return null;
      }
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function clearActiveSession() {
    try {
      global.localStorage.removeItem(ACTIVE_SESSION_KEY);
    } catch (e) {}
  }

  function setPendingSync(flag) {
    try {
      if (flag) {
        global.localStorage.setItem(PENDING_SYNC_KEY, '1');
      } else {
        global.localStorage.removeItem(PENDING_SYNC_KEY);
      }
    } catch (e) {}
  }

  function hasPendingSync() {
    try {
      return global.localStorage.getItem(PENDING_SYNC_KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  function getZone2Range(age) {
    var safeAge = clamp(age || 28, 15, 85);
    var maxHr = 220 - safeAge;
    return {
      min: Math.round(maxHr * 0.6),
      max: Math.round(maxHr * 0.72),
      maxHr: maxHr
    };
  }

  function evaluateHeartRate(hr, age) {
    var val = Number(hr);
    if (!val || isNaN(val) || val <= 0) return null;
    var range = getZone2Range(age);
    if (val < range.min) {
      return {
        status: 'light',
        label: '輕鬆暖身區間',
        detail: '心率比微笑區間溫和一點，完全沒負擔 🌸',
        range: range
      };
    }
    if (val <= range.max) {
      return {
        status: 'zone2',
        label: '💖 微笑燃脂 Zone 2',
        detail: '剛剛好落在超慢跑黃金心率 (' + range.min + '–' + range.max + ' bpm)！',
        range: range
      };
    }
    if (val <= Math.round(range.maxHr * 0.82)) {
      return {
        status: 'brisk',
        label: '活力微喘區間',
        detail: '運動強度稍高一點點，若感覺微喘可稍微放小步幅唷 💦',
        range: range
      };
    }
    return {
      status: 'high',
      label: '偏高心率提醒',
      detail: '心率偏高囉！超慢跑不用拼速度，慢慢放緩保護膝蓋與心肺 💗',
      range: range
    };
  }

  function getStats(state) {
    var records = Array.isArray(state.records) ? state.records : [];
    var totalRuns = records.length;
    var totalSeconds = 0;
    var totalSteps = 0;
    var totalCalories = 0;
    var dateSet = {};
    var dateCountMap = {};

    records.forEach(function (rec) {
      totalSeconds += Number(rec.durationSeconds) || 0;
      totalSteps += Number(rec.steps) || 0;
      totalCalories += Number(rec.watchCalories || rec.estimatedCalories) || 0;
      if (rec.dateKey) {
        dateSet[rec.dateKey] = true;
        dateCountMap[rec.dateKey] = (dateCountMap[rec.dateKey] || 0) + 1;
      }
    });

    // Calculate consecutive day streak (includes today, or yesterday if today has no run yet)
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var todayKey = formatLocalDateKey(today);
    var cursor = new Date(today.getTime());

    if (!dateSet[todayKey]) {
      cursor.setDate(cursor.getDate() - 1);
    }

    var streak = 0;
    while (dateSet[formatLocalDateKey(cursor)]) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }

    // Current week (Monday to Sunday)
    var weekStart = new Date(today.getTime());
    var dayOfWeek = weekStart.getDay(); // 0=Sun..6=Sat
    var diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    weekStart.setDate(weekStart.getDate() + diffToMonday);
    var weekEnd = new Date(weekStart.getTime());
    weekEnd.setDate(weekEnd.getDate() + 6);

    var weekStartKey = formatLocalDateKey(weekStart);
    var weekEndKey = formatLocalDateKey(weekEnd);
    var weekRuns = 0;
    var weekSeconds = 0;

    records.forEach(function (rec) {
      if (rec.dateKey >= weekStartKey && rec.dateKey <= weekEndKey) {
        weekRuns += 1;
        weekSeconds += Number(rec.durationSeconds) || 0;
      }
    });

    return {
      totalRuns: totalRuns,
      totalMinutes: Math.round(totalSeconds / 60),
      totalSeconds: totalSeconds,
      totalSteps: totalSteps,
      totalCalories: Math.round(totalCalories),
      streak: streak,
      weekRuns: weekRuns,
      weekMinutes: Math.round(weekSeconds / 60),
      ranToday: Boolean(dateSet[todayKey]),
      dateSet: dateSet,
      dateCountMap: dateCountMap
    };
  }

  function getMassagePassbook(state) {
    var stats = getStats(state);
    var totalRuns = stats.totalRuns;
    var redeemedList = Array.isArray(state.redeemedRewards) ? state.redeemedRewards : [];
    var every = DATA.REPEATABLE_MASSAGE.everyRuns;

    var earnedStampCoupons = Math.floor(totalRuns / every);
    var redeemedStampCount = redeemedList.filter(function (item) {
      return item.rewardId === 'stamp_5';
    }).length;
    var availableStampCoupons = Math.max(0, earnedStampCoupons - redeemedStampCount);
    var currentCycleStamps = totalRuns % every;
    var runsToNextStampCoupon = every - currentCycleStamps;

    var allMilestones = DATA.DEFAULT_MILESTONES.concat(
      (state.customRewards || []).map(function (c) {
        return {
          id: c.id,
          targetRuns: Number(c.targetRuns) || 5,
          title: c.title,
          duration: c.duration || '專屬按摩',
          desc: c.desc || '老公專屬客製的溫柔按摩券 💕',
          isCustom: true
        };
      })
    );

    allMilestones.sort(function (a, b) {
      return a.targetRuns - b.targetRuns;
    });

    var redeemedIds = {};
    redeemedList.forEach(function (r) {
      if (r.rewardId && r.rewardId !== 'stamp_5') {
        redeemedIds[r.rewardId] = r;
      }
    });

    var milestones = allMilestones.map(function (m) {
      var unlocked = totalRuns >= m.targetRuns;
      var redeemedInfo = redeemedIds[m.id] || null;
      return {
        id: m.id,
        targetRuns: m.targetRuns,
        title: m.title,
        duration: m.duration,
        desc: m.desc,
        isCustom: Boolean(m.isCustom),
        unlocked: unlocked,
        redeemed: Boolean(redeemedInfo),
        redeemedAt: redeemedInfo ? redeemedInfo.redeemedAt : null,
        progress: Math.min(totalRuns, m.targetRuns),
        remainingRuns: Math.max(0, m.targetRuns - totalRuns)
      };
    });

    var readyCount = availableStampCoupons + milestones.filter(function (m) {
      return m.unlocked && !m.redeemed;
    }).length;

    return {
      totalRuns: totalRuns,
      everyRuns: every,
      earnedStampCoupons: earnedStampCoupons,
      redeemedStampCount: redeemedStampCount,
      availableStampCoupons: availableStampCoupons,
      currentCycleStamps: currentCycleStamps,
      runsToNextStampCoupon: runsToNextStampCoupon,
      milestones: milestones,
      readyCount: readyCount,
      redeemedHistory: redeemedList
    };
  }

  function exportJson(state) {
    var copy = clone(state);
    if (copy.settings && copy.settings.cloudSync) {
      copy.settings.cloudSync.token = '';
    }
    return JSON.stringify(copy, null, 2);
  }

  function importJson(jsonString) {
    var parsed = JSON.parse(jsonString);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('檔案格式不正確');
    }
    return hydrateState(parsed);
  }

  SlowJog.Storage = {
    load: load,
    save: save,
    hydrateState: hydrateState,
    touchState: touchState,
    markDeleted: markDeleted,
    saveActiveSession: saveActiveSession,
    loadActiveSession: loadActiveSession,
    clearActiveSession: clearActiveSession,
    setPendingSync: setPendingSync,
    hasPendingSync: hasPendingSync,
    formatLocalDateKey: formatLocalDateKey,
    parseLocalDateKey: parseLocalDateKey,
    clamp: clamp,
    getZone2Range: getZone2Range,
    evaluateHeartRate: evaluateHeartRate,
    getStats: getStats,
    getMassagePassbook: getMassagePassbook,
    exportJson: exportJson,
    importJson: importJson
  };
})(window);
