/**
 * Cloudflare Worker Backend for 寶貝老婆專屬超慢跑 (Slow Jogging)
 * Zero external dependencies — copy-paste directly into Cloudflare Dashboard or deploy via Wrangler.
 *
 * Required KV Namespace Binding:
 *   - SLOWJOG_KV
 *
 * Recommended Secret (Settings -> Variables and Secrets):
 *   - COUPLE_TOKEN   (shared secret passcode between desktop & mobile PWA)
 *
 * Optional Environment Variable:
 *   - ALLOWED_ORIGIN (defaults to "*")
 */

const KV_STATE_KEY = 'slowjog_state_v1';

function getCorsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': (env && env.ALLOWED_ORIGIN) || '*',
    'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Couple-Token',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store'
  };
}

function jsonResponse(data, status, env) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign(
      { 'Content-Type': 'application/json; charset=utf-8' },
      getCorsHeaders(env)
    )
  });
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function isAuthorized(request, env, url) {
  const expected = env && env.COUPLE_TOKEN ? String(env.COUPLE_TOKEN).trim() : '';
  if (!expected) return true;
  const headerToken = (request.headers.get('X-Couple-Token') || '').trim();
  const queryToken = (url.searchParams.get('token') || '').trim();
  return constantTimeEqual(headerToken, expected) || constantTimeEqual(queryToken, expected);
}

function getKvBinding(env) {
  if (env && env.SLOWJOG_KV) return env.SLOWJOG_KV;
  return null;
}

function parseIsoMs(iso) {
  if (!iso) return 0;
  const ms = Date.parse(String(iso));
  return Number.isFinite(ms) ? ms : 0;
}

function stripSecrets(state) {
  if (!state || typeof state !== 'object') return state;
  const copy = JSON.parse(JSON.stringify(state));
  if (copy.settings && typeof copy.settings === 'object' && copy.settings.cloudSync) {
    delete copy.settings.cloudSync;
  }
  return copy;
}

function mergeTombstoneMap(a, b) {
  const out = {};
  const srcA = a && typeof a === 'object' ? a : {};
  const srcB = b && typeof b === 'object' ? b : {};
  for (const k of Object.keys(srcA)) {
    out[k] = String(srcA[k] || '');
  }
  for (const k of Object.keys(srcB)) {
    const tB = String(srcB[k] || '');
    if (!out[k] || parseIsoMs(tB) >= parseIsoMs(out[k])) {
      out[k] = tB;
    }
  }
  // Keep recent tombstones (cap at 500 entries)
  const keys = Object.keys(out);
  if (keys.length > 500) {
    keys.sort((x, y) => parseIsoMs(out[y]) - parseIsoMs(out[x]));
    const trimmed = {};
    for (let i = 0; i < 500; i++) {
      trimmed[keys[i]] = out[keys[i]];
    }
    return trimmed;
  }
  return out;
}

function mergeEntityList(existingList, incomingList, deletedMap, timeField, sortDesc) {
  const map = new Map();
  const addItem = (item, preferOnTie) => {
    if (!item || typeof item !== 'object' || !item.id) return;
    const id = String(item.id);
    const prev = map.get(id);
    const itemMs = parseIsoMs(item.updatedAt || item[timeField]);
    if (!prev) {
      map.set(id, item);
      return;
    }
    const prevMs = parseIsoMs(prev.updatedAt || prev[timeField]);
    if (itemMs > prevMs || (itemMs === prevMs && preferOnTie)) {
      map.set(id, item);
    }
  };

  if (Array.isArray(existingList)) {
    for (const item of existingList) addItem(item, false);
  }
  if (Array.isArray(incomingList)) {
    for (const item of incomingList) addItem(item, true);
  }

  const result = [];
  for (const [id, item] of map.entries()) {
    const delIso = deletedMap && deletedMap[id];
    if (delIso) {
      const delMs = parseIsoMs(delIso);
      const itemMs = parseIsoMs(item.updatedAt || item[timeField]);
      if (delMs >= itemMs) continue;
    }
    result.push(item);
  }

  result.sort((a, b) => {
    const ta = parseIsoMs(a[timeField] || a.updatedAt);
    const tb = parseIsoMs(b[timeField] || b.updatedAt);
    if (tb !== ta) return sortDesc ? tb - ta : ta - tb;
    return String(b.id).localeCompare(String(a.id));
  });

  return result;
}

/**
 * Deterministic record-level merge between existing KV state and incoming client state.
 * Guarantees concurrent desktop & mobile updates never wipe out each other's runs or rewards.
 */
function mergeStates(existingRaw, incomingRaw) {
  const existing = stripSecrets(existingRaw);
  const incoming = stripSecrets(incomingRaw);

  if (!existing || typeof existing !== 'object') {
    const nowIso = new Date().toISOString();
    const out = incoming && typeof incoming === 'object' ? incoming : {};
    out.updatedAt = out.updatedAt || nowIso;
    return out;
  }
  if (!incoming || typeof incoming !== 'object') {
    return existing;
  }

  const exDel = existing.deletedIds || {};
  const inDel = incoming.deletedIds || {};
  const mergedDeletedIds = {
    records: mergeTombstoneMap(exDel.records, inDel.records),
    customRewards: mergeTombstoneMap(exDel.customRewards, inDel.customRewards),
    redeemedRewards: mergeTombstoneMap(exDel.redeemedRewards, inDel.redeemedRewards)
  };

  const mergedRecords = mergeEntityList(
    existing.records,
    incoming.records,
    mergedDeletedIds.records,
    'createdAt',
    true
  );
  const mergedCustomRewards = mergeEntityList(
    existing.customRewards,
    incoming.customRewards,
    mergedDeletedIds.customRewards,
    'createdAt',
    false
  );
  const mergedRedeemedRewards = mergeEntityList(
    existing.redeemedRewards,
    incoming.redeemedRewards,
    mergedDeletedIds.redeemedRewards,
    'redeemedAt',
    true
  );

  const exSetMs = parseIsoMs(existing.settingsUpdatedAt || existing.updatedAt);
  const inSetMs = parseIsoMs(incoming.settingsUpdatedAt || incoming.updatedAt);
  const useIncomingSettings = inSetMs >= exSetMs;

  const exMetMs = parseIsoMs(existing.metronomeUpdatedAt || existing.updatedAt);
  const inMetMs = parseIsoMs(incoming.metronomeUpdatedAt || incoming.updatedAt);
  const useIncomingMetronome = inMetMs >= exMetMs;

  const exPreMs = parseIsoMs(existing.presetsUpdatedAt || existing.updatedAt);
  const inPreMs = parseIsoMs(incoming.presetsUpdatedAt || incoming.updatedAt);
  const useIncomingPresets = inPreMs >= exPreMs;

  const latestMs = Math.max(
    parseIsoMs(existing.updatedAt),
    parseIsoMs(incoming.updatedAt),
    Date.now()
  );

  return {
    version: Math.max(Number(existing.version) || 1, Number(incoming.version) || 1),
    updatedAt: new Date(latestMs).toISOString(),
    settingsUpdatedAt: useIncomingSettings
      ? (incoming.settingsUpdatedAt || incoming.updatedAt || '')
      : (existing.settingsUpdatedAt || existing.updatedAt || ''),
    metronomeUpdatedAt: useIncomingMetronome
      ? (incoming.metronomeUpdatedAt || incoming.updatedAt || '')
      : (existing.metronomeUpdatedAt || existing.updatedAt || ''),
    presetsUpdatedAt: useIncomingPresets
      ? (incoming.presetsUpdatedAt || incoming.updatedAt || '')
      : (existing.presetsUpdatedAt || existing.updatedAt || ''),
    settings: useIncomingSettings
      ? Object.assign({}, existing.settings || {}, incoming.settings || {})
      : Object.assign({}, incoming.settings || {}, existing.settings || {}),
    metronome: useIncomingMetronome
      ? (incoming.metronome || existing.metronome || {})
      : (existing.metronome || incoming.metronome || {}),
    presets: useIncomingPresets
      ? (Array.isArray(incoming.presets) && incoming.presets.length ? incoming.presets : existing.presets || [])
      : (Array.isArray(existing.presets) && existing.presets.length ? existing.presets : incoming.presets || []),
    records: mergedRecords,
    customRewards: mergedCustomRewards,
    redeemedRewards: mergedRedeemedRewards,
    deletedIds: mergedDeletedIds
  };
}

function getTaiwanDateKey(dateInput) {
  const d = dateInput ? new Date(dateInput) : new Date();
  const tw = new Date(d.getTime() + 8 * 3600 * 1000);
  return tw.toISOString().slice(0, 10);
}

function evaluateZone2(hr, age) {
  const val = Number(hr);
  if (!val || val <= 0) return false;
  const safeAge = Math.min(85, Math.max(15, Number(age) || 28));
  const maxHr = 220 - safeAge;
  const min = Math.round(maxHr * 0.6);
  const max = Math.round(maxHr * 0.72);
  return val >= min && val <= max;
}

async function readState(kv) {
  const raw = await kv.get(KV_STATE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: getCorsHeaders(env) });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (!isAuthorized(request, env, url)) {
      return jsonResponse({ ok: false, error: '通關密碼不正確，請確認 X-Couple-Token 設定' }, 401, env);
    }

    const kv = getKvBinding(env);
    if (!kv) {
      return jsonResponse(
        { ok: false, error: '尚未綁定 KV Namespace，請在 Cloudflare Worker Settings 綁定名為 SLOWJOG_KV 的 KV' },
        500,
        env
      );
    }

    // Health check endpoint
    if ((path === '/' || path === '/api/health') && request.method === 'GET') {
      const state = await readState(kv);
      return jsonResponse(
        {
          ok: true,
          service: 'slowjog-cloud-sync',
          hasState: Boolean(state),
          recordCount: state && Array.isArray(state.records) ? state.records.length : 0,
          updatedAt: state && state.updatedAt ? state.updatedAt : null,
          tokenRequired: Boolean(env && env.COUPLE_TOKEN),
          serverTime: new Date().toISOString()
        },
        200,
        env
      );
    }

    // Pull full cloud state
    if (path === '/api/sync' && request.method === 'GET') {
      const state = await readState(kv);
      return jsonResponse(
        {
          ok: true,
          state: state,
          serverTime: new Date().toISOString()
        },
        200,
        env
      );
    }

    // Push & smart-merge cloud state
    if (path === '/api/sync' && (request.method === 'PUT' || request.method === 'POST')) {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: '請求 JSON 格式不正確' }, 400, env);
      }
      const incoming = body && body.state && typeof body.state === 'object' ? body.state : null;
      if (!incoming) {
        return jsonResponse({ ok: false, error: '缺少 state 欄位' }, 400, env);
      }

      const existing = await readState(kv);
      const merged = mergeStates(existing, incoming);
      await kv.put(KV_STATE_KEY, JSON.stringify(merged));

      return jsonResponse(
        {
          ok: true,
          state: merged,
          recordCount: Array.isArray(merged.records) ? merged.records.length : 0,
          serverTime: new Date().toISOString()
        },
        200,
        env
      );
    }

    // Future-ready iPhone Shortcuts Apple Watch direct sync endpoint
    if (path === '/api/watch-sync' && request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: '請求 JSON 格式不正確' }, 400, env);
      }

      const now = new Date();
      const nowIso = now.toISOString();
      const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(String(body.dateKey || ''))
        ? String(body.dateKey)
        : getTaiwanDateKey(now);

      const watchCalories = Number(body.watchCalories || body.activeKcal) || null;
      const watchHr = Number(body.watchHr || body.avgHr) || null;
      const watchDistance = Number(body.watchDistance || body.distanceKm) || null;
      const durationSeconds = Math.max(60, Math.round(Number(body.durationSeconds) || (Number(body.durationMinutes) || 20) * 60));
      const avgBpm = Math.min(200, Math.max(100, Math.round(Number(body.avgBpm) || 180)));
      const steps = Math.max(0, Math.round(Number(body.steps) || (durationSeconds / 60) * avgBpm));

      const existing = (await readState(kv)) || {
        version: 1,
        updatedAt: nowIso,
        settings: { age: 28, weightKg: 52 },
        metronome: {},
        presets: [],
        records: [],
        customRewards: [],
        redeemedRewards: [],
        deletedIds: { records: {}, customRewards: {}, redeemedRewards: {} }
      };

      const age = (existing.settings && existing.settings.age) || 28;
      const weightKg = (existing.settings && existing.settings.weightKg) || 52;
      const zone2Hit = evaluateZone2(watchHr, age);

      existing.records = Array.isArray(existing.records) ? existing.records : [];

      // If mode === 'attach', fill watch stats onto the latest record on the same dateKey
      const attachTarget =
        body.mode === 'attach'
          ? existing.records.find((r) => r.dateKey === dateKey)
          : null;

      let savedRecord;
      if (attachTarget) {
        if (watchCalories) attachTarget.watchCalories = watchCalories;
        if (watchHr) {
          attachTarget.watchHr = watchHr;
          attachTarget.zone2Hit = zone2Hit;
        }
        if (watchDistance) attachTarget.watchDistance = watchDistance;
        attachTarget.hasWatchData = Boolean(
          attachTarget.watchCalories || attachTarget.watchHr || attachTarget.watchDistance
        );
        attachTarget.updatedAt = nowIso;
        savedRecord = attachTarget;
      } else {
        savedRecord = {
          id: 'run_watch_' + now.getTime(),
          createdAt: nowIso,
          updatedAt: nowIso,
          dateKey: dateKey,
          durationSeconds: durationSeconds,
          steps: steps,
          avgBpm: avgBpm,
          estimatedCalories: Math.round(5.5 * weightKg * (durationSeconds / 3600) * 1.05),
          watchCalories: watchCalories,
          watchHr: watchHr,
          watchDistance: watchDistance,
          hasWatchData: Boolean(watchCalories || watchHr || watchDistance),
          zone2Hit: zone2Hit,
          mood: String(body.mood || 'happy'),
          note: String(body.note || '⌚ Apple Watch 捷徑自動同步').slice(0, 60)
        };
        existing.records.unshift(savedRecord);
      }

      existing.updatedAt = nowIso;
      await kv.put(KV_STATE_KEY, JSON.stringify(existing));

      return jsonResponse(
        {
          ok: true,
          record: savedRecord,
          recordCount: existing.records.length,
          serverTime: nowIso
        },
        200,
        env
      );
    }

    return jsonResponse({ ok: false, error: '找不到對應的 API 路徑' }, 404, env);
  }
};
