'use strict';
{
// ---------- constants ----------
const SR = 16000, WIN = 15600, HOP = 7680;          // YAMNet: 16 kHz, 0.975 s window, 0.48 s hop
const RING_SEC = 120, RING = SR * RING_SEC;
const IDX = { cat: 76, purr: 77, meow: 78, hiss: 79, caterwaul: 80, speech: 0, silence: 494 };
const CAND_MAX = 40;                                 // candidate clips per session
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const localISO = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const hhmmss = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const r3 = x => Math.round(x * 1000) / 1000;

// ---------- settings ----------
const { DEF, SPEC, clean } = window.ANTIKOT_SPEC;
let S = { ...DEF };
try { Object.assign(S, JSON.parse(localStorage.getItem('antikot.settings.v11') || '{}')); } catch {}
const saveSettings = () => { try { localStorage.setItem('antikot.settings.v11', JSON.stringify(S)); } catch {} };

function renderSettings() {
  window.ANTIKOT_SPEC.render($('settings'), S, () => { saveSettings(); pushConfig(); });
}

// ---------- remote control: settings and reload from the server ----------
const LS = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch {} return null; };
let cfgVer = Number(LS('antikot.cfgver') || 0), reloadSeen = LS('antikot.reloadseen'), pushTimer = null;
function pushConfig() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    try {
      const r = await fetch('api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: S, from: 'tablet' }) });
      const c = await r.json(); cfgVer = c.version; LS('antikot.cfgver', String(cfgVer));
    } catch {}
  }, 800);
}
async function pollConfig() {
  try {
    const c = await (await fetch('api/config')).json();
    if (c.version > cfgVer) {
      const upd = clean(c.settings);
      Object.assign(S, upd); saveSettings(); renderSettings();
      cfgVer = c.version; LS('antikot.cfgver', String(cfgVer));
      log('remote-config', { version: c.version, settings: upd });
    }
    const rl = String(c.reload || 0);
    if (reloadSeen === null) { reloadSeen = rl; LS('antikot.reloadseen', rl); }
    else if (rl !== reloadSeen) {
      LS('antikot.reloadseen', rl);
      if (running) LS('antikot.autostart', '1');
      log('remote-reload'); if (running) { await stop(true); }
      await flush(); location.reload();
    }
  } catch {}
}
let lastFrame = null, needsTap = false;
async function sendStatus() {
  try {
    const q = (await qAll().catch(() => [])).length;
    const st = { at: localISO(), running, needsTap, since: runningSince, stats, selfTest, cfgVer, queue: q, settings: S,
      last: lastFrame, visible: document.visibilityState, wakeLock: !!(wakeLock && !wakeLock.released),
      mic: micCtx ? micCtx.state : null, out: outCtx ? outCtx.state : null,
      audioAgeSec: running ? Math.round((performance.now() - chunkAt) / 1000) : null, ua: navigator.userAgent };
    await fetch('api/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(st) });
  } catch {}
}
setInterval(async () => { await pollConfig(); sendStatus(); }, 10000);

// ---------- storage: IndexedDB queue (falls back to memory) ----------
let idb = null; const memQ = new Map(), memKV = new Map();
function openDB() {
  return new Promise(res => {
    try {
      const r = indexedDB.open('antikot', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('queue', { keyPath: 'id' }); r.result.createObjectStore('kv'); };
      r.onsuccess = () => res(r.result); r.onerror = () => res(null);
    } catch { res(null); }
  });
}
const tx = (store, mode, fn) => new Promise((res, rej) => {
  const t = idb.transaction(store, mode), st = t.objectStore(store), r = fn(st);
  t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error);
});
const qPut = it => idb ? tx('queue', 'readwrite', s => s.put(it)) : (memQ.set(it.id, it), Promise.resolve());
const qAll = () => idb ? tx('queue', 'readonly', s => s.getAll()) : Promise.resolve([...memQ.values()]);
const qDel = id => idb ? tx('queue', 'readwrite', s => s.delete(id)) : (memQ.delete(id), Promise.resolve());
const kvSet = (k, v) => idb ? tx('kv', 'readwrite', s => s.put(v, k)) : (memKV.set(k, v), Promise.resolve());
const kvGet = k => idb ? tx('kv', 'readonly', s => s.get(k)) : Promise.resolve(memKV.get(k));

// ---------- server sync ----------
let serverOk = null, flushing = false, logBuf = [];
function setPill(el, text, ok) { el.textContent = text; el.className = 'pill' + (ok === true ? ' ok' : ok === false ? ' bad' : ''); }
async function updateQueue() {
  const n = (await qAll().catch(() => [])).length;
  setPill($('queueSt'), 'queued: ' + n, n ? false : null);
  setPill($('srvSt'), serverOk ? 'server: online' : serverOk === false ? 'server: offline' : 'server: ?', serverOk);
}
async function flush(manual) {
  if (flushing) { if (manual) $('sendBtn').textContent = 'Already sending…'; return; }
  flushing = true;
  const btn = $('sendBtn');
  try {
    const items = await qAll();
    let done = 0;
    if (manual) btn.textContent = items.length ? `Sending 0 of ${items.length}…` : 'Nothing to send';
    for (const it of items) {
      const a = await fetch(`api/clips/${it.id}.wav`, { method: 'PUT', body: it.wav });
      if (!a.ok) throw new Error('wav ' + a.status);
      const b = await fetch(`api/clips/${it.id}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(it.meta) });
      if (!b.ok) throw new Error('json ' + b.status);
      await qDel(it.id);
      done++;
      if (manual) btn.textContent = `Sending ${done} of ${items.length}…`;
    }
    if (manual && items.length) btn.textContent = `Sent: ${items.length}`;
    if (logBuf.length) {
      const batch = logBuf.slice();
      const r = await fetch('api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(batch) });
      if (!r.ok) throw new Error('log ' + r.status);
      logBuf.splice(0, batch.length);
    }
    if (!logBuf.length) { const p = await fetch('api/ping'); serverOk = p.ok; }
    else serverOk = true;
  } catch (e) {
    serverOk = false;
    if (manual) btn.textContent = 'Server not responding';
  }
  finally {
    flushing = false; updateQueue();
    if (manual) setTimeout(() => { btn.textContent = 'Send clips'; }, 4000);
  }
}
function log(type, data = {}) {
  logBuf.push({ t: localISO(), type, ...data });
  if (logBuf.length > 2000) logBuf.splice(0, logBuf.length - 2000);
}

// ---------- model ----------
let model = null, names = [], selfTest = null;
async function loadModel() {
  try {
    const csv = await (await fetch('model/yamnet_class_map.csv')).text();
    names = csv.trim().split(/\r?\n/).slice(1).map(l => { const m = l.match(/^\d+,[^,]*,(.*)$/); return m ? m[1].replace(/^"|"$/g, '') : '?'; });
    try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
    await tf.ready();
    model = await tf.loadGraphModel('model/model.json', { onProgress: p => setPill($('modelSt'), `model: ${Math.round(p * 100)}%`) });
    // self-test on a real meow from the sample: catches devices where WebGL math is off
    const wav = new DataView(await (await fetch('model/selftest.wav')).arrayBuffer());
    const ref = new Float32Array(WIN);
    for (let i = 0; i < WIN; i++) ref[i] = wav.getInt16(44 + i * 2, true) / 32768;
    const catOf = sc => Math.max(sc[IDX.cat], sc[IDX.meow], sc[IDX.caterwaul]);
    let selfCat = catOf(await infer(ref));
    if (selfCat < 0.5 && tf.getBackend() !== 'cpu') {
      log('selftest-fallback', { backend: tf.getBackend(), cat: r3(selfCat) });
      await tf.setBackend('cpu'); await tf.ready();
      selfCat = catOf(await infer(ref));
    }
    selfTest = { backend: tf.getBackend(), cat: r3(selfCat) };
    log('model-ready', selfTest);
    setPill($('modelSt'), `model: ${tf.getBackend()}, self-test ${selfCat.toFixed(2)}`, selfCat >= 0.5);
  } catch (e) {
    setPill($('modelSt'), 'model: error', false);
    log('model-error', { e: String(e) });
    console.error(e);
  }
}
async function infer(win) {
  const out = tf.tidy(() => {
    const r = model.predict(tf.tensor1d(win));
    const s = Array.isArray(r) ? r[0] : r;
    return s.mean(0);
  });
  const d = await out.data(); out.dispose(); return d;
}

// ---------- spectral rule (same idea as tools/analyze.py) ----------
const N = 1024, HANN = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1)));
const B0 = Math.round(400 * N / SR), B1 = Math.round(3000 * N / SR);
const fre = new Float32Array(N), fim = new Float32Array(N);
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a), h = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < h; k++) {
        const xr = re[i + k + h], xi = im[i + k + h], vr = xr * cr - xi * ci, vi = xr * ci + xi * cr;
        re[i + k + h] = re[i + k] - vr; im[i + k + h] = im[i + k] - vi; re[i + k] += vr; im[i + k] += vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
function features(w, floor) {
  let ss = 0; for (let i = 0; i < w.length; i++) ss += w[i] * w[i];
  const db = 10 * Math.log10(ss / w.length + 1e-12);
  let best = { e: -1, band: 0, flat: 1, pf: 0 }, tonal = 0;
  for (let s = 0; s + N <= w.length; s += 512) {
    let e = 0;
    for (let i = 0; i < N; i++) { const v = w[s + i]; fre[i] = v * HANN[i]; fim[i] = 0; e += v * v; }
    fft(fre, fim);
    let tot = 0, bs = 0, lg = 0, pk = 0, pi = B0;
    for (let k = 1; k < N / 2; k++) {
      const p = fre[k] * fre[k] + fim[k] * fim[k] + 1e-12; tot += p;
      if (k >= B0 && k <= B1) { bs += p; lg += Math.log(p); if (p > pk) { pk = p; pi = k; } }
    }
    const nb = B1 - B0 + 1, band = bs / tot, flat = Math.exp(lg / nb) / (bs / nb), sdb = 10 * Math.log10(e / N + 1e-12);
    if (band > 0.7 && flat < 0.15 && sdb > floor + 8) tonal++;
    if (e > best.e) best = { e, band, flat, pf: pi * SR / N };
  }
  return { db, band: best.band, flat: best.flat, pf: best.pf, tonal, rule: tonal >= 4 };
}

// ---------- timeline / ring buffer ----------
let ring = new Float32Array(RING), total = 0, lastInferEnd = 0, busy = false;
let floorHist = [], recent = [], ev = null, hitRun = 0, yamHits = [], lastSoundAt = -1e12, candCount = 0, prevCatEnd = null;
let strip = [];   // last ~125 frames for the canvas
function resetTimeline() {
  ring.fill(0); total = 0; lastInferEnd = 0; floorHist = []; recent = []; ev = null; hitRun = 0; yamHits = [];
  lastSoundAt = -1e12; candCount = 0; strip = [];
}
function push(a) {
  let i = 0;
  while (i < a.length) { const p = total % RING, n = Math.min(a.length - i, RING - p); ring.set(a.subarray(i, i + n), p); i += n; total += n; }
}
function slice(from, to) {
  const out = new Float32Array(to - from);
  for (let k = 0; k < out.length;) { const p = (from + k) % RING, n = Math.min(out.length - k, RING - p); out.set(ring.subarray(p, p + n), k); k += n; }
  return out;
}
const floorDb = () => {
  if (!floorHist.length) return -60;
  const s = [...floorHist].sort((a, b) => a - b); return s[Math.floor(s.length * 0.1)];
};

// ---------- analysis of one window ----------
let testMode = null;  // {name} while a file is being tested
async function analyze(end) {
  const win = slice(end - WIN, end);
  const fl = floorDb();
  const ft = features(win, fl);
  // the tablet mic is far quieter than YAMNet expects: bring each window up to about -30 dBFS (capped)
  const gainDb = Math.max(0, Math.min(S.maxGain, -30 - ft.db));
  let inp = win;
  if (gainDb > 0) {
    const g = 10 ** (gainDb / 20); inp = new Float32Array(win.length);
    for (let i = 0; i < win.length; i++) inp[i] = Math.max(-1, Math.min(1, win[i] * g));
  }
  const sc = await infer(inp);
  lastInferEnd = end;
  floorHist.push(ft.db); if (floorHist.length > 150) floorHist.shift();
  const top = [...sc].map((v, i) => [i, v]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([i, v]) => [names[i] || i, r3(v)]);
  const cat = Math.max(sc[IDX.cat], sc[IDX.meow], sc[IDX.caterwaul]);
  const yam = cat >= S.thr && ft.db >= S.minDb;
  const ruleOk = ft.rule && ft.db >= S.minDb;
  const hit = S.detector === 'or' ? (yam || ruleOk) : S.detector === 'and' ? (yam && ruleOk) : yam;
  const f = { end, cat: r3(cat), catc: r3(sc[IDX.cat]), meow: r3(sc[IDX.meow]), cw: r3(sc[IDX.caterwaul]), hiss: r3(sc[IDX.hiss]),
    speech: r3(sc[IDX.speech]), db: Math.round(ft.db * 10) / 10, floor: Math.round(fl * 10) / 10, band: r3(ft.band), flat: r3(ft.flat),
    pf: Math.round(ft.pf), tonal: ft.tonal, rule: ft.rule, gain: Math.round(gainDb), yam, hit, top };
  handleFrame(f);
  return f;
}

function handleFrame(f) {
  recent.push(f); if (recent.length > 20) recent.shift();
  hitRun = f.hit ? hitRun + 1 : 0;
  if (f.yam && f.db >= S.soundMinDb) yamHits.push(f.end);   // only loud hits count towards the sound
  while (yamHits.length && yamHits[0] <= f.end - S.hitWin * SR) yamHits.shift();
  const cand = !f.hit && (f.cat >= S.candMin || f.db >= f.floor + S.loudDb);
  if (!ev) {
    if (f.hit) startEvent('cat', f, 'yamnet');
    else if (S.saveCands === 'yes' && cand && candCount < CAND_MAX) { candCount++; startEvent('candidate', f, f.cat >= S.candMin ? 'low cat score' : 'loud sound'); }
  } else {
    ev.frames.push(f);
    if (f.hit) {
      ev.lastHit = f.end; ev.hits++;
      if (ev.kind !== 'cat') { ev.kind = 'cat'; ev.firstHit = f.end - WIN; }
    }
  }
  if (ev && ev.kind === 'cat' && f.yam && f.db >= S.soundMinDb && yamHits.length >= S.needHits) maybeDeter(f);   // sound needs repeated YAMNet hits, not the rule
  if (ev) checkEnd(f.end);
  minuteStat(f);
  if (!testMode) lastFrame = { at: localISO(), cat: f.cat, db: f.db, gain: f.gain, hit: f.hit, loud: f.db >= S.soundMinDb };
  drawLive(f);
}

function startEvent(kind, f, reason) {
  const clipStart = Math.max(0, total - RING + SR, f.end - WIN - Math.round(S.pre * SR));
  ev = { kind, reason, wall: new Date(), clipStart, trigger: f.end - WIN, firstHit: f.hit ? f.end - WIN : null,
    lastHit: f.hit ? f.end : null, hits: f.hit ? 1 : 0, sounds: [], frames: recent.filter(r => r.end > clipStart),
    test: testMode ? testMode.name : null };
}

function checkEnd(now) {
  const isCat = ev.kind === 'cat';
  const base = isCat ? ev.firstHit : ev.trigger;
  const endAt = Math.max(base + (isCat ? S.minAfter : 3) * SR, (ev.lastHit || 0) + (isCat ? S.tail : 2) * SR);
  if (now >= endAt || now - ev.clipStart >= S.maxLen * SR) finishEvent(now);
}

function maybeDeter(f) {
  if (S.mode !== 'deter' || ev.sounds.length >= S.maxSounds || f.end - lastSoundAt < S.cooldown * SR) return;
  const played = testMode ? false : playSound(S.sound, S.volume);
  ev.sounds.push({ at: f.end, sound: S.sound, volume: S.volume, played });
  lastSoundAt = f.end;
  if (!testMode) stats.sounds++;
  log('sound', { sound: S.sound, volume: S.volume, played });
}

function finishEvent(now) {
  const e = ev; ev = null;
  const yamCount = e.frames.filter(x => x.yam).length;
  if (e.kind === 'cat' && yamCount < S.saveMinHits && !e.sounds.length) {
    // too weak to keep audio: only a line in the night log
    log('skipped', { at: localISO(e.wall), yamHits: yamCount, maxCat: Math.max(0, ...e.frames.map(x => x.cat)), maxDb: Math.max(-120, ...e.frames.map(x => x.db)) });
    return;
  }
  const end = Math.min(now, total), rel = s => r3((s - e.clipStart) / SR);
  const pcm = slice(e.clipStart, end);
  const first = e.sounds[0];
  let after = [], outcome = null;
  if (first) {
    after = e.frames.filter(fr => fr.hit && fr.end - WIN > first.at + 0.5 * SR);
    outcome = after.length ? 'continued' : 'stopped';
  }
  const stamp = e.wall;
  const id = `${testMode ? 'test-' : ''}${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
  const meta = {
    id, kind: e.kind, reason: e.kind === 'cat' ? 'cat' : e.reason, test: e.test, startedAt: localISO(stamp),
    durationSec: r3(pcm.length / SR), triggerAtSec: rel(e.firstHit ?? e.trigger), lastHitAtSec: e.lastHit ? rel(e.lastHit) : null,
    hits: e.hits, maxCat: Math.max(0, ...e.frames.map(x => x.cat)), maxCaterwaul: Math.max(0, ...e.frames.map(x => x.cw)),
    maxDb: Math.max(-120, ...e.frames.map(x => x.db)), floorDb: e.frames[0] ? e.frames[0].floor : null,
    sounds: e.sounds.map(s => ({ atSec: rel(s.at), sound: s.sound, volume: s.volume, played: s.played })),
    outcome, catAfterSoundSec: first && after.length ? r3((Math.max(...after.map(x => x.end)) - first.at) / SR) : 0,
    gapFromPrevCatSec: e.kind === 'cat' && prevCatEnd ? Math.round((stamp - prevCatEnd) / 1000) : null,
    settings: { ...S }, sampleRate: SR, captureRate: captureRate, model: selfTest, ua: navigator.userAgent,
    frames: e.frames.map(x => ({ ...x, t: rel(x.end - WIN / 2), end: undefined })),
  };
  if (e.kind === 'cat') { prevCatEnd = new Date(); if (!testMode) stats.events++; }
  else if (!testMode) stats.cands++;
  sessionEvents.unshift(meta); if (sessionEvents.length > 30) sessionEvents.pop();
  log('event', { id, kind: meta.kind, dur: meta.durationSec, maxCat: meta.maxCat, sounds: meta.sounds.length, outcome });
  qPut({ id, meta, wav: wavBlob(pcm) }).then(() => flush());
  renderStats();
}

function wavBlob(f) {
  const b = new ArrayBuffer(44 + f.length * 2), v = new DataView(b);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + f.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, SR, true);
  v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, f.length * 2, true);
  for (let i = 0; i < f.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, f[i])) * 32767, true);
  return new Blob([b], { type: 'audio/wav' });
}

// ---------- minute stats for the night log ----------
let minute = null;
function minuteStat(f) {
  if (testMode) return;
  const m = Math.floor(Date.now() / 60000);
  if (minute && minute.m !== m) {
    log('minute', { frames: minute.n, maxDb: minute.maxDb, maxCat: minute.maxCat, floor: f.floor, hits: minute.hits, top: minute.top });
    minute = null;
  }
  if (!minute) minute = { m, n: 0, maxDb: -120, maxCat: 0, hits: 0, top: null };
  minute.n++; minute.hits += f.hit ? 1 : 0;
  if (f.db > minute.maxDb) minute.maxDb = f.db;
  if (f.cat > minute.maxCat) minute.maxCat = f.cat;
  if (!minute.top || f.db > minute.topDb) { minute.top = f.top[0]; minute.topDb = f.db; }
}

// ---------- capture ----------
let micCtx = null, outCtx = null, stream = null, node = null, resample = null, captureRate = SR;
let running = false, chunkAt = 0, wakeLock = null, runningSince = null;
const stats = { events: 0, sounds: 0, cands: 0 };
const sessionEvents = [];

function makeResampler(rate) {
  const r = rate / SR; let acc = 0, n = 0, t = 0;
  return a => {
    const out = [];
    for (let i = 0; i < a.length; i++) { acc += a[i]; n++; t += 1; if (t >= r) { t -= r; out.push(acc / n); acc = 0; n = 0; } }
    return Float32Array.from(out);
  };
}

async function startCapture() {
  stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  let src;
  try {
    micCtx = new AudioContext({ sampleRate: SR });
    src = micCtx.createMediaStreamSource(stream);
  } catch {
    if (micCtx) micCtx.close();
    micCtx = new AudioContext();
    src = micCtx.createMediaStreamSource(stream);
  }
  captureRate = micCtx.sampleRate;
  resample = captureRate === SR ? null : makeResampler(captureRate);
  await micCtx.audioWorklet.addModule('worklet.js');
  node = new AudioWorkletNode(micCtx, 'tap');
  node.port.onmessage = e => onChunk(e.data);
  const mute = micCtx.createGain(); mute.gain.value = 0;
  src.connect(node); node.connect(mute).connect(micCtx.destination);
  await micCtx.resume();
  stream.getAudioTracks()[0].addEventListener('ended', () => { log('track-ended'); restartCapture(); });
  chunkAt = performance.now();
  log('capture-start', { rate: captureRate, label: stream.getAudioTracks()[0].label });
}
async function stopCapture() {
  try { stream && stream.getTracks().forEach(t => t.stop()); } catch {}
  try { micCtx && await micCtx.close(); } catch {}
  stream = micCtx = node = null;
}
let restarting = false;
async function restartCapture() {
  if (restarting || !running) return; restarting = true;
  try { await stopCapture(); await startCapture(); log('capture-restarted'); }
  catch (e) { log('capture-restart-failed', { e: String(e) }); }
  restarting = false;
}

function onChunk(a) {
  chunkAt = performance.now();
  if (resample) a = resample(a);
  push(a);
  let ss = 0; for (let i = 0; i < a.length; i++) ss += a[i] * a[i];
  const db = 10 * Math.log10(ss / Math.max(1, a.length) + 1e-12);
  $('lvl').style.width = Math.max(0, Math.min(100, (db + 90) / 90 * 100)) + '%';
  $('lvlTxt').textContent = db.toFixed(0) + ' dB';
  if (!busy && model && total >= WIN && total - lastInferEnd >= HOP) step();
}
async function step() {
  busy = true;
  try { await analyze(total); } catch (e) { log('analyze-error', { e: String(e) }); console.error(e); }
  busy = false;
}

async function lock() {
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => log('wakelock-released'));
  } catch (e) { log('wakelock-failed', { e: String(e) }); }
}

async function start() {
  if (!model) return alertBox('The model has not loaded yet.');
  if (testMode) return alertBox('Wait for the recording test to finish.');
  try {
    outCtx = outCtx || new AudioContext();
    await outCtx.resume();
    resetTimeline();
    await startCapture();
    running = true; runningSince = localISO(); needsTap = false; $('tapToResume').hidden = true;
    LS('antikot.autostart', '1');
    await lock();
    $('start').textContent = 'Stop'; $('start').classList.add('on');
    $('runSt').textContent = 'Listening since ' + hhmmss(new Date());
    log('start', { settings: S });
    flush();
  } catch (e) {
    $('runSt').textContent = 'Error: ' + e.message;
    log('start-failed', { e: String(e) });
    await stopCapture();
  }
}
async function stop(keepAutostart) {
  running = false; runningSince = null;
  if (!keepAutostart) LS('antikot.autostart', '0');
  if (ev) finishEvent(total);
  await stopCapture();
  try { wakeLock && await wakeLock.release(); } catch {}
  $('start').textContent = 'Start'; $('start').classList.remove('on');
  $('runSt').textContent = 'Stopped';
  log('stop', stats);
  flush();
}
function alertBox(t) { $('runSt').textContent = t; }

// watchdog: audio stalls when the tablet sleeps or the browser suspends the context
setInterval(() => {
  if (!running) return;
  const idle = performance.now() - chunkAt;
  if (idle > 8000 && micCtx) { micCtx.resume(); }
  if (idle > 20000) { log('no-audio', { idleSec: Math.round(idle / 1000) }); chunkAt = performance.now(); restartCapture(); }
}, 5000);
document.addEventListener('visibilitychange', () => {
  log('visibility', { state: document.visibilityState });
  if (document.visibilityState === 'visible' && running) { lock(); micCtx && micCtx.resume(); outCtx && outCtx.resume(); }
});
setInterval(() => flush(), 30000);

// ---------- deterrent sounds ----------
let customBuf = null;
function noise(c, sec) {
  const b = c.createBuffer(1, Math.round(c.sampleRate * sec), c.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}
function playSound(kind, vol) {
  const c = outCtx; if (!c) return false;
  if (c.state !== 'running') c.resume();
  const t = c.currentTime + 0.02, g = c.createGain(), V = Math.max(0.0001, vol * vol);
  g.connect(c.destination);
  if (kind === 'hiss') {
    const s = c.createBufferSource(); s.buffer = noise(c, 1.4);
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2500;
    const pk = c.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 5000; pk.gain.value = 6;
    s.connect(hp).connect(pk).connect(g);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(V, t + 0.06); g.gain.setValueAtTime(V, t + 0.9); g.gain.linearRampToValueAtTime(0, t + 1.35);
    s.start(t);
  } else if (kind === 'clap') {
    for (const dt of [0, 0.18]) {
      const s = c.createBufferSource(); s.buffer = noise(c, 0.25);
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1500; bp.Q.value = 0.8;
      const gg = c.createGain(); s.connect(bp).connect(gg).connect(g);
      gg.gain.setValueAtTime(Math.max(0.0001, V * 2), t + dt); gg.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.2);
      s.start(t + dt);
    }
  } else if (kind === 'tone') {
    const o = c.createOscillator(); o.frequency.value = Math.min(18000, c.sampleRate / 2 - 500); o.connect(g);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(V, t + 0.05); g.gain.setValueAtTime(V, t + 1.5); g.gain.linearRampToValueAtTime(0, t + 1.6);
    o.start(t); o.stop(t + 1.7);
  } else if (kind === 'custom') {
    if (!customBuf) return false;
    const s = c.createBufferSource(); s.buffer = customBuf; s.connect(g); g.gain.value = V; s.start(t);
  }
  return true;
}
async function loadCustom(ab) {
  outCtx = outCtx || new AudioContext();
  customBuf = await outCtx.decodeAudioData(ab.slice(0));
}

// ---------- test on a recording ----------
async function runFile(file) {
  if (running) return ($('testSt').textContent = 'Stop listening first.');
  if (!model) return ($('testSt').textContent = 'The model has not loaded yet.');
  testMode = { name: file.name };
  const st = $('testSt');
  try {
    st.textContent = 'Decoding…';
    const ab = await file.arrayBuffer();
    const tmp = new AudioContext(), buf = await tmp.decodeAudioData(ab); tmp.close();
    const off = new OfflineAudioContext(1, Math.ceil(buf.duration * SR), SR);
    const s = off.createBufferSource(); s.buffer = buf; s.connect(off.destination); s.start();
    const pcm = (await off.startRendering()).getChannelData(0);
    resetTimeline();
    const before = sessionEvents.length;
    let frames = 0;
    for (let i = 0; i < pcm.length; i += 4096) {
      push(pcm.subarray(i, Math.min(pcm.length, i + 4096)));
      for (let next = Math.max(WIN, lastInferEnd + HOP); next <= total; next = lastInferEnd + HOP) { await analyze(next); frames++; }
      if (i % (4096 * 20) === 0) { st.textContent = `Processed ${Math.round(i / pcm.length * 100)}%`; await new Promise(r => setTimeout(r)); }
    }
    if (ev) finishEvent(total);
    const made = sessionEvents.slice(0, sessionEvents.length - before);
    const cats = made.filter(m => m.kind === 'cat');
    st.textContent = `Done: ${(pcm.length / SR).toFixed(1)} s, ${frames} windows, cat episodes: ${cats.length}, candidates: ${made.length - cats.length}. Clips sent to the server marked as test.`;
    log('test', { file: file.name, frames, cats: cats.length, cands: made.length - cats.length });
    window.__lastTest = made;
  } catch (e) {
    st.textContent = 'Error: ' + e.message; console.error(e);
  } finally {
    testMode = null; resetTimeline(); renderStats();
  }
}

// ---------- live UI ----------
const cv = $('strip');
function drawLive(f) {
  strip.push({ cat: f.cat, hit: f.hit, db: f.db }); if (strip.length > 125) strip.shift();
  if (testMode) return;
  $('score').textContent = f.cat.toFixed(2);
  $('verdict').textContent = f.hit ? (f.db >= S.soundMinDb ? 'YOWL ' : 'meow ') + f.db.toFixed(0) + ' dB' : f.cat >= S.candMin ? 'cat?' : 'quiet';
  $('readout').classList.toggle('hot', f.hit);
  $('floorTxt').textContent = f.floor.toFixed(0) + ' dB';
  $('ruleTxt').textContent = f.rule ? 'yes' : 'no';
  const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const x = cv.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h);
  const bw = w / 125, css = getComputedStyle(document.documentElement);
  x.strokeStyle = css.getPropertyValue('--dim'); x.setLineDash([4, 4]);
  x.beginPath(); x.moveTo(0, h - S.thr * h); x.lineTo(w, h - S.thr * h); x.stroke(); x.setLineDash([]);
  strip.forEach((s, i) => {
    x.fillStyle = s.hit ? '#e8251a' : css.getPropertyValue('--dim');
    const bh = Math.max(1, s.cat * h); x.fillRect(w - (strip.length - i) * bw, h - bh, Math.max(1, bw - 1), bh);
  });
}
function renderStats() {
  $('nEv').textContent = stats.events; $('nSnd').textContent = stats.sounds; $('nCand').textContent = stats.cands;
  $('evList').innerHTML = sessionEvents.slice(0, 8).map(m => `<li>
    <b>${esc(m.startedAt.slice(11))}</b>
    <span class="tag ${m.kind === 'cat' ? 'cat' : ''}">${m.kind === 'cat' ? 'cat' : 'candidate'}</span>
    ${m.test ? '<span class="tag">test</span>' : ''}
    <span>${m.durationSec.toFixed(0)} s</span><span>score ${m.maxCat.toFixed(2)}</span>
    ${m.sounds.length ? `<span>sounds ${m.sounds.length}: ${esc(m.outcome)}</span>` : ''}</li>`).join('');
}
setInterval(() => { if ($('black').classList.contains('on')) $('blackTxt').textContent = `${hhmmss(new Date())} · ${running ? 'listening' : 'stopped'} · episodes ${stats.events} · tap to wake the screen`; }, 1000);

// ---------- journal ----------
const LABELS = [['yowl', 'Yowl'], ['meow', 'Meow'], ['other', 'Not a cat'], ['unclear', 'Unclear']];
let jItems = [];
async function loadJournal() {
  try {
    const r = await fetch('api/events'); jItems = (await r.json()).reverse(); serverOk = true;
  } catch { serverOk = false; jItems = []; }
  updateQueue(); renderJournal();
}
function renderJournal() {
  const flt = $('jFilter').value, tests = $('jTests').checked;
  const list = jItems.filter(m => (tests || !m.test) && (flt === 'all' || (flt === 'unlabeled' ? !m.label : m.kind === flt)));
  const cats = list.filter(m => m.kind === 'cat'), withSnd = cats.filter(m => m.sounds && m.sounds.length);
  const lab = k => list.filter(m => m.label === k).length;
  const sum = [
    [cats.length, 'cat episodes'], [withSnd.filter(m => m.outcome === 'stopped').length + ' / ' + withSnd.length, 'stopped after a sound'],
    [list.length - cats.length, 'candidates'], [lab('yowl') + lab('meow'), 'labelled cat'], [lab('other'), 'labelled not a cat'],
    [list.filter(m => !m.label).length, 'unlabelled'],
  ];
  $('jSum').innerHTML = sum.map(([b, s]) => `<div><b>${esc(b)}</b><span>${s}</span></div>`).join('');
  $('jlist').innerHTML = list.length ? list.map(m => `<article class="card jitem" data-id="${esc(m.id)}">
    <div class="row"><b>${esc(String(m.startedAt).replace('T', ' '))}</b>
      <span class="tag ${m.kind === 'cat' ? 'cat' : ''}">${m.kind === 'cat' ? 'cat' : 'candidate: ' + esc(m.reason || '')}</span>
      ${m.test ? `<span class="tag">test: ${esc(m.test)}</span>` : ''}
      <span class="small">${Number(m.durationSec).toFixed(1)} s · score ${Number(m.maxCat).toFixed(2)} · caterwaul ${Number(m.maxCaterwaul).toFixed(2)} · ${Number(m.maxDb).toFixed(0)} dB</span>
      ${m.sounds && m.sounds.length ? `<span class="small">sounds ${m.sounds.length} (${esc(m.sounds.map(s => s.atSec.toFixed(1) + ' s').join(', '))}) → ${esc(m.outcome)}${m.catAfterSoundSec ? ', ' + Number(m.catAfterSoundSec).toFixed(0) + ' s more' : ''}</span>` : ''}
    </div>
    ${m.hasAudio ? `<audio controls preload="none" src="api/clips/${encodeURIComponent(m.id)}.wav"></audio>` : '<span class="small">no audio</span>'}
    <div class="row lbl">${LABELS.map(([k, t]) => `<button class="btn" data-k="${k}" aria-pressed="${m.label === k}">${t}</button>`).join('')}</div>
  </article>`).join('') : '<p class="small">Nothing yet.</p>';
}
$('jlist').addEventListener('click', async e => {
  const b = e.target.closest('button[data-k]'); if (!b) return;
  const card = b.closest('[data-id]'), id = card.dataset.id, m = jItems.find(x => x.id === id);
  const label = m.label === b.dataset.k ? '' : b.dataset.k;
  try {
    const r = await fetch('api/label/' + encodeURIComponent(id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label }) });
    if (!r.ok) throw new Error(r.status);
    m.label = label; renderJournal();
  } catch { b.textContent = 'offline'; }
});

// ---------- wiring ----------
function showTab(j) {
  $('night').hidden = j; $('journal').hidden = !j;
  $('tabNight').setAttribute('aria-pressed', !j); $('tabJournal').setAttribute('aria-pressed', j);
  if (j) loadJournal();
}
$('tabNight').addEventListener('click', () => showTab(false));
$('tabJournal').addEventListener('click', () => showTab(true));
$('jFilter').addEventListener('change', renderJournal);
$('jTests').addEventListener('change', renderJournal);
$('jReload').addEventListener('click', loadJournal);
$('sendBtn').addEventListener('click', async () => { await flush(true); if (!$('journal').hidden) loadJournal(); });
$('start').addEventListener('click', () => running ? stop() : start());
$('tapToResume').addEventListener('click', () => start());
$('dim').addEventListener('click', () => { $('black').classList.add('on'); });
$('black').addEventListener('click', () => $('black').classList.remove('on'));
$('testSnd').addEventListener('click', async () => {
  outCtx = outCtx || new AudioContext(); await outCtx.resume();
  if (!playSound(S.sound, S.volume)) $('runSt').textContent = 'No custom sound chosen.';
});
$('customFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  try { const ab = await f.arrayBuffer(); await loadCustom(ab); await kvSet('custom', ab); S.sound = 'custom'; saveSettings(); renderSettings(); }
  catch (err) { $('runSt').textContent = 'Could not read the sound: ' + err.message; }
});
$('resetSet').addEventListener('click', () => { S = { ...DEF }; saveSettings(); renderSettings(); pushConfig(); });
$('testFile').addEventListener('change', e => { const f = e.target.files[0]; if (f) runFile(f); e.target.value = ''; });
window.addEventListener('beforeunload', () => { if (running) log('unload'); });

$('secureWarn').hidden = window.isSecureContext;
renderSettings(); renderStats();
openDB().then(async d => {
  idb = d;
  try { const ab = await kvGet('custom'); if (ab) customBuf = await new AudioContext().decodeAudioData(ab.slice(0)); } catch {}
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch {}
  flush();
});
loadModel().then(async () => {
  await pollConfig();
  sendStatus();
  if (LS('antikot.autostart') === '1' && model && !running) {
    log('autostart');
    await start();
    // Safari may refuse audio without a tap: check that sound really flows
    setTimeout(() => {
      if (!running || !micCtx || micCtx.state !== 'running' || performance.now() - chunkAt > 4000) {
        needsTap = true; $('tapToResume').hidden = false; log('autostart-needs-tap', { mic: micCtx && micCtx.state }); sendStatus();
      }
    }, 5000);
  }
});
if (location.hash === '#journal') showTab(true);
window.__antikot = { runFile, stats, sessionEvents, get S() { return S; } };
}
