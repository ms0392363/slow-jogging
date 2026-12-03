(function (global) {
  'use strict';

  var SlowJog = (global.SlowJog = global.SlowJog || {});
  var DATA = SlowJog.DATA;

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

  function hydrateState(raw) {
    var base = clone(DATA.DEFAULT_STATE);
    base.presets = clone(DATA.DEFAULT_PRESETS);

    if (!raw || typeof raw !== 'object') {
      return base;
    }

    if (raw.settings && typeof raw.settings === 'object') {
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
    }

    if (raw.metronome && typeof raw.metronome === 'object') {
      var seg = raw.metronome.segmentConfig;
      Object.assign(base.metronome, raw.metronome);
      base.metronome.bpm = clamp(base.metronome.bpm, 100, 200);
      base.metronome.beatsPerGroup = clamp(base.metronome.beatsPerGroup, 2, 4);
      base.metronome.volume = clamp(base.metronome.volume, 0, 1);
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
      base.records = raw.records;
    }
    if (Array.isArray(raw.customRewards)) {
      base.customRewards = raw.customRewards;
    }
    if (Array.isArray(raw.redeemedRewards)) {
      base.redeemedRewards = raw.redeemedRewards;
    }

    return base;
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

    records.forEach(function (rec) {
      totalSeconds += Number(rec.durationSeconds) || 0;
      totalSteps += Number(rec.steps) || 0;
      totalCalories += Number(rec.watchCalories || rec.estimatedCalories) || 0;
      if (rec.dateKey) {
        dateSet[rec.dateKey] = true;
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
    var weekMinutes = 0;

    records.forEach(function (rec) {
      if (rec.dateKey >= weekStartKey && rec.dateKey <= weekEndKey) {
        weekRuns += 1;
        weekMinutes += Math.round((Number(rec.durationSeconds) || 0) / 60);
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
      weekMinutes: weekMinutes,
      ranToday: Boolean(dateSet[todayKey]),
      dateSet: dateSet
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
    return JSON.stringify(state, null, 2);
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
