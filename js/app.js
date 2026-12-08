(function (global) {
  'use strict';

  var SlowJog = (global.SlowJog = global.SlowJog || {});
  var DATA = SlowJog.DATA;
  var Storage = SlowJog.Storage;
  var AudioEngine = SlowJog.Audio;

  var state = Storage.load();
  var activeTab = 'run';

  // Run session state
  var runStatus = 'idle'; // 'idle' | 'running' | 'paused'
  var elapsedMs = 0;
  var lastTickAt = 0;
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

  // Stretch state
  var stretchIdx = 0;
  var stretchRemainSec = DATA.STRETCHES[0].duration;
  var stretchRunning = false;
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

  function formatMMSS(totalSec) {
    var sec = Math.max(0, Math.floor(totalSec));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return (m < 10 ? '0' + m : String(m)) + ':' + (s < 10 ? '0' + s : String(s));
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

  function persistState() {
    Storage.save(state);
  }

  // ==================== Wake Lock ====================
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
          // Re-acquire Wake Lock automatically if OS released it mid-run while visible
          if (
            runStatus === 'running' &&
            state.settings.wakeLockEnabled &&
            document.visibilityState === 'visible' &&
            wakeLockRetryCount < 6
          ) {
            wakeLockRetryCount += 1;
            clearWakeLockRetryTimer();
            wakeLockRetryTimer = global.setTimeout(function () {
              wakeLockRetryTimer = null;
              if (runStatus === 'running' && document.visibilityState === 'visible') {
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

  // ==================== Header & Quotes ====================
  function renderHeader() {
    var nick = state.settings.nickname || '寶貝老婆';
    $('headerBrandTitle').textContent = nick + '專屬超慢跑';
    document.title = nick + '專屬超慢跑';
    renderRewardBadges();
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
    if (styleToggle.children.length !== styles.length) {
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
    persistState();
    renderRunnerCharacter(true);
  }

  function setRunnerStyle(styleId) {
    var valid = getValidRunnerStyle(styleId);
    if (valid === state.settings.runnerStyle) return;
    state.settings.runnerStyle = valid;
    persistState();
    renderRunnerCharacter(false);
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

    // Batch all class removals before a single layout flush (cuts 4 reflows/beat down to 1)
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
      persistState();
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
        persistState();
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
    var volPct = Math.round((state.metronome.volume || 0.85) * 100);
    $('volumeSlider').value = volPct;
    $('volumeValue').textContent = volPct + '%';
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
          state.presets = state.presets.filter(function (p) {
            return p.id !== idToRemove;
          });
          persistState();
          renderPresets();
          showToast('已刪除該節奏記憶');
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
        persistState();
        renderBpmControls();
        renderSoundList();
        renderBeatGroupControls();
        renderPresets();
        showToast('已套用「' + preset.name + '」💕');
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

    // Countdown presets
    var cdRow = $('countdownPresetRow');
    cdRow.innerHTML = '';
    DATA.COUNTDOWN_PRESETS.forEach(function (min) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-btn' + (state.metronome.countdownMinutes === min ? ' active' : '');
      btn.textContent = min + ' 分鐘';
      btn.addEventListener('click', function () {
        state.metronome.countdownMinutes = min;
        persistState();
        renderModeControls();
        updateLiveStatsDisplay();
      });
      cdRow.appendChild(btn);
    });
    $('countdownMinutesInput').value = state.metronome.countdownMinutes;

    // Segment templates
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
    // Slow jogging MET ~ 5.5
    var weight = Number(state.settings.weightKg) || 52;
    return Math.round((5.5 * weight * (seconds / 3600)) * 1.05);
  }

  function updateLiveStatsDisplay() {
    var elapsedSec = Math.floor(elapsedMs / 1000);
    var mode = state.metronome.mode || 'free';
    var timerEl = $('timerDisplay');
    var subEl = $('timerSubLabel');

    if (mode === 'countdown') {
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
      var thumbRel = photos[idx] && photos[idx].real && photos[idx].real.thumb;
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

    var elapsedSec = Math.floor(elapsedMs / 1000);
    var mode = state.metronome.mode || 'free';

    // Countdown goal notification
    if (mode === 'countdown' && !countdownCompletedNotified) {
      var targetSec = (Number(state.metronome.countdownMinutes) || 20) * 60;
      if (elapsedSec >= targetSec) {
        countdownCompletedNotified = true;
        AudioEngine.playCompletionChime();
        showToast('🎉 ' + state.metronome.countdownMinutes + ' 分鐘目標達成！好厲害，可以按「結束紀錄」或繼續多跑一點 💕', 5000);
      }
    }

    // Segment phase switching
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
        showToast('🎉 分段課表圓滿達成！寶貝老婆超棒，隨時可以結束紀錄囉 💖', 5000);
      }
    }

    // Mid-run boyfriend milestone toasts
    var elapsedMin = Math.floor(elapsedSec / 60);
    if (elapsedMin > 0 && DATA.DEFAULT_QUOTES.milestones[elapsedMin] && !triggeredMilestones[elapsedMin]) {
      triggeredMilestones[elapsedMin] = true;
      showToast(personalizeText(DATA.DEFAULT_QUOTES.milestones[elapsedMin]), 4500);
    }

    updateLiveStatsDisplay();
  }

  function startActualRun() {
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
    if ($('runnerStage')) $('runnerStage').classList.remove('is-running');
    if (timerInterval) {
      global.clearInterval(timerInterval);
      timerInterval = null;
    }
    AudioEngine.stop();
    renderBeatDots(-1);
    releaseWakeLock();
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
    var overlay = $('watchSyncOverlay');
    var numEl = $('syncCountNum');
    overlay.classList.remove('hidden');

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
        overlay.classList.add('hidden');
        startActualRun();
      }, 2700)
    );
  }

  function resetRunSession() {
    runStatus = 'idle';
    currentFoot = 'left';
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
    releaseWakeLock();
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
    renderMoodPicker();
    $('completionModal').classList.remove('hidden');
    AudioEngine.playCompletionChime();
  }

  function renderMoodPicker() {
    var box = $('moodPicker');
    box.innerHTML = '';
    DATA.MOODS.forEach(function (m) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mood-btn' + (selectedMoodId === m.id ? ' active' : '');
      btn.textContent = m.emoji + ' ' + m.label;
      btn.addEventListener('click', function () {
        selectedMoodId = m.id;
        renderMoodPicker();
      });
      box.appendChild(btn);
    });
  }

  function updateZone2LiveFeedback() {
    var hrVal = Number($('watchHrInput').value);
    var el = $('zone2LiveFeedback');
    var res = Storage.evaluateHeartRate(hrVal, state.settings.age);
    if (!res) {
      el.classList.add('hidden');
      return;
    }
    el.className = 'zone2-feedback ' + res.status;
    el.textContent = res.label + '：' + res.detail;
    el.classList.remove('hidden');
  }

  function commitPendingRun(goToStretch) {
    if (!pendingRunSummary) return;

    var watchCal = Number($('watchCalInput').value) || null;
    var watchHr = Number($('watchHrInput').value) || null;
    var watchDist = Number($('watchDistInput').value) || null;
    var note = $('runNoteInput').value.trim();

    var hrEval = watchHr ? Storage.evaluateHeartRate(watchHr, state.settings.age) : null;
    var hasWatchData = Boolean(watchCal || watchHr || watchDist || state.settings.watchSyncEnabled);
    var now = new Date();

    var record = {
      id: 'run_' + now.getTime(),
      createdAt: now.toISOString(),
      dateKey: Storage.formatLocalDateKey(now),
      durationSeconds: pendingRunSummary.durationSeconds,
      steps: pendingRunSummary.steps,
      avgBpm: pendingRunSummary.avgBpm,
      estimatedCalories: pendingRunSummary.estimatedCalories,
      watchCalories: watchCal,
      watchHr: watchHr,
      watchDistance: watchDist,
      hasWatchData: hasWatchData,
      zone2Hit: Boolean(hrEval && hrEval.status === 'zone2'),
      mood: selectedMoodId,
      note: note
    };

    state.records.unshift(record);
    persistState();

    pendingRunSummary = null;
    $('completionModal').classList.add('hidden');
    resetRunSession();
    renderRecordsTab();
    renderRewardsTab();
    renderRewardBadges();

    if (goToStretch) {
      switchTab('stretch');
      resetStretch();
      showToast('紀錄已儲存！一起來做 3 分鐘溫和伸展吧 🧘‍♀️');
    } else {
      showToast('太棒了！今日超慢跑打卡完成，按摩存摺＋1 💕');
    }
  }

  // ==================== Stretch Tab ====================
  function renderStretchView() {
    var list = DATA.STRETCHES;
    var cur = list[stretchIdx];
    $('stretchProgressText').textContent = '步驟 ' + (stretchIdx + 1) + ' / ' + list.length + '・防小腿緊繃好線條';
    $('stretchSvgBox').innerHTML = cur.svg;
    $('stretchTitle').textContent = cur.name;
    $('stretchSideBadge').textContent = cur.side;
    $('stretchSecondsDisplay').textContent = formatMMSS(stretchRemainSec);
    $('stretchTipText').textContent = cur.tip;
    $('stretchPlayBtn').textContent = stretchRunning ? '⏸ 暫停伸展' : '▶ 開始伸展';

    var stepList = $('stretchStepList');
    stepList.innerHTML = '';
    list.forEach(function (st, idx) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'stretch-step-item' + (idx === stretchIdx ? ' active' : idx < stretchIdx ? ' done' : '');
      btn.innerHTML =
        '<div><strong>' + (idx + 1) + '. ' + escapeHtml(st.name) + '</strong><div class="card-subtitle">' + escapeHtml(st.side) + '</div></div>' +
        '<span class="badge-pill">' + (idx < stretchIdx ? '✓ 完成' : st.duration + 's') + '</span>';
      btn.addEventListener('click', function () {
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
    renderStretchView();
  }

  function resetStretch() {
    stopStretchTimer();
    stretchIdx = 0;
    stretchRemainSec = DATA.STRETCHES[0].duration;
    renderStretchView();
  }

  function advanceStretchStep(auto) {
    if (stretchIdx < DATA.STRETCHES.length - 1) {
      stretchIdx += 1;
      stretchRemainSec = DATA.STRETCHES[stretchIdx].duration;
      AudioEngine.playPhaseChime();
      renderStretchView();
      if (auto) {
        showToast('下一個動作：' + DATA.STRETCHES[stretchIdx].name + ' 🌸');
      }
    } else {
      stopStretchTimer();
      AudioEngine.playCompletionChime();
      showToast('🎉 3 分鐘跑後伸展完成！雙腿輕盈又放鬆 💖', 4500);
    }
  }

  function toggleStretchPlay() {
    AudioEngine.ensureContext();
    if (stretchRunning) {
      stopStretchTimer();
      return;
    }
    stretchRunning = true;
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

    renderCalendar(stats.dateSet);
    renderHistoryList();
  }

  function renderCalendar(dateSet) {
    $('calendarTitle').textContent = calYear + ' 年 ' + (calMonth + 1) + ' 月';
    var grid = $('calendarDays');
    grid.innerHTML = '';

    var firstDay = new Date(calYear, calMonth, 1).getDay();
    var daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    var todayKey = Storage.formatLocalDateKey(new Date());

    for (var blank = 0; blank < firstDay; blank++) {
      var emptyCell = document.createElement('div');
      emptyCell.className = 'cal-day empty';
      grid.appendChild(emptyCell);
    }

    for (var day = 1; day <= daysInMonth; day++) {
      var key =
        calYear +
        '-' +
        (calMonth + 1 < 10 ? '0' + (calMonth + 1) : String(calMonth + 1)) +
        '-' +
        (day < 10 ? '0' + day : String(day));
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
        '<span>' + day + '</span>' + (hasRun ? '<span class="cal-stamp">💗</span>' : '');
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
      banner.textContent = '點選日期可查看當天的超慢跑紀錄 💕';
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
        (selectedDateKey ? '這一天還沒有打卡紀錄喔 🌸' : '還沒有跑步紀錄，按下「開始超慢跑」踏出第一步吧 💕') +
        '</div>';
      return;
    }

    listEl.innerHTML = '';
    items.forEach(function (rec) {
      var d = new Date(rec.createdAt);
      var timeStr =
        isNaN(d.getTime())
          ? rec.dateKey
          : rec.dateKey +
            ' ' +
            (d.getHours() < 10 ? '0' + d.getHours() : d.getHours()) +
            ':' +
            (d.getMinutes() < 10 ? '0' + d.getMinutes() : d.getMinutes());

      var kcal = rec.watchCalories || rec.estimatedCalories || 0;
      var badges =
        '<span class="badge-pill">⏱️ ' + formatMMSS(rec.durationSeconds) + '</span>' +
        '<span class="badge-pill">👣 ' + (Number(rec.steps) || 0).toLocaleString() + ' 步</span>' +
        '<span class="badge-pill">🎵 ' + rec.avgBpm + ' BPM</span>' +
        '<span class="badge-pill">🔥 ' + kcal + ' kcal</span>';

      if (rec.hasWatchData) {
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
        '  <button type="button" class="btn-ghost btn-sm" data-del-record="' + escapeHtml(rec.id) + '" style="padding:3px 9px; font-size:0.71875rem;">刪除</button>' +
        '</div>' +
        '<div class="history-badges">' + badges + '</div>' +
        (rec.note ? '<div style="margin-top:8px; font-size:0.78125rem; color:var(--text-sub);">💬 ' + escapeHtml(rec.note) + '</div>' : '');

      item.querySelector('[data-del-record]').addEventListener('click', function () {
        state.records = state.records.filter(function (r) {
          return r.id !== rec.id;
        });
        persistState();
        renderRecordsTab();
        renderRewardsTab();
        renderRewardBadges();
        showToast('已刪除該筆紀錄');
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
    var timeStr =
      Storage.formatLocalDateKey(now) +
      ' ' +
      (now.getHours() < 10 ? '0' + now.getHours() : now.getHours()) +
      ':' +
      (now.getMinutes() < 10 ? '0' + now.getMinutes() : now.getMinutes());

    state.redeemedRewards.unshift({
      id: 'red_' + now.getTime(),
      rewardId: rewardId,
      title: title,
      desc: desc,
      redeemedAt: now.toISOString(),
      displayTime: timeStr
    });
    persistState();
    renderRewardsTab();
    renderRewardBadges();

    $('redeemedTicketTitle').textContent = title;
    $('redeemedTicketDesc').textContent = desc;
    $('redeemedTicketTime').textContent = '兌換時間：' + timeStr;
    $('redeemModal').classList.remove('hidden');
    AudioEngine.playCompletionChime();
  }

  function renderRewardsTab() {
    var pb = Storage.getMassagePassbook(state);
    $('passbookTotalRunsBadge').textContent = '已累積 ' + pb.totalRuns + ' 次';

    // 5-run stamp slots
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
      $('redeemStampCouponBtn').classList.remove('hidden');
    } else {
      statusText = '再跑 ' + pb.runsToNextStampCoupon + ' 次就能獲得下一張 15 分鐘專屬按摩券囉 💕';
      $('redeemStampCouponBtn').classList.add('hidden');
    }
    $('stampStatusText').textContent = statusText;

    // Milestones grid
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

      card.innerHTML =
        '<div>' +
        '  <div class="ticket-header">' +
        '    <div>' +
        '      <h3 class="ticket-title">💆‍♀️ ' + escapeHtml(m.title) + '</h3>' +
        '      <p class="ticket-desc">' + escapeHtml(m.desc) + '</p>' +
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
          openRedeemModal(m.id, m.title, m.desc);
        });
      }

      var delCustomBtn = card.querySelector('[data-del-custom-reward]');
      if (delCustomBtn) {
        delCustomBtn.addEventListener('click', function () {
          state.customRewards = state.customRewards.filter(function (c) {
            return c.id !== m.id;
          });
          persistState();
          renderRewardsTab();
          renderRewardBadges();
          showToast('已移除自訂按摩券');
        });
      }

      grid.appendChild(card);
    });

    // Redeemed history
    var redList = $('redeemedHistoryList');
    if (pb.redeemedHistory.length === 0) {
      redList.innerHTML = '<div class="sub-panel" style="text-align:center; color:var(--text-sub);">尚未兌換過按摩券，加油集點吧 💕</div>';
    } else {
      redList.innerHTML = '';
      pb.redeemedHistory.forEach(function (item) {
        var row = document.createElement('div');
        row.className = 'history-item';
        row.innerHTML =
          '<div class="history-top"><span class="history-date">💆‍♀️ ' + escapeHtml(item.title) + '</span><span class="badge-pill">已使用</span></div>' +
          '<div class="card-subtitle">兌換時間：' + escapeHtml(item.displayTime || Storage.formatLocalDateKey(item.redeemedAt)) + '</div>';
        redList.appendChild(row);
      });
    }
  }

  // ==================== Settings Modal ====================
  function openSettingsModal() {
    $('setNickname').value = state.settings.nickname || '寶貝老婆';
    $('setWeeklyGoal').value = state.settings.weeklyGoalRuns || 4;
    $('setWeight').value = state.settings.weightKg || 52;
    $('setAge').value = state.settings.age || 28;
    $('setShowQuotes').checked = state.settings.showQuotes !== false;
    $('setWakeLock').checked = state.settings.wakeLockEnabled !== false;
    $('setBannerQuotes').value = (state.settings.customBannerQuotes || []).join('\n');
    $('setCompletionQuote').value = state.settings.customCompletionQuote || '';
    $('settingsModal').classList.remove('hidden');
  }

  function saveSettingsFromModal() {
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

    persistState();
    $('settingsModal').classList.add('hidden');
    renderHeader();
    renderQuoteBanner();
    renderRecordsTab();
    updateLiveStatsDisplay();
    if (runStatus === 'running') {
      if (state.settings.wakeLockEnabled) requestWakeLock();
      else releaseWakeLock();
    } else {
      updateWakeLockChip(false);
    }
    showToast('專屬設定已儲存 💖');
  }

  // ==================== Navigation ====================
  function switchTab(tabId) {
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

    // Quote refresh
    $('refreshQuoteBtn').addEventListener('click', function () {
      var pool =
        state.settings.customBannerQuotes && state.settings.customBannerQuotes.length > 0
          ? state.settings.customBannerQuotes
          : DATA.DEFAULT_QUOTES.banners;
      currentBannerQuoteIdx = (currentBannerQuoteIdx + 1) % pool.length;
      renderQuoteBanner();
    });

    // Runner photo switcher & tap preview (style toggle buttons bind dynamically in renderRunnerStyleToggle)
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
      persistState();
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
      $('watchSyncOverlay').classList.add('hidden');
      AudioEngine.prepareStartFromGesture();
      startActualRun();
    });

    $('cancelWatchSyncBtn').addEventListener('click', function () {
      clearSyncTimers();
      $('watchSyncOverlay').classList.add('hidden');
      AudioEngine.cancelPreparedStart();
    });

    $('finishRunBtn').addEventListener('click', function () {
      openCompletionModal();
    });

    // Mode switching
    $('modeControl').querySelectorAll('.seg-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.metronome.mode = btn.getAttribute('data-mode');
        persistState();
        renderModeControls();
      });
    });

    $('countdownMinutesInput').addEventListener('change', function (e) {
      state.metronome.countdownMinutes = Storage.clamp(e.target.value, 1, 120);
      persistState();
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
      persistState();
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
        persistState();
        renderModeControls();
      });
    });

    // Beat group & sound controls
    $('beatGroupPills').querySelectorAll('.beat-pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var beats = Storage.clamp(btn.getAttribute('data-beats'), 2, 4);
        state.metronome.beatsPerGroup = beats;
        AudioEngine.setBeatsPerGroup(beats);
        persistState();
        renderBeatGroupControls();
        renderPresets();
      });
    });

    $('accentToggle').addEventListener('change', function (e) {
      state.metronome.accentBeat1 = e.target.checked;
      AudioEngine.setAccentBeat1(e.target.checked);
      persistState();
    });

    $('visualCueSelect').addEventListener('change', function (e) {
      state.settings.visualCueMode = e.target.value;
      persistState();
      updateVisualCue(0);
    });

    $('volumeSlider').addEventListener('input', function (e) {
      var pct = Storage.clamp(e.target.value, 0, 100);
      state.metronome.volume = pct / 100;
      AudioEngine.setVolume(state.metronome.volume);
      $('volumeValue').textContent = pct + '%';
      persistState();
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
      persistState();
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

    // Calendar navigation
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

    $('clearDayFilterBtn').addEventListener('click', function () {
      selectedDateKey = null;
      renderRecordsTab();
    });

    // Massage passbook controls
    $('redeemStampCouponBtn').addEventListener('click', function () {
      var info = DATA.REPEATABLE_MASSAGE;
      openRedeemModal('stamp_5', info.title, info.desc);
    });

    $('addCustomRewardBtn').addEventListener('click', function () {
      var title = $('customRewardTitle').value.trim();
      var duration = $('customRewardDuration').value.trim() || '15 分鐘';
      var target = Storage.clamp($('customRewardTarget').value || 10, 1, 200);
      if (!title) {
        showToast('請先輸入按摩券名稱喔 💕');
        return;
      }
      state.customRewards.push({
        id: 'custom_m_' + Date.now(),
        title: title,
        duration: duration,
        targetRuns: target,
        desc: '老公專為寶貝老婆加碼的專屬按摩福利 💕'
      });
      $('customRewardTitle').value = '';
      $('customRewardDuration').value = '';
      $('customRewardTarget').value = '';
      persistState();
      renderRewardsTab();
      renderRewardBadges();
      showToast('已加入新的按摩券囉 💆‍♀️');
    });

    // Completion modal
    $('watchHrInput').addEventListener('input', updateZone2LiveFeedback);
    $('saveAndStretchBtn').addEventListener('click', function () {
      commitPendingRun(true);
    });
    $('saveRunBtn').addEventListener('click', function () {
      commitPendingRun(false);
    });
    $('discardRunBtn').addEventListener('click', function () {
      pendingRunSummary = null;
      $('completionModal').classList.add('hidden');
      resetRunSession();
      showToast('已取消儲存本次紀錄');
    });
    $('closeCompletionModalBtn').addEventListener('click', function () {
      $('completionModal').classList.add('hidden');
    });

    // Watch guide modal
    $('openWatchGuideBtn').addEventListener('click', function () {
      $('watchGuideModal').classList.remove('hidden');
    });
    $('closeWatchGuideBtn').addEventListener('click', function () {
      $('watchGuideModal').classList.add('hidden');
    });
    $('okWatchGuideBtn').addEventListener('click', function () {
      $('watchGuideModal').classList.add('hidden');
    });

    // Redeem modal
    $('closeRedeemModalBtn').addEventListener('click', function () {
      $('redeemModal').classList.add('hidden');
    });
    $('okRedeemModalBtn').addEventListener('click', function () {
      $('redeemModal').classList.add('hidden');
    });

    // Settings modal
    $('openSettingsBtn').addEventListener('click', openSettingsModal);
    $('closeSettingsBtn').addEventListener('click', function () {
      $('settingsModal').classList.add('hidden');
    });
    $('saveSettingsBtn').addEventListener('click', saveSettingsFromModal);

    // Export / Import JSON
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
          state = Storage.importJson(ev.target.result);
          persistState();
          initUI();
          $('settingsModal').classList.add('hidden');
          showToast('備份資料還原成功！歡迎回來 💖');
        } catch (err) {
          showToast('匯入失敗，請確認選擇正確的備份 .json 檔');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    // Close modals when clicking backdrop
    ['completionModal', 'watchGuideModal', 'redeemModal', 'settingsModal'].forEach(function (id) {
      $(id).addEventListener('click', function (e) {
        if (e.target === $(id)) {
          $(id).classList.add('hidden');
        }
      });
    });

    // Recover AudioContext & Wake Lock whenever page returns to foreground or gains focus
    function handleForegroundReturn() {
      if (runStatus === 'running') {
        AudioEngine.ensureRunning(false);
        requestWakeLock();
        tickWorkoutTimer();
        renderBeatDots(-1);
      }
    }

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        handleForegroundReturn();
      }
    });

    global.addEventListener('pageshow', function () {
      handleForegroundReturn();
    });

    global.addEventListener('focus', function () {
      handleForegroundReturn();
    });

    // Desktop keyboard shortcuts
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      var anyModalOpen = ['watchSyncOverlay', 'completionModal', 'watchGuideModal', 'redeemModal', 'settingsModal'].some(
        function (id) {
          return !$(id).classList.contains('hidden');
        }
      );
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
    updateRunControlsUI();
    updateLiveStatsDisplay();
    updateWakeLockChip(false);
    renderStretchView();
    renderRecordsTab();
    renderRewardsTab();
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

    bindEvents();
    initUI();
  });
})(window);
