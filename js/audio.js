(function (global) {
  'use strict';

  var SlowJog = (global.SlowJog = global.SlowJog || {});

  var SOUND_IDS = ['woodblock', 'bongo', 'tick', 'shaker', 'droplet'];
  var SOUND_DURATIONS = {
    woodblock: 0.14,
    bongo: 0.17,
    tick: 0.07,
    shaker: 0.11,
    droplet: 0.12
  };

  function safeDisconnect(node) {
    if (!node) return;
    try {
      node.disconnect();
    } catch (e) {}
  }

  function createSilentWavBlobUrl(durationSec, sampleRate) {
    if (
      typeof global.ArrayBuffer !== 'function' ||
      typeof global.DataView !== 'function' ||
      typeof global.Blob !== 'function' ||
      !global.URL ||
      typeof global.URL.createObjectURL !== 'function'
    ) {
      return null;
    }

    try {
      var sr = sampleRate || 8000;
      var secs = durationSec || 6;
      var numSamples = Math.floor(sr * secs);
      var bytesPerSample = 2; // 16-bit signed PCM (0x0000 = exact digital silence)
      var dataSize = numSamples * bytesPerSample;
      var buffer = new global.ArrayBuffer(44 + dataSize);
      var view = new global.DataView(buffer);

      function writeStr(offset, str) {
        for (var i = 0; i < str.length; i++) {
          view.setUint8(offset + i, str.charCodeAt(i));
        }
      }

      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + dataSize, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true); // PCM header size
      view.setUint16(20, 1, true); // PCM format
      view.setUint16(22, 1, true); // mono
      view.setUint32(24, sr, true); // sample rate
      view.setUint32(28, sr * bytesPerSample, true); // byte rate
      view.setUint16(32, bytesPerSample, true); // block align
      view.setUint16(34, 16, true); // bits per sample
      writeStr(36, 'data');
      view.setUint32(40, dataSize, true);
      // Sample bytes are already zero-initialized in ArrayBuffer

      var blob = new global.Blob([buffer], { type: 'audio/wav' });
      return global.URL.createObjectURL(blob);
    } catch (e) {
      return null;
    }
  }

  function createAudioEngine() {
    var ctx = null;
    var masterGain = null;
    var keepAliveNode = null;
    var keepAliveGain = null;
    var noiseBuffer = null;
    var noiseSampleRate = 0;

    // Pre-rendered single-shot AudioBuffer cache keyed by `${soundId}_${0|1}`
    var soundBuffers = {};
    var soundBufferSampleRate = 0;
    var soundRenderEpoch = 0;

    // Playback state
    var isPlaying = false;
    var bpm = 180;
    var beatsPerGroup = 2;
    var soundId = 'woodblock';
    var accentBeat1 = true;
    var volume = 0.85;

    var currentBeat = 0; // 0-indexed within group
    var nextNoteTime = 0;

    // Unthrottled Web Worker ticker + fallback interval + watchdog
    var tickerWorker = null;
    var tickerWorkerUrl = null;
    var fallbackTimerId = null;
    var watchdogTimerId = null;
    var lastSchedulerTickAt = 0;

    // Visual beat callback timers (tracked by unique seq so nothing leaks)
    var beatTimerMap = {};
    var beatTimerSeq = 0;
    var onBeatCallback = null;
    var onStatusChangeCallback = null;
    var lastReportedStatus = 'idle';

    // AudioContext health & recovery state
    var lastObservedAudioTime = 0;
    var lastObservedWallTime = 0;
    var lastContextState = 'none';
    var consecutiveStallChecks = 0;
    var recentRebuilds = 0;
    var lastResumeAttemptAt = 0;
    var lastRebuildAt = 0;
    var gestureListenersAttached = false;

    // HTML5 silent <audio> keep-alive shield for iOS/Android/PWA background & long-run persistence
    var keepAliveAudio = null;
    var keepAliveWavUrl = null;
    var keepAliveExpectedPlaying = false;

    // MediaSession callbacks (set by app.js)
    var mediaHandlers = {
      onPlay: null,
      onPause: null,
      onStop: null
    };

    var LOOKAHEAD_MS = 25;
    var FOREGROUND_SCHEDULE_AHEAD_SEC = 0.2;
    var BACKGROUND_SCHEDULE_AHEAD_SEC = 0.6;
    var MAX_BEATS_PER_TICK = 8;
    var WATCHDOG_INTERVAL_MS = 1000;
    var STALL_CHECK_WINDOW_MS = 1500;
    var RESUME_COOLDOWN_MS = 400;
    var REBUILD_COOLDOWN_MS = 4000;

    function reportStatus(nextStatus) {
      if (lastReportedStatus === nextStatus) return;
      lastReportedStatus = nextStatus;
      if (typeof onStatusChangeCallback === 'function') {
        try {
          onStatusChangeCallback(nextStatus);
        } catch (e) {}
      }
    }

    function setAudioSessionType(type) {
      try {
        if (global.navigator && global.navigator.audioSession) {
          if (global.navigator.audioSession.type !== type) {
            global.navigator.audioSession.type = type;
          }
        }
      } catch (e) {}
    }

    function ensureNoiseBuffer(targetCtx) {
      if (!targetCtx) return null;
      var sr = targetCtx.sampleRate || 44100;
      if (noiseBuffer && noiseSampleRate === sr) {
        return noiseBuffer;
      }
      var length = Math.floor(sr * 0.12);
      var buf = targetCtx.createBuffer(1, length, sr);
      var data = buf.getChannelData(0);
      // Deterministic PRNG so rebuilt contexts keep the exact same shaker texture
      var seed = 0x517cc1b7;
      for (var i = 0; i < length; i++) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        data[i] = (seed / 0xffffffff) * 2 - 1;
      }
      noiseBuffer = buf;
      noiseSampleRate = sr;
      return noiseBuffer;
    }

    // Pure synthesis builder used both for OfflineAudioContext pre-rendering and fallback playback
    function synthesizeSoundOnGraph(audioCtx, destNode, startTime, s, accent, nBuf, autoDisconnect) {
      var nodesToClean = [];
      var endTriggerNode = null;

      function track(n) {
        nodesToClean.push(n);
        return n;
      }

      function attachCleanup(sourceNode) {
        if (!autoDisconnect || !sourceNode) return;
        sourceNode.onended = function () {
          sourceNode.onended = null;
          for (var i = 0; i < nodesToClean.length; i++) {
            safeDisconnect(nodesToClean[i]);
          }
          nodesToClean.length = 0;
        };
      }

      if (s === 'woodblock') {
        var osc = track(audioCtx.createOscillator());
        var osc2 = track(audioCtx.createOscillator());
        var gain = track(audioCtx.createGain());
        var filter = track(audioCtx.createBiquadFilter());

        var startFreq = accent ? 880 : 660;
        var endFreq = accent ? 620 : 490;
        var peak = accent ? 0.68 : 0.42;

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(startFreq, startTime);
        osc.frequency.exponentialRampToValueAtTime(endFreq, startTime + 0.045);

        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(startFreq * 1.48, startTime);
        osc2.frequency.exponentialRampToValueAtTime(endFreq * 1.4, startTime + 0.03);

        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(accent ? 1050 : 800, startTime);
        filter.Q.setValueAtTime(2.4, startTime);

        gain.gain.setValueAtTime(0.001, startTime);
        gain.gain.linearRampToValueAtTime(peak, startTime + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.085);
        gain.gain.linearRampToValueAtTime(0.00001, startTime + 0.095);

        osc.connect(filter);
        osc2.connect(filter);
        filter.connect(gain);
        gain.connect(destNode);

        endTriggerNode = osc;
        attachCleanup(endTriggerNode);

        osc.start(startTime);
        osc2.start(startTime);
        osc.stop(startTime + 0.095);
        osc2.stop(startTime + 0.095);
      } else if (s === 'bongo') {
        var bOsc = track(audioCtx.createOscillator());
        var bGain = track(audioCtx.createGain());
        var bClick = track(audioCtx.createOscillator());
        var bClickGain = track(audioCtx.createGain());

        var bStart = accent ? 310 : 225;
        var bEnd = accent ? 145 : 108;

        bOsc.type = 'sine';
        bOsc.frequency.setValueAtTime(bStart, startTime);
        bOsc.frequency.exponentialRampToValueAtTime(bEnd, startTime + 0.09);

        bGain.gain.setValueAtTime(0.001, startTime);
        bGain.gain.linearRampToValueAtTime(accent ? 0.72 : 0.48, startTime + 0.006);
        bGain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.14);
        bGain.gain.linearRampToValueAtTime(0.00001, startTime + 0.15);

        bClick.type = 'triangle';
        bClick.frequency.setValueAtTime(accent ? 900 : 700, startTime);
        bClickGain.gain.setValueAtTime(0.001, startTime);
        bClickGain.gain.linearRampToValueAtTime(accent ? 0.18 : 0.1, startTime + 0.002);
        bClickGain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.02);
        bClickGain.gain.linearRampToValueAtTime(0.00001, startTime + 0.03);

        bOsc.connect(bGain);
        bClick.connect(bClickGain);
        bGain.connect(destNode);
        bClickGain.connect(destNode);

        endTriggerNode = bOsc;
        attachCleanup(endTriggerNode);

        bOsc.start(startTime);
        bClick.start(startTime);
        bOsc.stop(startTime + 0.15);
        bClick.stop(startTime + 0.03);
      } else if (s === 'tick') {
        var tOsc = track(audioCtx.createOscillator());
        var tGain = track(audioCtx.createGain());

        tOsc.type = 'sine';
        tOsc.frequency.setValueAtTime(accent ? 1320 : 920, startTime);
        tOsc.frequency.exponentialRampToValueAtTime(accent ? 980 : 720, startTime + 0.022);

        tGain.gain.setValueAtTime(0.001, startTime);
        tGain.gain.linearRampToValueAtTime(accent ? 0.56 : 0.34, startTime + 0.002);
        tGain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.042);
        tGain.gain.linearRampToValueAtTime(0.00001, startTime + 0.05);

        tOsc.connect(tGain);
        tGain.connect(destNode);

        endTriggerNode = tOsc;
        attachCleanup(endTriggerNode);

        tOsc.start(startTime);
        tOsc.stop(startTime + 0.05);
      } else if (s === 'shaker') {
        if (!nBuf) return;
        var src = track(audioCtx.createBufferSource());
        src.buffer = nBuf;

        var sFilter = track(audioCtx.createBiquadFilter());
        sFilter.type = 'bandpass';
        sFilter.frequency.setValueAtTime(accent ? 5400 : 4100, startTime);
        sFilter.Q.setValueAtTime(2.0, startTime);

        var sGain = track(audioCtx.createGain());
        sGain.gain.setValueAtTime(0.001, startTime);
        sGain.gain.linearRampToValueAtTime(accent ? 0.48 : 0.25, startTime + 0.012);
        sGain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.068);
        sGain.gain.linearRampToValueAtTime(0.00001, startTime + 0.075);

        src.connect(sFilter);
        sFilter.connect(sGain);
        sGain.connect(destNode);

        endTriggerNode = src;
        attachCleanup(endTriggerNode);

        src.start(startTime);
        src.stop(startTime + 0.075);
      } else if (s === 'droplet') {
        var dOsc = track(audioCtx.createOscillator());
        var dGain = track(audioCtx.createGain());

        var dStart = accent ? 540 : 430;
        var dEnd = accent ? 980 : 720;

        dOsc.type = 'sine';
        dOsc.frequency.setValueAtTime(dStart, startTime);
        dOsc.frequency.exponentialRampToValueAtTime(dEnd, startTime + 0.065);

        dGain.gain.setValueAtTime(0.001, startTime);
        dGain.gain.linearRampToValueAtTime(accent ? 0.52 : 0.32, startTime + 0.008);
        dGain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.095);
        dGain.gain.linearRampToValueAtTime(0.00001, startTime + 0.105);

        dOsc.connect(dGain);
        dGain.connect(destNode);

        endTriggerNode = dOsc;
        attachCleanup(endTriggerNode);

        dOsc.start(startTime);
        dOsc.stop(startTime + 0.105);
      }
    }

    function prerenderSoundBank(sampleRate) {
      var OfflineCtx = global.OfflineAudioContext || global.webkitOfflineAudioContext;
      if (!OfflineCtx || !sampleRate) return;
      if (soundBufferSampleRate === sampleRate && Object.keys(soundBuffers).length >= SOUND_IDS.length * 2) {
        return;
      }

      soundBuffers = {};
      soundBufferSampleRate = sampleRate;
      var epoch = ++soundRenderEpoch;

      SOUND_IDS.forEach(function (sId) {
        [false, true].forEach(function (isAccent) {
          var key = sId + '_' + (isAccent ? '1' : '0');
          var dur = SOUND_DURATIONS[sId] || 0.15;
          var length = Math.ceil(sampleRate * dur);
          try {
            var offline = new OfflineCtx(1, length, sampleRate);
            var nBuf = sId === 'shaker' ? ensureNoiseBuffer(offline) : null;
            synthesizeSoundOnGraph(offline, offline.destination, 0, sId, isAccent, nBuf, false);

            var handleBuffer = function (rendered) {
              if (epoch !== soundRenderEpoch || !rendered) return;
              soundBuffers[key] = rendered;
            };

            var maybePromise = offline.startRendering();
            if (maybePromise && typeof maybePromise.then === 'function') {
              maybePromise.then(handleBuffer, function () {});
            } else {
              offline.oncomplete = function (ev) {
                if (ev && ev.renderedBuffer) {
                  handleBuffer(ev.renderedBuffer);
                }
              };
            }
          } catch (e) {}
        });
      });
    }

    function teardownContextGraph() {
      if (keepAliveNode) {
        try {
          keepAliveNode.stop();
        } catch (e) {}
        safeDisconnect(keepAliveNode);
        keepAliveNode = null;
      }
      if (keepAliveGain) {
        safeDisconnect(keepAliveGain);
        keepAliveGain = null;
      }
      if (masterGain) {
        safeDisconnect(masterGain);
        masterGain = null;
      }
      if (ctx) {
        var oldCtx = ctx;
        ctx = null;
        try {
          oldCtx.onstatechange = null;
        } catch (e) {}
        try {
          if (oldCtx.state !== 'closed' && typeof oldCtx.close === 'function') {
            oldCtx.close().catch(function () {});
          }
        } catch (e) {}
      }
    }

    function handleContextStateChange() {
      if (!ctx) return;
      var prevState = lastContextState;
      var st = ctx.state;
      lastContextState = st;
      if (!isPlaying) return;
      if (st === 'running') {
        if (prevState !== 'running') {
          consecutiveStallChecks = 0;
          recentRebuilds = 0;
          lastObservedAudioTime = ctx.currentTime;
          lastObservedWallTime = Date.now();
        }
        // Resync beat grid cleanly if we were suspended/interrupted
        if (nextNoteTime < ctx.currentTime - 0.12) {
          fastForwardNoteGrid(ctx.currentTime);
        }
        if (prevState !== 'running') {
          reportStatus('running');
        }
        scheduler();
      } else if (st === 'suspended' || st === 'interrupted') {
        reportStatus('recovering');
        attemptResume('statechange');
      } else if (st === 'closed') {
        reportStatus('recovering');
        rebuildContext('closed', false);
      }
    }

    function createFreshContext() {
      var AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return null;

      var newCtx;
      try {
        newCtx = new AudioCtx({ latencyHint: 'interactive' });
      } catch (e) {
        newCtx = new AudioCtx();
      }

      ctx = newCtx;
      masterGain = ctx.createGain();
      masterGain.gain.value = volume;
      masterGain.connect(ctx.destination);

      // Keep the Web Audio render thread alive between beats with a zero-level anchor node
      try {
        if (typeof ctx.createConstantSource === 'function') {
          keepAliveNode = ctx.createConstantSource();
          keepAliveNode.offset.value = 0;
          keepAliveGain = ctx.createGain();
          keepAliveGain.gain.value = 0;
          keepAliveNode.connect(keepAliveGain);
          keepAliveGain.connect(ctx.destination);
          keepAliveNode.start();
        }
      } catch (e) {
        keepAliveNode = null;
        keepAliveGain = null;
      }

      ctx.onstatechange = handleContextStateChange;

      ensureNoiseBuffer(ctx);
      prerenderSoundBank(ctx.sampleRate);

      lastObservedAudioTime = ctx.currentTime;
      lastObservedWallTime = Date.now();
      lastContextState = ctx.state;
      consecutiveStallChecks = 0;

      return ctx;
    }

    function ensureContext() {
      if (ctx && ctx.state === 'closed') {
        teardownContextGraph();
      }
      if (!ctx) {
        createFreshContext();
      }
      if (ctx && ctx.state !== 'running') {
        ctx.resume().catch(function () {});
      }
      if (ctx && !noiseBuffer) {
        ensureNoiseBuffer(ctx);
      }
      return ctx;
    }

    // ==================== HTML5 Silent Keep-Alive & MediaSession ====================
    function ensureKeepAliveAudio() {
      if (keepAliveAudio) return keepAliveAudio;
      if (typeof global.Audio !== 'function' && (!global.document || !global.document.createElement)) {
        return null;
      }
      if (!keepAliveWavUrl) {
        keepAliveWavUrl = createSilentWavBlobUrl(6, 8000);
      }
      if (!keepAliveWavUrl) return null;

      try {
        var el = global.document ? global.document.createElement('audio') : new global.Audio();
        el.src = keepAliveWavUrl;
        el.loop = true;
        el.preload = 'auto';
        el.muted = false;
        el.volume = 0.01; // All PCM samples are 0x0000 (digital silence), non-zero volume keeps OS audio session active
        el.setAttribute('playsinline', '');
        el.setAttribute('webkit-playsinline', '');
        keepAliveAudio = el;
      } catch (e) {
        keepAliveAudio = null;
      }
      return keepAliveAudio;
    }

    function startKeepAliveAudio() {
      keepAliveExpectedPlaying = true;
      var el = ensureKeepAliveAudio();
      if (!el) return;
      try {
        if (el.paused) {
          var p = el.play();
          if (p && typeof p.catch === 'function') {
            p.catch(function () {});
          }
        }
      } catch (e) {}
    }

    function stopKeepAliveAudio() {
      keepAliveExpectedPlaying = false;
      if (!keepAliveAudio) return;
      try {
        if (!keepAliveAudio.paused) {
          keepAliveAudio.pause();
        }
      } catch (e) {}
    }

    function setMediaSessionPlaybackState(stateStr) {
      try {
        if (global.navigator && global.navigator.mediaSession) {
          global.navigator.mediaSession.playbackState = stateStr;
        }
      } catch (e) {}
    }

    function updateMediaMetadata(info) {
      try {
        if (!global.navigator || !global.navigator.mediaSession || typeof global.MediaMetadata !== 'function') {
          return;
        }
        var title = (info && info.title) || '專屬超慢跑節拍器';
        var artist = (info && info.artist) || bpm + ' BPM・微笑超慢跑';
        var metaInit = {
          title: title,
          artist: artist,
          album: '超慢跑節拍器'
        };
        if (info && info.artworkUrl) {
          metaInit.artwork = [{ src: info.artworkUrl, sizes: '256x256', type: 'image/png' }];
        }
        global.navigator.mediaSession.metadata = new global.MediaMetadata(metaInit);
      } catch (e) {}
    }

    function setMediaSessionHandlers(handlers) {
      mediaHandlers.onPlay = handlers && typeof handlers.onPlay === 'function' ? handlers.onPlay : null;
      mediaHandlers.onPause = handlers && typeof handlers.onPause === 'function' ? handlers.onPause : null;
      mediaHandlers.onStop = handlers && typeof handlers.onStop === 'function' ? handlers.onStop : null;

      try {
        if (!global.navigator || !global.navigator.mediaSession) return;
        var ms = global.navigator.mediaSession;
        ms.setActionHandler('play', function () {
          if (mediaHandlers.onPlay) {
            mediaHandlers.onPlay();
          } else if (isPlaying) {
            ensureRunning(true);
          }
        });
        ms.setActionHandler('pause', function () {
          if (mediaHandlers.onPause) {
            mediaHandlers.onPause();
          } else {
            stop();
          }
        });
        ms.setActionHandler('stop', function () {
          if (mediaHandlers.onStop) {
            mediaHandlers.onStop();
          } else if (mediaHandlers.onPause) {
            mediaHandlers.onPause();
          } else {
            stop();
          }
        });
      } catch (e) {}
    }

    // ==================== Recovery & Watchdog ====================
    function fastForwardNoteGrid(nowSec) {
      var secondsPerBeat = 60.0 / bpm;
      if (secondsPerBeat <= 0) secondsPerBeat = 0.3333;
      if (nextNoteTime < nowSec - 0.12) {
        var missed = Math.floor((nowSec - nextNoteTime) / secondsPerBeat) + 1;
        nextNoteTime += missed * secondsPerBeat;
        currentBeat = (currentBeat + missed) % beatsPerGroup;
      }
      if (nextNoteTime < nowSec + 0.015) {
        nextNoteTime = nowSec + 0.02;
      }
    }

    function attemptResume(reason, fromUserGesture) {
      if (!ctx) return;
      var nowWall = Date.now();
      if (!fromUserGesture && nowWall - lastResumeAttemptAt < RESUME_COOLDOWN_MS) {
        return;
      }
      lastResumeAttemptAt = nowWall;

      if (keepAliveExpectedPlaying) {
        startKeepAliveAudio();
      }

      if (ctx.state === 'closed') {
        rebuildContext('closed_' + reason, fromUserGesture);
        return;
      }

      var wasNonRunning = ctx.state !== 'running';
      try {
        var p = ctx.resume();
        if (p && typeof p.then === 'function') {
          p.then(
            function () {
              if (!ctx || !isPlaying) return;
              lastContextState = ctx.state;
              if (ctx.state === 'running' && wasNonRunning) {
                consecutiveStallChecks = 0;
                lastObservedAudioTime = ctx.currentTime;
                lastObservedWallTime = Date.now();
                fastForwardNoteGrid(ctx.currentTime);
                reportStatus('running');
                scheduler();
              }
            },
            function () {
              if (isPlaying && (!ctx || ctx.state !== 'running')) {
                reportStatus('needs_gesture');
              }
            }
          );
        }
      } catch (e) {
        if (isPlaying) {
          reportStatus('needs_gesture');
        }
      }
    }

    function rebuildContext(reason, fromUserGesture) {
      var nowWall = Date.now();
      if (!fromUserGesture && nowWall - lastRebuildAt < REBUILD_COOLDOWN_MS) {
        return false;
      }
      if (fromUserGesture) {
        recentRebuilds = 0;
      } else {
        if (recentRebuilds >= 2) {
          reportStatus('needs_gesture');
          return false;
        }
        recentRebuilds += 1;
      }
      lastRebuildAt = nowWall;

      clearPendingBeatTimers();
      teardownContextGraph();

      var fresh = createFreshContext();
      if (!fresh) return false;

      if (isPlaying) {
        nextNoteTime = fresh.currentTime + 0.04;
        if (keepAliveExpectedPlaying) {
          startKeepAliveAudio();
        }
        if (fresh.state !== 'running') {
          attemptResume('rebuild_' + reason, fromUserGesture);
        } else {
          reportStatus('running');
          scheduler();
        }
      }
      return true;
    }

    function handleUserGestureRecovery() {
      if (!isPlaying) return;
      var needsWake =
        !ctx ||
        ctx.state !== 'running' ||
        lastReportedStatus === 'needs_gesture' ||
        lastReportedStatus === 'recovering' ||
        (keepAliveAudio && keepAliveExpectedPlaying && keepAliveAudio.paused);

      if (needsWake) {
        ensureRunning(true);
      }
    }

    function attachGestureRecoveryListeners() {
      if (gestureListenersAttached || !global.document) return;
      gestureListenersAttached = true;
      ['pointerdown', 'touchstart', 'click', 'keydown'].forEach(function (evtName) {
        global.document.addEventListener(evtName, handleUserGestureRecovery, {
          capture: true,
          passive: true
        });
      });
    }

    function ensureRunning(fromUserGesture) {
      if (!isPlaying) {
        ensureContext();
        return;
      }
      if (fromUserGesture) {
        recentRebuilds = 0;
      }
      setAudioSessionType('playback');
      startKeepAliveAudio();

      if (!ctx || ctx.state === 'closed') {
        rebuildContext('ensure_closed', fromUserGesture);
        return;
      }

      if (ctx.state !== 'running') {
        attemptResume('ensure', fromUserGesture);
        return;
      }

      // If audio clock was previously flagged as stalled and user tapped, rebuild cleanly
      if (fromUserGesture && consecutiveStallChecks >= 2) {
        rebuildContext('gesture_stall', true);
        return;
      }

      if (nextNoteTime < ctx.currentTime - 0.12) {
        fastForwardNoteGrid(ctx.currentTime);
      }
      reportStatus('running');
      scheduler();
    }

    // ==================== Web Worker Unthrottled Ticker ====================
    function startFallbackInterval() {
      if (fallbackTimerId !== null) return;
      fallbackTimerId = global.setInterval(scheduler, LOOKAHEAD_MS);
    }

    function stopFallbackInterval() {
      if (fallbackTimerId !== null) {
        global.clearInterval(fallbackTimerId);
        fallbackTimerId = null;
      }
    }

    function ensureTickerWorker() {
      if (tickerWorker) return tickerWorker;
      if (
        typeof global.Worker !== 'function' ||
        typeof global.Blob !== 'function' ||
        !global.URL ||
        typeof global.URL.createObjectURL !== 'function'
      ) {
        return null;
      }
      try {
        var workerCode = [
          'var timerId = null;',
          'self.onmessage = function (e) {',
          '  var data = e.data;',
          '  if (!data) return;',
          '  if (data.cmd === "start") {',
          '    if (timerId !== null) clearInterval(timerId);',
          '    var ms = Number(data.interval) || 25;',
          '    timerId = setInterval(function () { self.postMessage("tick"); }, ms);',
          '  } else if (data.cmd === "stop") {',
          '    if (timerId !== null) { clearInterval(timerId); timerId = null; }',
          '  }',
          '};'
        ].join('\n');
        var blob = new global.Blob([workerCode], { type: 'application/javascript' });
        tickerWorkerUrl = global.URL.createObjectURL(blob);
        var w = new global.Worker(tickerWorkerUrl);
        w.onmessage = function () {
          if (fallbackTimerId !== null) {
            stopFallbackInterval();
          }
          if (isPlaying) {
            scheduler();
          }
        };
        w.onerror = function () {
          // Gracefully degrade to main-thread interval if worker fails (e.g. CSP or file://)
          try {
            w.terminate();
          } catch (e) {}
          tickerWorker = null;
          if (isPlaying) {
            startFallbackInterval();
          }
        };
        tickerWorker = w;
        return tickerWorker;
      } catch (e) {
        tickerWorker = null;
        return null;
      }
    }

    function startTicker() {
      var w = ensureTickerWorker();
      if (w) {
        stopFallbackInterval();
        try {
          w.postMessage({ cmd: 'start', interval: LOOKAHEAD_MS });
        } catch (e) {
          tickerWorker = null;
          startFallbackInterval();
        }
      } else {
        startFallbackInterval();
      }
    }

    function stopTicker() {
      if (tickerWorker) {
        try {
          tickerWorker.postMessage({ cmd: 'stop' });
        } catch (e) {}
      }
      stopFallbackInterval();
    }

    function runWatchdog() {
      if (!isPlaying) return;

      var nowWall = Date.now();

      // 1. Verify ticker worker hasn't stalled/died silently
      if (lastSchedulerTickAt > 0 && nowWall - lastSchedulerTickAt > 700) {
        if (fallbackTimerId === null) {
          startFallbackInterval();
        }
        scheduler();
      }

      // 2. Verify AudioContext state
      if (!ctx || ctx.state === 'closed') {
        reportStatus('recovering');
        rebuildContext('watchdog_closed', false);
        return;
      }

      if (ctx.state !== 'running') {
        consecutiveStallChecks += 1;
        reportStatus(consecutiveStallChecks >= 3 ? 'needs_gesture' : 'recovering');
        attemptResume('watchdog_' + ctx.state, false);
        return;
      }

      // 3. Detect "zombie running" AudioContext where state === 'running' but currentTime froze
      var wallDelta = nowWall - lastObservedWallTime;
      if (wallDelta >= STALL_CHECK_WINDOW_MS) {
        var currentAudioTime = ctx.currentTime;
        var audioDelta = currentAudioTime - lastObservedAudioTime;
        lastObservedAudioTime = currentAudioTime;
        lastObservedWallTime = nowWall;

        if (audioDelta < 0.05) {
          consecutiveStallChecks += 1;
          if (consecutiveStallChecks === 1) {
            reportStatus('recovering');
            attemptResume('watchdog_stall', false);
          } else if (consecutiveStallChecks === 2) {
            reportStatus('recovering');
            rebuildContext('watchdog_frozen_clock', false);
          } else {
            reportStatus('needs_gesture');
          }
        } else {
          consecutiveStallChecks = 0;
          recentRebuilds = 0;
          if (lastReportedStatus !== 'running') {
            reportStatus('running');
          }
        }
      }
    }

    function startWatchdog() {
      stopWatchdog();
      watchdogTimerId = global.setInterval(runWatchdog, WATCHDOG_INTERVAL_MS);
    }

    function stopWatchdog() {
      if (watchdogTimerId !== null) {
        global.clearInterval(watchdogTimerId);
        watchdogTimerId = null;
      }
    }

    // ==================== Beat Playback & Scheduling ====================
    function playToneAt(time, isAccent, overrideSound) {
      var audioCtx = ensureContext();
      if (!audioCtx || !masterGain || audioCtx.state === 'closed') return;

      var s = overrideSound || soundId;
      var accent = accentBeat1 ? isAccent : false;
      var safeTime = Math.max(time, audioCtx.currentTime);
      var key = s + '_' + (accent ? '1' : '0');
      var cachedBuf = soundBuffers[key];

      if (cachedBuf) {
        try {
          var src = audioCtx.createBufferSource();
          src.buffer = cachedBuf;
          src.connect(masterGain);
          src.onended = function () {
            src.onended = null;
            safeDisconnect(src);
          };
          src.start(safeTime);
          return;
        } catch (e) {}
      }

      // Fallback while pre-render buffers initialize (or if OfflineAudioContext is unavailable)
      var nBuf = s === 'shaker' ? ensureNoiseBuffer(audioCtx) : null;
      synthesizeSoundOnGraph(audioCtx, masterGain, safeTime, s, accent, nBuf, true);
    }

    function scheduleBeat(beatIdx, time) {
      var isAccent = beatIdx === 0;
      playToneAt(time, isAccent);

      if (onBeatCallback && ctx) {
        var groupLen = beatsPerGroup;
        var isHidden = Boolean(global.document && global.document.hidden);
        var delayMs = Math.max(0, (time - ctx.currentTime) * 1000);
        if (isHidden || delayMs <= 4) {
          if (isPlaying) {
            onBeatCallback(beatIdx, groupLen, isAccent);
          }
        } else {
          var seq = ++beatTimerSeq;
          var tid = global.setTimeout(function () {
            delete beatTimerMap[seq];
            if (isPlaying && onBeatCallback) {
              onBeatCallback(beatIdx, groupLen, isAccent);
            }
          }, delayMs);
          beatTimerMap[seq] = tid;
        }
      }
    }

    function scheduler() {
      lastSchedulerTickAt = Date.now();
      if (!isPlaying) return;
      if (!ctx || ctx.state === 'closed') {
        rebuildContext('scheduler_closed', false);
        return;
      }
      if (ctx.state !== 'running') {
        attemptResume('scheduler_' + ctx.state, false);
        return;
      }

      var now = ctx.currentTime;
      var isHidden = Boolean(global.document && global.document.hidden);
      var lookaheadSec = isHidden ? BACKGROUND_SCHEDULE_AHEAD_SEC : FOREGROUND_SCHEDULE_AHEAD_SEC;

      // Prevent catch-up storms after OS pauses / interruptions / background throttling
      if (nextNoteTime < now - 0.12) {
        fastForwardNoteGrid(now);
      }

      var scheduled = 0;
      while (nextNoteTime < now + lookaheadSec && scheduled < MAX_BEATS_PER_TICK) {
        scheduleBeat(currentBeat, nextNoteTime);
        var secondsPerBeat = 60.0 / bpm;
        nextNoteTime += secondsPerBeat;
        currentBeat = (currentBeat + 1) % beatsPerGroup;
        scheduled += 1;
      }
    }

    function clearPendingBeatTimers() {
      Object.keys(beatTimerMap).forEach(function (k) {
        global.clearTimeout(beatTimerMap[k]);
      });
      beatTimerMap = {};
    }

    function start(options) {
      if (options) {
        if (options.bpm !== undefined) setBpm(options.bpm);
        if (options.beatsPerGroup !== undefined) setBeatsPerGroup(options.beatsPerGroup);
        if (options.sound !== undefined) setSound(options.sound);
        if (options.accentBeat1 !== undefined) setAccentBeat1(options.accentBeat1);
        if (options.volume !== undefined) setVolume(options.volume);
        if (typeof options.onBeat === 'function') onBeatCallback = options.onBeat;
        if (typeof options.onStatusChange === 'function') onStatusChangeCallback = options.onStatusChange;
      }

      setAudioSessionType('playback');
      var audioCtx = ensureContext();
      if (!audioCtx) return false;

      attachGestureRecoveryListeners();
      startKeepAliveAudio();
      setMediaSessionPlaybackState('playing');

      if (isPlaying) {
        ensureRunning(true);
        return true;
      }

      isPlaying = true;
      currentBeat = 0;
      consecutiveStallChecks = 0;
      recentRebuilds = 0;
      lastObservedAudioTime = audioCtx.currentTime;
      lastObservedWallTime = Date.now();
      nextNoteTime = audioCtx.currentTime + 0.04;

      if (audioCtx.state === 'running') {
        reportStatus('running');
      } else {
        reportStatus('recovering');
        attemptResume('start', true);
      }

      scheduler();
      startTicker();
      startWatchdog();
      return true;
    }

    function stop() {
      isPlaying = false;
      stopTicker();
      stopWatchdog();
      clearPendingBeatTimers();
      stopKeepAliveAudio();
      setMediaSessionPlaybackState('paused');
      setAudioSessionType('auto');
      currentBeat = 0;
      consecutiveStallChecks = 0;
      recentRebuilds = 0;
      reportStatus('idle');
    }

    // Must be called synchronously inside a user click/tap before a delayed start (e.g. 3-2-1 countdown)
    // so iOS Safari/PWA unlocks both AudioContext and the silent HTML5 keep-alive <audio> element.
    function prepareStartFromGesture() {
      setAudioSessionType('playback');
      ensureContext();
      startKeepAliveAudio();
    }

    function cancelPreparedStart() {
      if (!isPlaying) {
        stopKeepAliveAudio();
        setMediaSessionPlaybackState('paused');
        setAudioSessionType('auto');
      }
    }

    function setBpm(val) {
      var n = Math.round(Number(val));
      if (!isNaN(n)) {
        bpm = Math.min(200, Math.max(100, n));
      }
    }

    function setBeatsPerGroup(val) {
      var n = Math.round(Number(val));
      if (!isNaN(n)) {
        beatsPerGroup = Math.min(4, Math.max(2, n));
        if (currentBeat >= beatsPerGroup) {
          currentBeat = 0;
        }
      }
    }

    function setSound(id) {
      soundId = id || 'woodblock';
    }

    function setAccentBeat1(flag) {
      accentBeat1 = Boolean(flag);
    }

    function setVolume(val) {
      var n = Number(val);
      if (!isNaN(n)) {
        volume = Math.min(1, Math.max(0, n));
        if (masterGain && ctx && ctx.state !== 'closed') {
          masterGain.gain.setTargetAtTime(volume, ctx.currentTime, 0.015);
        }
      }
    }

    function setOnBeat(cb) {
      onBeatCallback = cb;
    }

    function setOnStatusChange(cb) {
      onStatusChangeCallback = cb;
    }

    function previewSound(id) {
      var audioCtx = ensureContext();
      if (!audioCtx) return;
      var now = audioCtx.currentTime + 0.02;
      playToneAt(now, true, id);
      playToneAt(now + 0.33, false, id);
    }

    function playChimeNote(audioCtx, type, startFreq, endFreq, peak, attackSec, decaySec, stopSec, startTime) {
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(startFreq, startTime);
      if (endFreq !== null && endFreq !== undefined) {
        osc.frequency.exponentialRampToValueAtTime(endFreq, startTime + 0.14);
      }
      gain.gain.setValueAtTime(0.001, startTime);
      gain.gain.linearRampToValueAtTime(peak, startTime + attackSec);
      gain.gain.exponentialRampToValueAtTime(0.001, startTime + decaySec);
      gain.gain.linearRampToValueAtTime(0.00001, startTime + stopSec);

      osc.connect(gain);
      gain.connect(masterGain);
      osc.onended = function () {
        osc.onended = null;
        safeDisconnect(osc);
        safeDisconnect(gain);
      };
      osc.start(startTime);
      osc.stop(startTime + stopSec);
    }

    function playSyncCountdownTone(step) {
      var audioCtx = ensureContext();
      if (!audioCtx || !masterGain || audioCtx.state === 'closed') return;
      var now = audioCtx.currentTime + 0.01;
      var isGo = step === 'go';
      playChimeNote(
        audioCtx,
        'sine',
        isGo ? 880 : 587.33,
        isGo ? 1046.5 : null,
        isGo ? 0.36 : 0.24,
        0.01,
        isGo ? 0.28 : 0.16,
        0.3,
        now
      );
    }

    function playPhaseChime() {
      var audioCtx = ensureContext();
      if (!audioCtx || !masterGain || audioCtx.state === 'closed') return;
      var now = audioCtx.currentTime + 0.02;
      [523.25, 659.25].forEach(function (freq, idx) {
        playChimeNote(audioCtx, 'sine', freq, null, 0.24, 0.015, 0.22, 0.24, now + idx * 0.11);
      });
    }

    function playCompletionChime() {
      var audioCtx = ensureContext();
      if (!audioCtx || !masterGain || audioCtx.state === 'closed') return;
      var now = audioCtx.currentTime + 0.02;
      [523.25, 659.25, 783.99, 1046.5].forEach(function (freq, idx) {
        playChimeNote(audioCtx, 'triangle', freq, null, 0.26, 0.015, 0.32, 0.35, now + idx * 0.1);
      });
    }

    return {
      ensureContext: ensureContext,
      ensureRunning: ensureRunning,
      prepareStartFromGesture: prepareStartFromGesture,
      cancelPreparedStart: cancelPreparedStart,
      start: start,
      stop: stop,
      isPlaying: function () {
        return isPlaying;
      },
      getDiagnostics: function () {
        return {
          isPlaying: isPlaying,
          contextState: ctx ? ctx.state : 'none',
          currentTime: ctx ? ctx.currentTime : 0,
          cachedBuffers: Object.keys(soundBuffers).length,
          pendingBeatTimers: Object.keys(beatTimerMap).length,
          usingWorker: Boolean(tickerWorker),
          status: lastReportedStatus
        };
      },
      setBpm: setBpm,
      setBeatsPerGroup: setBeatsPerGroup,
      setSound: setSound,
      setAccentBeat1: setAccentBeat1,
      setVolume: setVolume,
      setOnBeat: setOnBeat,
      setOnStatusChange: setOnStatusChange,
      updateMediaMetadata: updateMediaMetadata,
      setMediaSessionHandlers: setMediaSessionHandlers,
      previewSound: previewSound,
      playSyncCountdownTone: playSyncCountdownTone,
      playPhaseChime: playPhaseChime,
      playCompletionChime: playCompletionChime
    };
  }

  SlowJog.Audio = createAudioEngine();
})(window);
