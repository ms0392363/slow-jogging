(function (global) {
  'use strict';

  var SlowJog = (global.SlowJog = global.SlowJog || {});

  function createAudioEngine() {
    var ctx = null;
    var masterGain = null;
    var noiseBuffer = null;

    var isPlaying = false;
    var bpm = 180;
    var beatsPerGroup = 2;
    var soundId = 'woodblock';
    var accentBeat1 = true;
    var volume = 0.85;

    var currentBeat = 0; // 0-indexed within group
    var nextNoteTime = 0;
    var timerId = null;
    var beatTimeoutIds = [];
    var onBeatCallback = null;

    var LOOKAHEAD_MS = 25;
    var SCHEDULE_AHEAD_SEC = 0.1;

    function ensureContext() {
      var AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!ctx) {
        ctx = new AudioCtx();
        masterGain = ctx.createGain();
        masterGain.gain.value = volume;
        masterGain.connect(ctx.destination);
      }
      if (ctx.state === 'suspended') {
        ctx.resume().catch(function () {});
      }
      if (!noiseBuffer && ctx) {
        var sampleRate = ctx.sampleRate;
        var length = Math.floor(sampleRate * 0.12);
        noiseBuffer = ctx.createBuffer(1, length, sampleRate);
        var data = noiseBuffer.getChannelData(0);
        for (var i = 0; i < length; i++) {
          data[i] = Math.random() * 2 - 1;
        }
      }
      return ctx;
    }

    function playToneAt(time, isAccent, overrideSound) {
      var audioCtx = ensureContext();
      if (!audioCtx || !masterGain) return;

      var s = overrideSound || soundId;
      var accent = accentBeat1 ? isAccent : false;

      if (s === 'woodblock') {
        var osc = audioCtx.createOscillator();
        var osc2 = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var filter = audioCtx.createBiquadFilter();

        var startFreq = accent ? 880 : 660;
        var endFreq = accent ? 620 : 490;
        var peak = accent ? 0.68 : 0.42;

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(startFreq, time);
        osc.frequency.exponentialRampToValueAtTime(endFreq, time + 0.045);

        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(startFreq * 1.48, time);
        osc2.frequency.exponentialRampToValueAtTime(endFreq * 1.4, time + 0.03);

        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(accent ? 1050 : 800, time);
        filter.Q.setValueAtTime(2.4, time);

        gain.gain.setValueAtTime(0.001, time);
        gain.gain.linearRampToValueAtTime(peak, time + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.085);

        osc.connect(filter);
        osc2.connect(filter);
        filter.connect(gain);
        gain.connect(masterGain);

        osc.start(time);
        osc2.start(time);
        osc.stop(time + 0.095);
        osc2.stop(time + 0.095);
      } else if (s === 'bongo') {
        var bOsc = audioCtx.createOscillator();
        var bGain = audioCtx.createGain();
        var bClick = audioCtx.createOscillator();
        var bClickGain = audioCtx.createGain();

        var bStart = accent ? 310 : 225;
        var bEnd = accent ? 145 : 108;

        bOsc.type = 'sine';
        bOsc.frequency.setValueAtTime(bStart, time);
        bOsc.frequency.exponentialRampToValueAtTime(bEnd, time + 0.09);

        bGain.gain.setValueAtTime(0.001, time);
        bGain.gain.linearRampToValueAtTime(accent ? 0.72 : 0.48, time + 0.006);
        bGain.gain.exponentialRampToValueAtTime(0.001, time + 0.14);

        bClick.type = 'triangle';
        bClick.frequency.setValueAtTime(accent ? 900 : 700, time);
        bClickGain.gain.setValueAtTime(0.001, time);
        bClickGain.gain.linearRampToValueAtTime(accent ? 0.18 : 0.1, time + 0.002);
        bClickGain.gain.exponentialRampToValueAtTime(0.001, time + 0.02);

        bOsc.connect(bGain);
        bClick.connect(bClickGain);
        bGain.connect(masterGain);
        bClickGain.connect(masterGain);

        bOsc.start(time);
        bClick.start(time);
        bOsc.stop(time + 0.15);
        bClick.stop(time + 0.03);
      } else if (s === 'tick') {
        var tOsc = audioCtx.createOscillator();
        var tGain = audioCtx.createGain();

        tOsc.type = 'sine';
        tOsc.frequency.setValueAtTime(accent ? 1320 : 920, time);
        tOsc.frequency.exponentialRampToValueAtTime(accent ? 980 : 720, time + 0.022);

        tGain.gain.setValueAtTime(0.001, time);
        tGain.gain.linearRampToValueAtTime(accent ? 0.56 : 0.34, time + 0.002);
        tGain.gain.exponentialRampToValueAtTime(0.001, time + 0.042);

        tOsc.connect(tGain);
        tGain.connect(masterGain);

        tOsc.start(time);
        tOsc.stop(time + 0.05);
      } else if (s === 'shaker') {
        if (!noiseBuffer) return;
        var src = audioCtx.createBufferSource();
        src.buffer = noiseBuffer;

        var sFilter = audioCtx.createBiquadFilter();
        sFilter.type = 'bandpass';
        sFilter.frequency.setValueAtTime(accent ? 5400 : 4100, time);
        sFilter.Q.setValueAtTime(2.0, time);

        var sGain = audioCtx.createGain();
        sGain.gain.setValueAtTime(0.001, time);
        sGain.gain.linearRampToValueAtTime(accent ? 0.48 : 0.25, time + 0.012);
        sGain.gain.exponentialRampToValueAtTime(0.001, time + 0.068);

        src.connect(sFilter);
        sFilter.connect(sGain);
        sGain.connect(masterGain);

        src.start(time);
        src.stop(time + 0.075);
      } else if (s === 'droplet') {
        var dOsc = audioCtx.createOscillator();
        var dGain = audioCtx.createGain();

        var dStart = accent ? 540 : 430;
        var dEnd = accent ? 980 : 720;

        dOsc.type = 'sine';
        dOsc.frequency.setValueAtTime(dStart, time);
        dOsc.frequency.exponentialRampToValueAtTime(dEnd, time + 0.065);

        dGain.gain.setValueAtTime(0.001, time);
        dGain.gain.linearRampToValueAtTime(accent ? 0.52 : 0.32, time + 0.008);
        dGain.gain.exponentialRampToValueAtTime(0.001, time + 0.095);

        dOsc.connect(dGain);
        dGain.connect(masterGain);

        dOsc.start(time);
        dOsc.stop(time + 0.105);
      }
    }

    function scheduleBeat(beatIdx, time) {
      var isAccent = beatIdx === 0;
      playToneAt(time, isAccent);

      if (onBeatCallback && ctx) {
        var delayMs = Math.max(0, (time - ctx.currentTime) * 1000);
        var groupLen = beatsPerGroup;
        var tid = global.setTimeout(function () {
          if (isPlaying && onBeatCallback) {
            onBeatCallback(beatIdx, groupLen, isAccent);
          }
        }, delayMs);
        beatTimeoutIds.push(tid);
        if (beatTimeoutIds.length > 32) {
          beatTimeoutIds.shift();
        }
      }
    }

    function scheduler() {
      if (!isPlaying || !ctx) return;
      while (nextNoteTime < ctx.currentTime + SCHEDULE_AHEAD_SEC) {
        scheduleBeat(currentBeat, nextNoteTime);
        var secondsPerBeat = 60.0 / bpm;
        nextNoteTime += secondsPerBeat;
        currentBeat = (currentBeat + 1) % beatsPerGroup;
      }
    }

    function clearPendingBeatTimers() {
      beatTimeoutIds.forEach(function (id) {
        global.clearTimeout(id);
      });
      beatTimeoutIds = [];
    }

    function start(options) {
      if (options) {
        if (options.bpm !== undefined) setBpm(options.bpm);
        if (options.beatsPerGroup !== undefined) setBeatsPerGroup(options.beatsPerGroup);
        if (options.sound !== undefined) setSound(options.sound);
        if (options.accentBeat1 !== undefined) setAccentBeat1(options.accentBeat1);
        if (options.volume !== undefined) setVolume(options.volume);
        if (typeof options.onBeat === 'function') onBeatCallback = options.onBeat;
      }

      var audioCtx = ensureContext();
      if (!audioCtx) return false;

      if (isPlaying) return true;
      isPlaying = true;
      currentBeat = 0;
      nextNoteTime = audioCtx.currentTime + 0.04;
      scheduler();
      timerId = global.setInterval(scheduler, LOOKAHEAD_MS);
      return true;
    }

    function stop() {
      isPlaying = false;
      if (timerId !== null) {
        global.clearInterval(timerId);
        timerId = null;
      }
      clearPendingBeatTimers();
      currentBeat = 0;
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
        if (masterGain && ctx) {
          masterGain.gain.setTargetAtTime(volume, ctx.currentTime, 0.015);
        }
      }
    }

    function setOnBeat(cb) {
      onBeatCallback = cb;
    }

    function previewSound(id) {
      var audioCtx = ensureContext();
      if (!audioCtx) return;
      var now = audioCtx.currentTime + 0.02;
      playToneAt(now, true, id);
      playToneAt(now + 0.33, false, id);
    }

    function playSyncCountdownTone(step) {
      var audioCtx = ensureContext();
      if (!audioCtx || !masterGain) return;
      var now = audioCtx.currentTime + 0.01;
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      var isGo = step === 'go';
      osc.type = 'sine';
      osc.frequency.setValueAtTime(isGo ? 880 : 587.33, now);
      if (isGo) {
        osc.frequency.exponentialRampToValueAtTime(1046.5, now + 0.14);
      }
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(isGo ? 0.36 : 0.24, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (isGo ? 0.28 : 0.16));
      osc.connect(gain);
      gain.connect(masterGain);
      osc.start(now);
      osc.stop(now + 0.3);
    }

    function playPhaseChime() {
      var audioCtx = ensureContext();
      if (!audioCtx || !masterGain) return;
      var now = audioCtx.currentTime + 0.02;
      [523.25, 659.25].forEach(function (freq, idx) {
        var t = now + idx * 0.11;
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.24, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
        osc.connect(gain);
        gain.connect(masterGain);
        osc.start(t);
        osc.stop(t + 0.24);
      });
    }

    function playCompletionChime() {
      var audioCtx = ensureContext();
      if (!audioCtx || !masterGain) return;
      var now = audioCtx.currentTime + 0.02;
      [523.25, 659.25, 783.99, 1046.5].forEach(function (freq, idx) {
        var t = now + idx * 0.1;
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.26, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
        osc.connect(gain);
        gain.connect(masterGain);
        osc.start(t);
        osc.stop(t + 0.35);
      });
    }

    return {
      ensureContext: ensureContext,
      start: start,
      stop: stop,
      isPlaying: function () {
        return isPlaying;
      },
      setBpm: setBpm,
      setBeatsPerGroup: setBeatsPerGroup,
      setSound: setSound,
      setAccentBeat1: setAccentBeat1,
      setVolume: setVolume,
      setOnBeat: setOnBeat,
      previewSound: previewSound,
      playSyncCountdownTone: playSyncCountdownTone,
      playPhaseChime: playPhaseChime,
      playCompletionChime: playCompletionChime
    };
  }

  SlowJog.Audio = createAudioEngine();
})(window);
