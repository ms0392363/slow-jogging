(function (global) {
  'use strict';

  var SlowJog = (global.SlowJog = global.SlowJog || {});
  var DATA = SlowJog.DATA;
  var Storage = SlowJog.Storage;
  var AudioEngine = SlowJog.Audio;
  var Cloud = SlowJog.Cloud;
  var QR = SlowJog.QR;

  var state = Storage.load();
  var activeTab = 'run';

  // Run session state
  var runStatus = 'idle'; // 'idle' | 'running' | 'paused'
  var elapsedMs = 0;
  var lastTickAt = 0;
  var lastCheckpointAt = 0;
  var timerInterval = null;
  var sessionSteps = 0;
  var bpmSampleSum = 0;
  var bpmSampleCount = 0;
  var currentSegmentPhase = ''; // 'warmup' | 'main' | 'cooldown'
  var countdownCompletedNotified = false;
  var segmentCompletedNotified = false;
  var triggeredMilestones = {};
  var currentBannerQuoteIdx = 0;

  // Watch sync countdown state
  var syncTimeoutIds = [];

  // Wake Lock state
  var wakeLockSentinel = null;
  var wakeLockRetryTimer = null;
  var wakeLockRetryCount = 0;

  // Audio recovery status
  var audioEngineStatus = 'idle';
  var audioRecoveryToastShown = false;

  // Completion modal state
  var pendingRunSummary = null;
  var selectedMoodId = 'happy';

  // Manual / Edit record modal state
  var editingRecordId = null;
  var editorMoodId = 'happy';

  // Confirm modal state
  var confirmCallback = null;

  // Recovery banner state
  var recoveredSession = null;

  // Stretch state
  var stretchIdx = 0;
  var stretchRemainSec = DATA.STRETCHES[0].duration;
  var stretchRunning = false;
  var stretchCompleted = false;
  var stretchInterval = null;

  // Calendar state
  var calDate = new Date();
  var calYear = calDate.getFullYear();
  var calMonth = calDate.getMonth(); // 0-11
  var selectedDateKey = null;

  // Toast timer
  var toastTimer = null;

  // Runner sprite & animation state
  var currentFoot = 'left'; // 'left' | 'right'
  var runnerImageCache = {};
  var badgePulseTimeoutId = null;
  var styleToggleRendered = false;

  var MODAL_IDS = [
    'confirmModal',
    'recordEditorModal',
    'completionModal',
    'settingsModal',
    'watchGuideModal',
    'redeemModal',
    'watchSyncOverlay'
  ];

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatMMSS(totalSec) {
    var sec = Math.max(0, Math.floor(totalSec));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return pad2(m) + ':' + pad2(s);
  }

  function formatSyncTimestamp(iso) {
    if (!iso) return '尚未同步';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '尚未同步';
    var todayKey = Storage.formatLocalDateKey(new Date());
    var dateKey = Storage.formatLocalDateKey(d);
    var timeStr = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    return dateKey === todayKey ? '今天 ' + timeStr : dateKey + ' ' + timeStr;
  }

  function showToast(msg, durationMs) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    if (toastTimer) global.clearTimeout(toastTimer);
    toastTimer = global.setTimeout(function () {
      el.classList.remove('show');
    }, durationMs || 3200);
  }

  function personalizeText(text) {
    var nick = state.settings.nickname || '寶貝老婆';
    return String(text || '').replace(/寶貝老婆/g, nick);
  }

  function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).catch(function () {
        return fallbackCopyText(text);
      });
    }
    return Promise.resolve(fallbackCopyText(text));
  }

  function fallbackCopyText(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch (e) {}
    document.body.removeChild(ta);
  }

  // ==================== Modal Helpers ====================
  function updateBodyModalLock() {
    var anyOpen = MODAL_IDS.some(function (id) {
      var el = $(id);
      return el && !el.classList.contains('hidden');
    });
    document.body.classList.toggle('modal-open', anyOpen);
  }

  function openModal(id) {
    var el = $(id);
    if (!el) return;
    el.classList.remove('hidden');
    updateBodyModalLock();
  }

  function closeModal(id) {
    var el = $(id);
    if (!el) return;
    el.classList.add('hidden');
    updateBodyModalLock();
  }

  function askConfirm(title, message, okLabel, onConfirm) {
    $('confirmModalTitle').textContent = title || '確認操作';
    $('confirmModalMessage').textContent = message || '';
    $('confirmOkBtn').textContent = okLabel || '確定';
    confirmCallback = typeof onConfirm === 'function' ? onConfirm : null;
    openModal('confirmModal');
  }

  // ==================== Persistence & Cloud Sync ====================
  function applyCloudSyncResult(result, silent) {
    if (!result || !result.state) return;
    var prevCount = state.records.length;
    state = result.state;
    Storage.save(state);

    if (runStatus === 'idle') {
      AudioEngine.setVolume(state.metronome.volume);
      AudioEngine.setSound(state.metronome.sound);
      AudioEngine.setBpm(state.metronome.bpm);
      AudioEngine.setBeatsPerGroup(state.metronome.beatsPerGroup);
      AudioEngine.setAccentBeat1(state.metronome.accentBeat1);
    }

    initUI();
    renderCloudSyncUI();

    if (!silent && result.changed) {
      var nextCount = state.records.length;
      if (nextCount > prevCount) {
        showToast('☁️ 已同步最新資料（新增 ' + (nextCount - prevCount) + ' 筆打卡紀錄）💖', 3600);
      } else {
        showToast('☁️ 已與雲端完成同步（共 ' + nextCount + ' 筆紀錄）✨', 2800);
      }
    }
  }

  function persistState(scope, syncOptions) {
    var opts = syncOptions || {};
    Storage.touchState(state, scope || 'all');
    Storage.save(state);
    if (!opts.skipCloud && Cloud && Cloud.isConfigured(state)) {
      Cloud.scheduleSync(
        function () {
          return state;
        },
        function (res) {
          applyCloudSyncResult(res, true);
        },
        {
          immediate: Boolean(opts.immediate),
          markPending: true,
          pushFirst: true
        }
      );
    }
    renderCloudSyncUI();
  }

  function renderCloudSyncUI() {
    var pill = $('cloudSyncPill');
    var pillText = $('cloudSyncPillText');
    var settingsBadge = $('cloudSettingsBadge');
    var statusLine = $('cloudSyncStatusLine');
    if (!pill || !pillText) return;

    var configured = Cloud && Cloud.isConfigured(state);
    var cfg = Cloud ? Cloud.getConfig(state) : {};
    var st = Cloud ? Cloud.getStatus() : { status: 'unconfigured', error: '' };
    var pending = Storage.hasPendingSync();

    var visualState = 'unconfigured';
    var label = '雲端同步';
    var badgeLabel = '尚未配對';
    var detail = '設定一次免費 Cloudflare Worker 後，桌機打卡與 Apple Watch 數據就會自動雙向同步到手機 APP（支援智慧合併，絕不互蓋資料）。';

    if (configured) {
      if (st.status === 'syncing') {
        visualState = 'syncing';
        label = '同步中…';
        badgeLabel = '同步中…';
        detail = '正在與雲端安全雙向合併最新紀錄…';
      } else if (st.status === 'offline' || pending) {
        visualState = 'offline';
        label = '待同步';
        badgeLabel = '離線待同步';
        detail = (st.error || '有尚未上傳的變更，恢復網路或點一下即可自動同步') + '｜上次同步：' + formatSyncTimestamp(cfg.lastSyncAt);
      } else if (st.status === 'error') {
        visualState = 'error';
        label = '同步異常';
        badgeLabel = '連線異常';
        detail = '⚠️ ' + (st.error || '請檢查 Worker 網址或通關密碼') + '｜上次成功：' + formatSyncTimestamp(cfg.lastSyncAt);
      } else {
        visualState = 'synced';
        label = '已同步';
        badgeLabel = '已連線自動同步';
        detail = '✅ 桌機 ↔ 手機自動連動中｜上次同步：' + formatSyncTimestamp(cfg.lastSyncAt) + '（共 ' + state.records.length + ' 筆紀錄）';
      }
    }

    pill.className = 'sync-status-pill ' + visualState;
    pillText.textContent = label;

    if (settingsBadge) {
      settingsBadge.className = 'cloud-status-badge ' + (visualState === 'synced' ? 'synced' : visualState === 'error' || visualState === 'offline' ? 'error' : '');
      settingsBadge.textContent = badgeLabel;
    }
    if (statusLine) {
      statusLine.textContent = detail;
    }
  }

  function triggerManualCloudSync() {
    if (!Cloud || !Cloud.isConfigured(state)) {
      openSettingsModal(true);
      showToast('請先設定 Cloudflare Worker 或貼上手機配對碼 ☁️');
      return;
    }
    Cloud.syncNow(state, { pushFirst: Storage.hasPendingSync() })
      .then(function (res) {
        applyCloudSyncResult(res, true);
        showToast('☁️ 同步完成！目前共 ' + state.records.length + ' 筆打卡紀錄 💖', 3000);
      })
      .catch(function (err) {
        renderCloudSyncUI();
        showToast('⚠️ ' + (err && err.message ? err.message : '雲端同步失敗'), 4200);
      });
  }

  // ==================== Wake Lock ====================
  function shouldHoldWakeLock() {
    return (runStatus === 'running' || stretchRunning) && state.settings.wakeLockEnabled;
  }

  function updateWakeLockChip(isActive) {
    var chip = $('wakeLockChip');
    if (!chip) return;
    if (!('wakeLock' in navigator)) {
      chip.textContent = '📱 此瀏覽器不支援恆亮';
      chip.classList.remove('active');
      return;
    }
    if (!state.settings.wakeLockEnabled) {
      chip.textContent = '🌙 螢幕恆亮已關閉';
      chip.classList.remove('active');
      return;
    }
    if (isActive) {
      chip.textContent = '☀️ 螢幕恆亮中';
      chip.classList.add('active');
    } else {
      chip.textContent = '☀️ 螢幕防休眠待命';
      chip.classList.remove('active');
    }
  }

  function clearWakeLockRetryTimer() {
    if (wakeLockRetryTimer) {
      global.clearTimeout(wakeLockRetryTimer);
      wakeLockRetryTimer = null;
    }
  }

  function requestWakeLock() {
    clearWakeLockRetryTimer();
    if (!state.settings.wakeLockEnabled || !('wakeLock' in navigator)) {
      updateWakeLockChip(false);
      return;
    }
    if (wakeLockSentinel && !wakeLockSentinel.released) {
      updateWakeLockChip(true);
      return;
    }
    navigator.wakeLock
      .request('screen')
      .then(function (sentinel) {
        wakeLockSentinel = sentinel;
        wakeLockRetryCount = 0;
        updateWakeLockChip(true);
        sentinel.addEventListener('release', function () {
          if (wakeLockSentinel === sentinel) {
            wakeLockSentinel = null;
          }
          updateWakeLockChip(false);
          if (shouldHoldWakeLock() && document.visibilityState === 'visible' && wakeLockRetryCount < 6) {
            wakeLockRetryCount += 1;
            clearWakeLockRetryTimer();
            wakeLockRetryTimer = global.setTimeout(function () {
              wakeLockRetryTimer = null;
              if (shouldHoldWakeLock() && document.visibilityState === 'visible') {
                requestWakeLock();
              }
            }, 1500);
          }
        });
      })
      .catch(function () {
        updateWakeLockChip(false);
      });
  }

  function releaseWakeLock() {
    clearWakeLockRetryTimer();
    wakeLockRetryCount = 0;
    if (wakeLockSentinel) {
      var s = wakeLockSentinel;
      wakeLockSentinel = null;
      s.release().catch(function () {});
    }
    updateWakeLockChip(false);
  }

  // ==================== Active Session Recovery ====================
  function saveSessionCheckpoint(force) {
    if (runStatus === 'idle' || elapsedMs < 5000) return;
    var now = Date.now();
    if (!force && now - lastCheckpointAt < 5000) return;
    lastCheckpointAt = now;
    Storage.saveActiveSession({
      elapsedMs: elapsedMs,
      sessionSteps: sessionSteps,
      bpmSampleSum: bpmSampleSum,
      bpmSampleCount: bpmSampleCount,
      mode: state.metronome.mode,
      wasRunning: runStatus === 'running',
      savedAt: now
    });
  }

  function checkSessionRecovery() {
    recoveredSession = Storage.loadActiveSession();
    var banner = $('sessionRecoveryBanner');
    if (!banner) return;
    if (!recoveredSession) {
      banner.classList.add('hidden');
      return;
    }
    var sec = Math.floor((recoveredSession.elapsedMs || 0) / 1000);
    var steps = Number(recoveredSession.sessionSteps) || 0;
    $('sessionRecoveryText').textContent =
      '💖 偵測到上次尚未儲存的超慢跑（已跑 ' + formatMMSS(sec) + '・約 ' + steps.toLocaleString() + ' 步），要恢復嗎？';
    banner.classList.remove('hidden');
  }

  function restoreRecoveredSession(openSaveImmediately) {
    if (!recoveredSession) return;
    elapsedMs = Number(recoveredSession.elapsedMs) || 0;
    sessionSteps = Number(recoveredSession.sessionSteps) || 0;
    bpmSampleSum = Number(recoveredSession.bpmSampleSum) || 0;
    bpmSampleCount = Number(recoveredSession.bpmSampleCount) || 0;
    runStatus = 'paused';
    $('sessionRecoveryBanner').classList.add('hidden');
    recoveredSession = null;
    updateRunControlsUI();
    updateLiveStatsDisplay();
    if (openSaveImmediately) {
      openCompletionModal();
    } else {
      AudioEngine.prepareStartFromGesture();
      startActualRun();
      showToast('已接續上次的超慢跑進度 💖');
    }
  }

  // ==================== Header & Quotes ====================
  function renderHeader() {
    var nick = state.settings.nickname || '寶貝老婆';
    $('headerBrandTitle').textContent = nick + '專屬超慢跑';
    document.title = nick + '專屬超慢跑';
    if ($('passbookTitle')) {
      $('passbookTitle').textContent = '💆‍♀️ ' + nick + '專屬按摩存摺';
    }
    renderRewardBadges();
    renderCloudSyncUI();
  }

  function renderQuoteBanner() {
    var banner = $('quoteBanner');
    if (!state.settings.showQuotes) {
      banner.classList.add('hidden');
      return;
    }
    banner.classList.remove('hidden');
    var pool =
      state.settings.customBannerQuotes && state.settings.customBannerQuotes.length > 0
        ? state.settings.customBannerQuotes
        : DATA.DEFAULT_QUOTES.banners;
    if (currentBannerQuoteIdx >= pool.length) {
      currentBannerQuoteIdx = 0;
    }
    $('quoteText').textContent = personalizeText(pool[currentBannerQuoteIdx]);
  }

  // ==================== Runner Character & BPM Physics ====================
  function preloadImage(src) {
    if (!src || runnerImageCache[src]) return;
    var img = new Image();
    img.src = src;
    runnerImageCache[src] = img;
  }

  function applyRunnerBpmPhysics(bpm) {
    var stage = $('runnerStage');
    if (!stage) return;
    var safeBpm = Storage.clamp(bpm, 100, 200);
    var t = (safeBpm - 100) / 100;
    var beatMs = Math.round(60000 / safeBpm);

    stage.style.setProperty('--beat-ms', beatMs + 'ms');
    stage.style.setProperty('--bounce-y', (-4 - t * 9).toFixed(2) + 'px');
    stage.style.setProperty('--tilt-deg', (1.2 + t * 2.0).toFixed(2) + 'deg');
    stage.style.setProperty('--squash-y', (0.975 - t * 0.03).toFixed(3));
    stage.style.setProperty('--stretch-y', (1.015 + t * 0.023).toFixed(3));
    stage.style.setProperty('--energy-opacity', (0.25 + t * 0.6).toFixed(2));

    var tempoTier = safeBpm <= 145 ? 'slow' : safeBpm >= 185 ? 'fast' : 'classic';
    stage.setAttribute('data-tempo', tempoTier);

    var zoneChip = $('bpmZoneChip');
    if (zoneChip) {
      if (tempoTier === 'slow') {
        zoneChip.textContent = '🐢 慢走暖身';
      } else if (tempoTier === 'fast') {
        zoneChip.textContent = '⚡ 活力快步頻';
      } else {
        zoneChip.textContent = '🌸 微笑超慢跑';
      }
    }
  }

  function getValidRunnerStyle(styleId) {
    var styles = DATA.RUNNER_STYLES || [];
    var found = styles.find(function (s) {
      return s.id === styleId;
    });
    if (found) return found.id;
    return styles[0] ? styles[0].id : 'real';
  }

  function renderRunnerStyleToggle(activeStyleId) {
    var styleToggle = $('runnerStyleToggle');
    if (!styleToggle) return;
    var styles = DATA.RUNNER_STYLES || [];
    if (!styleToggleRendered || styleToggle.children.length !== styles.length) {
      styleToggle.innerHTML = '';
      styles.forEach(function (style) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'style-toggle-btn';
        btn.setAttribute('data-style', style.id);
        btn.textContent = style.icon + ' ' + style.label;
        btn.addEventListener('click', function () {
          setRunnerStyle(style.id);
        });
        styleToggle.appendChild(btn);
      });
      styleToggleRendered = true;
    }
    styleToggle.querySelectorAll('.style-toggle-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-style') === activeStyleId);
    });
  }

  function renderRunnerThumbs() {
    var strip = $('runnerThumbStrip');
    if (!strip) return;
    var photos = DATA.RUNNER_PHOTOS || [];
    var styleId = getValidRunnerStyle(state.settings.runnerStyle);
    var activeIdx = Storage.clamp(state.settings.runnerPhotoIndex, 0, Math.max(0, photos.length - 1));

    if (strip.children.length !== photos.length) {
      strip.innerHTML = '';
      photos.forEach(function (photo, idx) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'runner-thumb-btn';
        btn.setAttribute('data-photo-idx', String(idx));
        btn.setAttribute('role', 'listitem');
        btn.setAttribute('title', photo.name + '（點擊切換）');
        btn.setAttribute('aria-label', '切換為' + photo.name);

        var img = document.createElement('img');
        img.alt = photo.name;
        img.draggable = false;

        var badge = document.createElement('span');
        badge.className = 'runner-thumb-num';
        badge.textContent = String(idx + 1);

        btn.appendChild(img);
        btn.appendChild(badge);
        btn.addEventListener('click', function () {
          setRunnerPhoto(idx);
        });
        strip.appendChild(btn);
      });
    }

    for (var i = 0; i < photos.length; i++) {
      var item = strip.children[i];
      var asset = photos[i][styleId] || photos[i].real;
      var thumbImg = item.querySelector('img');
      if (thumbImg && thumbImg.getAttribute('src') !== asset.thumb) {
        thumbImg.setAttribute('src', asset.thumb);
      }
      var isActive = i === activeIdx;
      item.classList.toggle('active', isActive);
      item.setAttribute('aria-pressed', String(isActive));
    }
  }

  function renderRunnerCharacter(scrollThumbIntoView) {
    var photos = DATA.RUNNER_PHOTOS || [];
    if (photos.length === 0) return;

    var idx = Storage.clamp(state.settings.runnerPhotoIndex, 0, photos.length - 1);
    var styleId = getValidRunnerStyle(state.settings.runnerStyle);
    var photo = photos[idx];
    var asset = photo[styleId] || photo.real;
    var effectiveStyle = photo[styleId] ? styleId : 'real';

    preloadImage(asset.left);
    preloadImage(asset.right);
    var nextPhoto = photos[(idx + 1) % photos.length];
    if (nextPhoto && nextPhoto[effectiveStyle]) {
      preloadImage(nextPhoto[effectiveStyle].left);
      preloadImage(nextPhoto[effectiveStyle].right);
    }

    var stage = $('runnerStage');
    if (stage) {
      stage.setAttribute('data-style', effectiveStyle);
    }

    var imgLeft = $('runnerImgLeft');
    var imgRight = $('runnerImgRight');
    if (imgLeft && imgLeft.getAttribute('src') !== asset.left) {
      imgLeft.setAttribute('src', asset.left);
    }
    if (imgRight && imgRight.getAttribute('src') !== asset.right) {
      imgRight.setAttribute('src', asset.right);
    }

    var counter = $('runnerPhotoCounter');
    if (counter) {
      counter.textContent = (idx + 1) + ' / ' + photos.length;
    }

    renderRunnerStyleToggle(effectiveStyle);
    renderRunnerThumbs();

    if (scrollThumbIntoView) {
      var strip = $('runnerThumbStrip');
      var activeBtn = strip && strip.children[idx];
      if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
        activeBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      }
    }
  }

  function setRunnerPhoto(idx) {
    var photos = DATA.RUNNER_PHOTOS || [];
    if (photos.length === 0) return;
    var wrapped = ((idx % photos.length) + photos.length) % photos.length;
    state.settings.runnerPhotoIndex = wrapped;
    persistState('settings');
    renderRunnerCharacter(true);
  }

  function setRunnerStyle(styleId) {
    var valid = getValidRunnerStyle(styleId);
    if (valid === state.settings.runnerStyle) return;
    state.settings.runnerStyle = valid;
    persistState('settings');
    renderRunnerCharacter(false);
    if (runStatus === 'running') {
      syncMediaSessionMetadata();
    }
    var styleMeta = (DATA.RUNNER_STYLES || []).find(function (s) {
      return s.id === valid;
    });
    if (styleMeta) {
      showToast('已切換為「' + styleMeta.label + '」' + styleMeta.icon, 2000);
    }
  }

  function spawnStageParticle(foot) {
    var layer = $('stageParticles');
    if (!layer) return;
    while (layer.children.length >= 6) {
      layer.removeChild(layer.firstChild);
    }
    var icons = state.settings.runnerStyle === 'ghibli' ? ['✨', '🍃', '🌸', '💛'] : ['💕', '✨', '🌸', '💗'];
    var el = document.createElement('span');
    el.className = 'stage-particle';
    el.textContent = icons[Math.floor(Math.random() * icons.length)];
    var baseLeft = foot === 'left' ? 35 : 65;
    var jitter = Math.round((Math.random() - 0.5) * 14);
    el.style.left = (baseLeft + jitter) + '%';
    el.style.top = (44 + Math.round(Math.random() * 14)) + '%';
    layer.appendChild(el);
    global.setTimeout(function () {
      if (el.parentNode) {
        el.parentNode.removeChild(el);
      }
    }, 920);
  }

  function triggerRunnerStep(foot, isAccent) {
    var stage = $('runnerStage');
    var body = $('runnerBody');
    var shadow = $('runnerShadow');
    var imgLeft = $('runnerImgLeft');
    var imgRight = $('runnerImgRight');
    var ripple = $(foot === 'left' ? 'matRippleLeft' : 'matRippleRight');
    var badge = $('stageBpmBadge');

    if (stage) {
      stage.setAttribute('data-foot', foot);
    }
    if (imgLeft && imgRight) {
      imgLeft.classList.toggle('is-active', foot === 'left');
      imgRight.classList.toggle('is-active', foot === 'right');
    }

    if (body) body.classList.remove('step-left', 'step-right');
    if (shadow) shadow.classList.remove('step-left', 'step-right');
    if (ripple) ripple.classList.remove('ripple-active');
    if (badge) badge.classList.remove('beat-pulse', 'beat-accent');

    if (stage) {
      void stage.offsetWidth;
    }

    var stepClass = foot === 'left' ? 'step-left' : 'step-right';
    if (body) body.classList.add(stepClass);
    if (shadow) shadow.classList.add(stepClass);
    if (ripple) ripple.classList.add('ripple-active');
    if (badge) {
      badge.classList.add(isAccent ? 'beat-accent' : 'beat-pulse');
      if (badgePulseTimeoutId) global.clearTimeout(badgePulseTimeoutId);
      badgePulseTimeoutId = global.setTimeout(function () {
        badge.classList.remove('beat-pulse', 'beat-accent');
      }, 110);
    }

    if (isAccent || (state.metronome.bpm >= 185 && foot === 'left')) {
      spawnStageParticle(foot);
    }
  }

  // ==================== Metronome & Controls ====================
  function renderBeatDots(activeBeatIdx) {
    var container = $('beatDots');
    var count = state.metronome.beatsPerGroup;
    if (container.children.length !== count) {
      container.innerHTML = '';
      for (var i = 0; i < count; i++) {
        var dot = document.createElement('span');
        dot.className = 'beat-dot' + (i === 0 ? ' is-first' : '');
        container.appendChild(dot);
      }
    }
    for (var j = 0; j < container.children.length; j++) {
      container.children[j].classList.toggle('active', j === activeBeatIdx);
    }
  }

  function updateVisualCue(beatIdx, foot) {
    var pill = $('visualCuePill');
    var mode = state.settings.visualCueMode || 'foot';
    if (mode === 'none') {
      pill.style.visibility = 'hidden';
      return;
    }
    pill.style.visibility = 'visible';
    if (mode === 'foot') {
      var activeFoot = foot || currentFoot;
      pill.textContent = activeFoot === 'left' ? '左腳 👣' : '右腳 👣';
    } else if (mode === 'breath') {
      var half = Math.ceil(state.metronome.beatsPerGroup / 2);
      pill.textContent = beatIdx < half ? '吸氣 🌸' : '吐氣 💨';
    }
  }

  function renderBpmControls() {
    var bpm = state.metronome.bpm;
    $('bpmDisplay').textContent = bpm;
    $('bpmSlider').value = bpm;
    applyRunnerBpmPhysics(bpm);

    var quickRow = $('quickBpmRow');
    quickRow.innerHTML = '';
    DATA.QUICK_BPMS.forEach(function (val) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-btn' + (bpm === val ? ' active' : '');
      btn.textContent = val + ' BPM';
      btn.addEventListener('click', function () {
        setBpm(val);
        renderPresets();
      });
      quickRow.appendChild(btn);
    });
  }

  function setBpm(nextBpm, fromSegment) {
    var clamped = Storage.clamp(Math.round(nextBpm), 100, 200);
    state.metronome.bpm = clamped;
    AudioEngine.setBpm(clamped);
    renderBpmControls();
    if (runStatus === 'running') {
      syncMediaSessionMetadata();
    }
    if (!fromSegment) {
      persistState('metronome');
    }
  }

  function renderSoundList() {
    var list = $('soundList');
    list.innerHTML = '';
    DATA.SOUNDS.forEach(function (s) {
      var active = state.metronome.sound === s.id;
      var card = document.createElement('div');
      card.className = 'sound-option' + (active ? ' active' : '');
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');

      card.innerHTML =
        '<div class="sound-option-main">' +
        '  <div class="sound-name-row"><span>' + escapeHtml(s.name) + '</span><span class="sound-tag">' + escapeHtml(s.tag) + '</span></div>' +
        '  <div class="sound-desc">' + escapeHtml(s.desc) + '</div>' +
        '</div>' +
        '<button type="button" class="sound-preview-btn" data-preview="' + s.id + '">試聽 ♪</button>';

      card.addEventListener('click', function (e) {
        var previewTarget = e.target.closest('[data-preview]');
        if (previewTarget) {
          e.stopPropagation();
          AudioEngine.previewSound(s.id);
          return;
        }
        state.metronome.sound = s.id;
        AudioEngine.setSound(s.id);
        persistState('metronome');
        renderSoundList();
        renderPresets();
        if (!AudioEngine.isPlaying()) {
          AudioEngine.previewSound(s.id);
        }
      });

      card.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          card.click();
        }
      });

      list.appendChild(card);
    });
  }

  function renderBeatGroupControls() {
    var pills = $('beatGroupPills').querySelectorAll('.beat-pill');
    pills.forEach(function (btn) {
      var val = Number(btn.getAttribute('data-beats'));
      btn.classList.toggle('active', val === state.metronome.beatsPerGroup);
    });
    $('accentToggle').checked = Boolean(state.metronome.accentBeat1);
    $('visualCueSelect').value = state.settings.visualCueMode || 'foot';
    var volRaw = state.metronome.volume != null ? Number(state.metronome.volume) : 0.85;
    var volPct = Math.round(Storage.clamp(volRaw, 0, 1) * 100);
    $('volumeSlider').value = volPct;
    $('volumeValue').textContent = volPct === 0 ? '0%（靜音）' : volPct + '%';
    renderBeatDots(-1);
    updateVisualCue(0);
  }

  function renderPresets() {
    var grid = $('presetList');
    grid.innerHTML = '';
    var soundMap = {};
    DATA.SOUNDS.forEach(function (s) {
      soundMap[s.id] = s.name;
    });

    state.presets.forEach(function (preset) {
      var isCurrent =
        preset.bpm === state.metronome.bpm &&
        preset.beatsPerGroup === state.metronome.beatsPerGroup &&
        preset.sound === state.metronome.sound;

      var item = document.createElement('div');
      item.className = 'preset-item' + (isCurrent ? ' active' : '');
      item.setAttribute('role', 'button');
      item.setAttribute('tabindex', '0');

      var delHtml =
        state.presets.length > 1
          ? '<button type="button" class="preset-del-btn" data-del-preset="' + escapeHtml(preset.id) + '" title="刪除這個記憶" aria-label="刪除這個記憶">✕</button>'
          : '';

      item.innerHTML =
        delHtml +
        '<div class="preset-name">' + escapeHtml(preset.name) + '</div>' +
        '<div class="preset-meta">' + preset.bpm + ' BPM・' + preset.beatsPerGroup + ' 拍・' + escapeHtml(soundMap[preset.sound] || preset.sound) + '</div>';

      item.addEventListener('click', function (e) {
        var delBtn = e.target.closest('[data-del-preset]');
        if (delBtn) {
          e.stopPropagation();
          var idToRemove = delBtn.getAttribute('data-del-preset');
          askConfirm('刪除節奏記憶', '確定要刪除「' + preset.name + '」這組常用節奏嗎？', '確定刪除', function () {
            state.presets = state.presets.filter(function (p) {
              return p.id !== idToRemove;
            });
            persistState('presets');
            renderPresets();
            showToast('已刪除該節奏記憶');
          });
          return;
        }
        state.metronome.bpm = Storage.clamp(preset.bpm, 100, 200);
        state.metronome.beatsPerGroup = Storage.clamp(preset.beatsPerGroup, 2, 4);
        state.metronome.sound = preset.sound || 'woodblock';
        state.metronome.accentBeat1 = preset.accentBeat1 !== false;
        AudioEngine.setBpm(state.metronome.bpm);
        AudioEngine.setBeatsPerGroup(state.metronome.beatsPerGroup);
        AudioEngine.setSound(state.metronome.sound);
        AudioEngine.setAccentBeat1(state.metronome.accentBeat1);
        persistState('metronome');
        renderBpmControls();
        renderSoundList();
        renderBeatGroupControls();
        renderPresets();
        showToast('已套用「' + preset.name + '」💕');
      });

      item.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          item.click();
        }
      });

      grid.appendChild(item);
    });
  }

  function renderModeControls() {
    var mode = state.metronome.mode || 'free';
    $('modeControl').querySelectorAll('.seg-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-mode') === mode);
    });

    $('countdownPanel').classList.toggle('hidden', mode !== 'countdown');
    $('segmentPanel').classList.toggle('hidden', mode !== 'segment');

    var cdRow = $('countdownPresetRow');
    cdRow.innerHTML = '';
    DATA.COUNTDOWN_PRESETS.forEach(function (min) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-btn' + (state.metronome.countdownMinutes === min ? ' active' : '');
      btn.textContent = min + ' 分鐘';
      btn.addEventListener('click', function () {
        state.metronome.countdownMinutes = min;
        persistState('metronome');
        renderModeControls();
        updateLiveStatsDisplay();
      });
      cdRow.appendChild(btn);
    });
    $('countdownMinutesInput').value = state.metronome.countdownMinutes;

    var sel = $('segmentTemplateSelect');
    if (sel.options.length === 0) {
      DATA.SEGMENT_TEMPLATES.forEach(function (tpl) {
        var opt = document.createElement('option');
        opt.value = tpl.id;
        opt.textContent = tpl.name + '（' + tpl.desc + '）';
        sel.appendChild(opt);
      });
    }
    var seg = state.metronome.segmentConfig;
    sel.value = seg.templateId || 'seg_classic_30';
    $('segWarmMin').value = seg.warmupMin;
    $('segWarmBpm').value = seg.warmupBpm;
    $('segMainMin').value = seg.mainMin;
    $('segMainBpm').value = seg.mainBpm;
    $('segCoolMin').value = seg.cooldownMin;
    $('segCoolBpm').value = seg.cooldownBpm;

    updateLiveStatsDisplay();
  }

  function renderPostureTips() {
    var list = $('tipsList');
    list.innerHTML = '';
    DATA.POSTURE_TIPS.forEach(function (tip) {
      var item = document.createElement('div');
      item.className = 'tip-item';
      item.innerHTML =
        '<span class="tip-badge">' + escapeHtml(tip.badge) + '</span>' +
        '<div><div class="tip-title">' + escapeHtml(tip.title) + '</div><div class="tip-desc">' + escapeHtml(tip.desc) + '</div></div>';
      list.appendChild(item);
    });
  }

  // ==================== Workout Timer & Segment Engine ====================
  function getSegmentDurationsSec() {
    var seg = state.metronome.segmentConfig;
    return {
      warmup: Math.max(0, Number(seg.warmupMin) || 0) * 60,
      main: Math.max(1, Number(seg.mainMin) || 1) * 60,
      cooldown: Math.max(0, Number(seg.cooldownMin) || 0) * 60
    };
  }

  function evaluateSegmentProgress(elapsedSec) {
    var seg = state.metronome.segmentConfig;
    var durs = getSegmentDurationsSec();
    var totalSec = durs.warmup + durs.main + durs.cooldown;

    if (elapsedSec < durs.warmup) {
      return {
        phase: 'warmup',
        label: '🌸 暖身階段',
        bpm: seg.warmupBpm,
        phaseRemain: durs.warmup - elapsedSec,
        totalSec: totalSec,
        finished: false
      };
    }
    if (elapsedSec < durs.warmup + durs.main) {
      return {
        phase: 'main',
        label: '💖 微笑主跑階段',
        bpm: seg.mainBpm,
        phaseRemain: durs.warmup + durs.main - elapsedSec,
        totalSec: totalSec,
        finished: false
      };
    }
    if (elapsedSec < totalSec) {
      return {
        phase: 'cooldown',
        label: '🌙 緩和收操階段',
        bpm: seg.cooldownBpm,
        phaseRemain: totalSec - elapsedSec,
        totalSec: totalSec,
        finished: false
      };
    }
    return {
      phase: 'cooldown',
      label: '🎉 課表已完成！可繼續或結束紀錄',
      bpm: seg.cooldownBpm,
      phaseRemain: 0,
      totalSec: totalSec,
      finished: true
    };
  }

  function estimateCalories(seconds) {
    var weight = Number(state.settings.weightKg) || 52;
    return Math.round(5.5 * weight * (seconds / 3600) * 1.05);
  }

  function updateLiveStatsDisplay() {
    var elapsedSec = Math.floor(elapsedMs / 1000);
    var mode = state.metronome.mode || 'free';
    var timerEl = $('timerDisplay');
    var subEl = $('timerSubLabel');

    if (mode === 'countdown') {
      $('segmentLiveBar').classList.add('hidden');
      var targetSec = (Number(state.metronome.countdownMinutes) || 20) * 60;
      var remain = targetSec - elapsedSec;
      if (remain >= 0) {
        timerEl.textContent = formatMMSS(remain);
        subEl.textContent = runStatus === 'idle' ? '目標倒數' : '剩餘時間';
      } else {
        timerEl.textContent = '+' + formatMMSS(Math.abs(remain));
        subEl.textContent = '已達標！超額時間';
      }
    } else if (mode === 'segment') {
      var segInfo = evaluateSegmentProgress(elapsedSec);
      var bar = $('segmentLiveBar');
      if (runStatus !== 'idle') {
        bar.classList.remove('hidden');
        $('segmentPhaseName').textContent = segInfo.label + '（' + segInfo.bpm + ' BPM）';
        $('segmentPhaseRemain').textContent = segInfo.finished
          ? '總時間已滿'
          : '本段剩餘 ' + formatMMSS(segInfo.phaseRemain);
        var pct = segInfo.totalSec > 0 ? Math.min(100, (elapsedSec / segInfo.totalSec) * 100) : 100;
        $('segmentProgressFill').style.width = pct.toFixed(1) + '%';
      } else {
        bar.classList.add('hidden');
      }

      var totalRemain = Math.max(0, segInfo.totalSec - elapsedSec);
      timerEl.textContent = runStatus === 'idle' ? formatMMSS(segInfo.totalSec) : formatMMSS(totalRemain);
      subEl.textContent = runStatus === 'idle' ? '課表總時長' : '課表剩餘';
    } else {
      $('segmentLiveBar').classList.add('hidden');
      timerEl.textContent = formatMMSS(elapsedSec);
      subEl.textContent = '已跑時間';
    }

    $('stepsDisplay').textContent = sessionSteps.toLocaleString();
    $('caloriesDisplay').textContent = estimateCalories(elapsedSec);
  }

  function syncMediaSessionMetadata() {
    var nick = state.settings.nickname || '寶貝老婆';
    var artworkUrl = '';
    try {
      var photos = DATA.RUNNER_PHOTOS || [];
      var idx = Storage.clamp(state.settings.runnerPhotoIndex, 0, Math.max(0, photos.length - 1));
      var styleId = getValidRunnerStyle(state.settings.runnerStyle);
      var styleAsset = photos[idx] && (photos[idx][styleId] || photos[idx].real);
      var thumbRel = styleAsset && styleAsset.thumb;
      if (thumbRel && global.location && global.location.href) {
        artworkUrl = new URL(thumbRel, global.location.href).href;
      }
    } catch (e) {}
    AudioEngine.updateMediaMetadata({
      title: nick + '專屬超慢跑・' + state.metronome.bpm + ' BPM',
      artist: '微笑超慢跑節拍器',
      artworkUrl: artworkUrl
    });
  }

  function handleAudioStatusChange(status) {
    audioEngineStatus = status;
    if (status === 'running' || status === 'idle') {
      audioRecoveryToastShown = false;
    }
    if (runStatus === 'running') {
      updateRunControlsUI();
      if (status === 'needs_gesture' && !audioRecoveryToastShown) {
        audioRecoveryToastShown = true;
        showToast('🔇 音訊被系統暫停，輕點畫面任意處即可恢復節拍聲音', 5000);
      }
    }
  }

  function updateRunControlsUI() {
    var playBtn = $('togglePlayBtn');
    var finishBtn = $('finishRunBtn');
    var chip = $('runStatusChip');

    if (runStatus === 'running') {
      playBtn.innerHTML = '⏸ 暫停一下';
      finishBtn.classList.remove('hidden');
      if (audioEngineStatus === 'needs_gesture') {
        chip.textContent = '🔇 系統暫停音訊，點一下畫面恢復';
      } else if (audioEngineStatus === 'recovering') {
        chip.textContent = '🔄 正在自動恢復節拍聲音…';
      } else {
        chip.textContent = '🏃‍♀️ 超慢跑節奏進行中';
      }
      chip.classList.add('running');
    } else if (runStatus === 'paused') {
      playBtn.innerHTML = '▶ 繼續超慢跑';
      finishBtn.classList.remove('hidden');
      chip.textContent = '☕ 已暫停，喘口氣再繼續';
      chip.classList.remove('running');
    } else {
      playBtn.innerHTML = '▶ 開始超慢跑';
      finishBtn.classList.add('hidden');
      chip.textContent = '🌸 準備好就起跑';
      chip.classList.remove('running');
    }
  }

  function handleBeatVisual(beatIdx, groupLen, isAccent) {
    sessionSteps += 1;
    bpmSampleSum += state.metronome.bpm;
    bpmSampleCount += 1;

    currentFoot = currentFoot === 'left' ? 'right' : 'left';
    if (!document.hidden) {
      renderBeatDots(beatIdx);
      updateVisualCue(beatIdx, currentFoot);
      triggerRunnerStep(currentFoot, isAccent && state.metronome.accentBeat1);
      $('stepsDisplay').textContent = sessionSteps.toLocaleString();
    }
  }

  function tickWorkoutTimer() {
    if (runStatus !== 'running') return;
    var now = Date.now();
    elapsedMs += Math.max(0, now - lastTickAt);
    lastTickAt = now;
    saveSessionCheckpoint(false);

    var elapsedSec = Math.floor(elapsedMs / 1000);
    var mode = state.metronome.mode || 'free';

    if (mode === 'countdown' && !countdownCompletedNotified) {
      var targetSec = (Number(state.metronome.countdownMinutes) || 20) * 60;
      if (elapsedSec >= targetSec) {
        countdownCompletedNotified = true;
        AudioEngine.playCompletionChime();
        showToast('🎉 ' + state.metronome.countdownMinutes + ' 分鐘目標達成！好厲害，可以按「結束紀錄」或繼續多跑一點 💕', 5000);
      }
    }

    if (mode === 'segment') {
      var segInfo = evaluateSegmentProgress(elapsedSec);
      if (segInfo.phase !== currentSegmentPhase) {
        currentSegmentPhase = segInfo.phase;
        setBpm(segInfo.bpm, true);
        AudioEngine.playPhaseChime();
        showToast(segInfo.label + '：已自動切換為 ' + segInfo.bpm + ' BPM ✨', 3600);
      }
      if (segInfo.finished && !segmentCompletedNotified) {
        segmentCompletedNotified = true;
        AudioEngine.playCompletionChime();
        showToast(personalizeText('🎉 分段課表圓滿達成！寶貝老婆超棒，隨時可以結束紀錄囉 💖'), 5000);
      }
    }

    var elapsedMin = Math.floor(elapsedSec / 60);
    if (elapsedMin > 0 && DATA.DEFAULT_QUOTES.milestones[elapsedMin] && !triggeredMilestones[elapsedMin]) {
      triggeredMilestones[elapsedMin] = true;
      showToast(personalizeText(DATA.DEFAULT_QUOTES.milestones[elapsedMin]), 4500);
    }

    updateLiveStatsDisplay();
  }

  function startActualRun() {
    if (stretchRunning) {
      stopStretchTimer();
    }
    if ($('sessionRecoveryBanner')) {
      $('sessionRecoveryBanner').classList.add('hidden');
      recoveredSession = null;
    }

    if (runStatus === 'idle') {
      elapsedMs = 0;
      sessionSteps = 0;
      bpmSampleSum = 0;
      bpmSampleCount = 0;
      countdownCompletedNotified = false;
      segmentCompletedNotified = false;
      triggeredMilestones = {};

      if (state.metronome.mode === 'segment') {
        var segStart = evaluateSegmentProgress(0);
        currentSegmentPhase = segStart.phase;
        setBpm(segStart.bpm, true);
      } else {
        currentSegmentPhase = '';
      }
    }

    runStatus = 'running';
    lastTickAt = Date.now();
    if ($('runnerStage')) $('runnerStage').classList.add('is-running');
    if (timerInterval) global.clearInterval(timerInterval);
    timerInterval = global.setInterval(tickWorkoutTimer, 250);

    AudioEngine.start({
      bpm: state.metronome.bpm,
      beatsPerGroup: state.metronome.beatsPerGroup,
      sound: state.metronome.sound,
      accentBeat1: state.metronome.accentBeat1,
      volume: state.metronome.volume,
      onBeat: handleBeatVisual,
      onStatusChange: handleAudioStatusChange
    });

    syncMediaSessionMetadata();
    wakeLockRetryCount = 0;
    requestWakeLock();
    updateRunControlsUI();
    updateLiveStatsDisplay();
  }

  function pauseRun() {
    if (runStatus !== 'running') return;
    tickWorkoutTimer();
    runStatus = 'paused';
    saveSessionCheckpoint(true);
    if ($('runnerStage')) $('runnerStage').classList.remove('is-running');
    if (timerInterval) {
      global.clearInterval(timerInterval);
      timerInterval = null;
    }
    AudioEngine.stop();
    renderBeatDots(-1);
    if (!stretchRunning) releaseWakeLock();
    updateRunControlsUI();
  }

  function clearSyncTimers() {
    syncTimeoutIds.forEach(function (id) {
      global.clearTimeout(id);
    });
    syncTimeoutIds = [];
  }

  function startWatchSyncCountdown() {
    AudioEngine.prepareStartFromGesture();
    clearSyncTimers();
    var numEl = $('syncCountNum');
    openModal('watchSyncOverlay');

    numEl.textContent = '3';
    AudioEngine.playSyncCountdownTone(3);

    syncTimeoutIds.push(
      global.setTimeout(function () {
        numEl.textContent = '2';
        AudioEngine.playSyncCountdownTone(2);
      }, 900)
    );

    syncTimeoutIds.push(
      global.setTimeout(function () {
        numEl.textContent = '1';
        AudioEngine.playSyncCountdownTone(1);
      }, 1800)
    );

    syncTimeoutIds.push(
      global.setTimeout(function () {
        AudioEngine.playSyncCountdownTone('go');
        closeModal('watchSyncOverlay');
        startActualRun();
      }, 2700)
    );
  }

  function resetRunSession() {
    runStatus = 'idle';
    currentFoot = 'left';
    Storage.clearActiveSession();
    if ($('runnerStage')) {
      $('runnerStage').classList.remove('is-running');
      $('runnerStage').setAttribute('data-foot', 'left');
    }
    if ($('runnerBody')) $('runnerBody').classList.remove('step-left', 'step-right');
    if ($('runnerShadow')) $('runnerShadow').classList.remove('step-left', 'step-right');
    if ($('runnerImgLeft')) $('runnerImgLeft').classList.add('is-active');
    if ($('runnerImgRight')) $('runnerImgRight').classList.remove('is-active');
    if (timerInterval) {
      global.clearInterval(timerInterval);
      timerInterval = null;
    }
    AudioEngine.stop();
    if (!stretchRunning) releaseWakeLock();
    elapsedMs = 0;
    sessionSteps = 0;
    bpmSampleSum = 0;
    bpmSampleCount = 0;
    currentSegmentPhase = '';
    renderBeatDots(-1);
    updateRunControlsUI();
    updateLiveStatsDisplay();
  }

  // ==================== Completion Modal ====================
  function openCompletionModal() {
    if (runStatus === 'running') {
      pauseRun();
    }
    var durationSec = Math.max(1, Math.floor(elapsedMs / 1000));
    var avgBpm = bpmSampleCount > 0 ? Math.round(bpmSampleSum / bpmSampleCount) : state.metronome.bpm;
    var estCal = estimateCalories(durationSec);

    pendingRunSummary = {
      durationSeconds: durationSec,
      steps: sessionSteps,
      avgBpm: avgBpm,
      estimatedCalories: estCal
    };

    var quote = state.settings.customCompletionQuote
      ? state.settings.customCompletionQuote
      : DATA.DEFAULT_QUOTES.completion;
    $('completionQuoteText').textContent = personalizeText(quote);
    $('summaryDuration').textContent = formatMMSS(durationSec);
    $('summarySteps').textContent = sessionSteps.toLocaleString();
    $('summaryBpm').textContent = avgBpm;

    $('watchCalInput').value = '';
    $('watchHrInput').value = '';
    $('watchDistInput').value = '';
    $('runNoteInput').value = '';

    var z2 = Storage.getZone2Range(state.settings.age);
    $('zone2HintRange').textContent =
      '依目前年齡設定 (' + state.settings.age + ' 歲)，超慢跑黃金微笑燃脂 Zone 2 心率為 ' + z2.min + '–' + z2.max + ' bpm';
    $('zone2LiveFeedback').classList.add('hidden');

    selectedMoodId = 'happy';
    renderMoodPicker('moodPicker', selectedMoodId, function (id) {
      selectedMoodId = id;
    });
    openModal('completionModal');
    AudioEngine.playCompletionChime();
  }

  function renderMoodPicker(containerId, activeId, onPick) {
    var box = $(containerId);
    if (!box) return;
    box.innerHTML = '';
    DATA.MOODS.forEach(function (m) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mood-btn' + (activeId === m.id ? ' active' : '');
      btn.textContent = m.emoji + ' ' + m.label;
      btn.addEventListener('click', function () {
        onPick(m.id);
        renderMoodPicker(containerId, m.id, onPick);
      });
      box.appendChild(btn);
    });
  }

  function updateZone2Feedback(hrInputId, feedbackElId) {
    var hrVal = Number($(hrInputId).value);
    var el = $(feedbackElId);
    var res = Storage.evaluateHeartRate(hrVal, state.settings.age);
    if (!res) {
      el.classList.add('hidden');
      return;
    }
    el.className = 'zone2-feedback ' + res.status;
    el.textContent = res.label + '：' + res.detail;
    el.classList.remove('hidden');
  }

  function sortRecordsDesc() {
    state.records.sort(function (a, b) {
      var ta = Date.parse(a.createdAt || '') || 0;
      var tb = Date.parse(b.createdAt || '') || 0;
      if (tb !== ta) return tb - ta;
      return String(b.id || '').localeCompare(String(a.id || ''));
    });
  }

  function commitPendingRun(goToStretch) {
    if (!pendingRunSummary) return;

    var watchCal = Number($('watchCalInput').value) || null;
    var watchHr = Number($('watchHrInput').value) || null;
    var watchDist = Number($('watchDistInput').value) || null;
    var note = $('runNoteInput').value.trim();

    var hrEval = watchHr ? Storage.evaluateHeartRate(watchHr, state.settings.age) : null;
    var hasWatchData = Boolean(watchCal || watchHr || watchDist);
    var now = new Date();
    var nowIso = now.toISOString();

    var record = {
      id: 'run_' + now.getTime(),
      createdAt: nowIso,
      updatedAt: nowIso,
      dateKey: Storage.formatLocalDateKey(now),
      durationSeconds: pendingRunSummary.durationSeconds,
      steps: pendingRunSummary.steps,
      avgBpm: pendingRunSummary.avgBpm,
      estimatedCalories: pendingRunSummary.estimatedCalories,
      watchCalories: watchCal ? Math.round(watchCal) : null,
      watchHr: watchHr ? Storage.clamp(Math.round(watchHr), 40, 220) : null,
      watchDistance: watchDist ? Math.round(watchDist * 100) / 100 : null,
      hasWatchData: hasWatchData,
      zone2Hit: Boolean(hrEval && hrEval.status === 'zone2'),
      mood: selectedMoodId,
      note: note
    };

    state.records.unshift(record);
    sortRecordsDesc();
    persistState('records', { immediate: true });

    pendingRunSummary = null;
    closeModal('completionModal');
    resetRunSession();
    renderRecordsTab();
    renderRewardsTab();
    renderRewardBadges();

    var syncHint = Cloud && Cloud.isConfigured(state) ? '（正自動同步雲端 ☁️）' : '';
    if (goToStretch) {
      switchTab('stretch');
      resetStretch();
      showToast('紀錄已儲存' + syncHint + '！一起來做 3 分鐘伸展 🧘‍♀️');
    } else {
      showToast('太棒了！今日超慢跑打卡完成，按摩存摺＋1 💕' + syncHint);
    }
  }

  // ==================== Manual Check-in & Edit Record Modal ====================
  function openRecordEditor(record) {
    editingRecordId = record ? record.id : null;
    var isEdit = Boolean(record);

    $('recordEditorTitle').textContent = isEdit
      ? '✏️ 編輯紀錄／補填 Apple Watch 數據'
      : '＋ 手動補打卡（可填 Apple Watch 數據）';

    var now = new Date();
    if (isEdit) {
      var d = new Date(record.createdAt);
      var validDate = !isNaN(d.getTime());
      $('editorDateInput').value = record.dateKey || Storage.formatLocalDateKey(validDate ? d : now);
      $('editorTimeInput').value = validDate ? pad2(d.getHours()) + ':' + pad2(d.getMinutes()) : pad2(now.getHours()) + ':' + pad2(now.getMinutes());
      $('editorDurationMin').value = Math.max(1, Math.round((Number(record.durationSeconds) || 60) / 60));
      $('editorAvgBpm').value = record.avgBpm || 180;
      $('editorSteps').value = record.steps != null ? record.steps : '';
      $('editorWatchCal').value = record.watchCalories || '';
      $('editorWatchHr').value = record.watchHr || '';
      $('editorWatchDist').value = record.watchDistance || '';
      $('editorNoteInput').value = record.note || '';
      editorMoodId = record.mood || 'happy';
    } else {
      $('editorDateInput').value = selectedDateKey || Storage.formatLocalDateKey(now);
      $('editorTimeInput').value = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
      $('editorDurationMin').value = 20;
      $('editorAvgBpm').value = state.metronome.bpm || 180;
      $('editorSteps').value = '';
      $('editorWatchCal').value = '';
      $('editorWatchHr').value = '';
      $('editorWatchDist').value = '';
      $('editorNoteInput').value = '';
      editorMoodId = 'happy';
    }

    var z2 = Storage.getZone2Range(state.settings.age);
    $('editorZone2Hint').textContent =
      '依目前年齡設定 (' + state.settings.age + ' 歲)，微笑燃脂 Zone 2 心率為 ' + z2.min + '–' + z2.max + ' bpm';
    updateZone2Feedback('editorWatchHr', 'editorZone2Feedback');

    renderMoodPicker('editorMoodPicker', editorMoodId, function (id) {
      editorMoodId = id;
    });

    openModal('recordEditorModal');
  }

  function saveRecordFromEditor() {
    var dateStr = $('editorDateInput').value || Storage.formatLocalDateKey(new Date());
    var timeStr = $('editorTimeInput').value || '20:00';
    var durMin = Storage.clamp($('editorDurationMin').value || 20, 1, 240);
    var avgBpm = Storage.clamp($('editorAvgBpm').value || 180, 100, 200);
    var stepsRaw = $('editorSteps').value;
    var steps = stepsRaw !== '' && Number(stepsRaw) >= 0 ? Math.round(Number(stepsRaw)) : Math.round(durMin * avgBpm);

    var watchCal = Number($('editorWatchCal').value) || null;
    var watchHr = Number($('editorWatchHr').value) || null;
    var watchDist = Number($('editorWatchDist').value) || null;
    var note = $('editorNoteInput').value.trim();

    var dateParts = dateStr.split('-');
    var timeParts = timeStr.split(':');
    var localDt = new Date(
      Number(dateParts[0]) || new Date().getFullYear(),
      (Number(dateParts[1]) || 1) - 1,
      Number(dateParts[2]) || 1,
      Number(timeParts[0]) || 0,
      Number(timeParts[1]) || 0,
      0
    );
    var createdAtIso = isNaN(localDt.getTime()) ? new Date().toISOString() : localDt.toISOString();
    var nowIso = new Date().toISOString();
    var durationSeconds = Math.round(durMin * 60);
    var hrEval = watchHr ? Storage.evaluateHeartRate(watchHr, state.settings.age) : null;
    var hasWatchData = Boolean(watchCal || watchHr || watchDist);

    if (editingRecordId) {
      var target = state.records.find(function (r) {
        return r.id === editingRecordId;
      });
      if (target) {
        target.dateKey = dateStr;
        target.createdAt = createdAtIso;
        target.updatedAt = nowIso;
        target.durationSeconds = durationSeconds;
        target.steps = steps;
        target.avgBpm = avgBpm;
        target.estimatedCalories = estimateCalories(durationSeconds);
        target.watchCalories = watchCal ? Math.round(watchCal) : null;
        target.watchHr = watchHr ? Storage.clamp(Math.round(watchHr), 40, 220) : null;
        target.watchDistance = watchDist ? Math.round(watchDist * 100) / 100 : null;
        target.hasWatchData = hasWatchData;
        target.zone2Hit = Boolean(hrEval && hrEval.status === 'zone2');
        target.mood = editorMoodId;
        target.note = note;
      }
    } else {
      state.records.unshift({
        id: 'run_manual_' + Date.now(),
        createdAt: createdAtIso,
        updatedAt: nowIso,
        dateKey: dateStr,
        durationSeconds: durationSeconds,
        steps: steps,
        avgBpm: avgBpm,
        estimatedCalories: estimateCalories(durationSeconds),
        watchCalories: watchCal ? Math.round(watchCal) : null,
        watchHr: watchHr ? Storage.clamp(Math.round(watchHr), 40, 220) : null,
        watchDistance: watchDist ? Math.round(watchDist * 100) / 100 : null,
        hasWatchData: hasWatchData,
        zone2Hit: Boolean(hrEval && hrEval.status === 'zone2'),
        mood: editorMoodId,
        note: note,
        manualEntry: true
      });
    }

    sortRecordsDesc();
    persistState('records', { immediate: true });
    closeModal('recordEditorModal');
    renderRecordsTab();
    renderRewardsTab();
    renderRewardBadges();

    var syncHint = Cloud && Cloud.isConfigured(state) ? '，已自動同步至雲端 ☁️' : '';
    showToast((editingRecordId ? '紀錄已更新' : '補打卡完成，按摩存摺＋1 💕') + syncHint);
    editingRecordId = null;
  }

  // ==================== Stretch Tab ====================
  function renderStretchView() {
    var list = DATA.STRETCHES;
    var cur = list[stretchIdx];
    $('stretchProgressText').textContent = stretchCompleted
      ? '🎉 全部 ' + list.length + ' 個伸展動作已完成！'
      : '步驟 ' + (stretchIdx + 1) + ' / ' + list.length + '・防小腿緊繃好線條';
    $('stretchSvgBox').innerHTML = cur.svg;
    $('stretchTitle').textContent = cur.name;
    $('stretchSideBadge').textContent = stretchCompleted ? '已完成 ✓' : cur.side;
    $('stretchSecondsDisplay').textContent = formatMMSS(stretchRemainSec);
    $('stretchTipText').textContent = cur.tip;
    $('stretchPlayBtn').textContent = stretchCompleted
      ? '↺ 再伸展一次'
      : stretchRunning
        ? '⏸ 暫停伸展'
        : '▶ 開始伸展';

    var stepList = $('stretchStepList');
    stepList.innerHTML = '';
    list.forEach(function (st, idx) {
      var isDone = stretchCompleted || idx < stretchIdx;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'stretch-step-item' + (!stretchCompleted && idx === stretchIdx ? ' active' : isDone ? ' done' : '');
      btn.innerHTML =
        '<div><strong>' + (idx + 1) + '. ' + escapeHtml(st.name) + '</strong><div class="card-subtitle">' + escapeHtml(st.side) + '</div></div>' +
        '<span class="badge-pill">' + (isDone ? '✓ 完成' : st.duration + 's') + '</span>';
      btn.addEventListener('click', function () {
        stretchCompleted = false;
        stretchIdx = idx;
        stretchRemainSec = DATA.STRETCHES[stretchIdx].duration;
        renderStretchView();
      });
      stepList.appendChild(btn);
    });
  }

  function stopStretchTimer() {
    stretchRunning = false;
    if (stretchInterval) {
      global.clearInterval(stretchInterval);
      stretchInterval = null;
    }
    if (runStatus !== 'running') {
      releaseWakeLock();
    }
    renderStretchView();
  }

  function resetStretch() {
    stretchCompleted = false;
    stopStretchTimer();
    stretchIdx = 0;
    stretchRemainSec = DATA.STRETCHES[0].duration;
    renderStretchView();
  }

  function advanceStretchStep(auto) {
    if (stretchIdx < DATA.STRETCHES.length - 1) {
      stretchCompleted = false;
      stretchIdx += 1;
      stretchRemainSec = DATA.STRETCHES[stretchIdx].duration;
      AudioEngine.playPhaseChime();
      renderStretchView();
      if (auto) {
        showToast('下一個動作：' + DATA.STRETCHES[stretchIdx].name + ' 🌸');
      }
    } else {
      stretchRemainSec = 0;
      stretchCompleted = true;
      stopStretchTimer();
      AudioEngine.playCompletionChime();
      showToast('🎉 3 分鐘跑後伸展完成！雙腿輕盈又放鬆 💖', 4500);
    }
  }

  function toggleStretchPlay() {
    AudioEngine.ensureContext();
    if (stretchCompleted) {
      resetStretch();
    }
    if (stretchRunning) {
      stopStretchTimer();
      return;
    }
    stretchRunning = true;
    requestWakeLock();
    renderStretchView();
    stretchInterval = global.setInterval(function () {
      if (stretchRemainSec > 1) {
        stretchRemainSec -= 1;
        $('stretchSecondsDisplay').textContent = formatMMSS(stretchRemainSec);
      } else {
        advanceStretchStep(true);
      }
    }, 1000);
  }

  // ==================== Records & Calendar Tab ====================
  function renderRecordsTab() {
    var stats = Storage.getStats(state);
    var goal = Number(state.settings.weeklyGoalRuns) || 4;
    var weekPct = Math.min(100, Math.round((stats.weekRuns / goal) * 100));

    $('statsSummaryGrid').innerHTML =
      '<div class="stat-card">' +
      '  <div class="stat-card-label">🔥 連續打卡天數</div>' +
      '  <div class="stat-card-value">' + stats.streak + ' <span style="font-size:0.875rem;">天</span></div>' +
      '  <div class="stat-card-sub">' + (stats.ranToday ? '今天已完成打卡 💖' : '今天還沒跑喔～') + '</div>' +
      '</div>' +
      '<div class="stat-card">' +
      '  <div class="stat-card-label">🎯 本週目標進度</div>' +
      '  <div class="stat-card-value">' + stats.weekRuns + ' / ' + goal + ' <span style="font-size:0.875rem;">次</span></div>' +
      '  <div class="progress-track" style="margin-top:6px;"><div class="progress-fill" style="width:' + weekPct + '%"></div></div>' +
      '</div>' +
      '<div class="stat-card">' +
      '  <div class="stat-card-label">⏱️ 累計跑步總計</div>' +
      '  <div class="stat-card-value">' + stats.totalRuns + ' <span style="font-size:0.875rem;">次</span></div>' +
      '  <div class="stat-card-sub">共 ' + stats.totalMinutes + ' 分鐘</div>' +
      '</div>' +
      '<div class="stat-card">' +
      '  <div class="stat-card-label">👣 累計總步數</div>' +
      '  <div class="stat-card-value">' + stats.totalSteps.toLocaleString() + '</div>' +
      '  <div class="stat-card-sub">累計約 ' + stats.totalCalories.toLocaleString() + ' 大卡</div>' +
      '</div>';

    renderCalendar(stats.dateSet, stats.dateCountMap || {});
    renderHistoryList();
  }

  function renderCalendar(dateSet, dateCountMap) {
    $('calendarTitle').textContent = calYear + ' 年 ' + (calMonth + 1) + ' 月';
    var now = new Date();
    var isCurrentMonth = calYear === now.getFullYear() && calMonth === now.getMonth();
    if ($('calTodayBtn')) {
      $('calTodayBtn').classList.toggle('hidden', isCurrentMonth && !selectedDateKey);
    }

    var grid = $('calendarDays');
    grid.innerHTML = '';

    var firstDay = new Date(calYear, calMonth, 1).getDay();
    var daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    var todayKey = Storage.formatLocalDateKey(now);

    for (var blank = 0; blank < firstDay; blank++) {
      var emptyCell = document.createElement('div');
      emptyCell.className = 'cal-day empty';
      grid.appendChild(emptyCell);
    }

    for (var day = 1; day <= daysInMonth; day++) {
      var key = calYear + '-' + pad2(calMonth + 1) + '-' + pad2(day);
      var runCount = dateCountMap[key] || 0;
      var hasRun = Boolean(dateSet[key]);
      var isToday = key === todayKey;
      var isSelected = key === selectedDateKey;

      var cell = document.createElement('button');
      cell.type = 'button';
      cell.className =
        'cal-day' +
        (hasRun ? ' has-run' : '') +
        (isToday ? ' is-today' : '') +
        (isSelected ? ' selected' : '');
      cell.innerHTML =
        '<span>' + day + '</span>' +
        (hasRun ? '<span class="cal-stamp">💗</span>' : '') +
        (runCount > 1 ? '<span class="cal-count-badge">×' + runCount + '</span>' : '');
      cell.setAttribute('data-cal-date', key);

      (function (dateKey) {
        cell.addEventListener('click', function () {
          selectedDateKey = selectedDateKey === dateKey ? null : dateKey;
          renderRecordsTab();
        });
      })(key);

      grid.appendChild(cell);
    }

    var banner = $('selectedDayBanner');
    if (selectedDateKey) {
      var dayCount = state.records.filter(function (r) {
        return r.dateKey === selectedDateKey;
      }).length;
      banner.textContent = '📅 已篩選 ' + selectedDateKey + '（共 ' + dayCount + ' 筆紀錄）';
      $('clearDayFilterBtn').classList.remove('hidden');
    } else {
      banner.textContent = '點選日期可篩選當天的超慢跑紀錄，或按右上「＋ 手動補打卡」補登 💕';
      $('clearDayFilterBtn').classList.add('hidden');
    }
  }

  function renderHistoryList() {
    var listEl = $('historyList');
    var moodMap = {};
    DATA.MOODS.forEach(function (m) {
      moodMap[m.id] = m.emoji + ' ' + m.label;
    });

    var items = state.records;
    if (selectedDateKey) {
      items = items.filter(function (r) {
        return r.dateKey === selectedDateKey;
      });
    }

    if (items.length === 0) {
      listEl.innerHTML =
        '<div class="sub-panel" style="text-align:center; color: var(--text-sub);">' +
        (selectedDateKey ? '這一天還沒有打卡紀錄，可點右上「＋ 手動補打卡」補登喔 🌸' : '還沒有跑步紀錄，按下「開始超慢跑」或「＋ 手動補打卡」踏出第一步吧 💕') +
        '</div>';
      return;
    }

    listEl.innerHTML = '';
    items.forEach(function (rec) {
      var d = new Date(rec.createdAt);
      var timeStr = isNaN(d.getTime())
        ? rec.dateKey
        : rec.dateKey + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());

      var kcal = rec.watchCalories || rec.estimatedCalories || 0;
      var hasActualWatch = Boolean(rec.watchCalories || rec.watchHr || rec.watchDistance);
      var badges =
        '<span class="badge-pill">⏱️ ' + formatMMSS(rec.durationSeconds) + '</span>' +
        '<span class="badge-pill">👣 ' + (Number(rec.steps) || 0).toLocaleString() + ' 步</span>' +
        '<span class="badge-pill">🎵 ' + rec.avgBpm + ' BPM</span>' +
        '<span class="badge-pill">🔥 ' + kcal + ' kcal</span>';

      if (hasActualWatch) {
        badges += '<span class="badge-pill watch">⌚ Apple Watch</span>';
      }
      if (rec.watchHr) {
        badges +=
          '<span class="badge-pill ' +
          (rec.zone2Hit ? 'zone2' : '') +
          '">❤️ ' +
          rec.watchHr +
          ' bpm' +
          (rec.zone2Hit ? ' (Zone 2)' : '') +
          '</span>';
      }
      if (rec.watchDistance) {
        badges += '<span class="badge-pill">📏 ' + rec.watchDistance + ' km</span>';
      }
      if (rec.mood && moodMap[rec.mood]) {
        badges += '<span class="badge-pill">' + escapeHtml(moodMap[rec.mood]) + '</span>';
      }

      var item = document.createElement('div');
      item.className = 'history-item';
      item.innerHTML =
        '<div class="history-top">' +
        '  <span class="history-date">' + escapeHtml(timeStr) + '</span>' +
        '  <div class="history-actions">' +
        '    <button type="button" class="btn-secondary btn-sm" data-edit-record="' + escapeHtml(rec.id) + '" style="padding:3px 9px; font-size:0.71875rem;">✏️ ' + (hasActualWatch ? '編輯' : '補填手錶') + '</button>' +
        '    <button type="button" class="btn-ghost btn-sm" data-del-record="' + escapeHtml(rec.id) + '" style="padding:3px 9px; font-size:0.71875rem;">刪除</button>' +
        '  </div>' +
        '</div>' +
        '<div class="history-badges">' + badges + '</div>' +
        (rec.note ? '<div style="margin-top:8px; font-size:0.78125rem; color:var(--text-sub);">💬 ' + escapeHtml(rec.note) + '</div>' : '');

      item.querySelector('[data-edit-record]').addEventListener('click', function () {
        openRecordEditor(rec);
      });

      item.querySelector('[data-del-record]').addEventListener('click', function () {
        askConfirm(
          '刪除跑步紀錄',
          '確定要刪除 ' + timeStr + ' 這筆紀錄嗎？刪除後累計次數與按摩集點也會同步更新（並同步到另一台裝置）。',
          '確定刪除',
          function () {
            state.records = state.records.filter(function (r) {
              return r.id !== rec.id;
            });
            Storage.markDeleted(state, 'records', rec.id, rec);
            persistState('records', { immediate: true });
            renderRecordsTab();
            renderRewardsTab();
            renderRewardBadges();
            showToast('已刪除該筆紀錄');
          }
        );
      });

      listEl.appendChild(item);
    });
  }

  // ==================== Massage Rewards Tab ====================
  function renderRewardBadges() {
    var passbook = Storage.getMassagePassbook(state);
    var count = passbook.readyCount;
    [$('desktopRewardBadge'), $('mobileRewardBadge')].forEach(function (badge) {
      if (!badge) return;
      badge.textContent = count;
      badge.classList.toggle('hidden', count <= 0);
    });
  }

  function openRedeemModal(rewardId, title, desc) {
    var now = new Date();
    var nowIso = now.toISOString();
    var timeStr = Storage.formatLocalDateKey(now) + ' ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes());

    state.redeemedRewards.unshift({
      id: 'red_' + now.getTime(),
      rewardId: rewardId,
      title: title,
      desc: desc,
      redeemedAt: nowIso,
      updatedAt: nowIso,
      displayTime: timeStr
    });
    persistState('rewards', { immediate: true });
    renderRewardsTab();
    renderRewardBadges();

    $('redeemedTicketTitle').textContent = personalizeText(title);
    $('redeemedTicketDesc').textContent = personalizeText(desc);
    $('redeemedTicketTime').textContent = '兌換時間：' + timeStr;
    openModal('redeemModal');
    AudioEngine.playCompletionChime();
  }

  function renderRewardsTab() {
    var pb = Storage.getMassagePassbook(state);
    $('passbookTotalRunsBadge').textContent = '已累積 ' + pb.totalRuns + ' 次';

    var slotsEl = $('stampSlots');
    slotsEl.innerHTML = '';
    var filledCount =
      pb.availableStampCoupons > 0 && pb.currentCycleStamps === 0 ? pb.everyRuns : pb.currentCycleStamps;

    for (var i = 1; i <= pb.everyRuns; i++) {
      var slot = document.createElement('div');
      slot.className = 'stamp-slot' + (i <= filledCount ? ' filled' : '');
      slot.innerHTML = i <= filledCount ? '<span style="font-size:1.25rem;">💖</span><span>第 ' + i + ' 跑</span>' : '<span>' + i + '</span>';
      slotsEl.appendChild(slot);
    }

    var statusText = '';
    if (pb.availableStampCoupons > 0) {
      statusText = '🎉 目前有 ' + pb.availableStampCoupons + ' 張「15 分鐘部位任選按摩券」可以兌換！';
      if (pb.currentCycleStamps > 0) {
        statusText += '（下一張集點進度：' + pb.currentCycleStamps + ' / ' + pb.everyRuns + '）';
      }
      $('redeemStampCouponBtn').classList.remove('hidden');
    } else {
      statusText = '再跑 ' + pb.runsToNextStampCoupon + ' 次就能獲得下一張 15 分鐘專屬按摩券囉 💕';
      $('redeemStampCouponBtn').classList.add('hidden');
    }
    $('stampStatusText').textContent = statusText;

    var grid = $('milestoneTicketsGrid');
    grid.innerHTML = '';
    pb.milestones.forEach(function (m) {
      var card = document.createElement('div');
      card.className = 'massage-ticket' + (m.redeemed ? ' redeemed' : m.unlocked ? ' unlocked' : '');
      var pct = Math.min(100, Math.round((m.progress / m.targetRuns) * 100));

      var actionHtml = '';
      if (m.redeemed) {
        actionHtml = '<span class="badge-pill">✓ 已兌換享受完畢</span>';
      } else if (m.unlocked) {
        actionHtml = '<button type="button" class="btn-primary btn-sm" data-redeem-milestone="' + escapeHtml(m.id) + '" style="flex:0 0 auto;">🎁 立即兌換按摩</button>';
      } else {
        actionHtml = '<span class="card-subtitle">還差 ' + m.remainingRuns + ' 次解鎖</span>';
      }

      var customDelHtml = m.isCustom
        ? '<button type="button" class="btn-ghost btn-sm" data-del-custom-reward="' + escapeHtml(m.id) + '" style="padding:3px 8px; font-size:0.6875rem;">刪除</button>'
        : '';

      var displayTitle = personalizeText(m.title);
      var displayDesc = personalizeText(m.desc);

      card.innerHTML =
        '<div>' +
        '  <div class="ticket-header">' +
        '    <div>' +
        '      <h3 class="ticket-title">💆‍♀️ ' + escapeHtml(displayTitle) + '</h3>' +
        '      <p class="ticket-desc">' + escapeHtml(displayDesc) + '</p>' +
        '    </div>' +
        '    <span class="badge-pill">' + m.progress + ' / ' + m.targetRuns + ' 次</span>' +
        '  </div>' +
        '  <div class="progress-track" style="margin-top:10px;"><div class="progress-fill" style="width:' + pct + '%"></div></div>' +
        '</div>' +
        '<div class="ticket-footer">' +
        '  <div style="display:flex; align-items:center; gap:6px;"><span class="badge-pill">⏰ ' + escapeHtml(m.duration) + '</span>' + customDelHtml + '</div>' +
        '  <div>' + actionHtml + '</div>' +
        '</div>';

      var redeemBtn = card.querySelector('[data-redeem-milestone]');
      if (redeemBtn) {
        redeemBtn.addEventListener('click', function () {
          openRedeemModal(m.id, displayTitle, displayDesc);
        });
      }

      var delCustomBtn = card.querySelector('[data-del-custom-reward]');
      if (delCustomBtn) {
        delCustomBtn.addEventListener('click', function () {
          askConfirm('移除客製按摩券', '確定要移除「' + displayTitle + '」嗎？', '確定移除', function () {
            var removedCustom = state.customRewards.find(function (c) {
              return c.id === m.id;
            });
            state.customRewards = state.customRewards.filter(function (c) {
              return c.id !== m.id;
            });
            Storage.markDeleted(state, 'customRewards', m.id, removedCustom);
            persistState('rewards', { immediate: true });
            renderRewardsTab();
            renderRewardBadges();
            showToast('已移除自訂按摩券');
          });
        });
      }

      grid.appendChild(card);
    });

    var redList = $('redeemedHistoryList');
    if (pb.redeemedHistory.length === 0) {
      redList.innerHTML = '<div class="sub-panel" style="text-align:center; color:var(--text-sub);">尚未兌換過按摩券，加油集點吧 💕</div>';
    } else {
      redList.innerHTML = '';
      pb.redeemedHistory.forEach(function (item) {
        var row = document.createElement('div');
        row.className = 'history-item';
        row.innerHTML =
          '<div class="history-top">' +
          '  <span class="history-date">💆‍♀️ ' + escapeHtml(personalizeText(item.title)) + '</span>' +
          '  <div class="history-actions">' +
          '    <span class="badge-pill">已使用</span>' +
          '    <button type="button" class="btn-ghost btn-sm" data-del-redeemed="' + escapeHtml(item.id) + '" style="padding:2px 8px; font-size:0.6875rem;">復原</button>' +
          '  </div>' +
          '</div>' +
          '<div class="card-subtitle">兌換時間：' + escapeHtml(item.displayTime || Storage.formatLocalDateKey(item.redeemedAt)) + '</div>';

        row.querySelector('[data-del-redeemed]').addEventListener('click', function () {
          askConfirm('復原兌換紀錄', '不小心按到兌換嗎？確定要刪除這筆兌換紀錄並退回按摩券嗎？', '退回按摩券', function () {
            state.redeemedRewards = state.redeemedRewards.filter(function (r) {
              return r.id !== item.id;
            });
            Storage.markDeleted(state, 'redeemedRewards', item.id, item);
            persistState('rewards', { immediate: true });
            renderRewardsTab();
            renderRewardBadges();
            showToast('已復原該張按摩券 💕');
          });
        });

        redList.appendChild(row);
      });
    }
  }

  // ==================== Settings Modal ====================
  function openSettingsModal(focusCloudPanel) {
    var cfg = Cloud ? Cloud.getConfig(state) : { workerUrl: '', token: '', autoSync: true };
    $('setCloudWorkerUrl').value = cfg.workerUrl || '';
    $('setCloudToken').value = cfg.token || '';
    $('setCloudToken').type = 'password';
    $('setCloudAutoSync').checked = cfg.autoSync !== false;
    $('pastePairCodeInput').value = '';
    $('pairQrDrawer').classList.add('hidden');

    $('setNickname').value = state.settings.nickname || '寶貝老婆';
    $('setWeeklyGoal').value = state.settings.weeklyGoalRuns || 4;
    $('setWeight').value = state.settings.weightKg || 52;
    $('setAge').value = state.settings.age || 28;
    $('setShowQuotes').checked = state.settings.showQuotes !== false;
    $('setWakeLock').checked = state.settings.wakeLockEnabled !== false;
    $('setBannerQuotes').value = (state.settings.customBannerQuotes || []).join('\n');
    $('setCompletionQuote').value = state.settings.customCompletionQuote || '';

    renderCloudSyncUI();
    openModal('settingsModal');

    if (focusCloudPanel && $('cloudSyncSettingsPanel')) {
      global.setTimeout(function () {
        $('cloudSyncSettingsPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  }

  function applyCloudInputsToState() {
    if (!state.settings.cloudSync) {
      state.settings.cloudSync = { workerUrl: '', token: '', autoSync: true, lastSyncAt: '' };
    }
    state.settings.cloudSync.workerUrl = Cloud.normalizeWorkerUrl($('setCloudWorkerUrl').value);
    state.settings.cloudSync.token = $('setCloudToken').value.trim();
    state.settings.cloudSync.autoSync = $('setCloudAutoSync').checked;
  }

  function saveSettingsFromModal() {
    applyCloudInputsToState();
    state.settings.nickname = $('setNickname').value.trim() || '寶貝老婆';
    state.settings.weeklyGoalRuns = Storage.clamp($('setWeeklyGoal').value, 1, 7);
    state.settings.weightKg = Storage.clamp($('setWeight').value, 30, 150);
    state.settings.age = Storage.clamp($('setAge').value, 15, 85);
    state.settings.showQuotes = $('setShowQuotes').checked;
    state.settings.wakeLockEnabled = $('setWakeLock').checked;

    var rawLines = $('setBannerQuotes').value
      .split(/\r?\n/)
      .map(function (s) {
        return s.trim();
      })
      .filter(Boolean);
    state.settings.customBannerQuotes = rawLines;
    state.settings.customCompletionQuote = $('setCompletionQuote').value.trim();

    persistState('settings', { immediate: true });
    closeModal('settingsModal');
    renderHeader();
    renderQuoteBanner();
    renderRecordsTab();
    renderRewardsTab();
    updateLiveStatsDisplay();
    if (shouldHoldWakeLock()) {
      requestWakeLock();
    } else {
      releaseWakeLock();
    }
    showToast('專屬設定已儲存 💖');
  }

  function handleTestAndSyncCloud() {
    applyCloudInputsToState();
    var cfg = Cloud.getConfig(state);
    if (!cfg.workerUrl) {
      showToast('請先填入 Cloudflare Worker 網址喔 ☁️');
      return;
    }

    var btn = $('testAndSyncCloudBtn');
    btn.disabled = true;
    btn.textContent = '🔄 連線與同步中…';

    Cloud.testConnection(cfg.workerUrl, cfg.token)
      .then(function () {
        Storage.save(state);
        return Cloud.syncNow(state, { pushFirst: true });
      })
      .then(function (res) {
        applyCloudSyncResult(res, true);
        showToast('🎉 雲端連線成功！已同步共 ' + state.records.length + ' 筆打卡紀錄 💖', 3800);
      })
      .catch(function (err) {
        renderCloudSyncUI();
        showToast('⚠️ ' + (err && err.message ? err.message : '連線失敗，請檢查網址與密碼'), 4500);
      })
      .finally(function () {
        btn.disabled = false;
        btn.textContent = '☁️ 連線測試並立即同步';
      });
  }

  function handleTogglePairQr() {
    applyCloudInputsToState();
    var cfg = Cloud.getConfig(state);
    if (!cfg.workerUrl) {
      showToast('請先填入 Cloudflare Worker 網址才能產生配對碼喔 ☁️');
      return;
    }
    var drawer = $('pairQrDrawer');
    var willShow = drawer.classList.contains('hidden');
    if (willShow) {
      try {
        var pairUrl = Cloud.buildPairingUrl(cfg.workerUrl, cfg.token);
        if (QR && typeof QR.renderSvg === 'function') {
          $('pairQrSvgBox').innerHTML = QR.renderSvg(pairUrl, { quietZone: 3 });
        }
        drawer.classList.remove('hidden');
      } catch (e) {
        showToast('無法產生 QR Code：' + (e.message || '網址過長'));
      }
    } else {
      drawer.classList.add('hidden');
    }
  }

  function handleApplyPastedPairCode() {
    var raw = $('pastePairCodeInput').value.trim();
    if (!raw) {
      showToast('請先貼上桌機複製的配對碼喔 📲');
      return;
    }
    var parsed = Cloud.decodePairingInput(raw);
    if (!parsed || !parsed.workerUrl) {
      showToast('配對碼格式不正確，請重新從桌機複製一次');
      return;
    }
    $('setCloudWorkerUrl').value = parsed.workerUrl;
    $('setCloudToken').value = parsed.token || '';
    $('setCloudAutoSync').checked = true;
    $('pastePairCodeInput').value = '';
    handleTestAndSyncCloud();
  }

  // ==================== Navigation ====================
  function switchTab(tabId) {
    if (activeTab === 'stretch' && tabId !== 'stretch' && stretchRunning) {
      stopStretchTimer();
    }
    activeTab = tabId;
    document.querySelectorAll('.tab-panel').forEach(function (panel) {
      panel.classList.toggle('active', panel.id === 'tab-' + tabId);
    });
    document.querySelectorAll('[data-tab]').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabId);
    });
    if (tabId === 'records') renderRecordsTab();
    if (tabId === 'rewards') renderRewardsTab();
    if (tabId === 'stretch') renderStretchView();
  }

  // ==================== Event Bindings ====================
  function bindEvents() {
    // Tab switches
    document.querySelectorAll('[data-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchTab(btn.getAttribute('data-tab'));
      });
    });

    // Header Cloud Sync pill
    $('cloudSyncPill').addEventListener('click', triggerManualCloudSync);

    // Session recovery banner
    $('recoverResumeBtn').addEventListener('click', function () {
      restoreRecoveredSession(false);
    });
    $('recoverSaveBtn').addEventListener('click', function () {
      restoreRecoveredSession(true);
    });
    $('recoverDiscardBtn').addEventListener('click', function () {
      Storage.clearActiveSession();
      recoveredSession = null;
      $('sessionRecoveryBanner').classList.add('hidden');
      showToast('已清除未完成的暫存進度');
    });

    // Quote refresh
    $('refreshQuoteBtn').addEventListener('click', function () {
      var pool =
        state.settings.customBannerQuotes && state.settings.customBannerQuotes.length > 0
          ? state.settings.customBannerQuotes
          : DATA.DEFAULT_QUOTES.banners;
      currentBannerQuoteIdx = (currentBannerQuoteIdx + 1) % pool.length;
      renderQuoteBanner();
    });

    // Runner photo switcher & tap preview
    $('runnerPrevBtn').addEventListener('click', function () {
      setRunnerPhoto(state.settings.runnerPhotoIndex - 1);
    });

    $('runnerNextBtn').addEventListener('click', function () {
      setRunnerPhoto(state.settings.runnerPhotoIndex + 1);
    });

    $('runnerRandomBtn').addEventListener('click', function () {
      var total = (DATA.RUNNER_PHOTOS || []).length;
      if (total <= 1) return;
      var next = state.settings.runnerPhotoIndex;
      while (next === state.settings.runnerPhotoIndex) {
        next = Math.floor(Math.random() * total);
      }
      setRunnerPhoto(next);
    });

    function previewRunnerStep() {
      if (runStatus === 'running') return;
      currentFoot = currentFoot === 'left' ? 'right' : 'left';
      triggerRunnerStep(currentFoot, true);
      updateVisualCue(0, currentFoot);
    }

    $('runnerTapArea').addEventListener('click', previewRunnerStep);
    $('runnerTapArea').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        previewRunnerStep();
      }
    });

    // BPM step buttons & slider
    document.querySelectorAll('[data-bpm-delta]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var delta = Number(btn.getAttribute('data-bpm-delta'));
        setBpm(state.metronome.bpm + delta);
        renderPresets();
      });
    });

    $('bpmSlider').addEventListener('input', function (e) {
      setBpm(e.target.value);
      renderPresets();
    });

    // Watch sync toggle
    $('watchSyncToggle').checked = Boolean(state.settings.watchSyncEnabled);
    $('watchSyncToggle').addEventListener('change', function (e) {
      state.settings.watchSyncEnabled = e.target.checked;
      persistState('settings');
    });

    // Play / Pause / Finish
    $('togglePlayBtn').addEventListener('click', function () {
      if (runStatus === 'running') {
        pauseRun();
      } else if (runStatus === 'paused') {
        AudioEngine.prepareStartFromGesture();
        startActualRun();
      } else {
        AudioEngine.prepareStartFromGesture();
        if (state.settings.watchSyncEnabled) {
          startWatchSyncCountdown();
        } else {
          startActualRun();
        }
      }
    });

    $('skipWatchSyncBtn').addEventListener('click', function () {
      clearSyncTimers();
      closeModal('watchSyncOverlay');
      AudioEngine.prepareStartFromGesture();
      startActualRun();
    });

    $('cancelWatchSyncBtn').addEventListener('click', function () {
      clearSyncTimers();
      closeModal('watchSyncOverlay');
      AudioEngine.cancelPreparedStart();
    });

    $('finishRunBtn').addEventListener('click', function () {
      openCompletionModal();
    });

    // Mode switching
    $('modeControl').querySelectorAll('.seg-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var nextMode = btn.getAttribute('data-mode');
        if (nextMode === state.metronome.mode) return;
        state.metronome.mode = nextMode;
        if (runStatus !== 'idle' && nextMode === 'segment') {
          var segNow = evaluateSegmentProgress(Math.floor(elapsedMs / 1000));
          currentSegmentPhase = segNow.phase;
          setBpm(segNow.bpm, true);
        }
        persistState('metronome');
        renderModeControls();
        if (runStatus !== 'idle') {
          showToast('已切換計時模式，繼續保留目前進度 ⏱️', 2200);
        }
      });
    });

    $('countdownMinutesInput').addEventListener('change', function (e) {
      state.metronome.countdownMinutes = Storage.clamp(e.target.value, 1, 120);
      persistState('metronome');
      renderModeControls();
    });

    $('segmentTemplateSelect').addEventListener('change', function (e) {
      var tpl = DATA.SEGMENT_TEMPLATES.find(function (t) {
        return t.id === e.target.value;
      });
      if (!tpl) return;
      state.metronome.segmentConfig = {
        templateId: tpl.id,
        warmupMin: tpl.warmupMin,
        warmupBpm: tpl.warmupBpm,
        mainMin: tpl.mainMin,
        mainBpm: tpl.mainBpm,
        cooldownMin: tpl.cooldownMin,
        cooldownBpm: tpl.cooldownBpm
      };
      persistState('metronome');
      renderModeControls();
    });

    ['segWarmMin', 'segWarmBpm', 'segMainMin', 'segMainBpm', 'segCoolMin', 'segCoolBpm'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        var seg = state.metronome.segmentConfig;
        seg.warmupMin = Storage.clamp($('segWarmMin').value, 0, 30);
        seg.warmupBpm = Storage.clamp($('segWarmBpm').value, 100, 200);
        seg.mainMin = Storage.clamp($('segMainMin').value, 1, 90);
        seg.mainBpm = Storage.clamp($('segMainBpm').value, 100, 200);
        seg.cooldownMin = Storage.clamp($('segCoolMin').value, 0, 30);
        seg.cooldownBpm = Storage.clamp($('segCoolBpm').value, 100, 200);
        persistState('metronome');
        renderModeControls();
      });
    });

    // Beat group & sound controls
    $('beatGroupPills').querySelectorAll('.beat-pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var beats = Storage.clamp(btn.getAttribute('data-beats'), 2, 4);
        state.metronome.beatsPerGroup = beats;
        AudioEngine.setBeatsPerGroup(beats);
        persistState('metronome');
        renderBeatGroupControls();
        renderPresets();
      });
    });

    $('accentToggle').addEventListener('change', function (e) {
      state.metronome.accentBeat1 = e.target.checked;
      AudioEngine.setAccentBeat1(e.target.checked);
      persistState('metronome');
    });

    $('visualCueSelect').addEventListener('change', function (e) {
      state.settings.visualCueMode = e.target.value;
      persistState('settings');
      updateVisualCue(0);
    });

    $('volumeSlider').addEventListener('input', function (e) {
      var pct = Storage.clamp(e.target.value, 0, 100);
      state.metronome.volume = pct / 100;
      AudioEngine.setVolume(state.metronome.volume);
      $('volumeValue').textContent = pct === 0 ? '0%（靜音）' : pct + '%';
      persistState('metronome');
    });

    // Save custom preset
    $('savePresetBtn').addEventListener('click', function () {
      var name = $('presetNameInput').value.trim();
      if (!name) {
        name = '💖 ' + state.metronome.bpm + '拍・' + state.metronome.beatsPerGroup + '拍組';
      }
      state.presets.push({
        id: 'preset_' + Date.now(),
        name: name,
        bpm: state.metronome.bpm,
        beatsPerGroup: state.metronome.beatsPerGroup,
        sound: state.metronome.sound,
        accentBeat1: state.metronome.accentBeat1,
        isDefault: false
      });
      $('presetNameInput').value = '';
      persistState('presets');
      renderPresets();
      showToast('已記住「' + name + '」囉 💾');
    });

    // Posture tips toggle
    $('toggleTipsBtn').addEventListener('click', function () {
      var list = $('tipsList');
      var isHidden = list.classList.toggle('hidden');
      $('toggleTipsBtn').setAttribute('aria-expanded', String(!isHidden));
      $('tipsChevron').textContent = isHidden ? '展開 ▾' : '收合 ▴';
    });

    // Stretch tab controls
    $('stretchPlayBtn').addEventListener('click', toggleStretchPlay);
    $('stretchNextBtn').addEventListener('click', function () {
      advanceStretchStep(false);
    });
    $('stretchResetBtn').addEventListener('click', resetStretch);

    // Calendar navigation & manual check-in
    $('calPrevBtn').addEventListener('click', function () {
      calMonth -= 1;
      if (calMonth < 0) {
        calMonth = 11;
        calYear -= 1;
      }
      renderRecordsTab();
    });

    $('calNextBtn').addEventListener('click', function () {
      calMonth += 1;
      if (calMonth > 11) {
        calMonth = 0;
        calYear += 1;
      }
      renderRecordsTab();
    });

    $('calTodayBtn').addEventListener('click', function () {
      var now = new Date();
      calYear = now.getFullYear();
      calMonth = now.getMonth();
      selectedDateKey = null;
      renderRecordsTab();
    });

    $('clearDayFilterBtn').addEventListener('click', function () {
      selectedDateKey = null;
      renderRecordsTab();
    });

    $('openManualRecordBtn').addEventListener('click', function () {
      openRecordEditor(null);
    });

    // Record editor modal
    $('editorWatchHr').addEventListener('input', function () {
      updateZone2Feedback('editorWatchHr', 'editorZone2Feedback');
    });
    $('saveRecordEditorBtn').addEventListener('click', saveRecordFromEditor);
    $('closeRecordEditorBtn').addEventListener('click', function () {
      closeModal('recordEditorModal');
    });
    $('cancelRecordEditorBtn').addEventListener('click', function () {
      closeModal('recordEditorModal');
    });

    // Massage passbook controls
    $('redeemStampCouponBtn').addEventListener('click', function () {
      var info = DATA.REPEATABLE_MASSAGE;
      openRedeemModal('stamp_5', info.title, info.desc);
    });

    $('addCustomRewardBtn').addEventListener('click', function () {
      var title = $('customRewardTitle').value.trim();
      var duration = $('customRewardDuration').value.trim() || '15 分鐘';
      var rawTarget = $('customRewardTarget').value;
      var target = Storage.clamp(rawTarget !== '' ? rawTarget : 10, 1, 200);
      if (!title) {
        showToast('請先輸入按摩券名稱喔 💕');
        return;
      }
      var nowIso = new Date().toISOString();
      state.customRewards.push({
        id: 'custom_m_' + Date.now(),
        title: title,
        duration: duration,
        targetRuns: target,
        desc: personalizeText('老公專為寶貝老婆加碼的專屬按摩福利 💕'),
        createdAt: nowIso,
        updatedAt: nowIso
      });
      $('customRewardTitle').value = '';
      $('customRewardDuration').value = '';
      $('customRewardTarget').value = '';
      persistState('rewards', { immediate: true });
      renderRewardsTab();
      renderRewardBadges();
      showToast('已加入新的按摩券囉 💆‍♀️');
    });

    // Completion modal
    $('watchHrInput').addEventListener('input', function () {
      updateZone2Feedback('watchHrInput', 'zone2LiveFeedback');
    });
    $('saveAndStretchBtn').addEventListener('click', function () {
      commitPendingRun(true);
    });
    $('saveRunBtn').addEventListener('click', function () {
      commitPendingRun(false);
    });
    $('discardRunBtn').addEventListener('click', function () {
      askConfirm('放棄這次紀錄', '確定不儲存這一次超慢跑紀錄嗎？', '確定放棄', function () {
        pendingRunSummary = null;
        closeModal('completionModal');
        resetRunSession();
        showToast('已取消儲存本次紀錄');
      });
    });
    $('closeCompletionModalBtn').addEventListener('click', function () {
      closeModal('completionModal');
      showToast('已暫時返回，進度仍保留中（點「結束紀錄」可再次儲存）', 3200);
    });

    // Watch guide modal
    $('openWatchGuideBtn').addEventListener('click', function () {
      openModal('watchGuideModal');
    });
    $('closeWatchGuideBtn').addEventListener('click', function () {
      closeModal('watchGuideModal');
    });
    $('okWatchGuideBtn').addEventListener('click', function () {
      closeModal('watchGuideModal');
    });

    // Redeem modal
    $('closeRedeemModalBtn').addEventListener('click', function () {
      closeModal('redeemModal');
    });
    $('okRedeemModalBtn').addEventListener('click', function () {
      closeModal('redeemModal');
    });

    // Settings & Cloud Sync modal
    $('openSettingsBtn').addEventListener('click', function () {
      openSettingsModal(false);
    });
    $('closeSettingsBtn').addEventListener('click', function () {
      closeModal('settingsModal');
    });
    $('saveSettingsBtn').addEventListener('click', saveSettingsFromModal);

    $('toggleTokenVisBtn').addEventListener('click', function () {
      var inp = $('setCloudToken');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });
    $('testAndSyncCloudBtn').addEventListener('click', handleTestAndSyncCloud);
    $('showPairQrBtn').addEventListener('click', handleTogglePairQr);
    $('copyPairCodeBtn').addEventListener('click', function () {
      applyCloudInputsToState();
      var cfg = Cloud.getConfig(state);
      if (!cfg.workerUrl) {
        showToast('請先填寫 Cloudflare Worker 網址喔');
        return;
      }
      var code = Cloud.buildPairingCode(cfg.workerUrl, cfg.token);
      copyTextToClipboard(code).then(function () {
        showToast('📋 已複製手機一鍵配對碼！傳給女友貼進手機 APP 即可連動 💖', 4000);
      });
    });
    $('copyPairUrlBtn').addEventListener('click', function () {
      applyCloudInputsToState();
      var cfg = Cloud.getConfig(state);
      if (!cfg.workerUrl) {
        showToast('請先填寫 Cloudflare Worker 網址喔');
        return;
      }
      var url = Cloud.buildPairingUrl(cfg.workerUrl, cfg.token);
      copyTextToClipboard(url).then(function () {
        showToast('🔗 已複製配對網址！用手機開啟即自動套用配對 💖', 3600);
      });
    });
    $('applyPairCodeBtn').addEventListener('click', handleApplyPastedPairCode);

    // Confirm modal
    $('confirmCancelBtn').addEventListener('click', function () {
      confirmCallback = null;
      closeModal('confirmModal');
    });
    $('closeConfirmModalBtn').addEventListener('click', function () {
      confirmCallback = null;
      closeModal('confirmModal');
    });
    $('confirmOkBtn').addEventListener('click', function () {
      var fn = confirmCallback;
      confirmCallback = null;
      closeModal('confirmModal');
      if (fn) fn();
    });

    // Export / Import JSON (smart merge!)
    $('exportJsonBtn').addEventListener('click', function () {
      var json = Storage.exportJson(state);
      var blob = new Blob([json], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'slow-jogging-backup-' + Storage.formatLocalDateKey(new Date()) + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('已匯出備份檔 📦');
    });

    $('importJsonInput').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function (ev) {
        try {
          var imported = Storage.importJson(ev.target.result);
          state = Cloud ? Cloud.mergeStates(state, imported) : imported;
          persistState('all', { immediate: true });
          initUI();
          closeModal('settingsModal');
          showToast('備份資料已智慧合併還原（共 ' + state.records.length + ' 筆紀錄）💖');
        } catch (err) {
          showToast('匯入失敗，請確認選擇正確的備份 .json 檔');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    // Close modals when clicking backdrop
    ['completionModal', 'recordEditorModal', 'watchGuideModal', 'redeemModal', 'settingsModal', 'confirmModal'].forEach(function (id) {
      $(id).addEventListener('click', function (e) {
        if (e.target === $(id)) {
          if (id === 'confirmModal') confirmCallback = null;
          closeModal(id);
        }
      });
    });

    // Foreground recovery (AudioContext, Wake Lock, AND Cloud Sync!)
    function handleForegroundReturn() {
      if (runStatus === 'running') {
        AudioEngine.ensureRunning(false);
        requestWakeLock();
        tickWorkoutTimer();
        renderBeatDots(-1);
      } else if (stretchRunning) {
        requestWakeLock();
      }
      if (Cloud && Cloud.isConfigured(state)) {
        Cloud.pullOnForeground(
          function () {
            return state;
          },
          function (res) {
            applyCloudSyncResult(res, false);
          },
          6000
        );
      }
    }

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        handleForegroundReturn();
      } else {
        saveSessionCheckpoint(true);
      }
    });

    global.addEventListener('pagehide', function () {
      saveSessionCheckpoint(true);
    });

    global.addEventListener('pageshow', function () {
      handleForegroundReturn();
    });

    global.addEventListener('focus', function () {
      handleForegroundReturn();
    });

    global.addEventListener('online', function () {
      if (Cloud && Cloud.isConfigured(state)) {
        Cloud.pullOnForeground(
          function () {
            return state;
          },
          function (res) {
            applyCloudSyncResult(res, false);
          },
          0
        );
      }
    });

    // Desktop keyboard shortcuts & Escape modal close
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        for (var i = 0; i < MODAL_IDS.length; i++) {
          var mid = MODAL_IDS[i];
          var el = $(mid);
          if (el && !el.classList.contains('hidden')) {
            e.preventDefault();
            if (mid === 'watchSyncOverlay') {
              clearSyncTimers();
              AudioEngine.cancelPreparedStart();
            } else if (mid === 'confirmModal') {
              confirmCallback = null;
            }
            closeModal(mid);
            return;
          }
        }
      }

      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      var anyModalOpen = MODAL_IDS.some(function (id) {
        var el = $(id);
        return el && !el.classList.contains('hidden');
      });
      if (anyModalOpen) return;

      if (activeTab === 'run' && e.code === 'Space') {
        e.preventDefault();
        $('togglePlayBtn').click();
      } else if (activeTab === 'run' && e.key === 'ArrowUp') {
        e.preventDefault();
        setBpm(state.metronome.bpm + 1);
      } else if (activeTab === 'run' && e.key === 'ArrowDown') {
        e.preventDefault();
        setBpm(state.metronome.bpm - 1);
      }
    });
  }

  function initUI() {
    renderHeader();
    renderQuoteBanner();
    renderRunnerCharacter(false);
    renderBpmControls();
    renderSoundList();
    renderBeatGroupControls();
    renderPresets();
    renderModeControls();
    renderPostureTips();
    $('watchSyncToggle').checked = Boolean(state.settings.watchSyncEnabled);
    updateRunControlsUI();
    updateLiveStatsDisplay();
    updateWakeLockChip(Boolean(wakeLockSentinel && !wakeLockSentinel.released));
    renderStretchView();
    renderRecordsTab();
    renderRewardsTab();
    renderCloudSyncUI();
  }

  document.addEventListener('DOMContentLoaded', function () {
    AudioEngine.setVolume(state.metronome.volume);
    AudioEngine.setSound(state.metronome.sound);
    AudioEngine.setBpm(state.metronome.bpm);
    AudioEngine.setBeatsPerGroup(state.metronome.beatsPerGroup);
    AudioEngine.setAccentBeat1(state.metronome.accentBeat1);
    AudioEngine.setOnStatusChange(handleAudioStatusChange);
    AudioEngine.setMediaSessionHandlers({
      onPlay: function () {
        if (runStatus === 'paused') {
          startActualRun();
        } else if (runStatus === 'running') {
          AudioEngine.ensureRunning(true);
        }
      },
      onPause: function () {
        if (runStatus === 'running') {
          pauseRun();
        }
      },
      onStop: function () {
        if (runStatus === 'running') {
          pauseRun();
        }
      }
    });

    if (Cloud) {
      Cloud.registerServiceWorker();
      Cloud.onStatusChange(renderCloudSyncUI);
    }

    bindEvents();
    initUI();
    checkSessionRecovery();

    // Auto-apply #pair=... from QR code or pairing link!
    if (Cloud) {
      var paired = Cloud.consumePairingFromUrl();
      if (paired && paired.workerUrl) {
        state.settings.cloudSync = {
          workerUrl: paired.workerUrl,
          token: paired.token || '',
          autoSync: true,
          lastSyncAt: ''
        };
        Storage.save(state);
        renderCloudSyncUI();
        Cloud.syncNow(state, { pushFirst: false })
          .then(function (res) {
            applyCloudSyncResult(res, true);
            showToast('🎉 手機一鍵配對成功！已同步共 ' + state.records.length + ' 筆打卡紀錄 💖', 4500);
          })
          .catch(function (err) {
            renderCloudSyncUI();
            showToast('配對設定已套用，但首次同步失敗：' + (err && err.message ? err.message : '請檢查網路'), 4500);
          });
      } else if (Cloud.isConfigured(state) && Cloud.getConfig(state).autoSync) {
        Cloud.pullOnForeground(
          function () {
            return state;
          },
          function (res) {
            applyCloudSyncResult(res, false);
          },
          0
        );
      }
    }
  });
})(window);
